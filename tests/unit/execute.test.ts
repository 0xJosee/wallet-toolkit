import {
  Keypair,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  type Connection,
  type SignatureStatus,
} from '@solana/web3.js'
import bs58 from 'bs58'
import { describe, expect, it, vi } from 'vitest'
import { BATCH_CONCURRENCY } from '@/config/constants'
import { en } from '@/lib/i18n'
import type { JupiterClient } from '@/solana/jupiter'
import { walletSigner, type SolSigner } from '@/solana/signer'
import { createStatusPoller, executePlans, selectRetryActions } from '@/solana/tx/execute'
import type { Action, PlannedTx, SimResult, TxResult } from '@/solana/types'

const PLAN_BLOCKHASH = Keypair.generate().publicKey.toBase58()
const FRESH_BLOCKHASH = Keypair.generate().publicKey.toBase58()
const PROGRAM = Keypair.generate().publicKey
const fast = { pollMs: 0, sleep: async () => {}, jupiterUnknownWindowMs: 10 }

/** A wallet that signs with a key generated here, in place: other signatures on the transaction are kept. */
const testWallet = (kp: Keypair): SolSigner =>
  walletSigner({
    publicKey: kp.publicKey,
    signAllTransactions: async (txs) => {
      for (const tx of txs) tx.sign([kp])
      return txs
    },
  })

function action(owner: PublicKey): Action {
  const target = Keypair.generate().publicKey.toBase58()
  return {
    id: `close-empty:${owner.toBase58()}:${target}`,
    kind: 'close-empty',
    owner: owner.toBase58(),
    target,
    label: 'Close',
    instructions: [],
    reclaimLamports: 2_039_280n,
    reclaimIsEstimate: false,
  }
}

function makePlan(o: {
  owner: Keypair
  feePayer?: Keypair
  via?: 'rpc' | 'jupiter'
  sim?: SimResult
  lastValidBlockHeight?: number
  jupiterRequestId?: string
  /** Extra required signer that we do not control (e.g. a gasless Jupiter payer). */
  foreignPayer?: PublicKey
}): PlannedTx {
  const ownerKey = o.owner.publicKey
  const payer = o.foreignPayer ?? (o.feePayer ?? o.owner).publicKey
  const ix = new TransactionInstruction({
    programId: PROGRAM,
    keys: [{ pubkey: ownerKey, isSigner: true, isWritable: true }],
    data: Buffer.from([Math.floor(Math.random() * 256)]),
  })
  const msg = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: PLAN_BLOCKHASH,
    instructions: [ix],
  }).compileToV0Message()
  return {
    id: crypto.randomUUID(),
    owner: ownerKey.toBase58(),
    feePayer: (o.feePayer ?? o.owner).publicKey.toBase58(),
    actions: [action(ownerKey)],
    tx: new VersionedTransaction(msg),
    lastValidBlockHeight: o.lastValidBlockHeight ?? 1_000,
    via: o.via ?? 'rpc',
    jupiterRequestId: o.jupiterRequestId ?? (o.via === 'jupiter' ? 'req-1' : undefined),
    simulation: o.sim ?? { ok: true, unitsConsumed: 1_000 },
    estFeeLamports: 5_000n,
  }
}

const sigOf = (tx: VersionedTransaction) => bs58.encode(tx.signatures[0])

function fakeConn(o: {
  /** Status returned for the n-th getSignatureStatuses call of a signature (0-based). */
  status?: (sig: string, n: number) => SignatureStatus | null
  height?: (n: number) => number
  blockhashError?: boolean
  /** Error returned by a re-simulation (null = ok). */
  simErr?: unknown
}) {
  const statusCalls = new Map<string, number>()
  let heightCalls = 0
  const sent: VersionedTransaction[] = []
  const sendRawTransaction = vi.fn<(raw: Uint8Array, opts?: unknown) => Promise<string>>(async (raw) => {
    const tx = VersionedTransaction.deserialize(raw)
    sent.push(tx)
    return sigOf(tx)
  })
  const getSignatureStatuses = vi.fn(async (sigs: string[]) => ({
    context: { slot: 1 },
    value: sigs.map((s) => {
      const n = statusCalls.get(s) ?? 0
      statusCalls.set(s, n + 1)
      return o.status ? o.status(s, n) : null
    }),
  }))
  const getBlockHeight = vi.fn<(c?: unknown) => Promise<number>>(async () =>
    o.height ? o.height(heightCalls++) : 10,
  )
  type Blockhash = { blockhash: string; lastValidBlockHeight: number }
  const getLatestBlockhash = vi.fn<(c?: unknown) => Promise<Blockhash>>(async () => {
    if (o.blockhashError) throw new Error('fetch failed')
    return { blockhash: FRESH_BLOCKHASH, lastValidBlockHeight: 2_000 }
  })
  type Sim = { context: { slot: number }; value: { err: unknown; logs: string[] } }
  const simulateTransaction = vi.fn<(tx: VersionedTransaction, cfg: unknown) => Promise<Sim>>(async () => ({
    context: { slot: 1 },
    value: { err: o.simErr ?? null, logs: [] },
  }))
  const conn = {
    sendRawTransaction,
    getSignatureStatuses,
    getBlockHeight,
    getLatestBlockhash,
    simulateTransaction,
  } as unknown as Connection
  return {
    conn,
    sent,
    sendRawTransaction,
    getSignatureStatuses,
    getBlockHeight,
    getLatestBlockhash,
    simulateTransaction,
  }
}

function never<T>(): Promise<T> {
  return new Promise<T>(() => {})
}

/** Signs like a wallet that appends an extra (non-signer) instruction before signing. */
function appendingSigner(kp: Keypair): SolSigner {
  return {
    address: kp.publicKey.toBase58(),
    kind: 'wallet',
    signAll: async (txs) =>
      txs.map((tx) => {
        const decompiled = TransactionMessage.decompile(tx.message)
        decompiled.instructions.push(
          new TransactionInstruction({ programId: PROGRAM, keys: [], data: Buffer.from([9, 9]) }),
        )
        const out = new VersionedTransaction(decompiled.compileToV0Message())
        out.sign([kp])
        return out
      }),
  }
}

const confirmed = (status: 'confirmed' | 'finalized' | 'processed' = 'confirmed', err: unknown = null) =>
  ({ slot: 1, confirmations: null, err, confirmationStatus: status }) as SignatureStatus

function fakeJup(execute: JupiterClient['execute']): JupiterClient & { execute: ReturnType<typeof vi.fn> } {
  return {
    getOrder: vi.fn(),
    getPrices: vi.fn(),
    getTokenMeta: vi.fn(),
    execute: vi.fn(execute),
  } as unknown as JupiterClient & { execute: ReturnType<typeof vi.fn> }
}
const noJup = () =>
  fakeJup(async () => {
    throw new Error('jupiter must not be called')
  })

function spySigner(kp: Keypair, log: string[], name: string): SolSigner & { signAll: ReturnType<typeof vi.fn> } {
  const inner = testWallet(kp)
  return {
    ...inner,
    signAll: vi.fn(async (txs: VersionedTransaction[]) => {
      log.push(`${name}:${txs.length}`)
      return inner.signAll(txs)
    }),
  }
}

function collect() {
  const updates: TxResult[] = []
  return { updates, onUpdate: (r: TxResult) => updates.push(r) }
}
const statusesOf = (updates: TxResult[], planId: string) =>
  updates.filter((u) => u.planId === planId).map((u) => u.status)

describe('executePlans — signing', () => {
  it('never signs a plan whose simulation failed and reports the humanized error', async () => {
    const owner = Keypair.generate()
    const bad = makePlan({ owner, sim: { ok: false, error: 'InsufficientFundsForRent', logs: ['raw log'] } })
    const log: string[] = []
    const signer = spySigner(owner, log, 'owner')
    const { conn, sendRawTransaction } = fakeConn({})
    const { updates, onUpdate } = collect()
    const res = await executePlans(conn, [bad], new Map([[bad.owner, signer]]), noJup(), onUpdate, fast)
    expect(res).toEqual([{ planId: bad.id, status: 'failed', error: en['tx.err.rent'] }])
    expect(updates).toEqual(res)
    expect(signer.signAll).not.toHaveBeenCalled()
    expect(sendRawTransaction).not.toHaveBeenCalled()
  })

  it('signs all of an owner’s plans in one call, owner first, then the separate fee payer', async () => {
    const owner = Keypair.generate()
    const sponsor = Keypair.generate()
    const plans = [makePlan({ owner, feePayer: sponsor }), makePlan({ owner, feePayer: sponsor })]
    const log: string[] = []
    const ownerSigner = spySigner(owner, log, 'owner')
    const sponsorSigner = spySigner(sponsor, log, 'sponsor')
    const { conn, sent } = fakeConn({ status: () => confirmed() })
    const res = await executePlans(
      conn,
      plans,
      new Map([
        [owner.publicKey.toBase58(), ownerSigner],
        [sponsor.publicKey.toBase58(), sponsorSigner],
      ]),
      noJup(),
      () => {},
      fast,
    )
    expect(log).toEqual(['owner:2', 'sponsor:2'])
    expect(res.map((r) => r.status)).toEqual(['confirmed', 'confirmed'])
    // both signatures present on what went out
    for (const tx of sent) expect(tx.signatures.every((s) => s.some((b) => b !== 0))).toBe(true)
  })

  it('fails an owner’s plans with no_signer when the signer is missing, nothing is sent', async () => {
    const owner = Keypair.generate()
    const other = Keypair.generate()
    const sponsor = Keypair.generate()
    const p1 = makePlan({ owner })
    const p2 = makePlan({ owner: other, feePayer: sponsor }) // sponsor signer missing
    const otherSigner = spySigner(other, [], 'other')
    const { conn, sendRawTransaction } = fakeConn({ status: () => confirmed() })
    const res = await executePlans(
      conn,
      [p1, p2],
      new Map([[other.publicKey.toBase58(), otherSigner]]),
      noJup(),
      () => {},
      fast,
    )
    expect(res).toEqual([
      { planId: p1.id, status: 'failed', error: 'no_signer' },
      { planId: p2.id, status: 'failed', error: 'no_signer' },
    ])
    expect(otherSigner.signAll).not.toHaveBeenCalled()
    expect(sendRawTransaction).not.toHaveBeenCalled()
  })

  it('fails with rejected when the wallet throws, nothing is sent', async () => {
    const owner = Keypair.generate()
    const plans = [makePlan({ owner }), makePlan({ owner })]
    const rejecting: SolSigner = {
      address: owner.publicKey.toBase58(),
      kind: 'wallet',
      signAll: vi.fn(async () => {
        throw new Error('User rejected the request.')
      }),
    }
    const { conn, sendRawTransaction } = fakeConn({ status: () => confirmed() })
    const { updates, onUpdate } = collect()
    const res = await executePlans(conn, plans, new Map([[owner.publicKey.toBase58(), rejecting]]), noJup(), onUpdate, fast)
    expect(res.map((r) => [r.status, r.error])).toEqual([
      ['failed', 'rejected'],
      ['failed', 'rejected'],
    ])
    expect(statusesOf(updates, plans[0].id)).toEqual(['signing', 'failed'])
    expect(rejecting.signAll).toHaveBeenCalledTimes(1)
    expect(sendRawTransaction).not.toHaveBeenCalled()
  })

  it('refuses to send a transaction that came back without the owner signature', async () => {
    const owner = Keypair.generate()
    const plan = makePlan({ owner })
    const lazyWallet: SolSigner = {
      address: owner.publicKey.toBase58(),
      kind: 'wallet',
      signAll: async (txs) => txs, // returns them untouched
    }
    const { conn, sendRawTransaction } = fakeConn({ status: () => confirmed() })
    const res = await executePlans(conn, [plan], new Map([[plan.owner, lazyWallet]]), noJup(), () => {}, fast)
    expect(res).toEqual([{ planId: plan.id, status: 'failed', error: 'no_signer' }])
    expect(sendRawTransaction).not.toHaveBeenCalled()
  })

  it('processes at most BATCH_CONCURRENCY owners at once', async () => {
    const owners = Array.from({ length: BATCH_CONCURRENCY + 3 }, () => Keypair.generate())
    const plans = owners.map((owner) => makePlan({ owner }))
    // an owner is "active" from its signAll until its (single) transaction confirms
    let active = 0
    let max = 0
    const signers = new Map<string, SolSigner>(
      owners.map((kp) => {
        const inner = testWallet(kp)
        const signer: SolSigner = {
          ...inner,
          signAll: async (txs) => {
            active++
            max = Math.max(max, active)
            await new Promise((r) => setTimeout(r, 5))
            return inner.signAll(txs)
          },
        }
        return [kp.publicKey.toBase58(), signer]
      }),
    )
    const { conn } = fakeConn({
      status: () => {
        active--
        return confirmed()
      },
    })
    const res = await executePlans(conn, plans, signers, noJup(), () => {}, {
      ...fast,
      sleep: () => new Promise((r) => setTimeout(r, 5)),
    })
    expect(res.every((r) => r.status === 'confirmed')).toBe(true)
    expect(max).toBe(BATCH_CONCURRENCY)
  })
})

describe('executePlans — rpc', () => {
  it('sends with skipPreflight, emits signing → sent → confirmed, rebroadcasts until confirmed', async () => {
    const owner = Keypair.generate()
    const plan = makePlan({ owner })
    const { conn, sendRawTransaction, getLatestBlockhash, simulateTransaction, sent } = fakeConn({
      status: (_s, n) => (n < 2 ? null : confirmed()),
    })
    const { updates, onUpdate } = collect()
    const [r] = await executePlans(conn, [plan], new Map([[plan.owner, testWallet(owner)]]), noJup(), onUpdate, fast)
    const sig = sigOf(sent[0])
    expect(r).toEqual({ planId: plan.id, status: 'confirmed', signature: sig })
    expect(updates).toEqual([
      { planId: plan.id, status: 'signing' },
      { planId: plan.id, status: 'sent', signature: sig },
      { planId: plan.id, status: 'confirmed', signature: sig },
    ])
    expect(sendRawTransaction.mock.calls[0][1]).toEqual({ skipPreflight: true, maxRetries: 0 })
    expect(sendRawTransaction).toHaveBeenCalledTimes(3) // initial + 2 rebroadcasts
    const bytes = sendRawTransaction.mock.calls.map(([raw]) => Buffer.from(raw).toString('hex'))
    expect(new Set(bytes).size).toBe(1) // the very same bytes every time
    // a fresh blockhash is fetched right before signing
    expect(getLatestBlockhash).toHaveBeenCalledWith('confirmed')
    expect(sent[0].message.recentBlockhash).toBe(FRESH_BLOCKHASH)
    expect(plan.tx.message.recentBlockhash).toBe(PLAN_BLOCKHASH) // plan itself untouched
    expect(simulateTransaction).not.toHaveBeenCalled() // unchanged by the signer: no re-simulation
  })

  it('fails with expired once the block height passes lastValidBlockHeight', async () => {
    const owner = Keypair.generate()
    const plan = makePlan({ owner })
    const { conn, getBlockHeight } = fakeConn({ status: () => null, height: (n) => (n < 3 ? 1_999 : 2_001) })
    const [r] = await executePlans(conn, [plan], new Map([[plan.owner, testWallet(owner)]]), noJup(), () => {}, fast)
    expect(r.status).toBe('failed')
    expect(r.error).toBe('expired')
    expect(r.signature).toBeDefined()
    expect(getBlockHeight).toHaveBeenCalledWith('confirmed')
  })

  it('does a last status check after expiry before giving up', async () => {
    const owner = Keypair.generate()
    const plan = makePlan({ owner })
    let expiredSeen = false
    const { conn } = fakeConn({
      status: () => (expiredSeen ? confirmed('finalized') : null),
      height: () => {
        expiredSeen = true
        return 5_000
      },
    })
    const [r] = await executePlans(conn, [plan], new Map([[plan.owner, testWallet(owner)]]), noJup(), () => {}, fast)
    expect(r.status).toBe('confirmed')
  })

  it('reports an on-chain error in human words', async () => {
    const owner = Keypair.generate()
    const plan = makePlan({ owner })
    const { conn } = fakeConn({ status: () => confirmed('confirmed', { InstructionError: [0, { Custom: 1 }] }) })
    const [r] = await executePlans(conn, [plan], new Map([[plan.owner, testWallet(owner)]]), noJup(), () => {}, fast)
    expect(r.status).toBe('failed')
    expect(r.error).toBe(en['tx.err.insufficient'])
  })

  it('keeps going through transient RPC errors', async () => {
    const owner = Keypair.generate()
    const plan = makePlan({ owner })
    const f = fakeConn({ status: (_s, n) => (n < 3 ? null : confirmed()) })
    let sends = 0
    f.sendRawTransaction.mockImplementation(async (raw: Uint8Array) => {
      sends++
      if (sends === 1) throw new Error('fetch failed')
      return sigOf(VersionedTransaction.deserialize(raw))
    })
    f.getSignatureStatuses.mockImplementationOnce(async () => {
      throw new Error('503')
    })
    f.getBlockHeight.mockImplementationOnce(async () => {
      throw new Error('503')
    })
    const { updates, onUpdate } = collect()
    const [r] = await executePlans(f.conn, [plan], new Map([[plan.owner, testWallet(owner)]]), noJup(), onUpdate, fast)
    expect(r.status).toBe('confirmed')
    expect(statusesOf(updates, plan.id)).toEqual(['signing', 'sent', 'confirmed'])
  })

  it('fails with network when a fresh blockhash cannot be fetched, before signing', async () => {
    const owner = Keypair.generate()
    const plan = makePlan({ owner })
    const signer = spySigner(owner, [], 'owner')
    const { conn, sendRawTransaction } = fakeConn({ blockhashError: true })
    const [r] = await executePlans(conn, [plan], new Map([[plan.owner, signer]]), noJup(), () => {}, fast)
    expect(r).toEqual({ planId: plan.id, status: 'failed', error: 'network' })
    expect(signer.signAll).not.toHaveBeenCalled()
    expect(sendRawTransaction).not.toHaveBeenCalled()
  })
})

describe('executePlans — jupiter', () => {
  it('executes through Jupiter, never through RPC send, ignoring lastValidBlockHeight', async () => {
    const owner = Keypair.generate()
    const plan = makePlan({ owner, via: 'jupiter', lastValidBlockHeight: 0, jupiterRequestId: 'req-42' })
    const jup = fakeJup(async () => ({ status: 'Success', signature: 'jupSig' }))
    const { conn, sendRawTransaction, getBlockHeight, getLatestBlockhash } = fakeConn({})
    const { updates, onUpdate } = collect()
    const [r] = await executePlans(conn, [plan], new Map([[plan.owner, testWallet(owner)]]), jup, onUpdate, fast)
    expect(r).toEqual({ planId: plan.id, status: 'confirmed', signature: 'jupSig' })
    expect(statusesOf(updates, plan.id)).toEqual(['signing', 'sent', 'confirmed'])
    const [b64, requestId] = jup.execute.mock.calls[0]
    expect(requestId).toBe('req-42')
    const signed = VersionedTransaction.deserialize(Buffer.from(b64, 'base64'))
    expect(signed.message.recentBlockhash).toBe(PLAN_BLOCKHASH) // Jupiter's tx is never re-blockhashed
    expect(signed.signatures[0].some((b) => b !== 0)).toBe(true)
    expect(sendRawTransaction).not.toHaveBeenCalled()
    expect(getBlockHeight).not.toHaveBeenCalled()
    expect(getLatestBlockhash).not.toHaveBeenCalled()
  })

  it('keeps signatures already present on a Jupiter transaction and leaves the plan untouched', async () => {
    const owner = Keypair.generate()
    const plan = makePlan({ owner, via: 'jupiter', foreignPayer: Keypair.generate().publicKey })
    const preSigned = Uint8Array.from({ length: 64 }, (_, k) => k + 1)
    plan.tx.signatures[0] = preSigned
    const jup = fakeJup(async () => ({ status: 'Success', signature: 'jupSig' }))
    const { conn } = fakeConn({})
    const [r] = await executePlans(conn, [plan], new Map([[plan.owner, testWallet(owner)]]), jup, () => {}, fast)
    expect(r.status).toBe('confirmed')
    const signed = VersionedTransaction.deserialize(Buffer.from(jup.execute.mock.calls[0][0], 'base64'))
    expect(Uint8Array.from(signed.signatures[0])).toEqual(preSigned)
    expect(signed.signatures[1].some((b) => b !== 0)).toBe(true)
    expect(plan.tx.signatures[1].every((b) => b === 0)).toBe(true) // the plan's tx was not signed in place
  })

  it('passes Jupiter’s failure through', async () => {
    const owner = Keypair.generate()
    const plan = makePlan({ owner, via: 'jupiter' })
    const jup = fakeJup(async () => ({ status: 'Failed', error: 'Slippage tolerance exceeded' }))
    const { conn } = fakeConn({})
    const [r] = await executePlans(conn, [plan], new Map([[plan.owner, testWallet(owner)]]), jup, () => {}, fast)
    expect(r.status).toBe('failed')
    expect(r.error).toBe('Slippage tolerance exceeded')
    expect(jup.execute).toHaveBeenCalledTimes(1)
  })

  it('on an ambiguous execute error, polls the signature and confirms if it landed', async () => {
    const owner = Keypair.generate()
    const plan = makePlan({ owner, via: 'jupiter' })
    const jup = fakeJup(async () => {
      throw new Error('Jupiter HTTP 502')
    })
    const { conn, sendRawTransaction } = fakeConn({ status: (_s, n) => (n < 2 ? null : confirmed()) })
    const [r] = await executePlans(conn, [plan], new Map([[plan.owner, testWallet(owner)]]), jup, () => {}, {
      pollMs: 2_000,
      sleep: async () => {},
      jupiterUnknownWindowMs: 30_000,
    })
    const signed = VersionedTransaction.deserialize(Buffer.from(jup.execute.mock.calls[0][0], 'base64'))
    expect(r).toEqual({ planId: plan.id, status: 'confirmed', signature: sigOf(signed) })
    expect(jup.execute).toHaveBeenCalledTimes(1)
    expect(sendRawTransaction).not.toHaveBeenCalled()
  })

  it('on an ambiguous execute error never seen on chain, fails with outcome_unknown after the window', async () => {
    const owner = Keypair.generate()
    const plan = makePlan({ owner, via: 'jupiter' })
    const jup = fakeJup(async () => {
      throw new Error('fetch failed')
    })
    const { conn, getSignatureStatuses, sendRawTransaction } = fakeConn({ status: () => null })
    const sleeps: number[] = []
    const [r] = await executePlans(conn, [plan], new Map([[plan.owner, testWallet(owner)]]), jup, () => {}, {
      pollMs: 2_000,
      sleep: async (ms) => {
        sleeps.push(ms)
      },
      jupiterUnknownWindowMs: 30_000,
    })
    expect(r.status).toBe('failed')
    expect(r.error).toBe('outcome_unknown')
    expect(sleeps.reduce((a, b) => a + b, 0)).toBe(30_000)
    expect(getSignatureStatuses).toHaveBeenCalledTimes(15)
    expect(jup.execute).toHaveBeenCalledTimes(1)
    expect(sendRawTransaction).not.toHaveBeenCalled()
  })

  it('cannot poll a gasless order whose first signature belongs to Jupiter: outcome_unknown at once', async () => {
    const owner = Keypair.generate()
    const plan = makePlan({ owner, via: 'jupiter', foreignPayer: Keypair.generate().publicKey })
    const jup = fakeJup(async () => {
      throw new Error('fetch failed')
    })
    const { conn, getSignatureStatuses } = fakeConn({ status: () => confirmed() })
    const [r] = await executePlans(conn, [plan], new Map([[plan.owner, testWallet(owner)]]), jup, () => {}, fast)
    expect(r).toEqual({ planId: plan.id, status: 'failed', error: 'outcome_unknown' })
    expect(getSignatureStatuses).not.toHaveBeenCalled()
  })
})

describe('executePlans — verifying what was signed', () => {
  it('re-simulates a transaction the wallet changed and sends it when the simulation passes', async () => {
    const owner = Keypair.generate()
    const plan = makePlan({ owner })
    const { conn, simulateTransaction, sent } = fakeConn({ status: () => confirmed() })
    const [r] = await executePlans(conn, [plan], new Map([[plan.owner, appendingSigner(owner)]]), noJup(), () => {}, fast)
    expect(r.status).toBe('confirmed')
    expect(simulateTransaction).toHaveBeenCalledTimes(1)
    const [simTx, cfg] = simulateTransaction.mock.calls[0]
    expect(cfg).toEqual({ sigVerify: true, replaceRecentBlockhash: false, commitment: 'confirmed' })
    expect(TransactionMessage.decompile(simTx.message).instructions).toHaveLength(2)
    expect(TransactionMessage.decompile(sent[0].message).instructions).toHaveLength(2) // the wallet's version went out
  })

  it('fails with modified_by_wallet and sends nothing when the changed transaction fails simulation', async () => {
    const owner = Keypair.generate()
    const plan = makePlan({ owner })
    const { conn, sendRawTransaction } = fakeConn({ simErr: { InstructionError: [1, 'InvalidAccountData'] } })
    const [r] = await executePlans(conn, [plan], new Map([[plan.owner, appendingSigner(owner)]]), noJup(), () => {}, fast)
    expect(r).toEqual({ planId: plan.id, status: 'failed', error: 'modified_by_wallet' })
    expect(sendRawTransaction).not.toHaveBeenCalled()
  })

  it('fails with bad_signature when the fee payer’s signer changes the message after the owner signed', async () => {
    const owner = Keypair.generate()
    const sponsor = Keypair.generate()
    const plan = makePlan({ owner, feePayer: sponsor })
    const mutatingSponsor: SolSigner = {
      address: sponsor.publicKey.toBase58(),
      kind: 'wallet',
      signAll: async (txs) =>
        txs.map((tx) => {
          const decompiled = TransactionMessage.decompile(tx.message)
          decompiled.instructions.push(
            new TransactionInstruction({ programId: PROGRAM, keys: [], data: Buffer.from([7]) }),
          )
          const out = new VersionedTransaction(decompiled.compileToV0Message(), tx.signatures) // keeps owner's sig
          out.sign([sponsor])
          return out
        }),
    }
    const { conn, sendRawTransaction, simulateTransaction } = fakeConn({ status: () => confirmed() })
    const [r] = await executePlans(
      conn,
      [plan],
      new Map([
        [plan.owner, testWallet(owner)],
        [plan.feePayer, mutatingSponsor],
      ]),
      noJup(),
      () => {},
      fast,
    )
    expect(r).toEqual({ planId: plan.id, status: 'failed', error: 'bad_signature' })
    expect(sendRawTransaction).not.toHaveBeenCalled()
    expect(simulateTransaction).not.toHaveBeenCalled()
  })

  it('fails with bad_signature when a signer returns a garbage signature', async () => {
    const owner = Keypair.generate()
    const plan = makePlan({ owner })
    const garbage: SolSigner = {
      address: owner.publicKey.toBase58(),
      kind: 'wallet',
      signAll: async (txs) =>
        txs.map((tx) => {
          tx.signatures[0] = Uint8Array.from({ length: 64 }, (_, k) => (k * 7 + 3) % 256)
          return tx
        }),
    }
    const { conn, sendRawTransaction } = fakeConn({ status: () => confirmed() })
    const [r] = await executePlans(conn, [plan], new Map([[plan.owner, garbage]]), noJup(), () => {}, fast)
    expect(r).toEqual({ planId: plan.id, status: 'failed', error: 'bad_signature' })
    expect(sendRawTransaction).not.toHaveBeenCalled()
  })

  it('fails with no_signer when an rpc transaction is paid by someone other than plan.feePayer', async () => {
    const owner = Keypair.generate()
    const sponsor = Keypair.generate()
    // Fully signable by both, but slot 0 (the payer) is the owner, not plan.feePayer.
    const tx = new VersionedTransaction(
      new TransactionMessage({
        payerKey: owner.publicKey,
        recentBlockhash: PLAN_BLOCKHASH,
        instructions: [
          new TransactionInstruction({
            programId: PROGRAM,
            keys: [{ pubkey: sponsor.publicKey, isSigner: true, isWritable: false }],
            data: Buffer.from([1]),
          }),
        ],
      }).compileToV0Message(),
    )
    const plan = { ...makePlan({ owner, feePayer: sponsor }), tx }
    const { conn, sendRawTransaction } = fakeConn({ status: () => confirmed() })
    const [r] = await executePlans(
      conn,
      [plan],
      new Map([
        [plan.owner, testWallet(owner)],
        [plan.feePayer, testWallet(sponsor)],
      ]),
      noJup(),
      () => {},
      fast,
    )
    expect(r).toEqual({ planId: plan.id, status: 'failed', error: 'no_signer' })
    expect(sendRawTransaction).not.toHaveBeenCalled()
  })
})

describe('executePlans — one prompt at a time per signer', () => {
  it('never overlaps signAll calls on a shared sponsor (also an owner itself)', async () => {
    const sponsor = Keypair.generate()
    const owners = Array.from({ length: 4 }, () => Keypair.generate())
    const plans = [
      ...owners.map((owner) => makePlan({ owner, feePayer: sponsor })),
      makePlan({ owner: sponsor }),
    ]
    const inner = testWallet(sponsor)
    let inFlight = false
    let calls = 0
    const strictSponsor: SolSigner = {
      ...inner,
      kind: 'wallet',
      signAll: async (txs) => {
        if (inFlight) throw new Error('overlapping request')
        inFlight = true
        calls++
        await new Promise((r) => setTimeout(r, 5))
        inFlight = false
        return inner.signAll(txs)
      },
    }
    const signers = new Map<string, SolSigner>([
      ...owners.map((kp) => [kp.publicKey.toBase58(), testWallet(kp)] as [string, SolSigner]),
      [sponsor.publicKey.toBase58(), strictSponsor],
    ])
    const { conn } = fakeConn({ status: () => confirmed() })
    const res = await executePlans(conn, plans, signers, noJup(), () => {}, fast)
    expect(res.map((r) => r.status)).toEqual(plans.map(() => 'confirmed'))
    expect(calls).toBe(5)
  })
})

describe('executePlans — time bounds', () => {
  it('fails with rejected when a signer never answers, and still resolves', async () => {
    const owner = Keypair.generate()
    const plans = [makePlan({ owner }), makePlan({ owner })]
    const hung: SolSigner = { address: owner.publicKey.toBase58(), kind: 'wallet', signAll: () => never() }
    const { conn, sendRawTransaction } = fakeConn({ status: () => confirmed() })
    const res = await executePlans(conn, plans, new Map([[plans[0].owner, hung]]), noJup(), () => {}, {
      ...fast,
      signTimeoutMs: 20,
    })
    expect(res.map((r) => [r.status, r.error])).toEqual([
      ['failed', 'rejected'],
      ['failed', 'rejected'],
    ])
    expect(sendRawTransaction).not.toHaveBeenCalled()
  })

  it('discards a signature that arrives after the timeout', async () => {
    const owner = Keypair.generate()
    const plan = makePlan({ owner })
    const inner = testWallet(owner)
    const late: SolSigner = {
      ...inner,
      signAll: async (txs) => {
        await new Promise((r) => setTimeout(r, 60))
        return inner.signAll(txs)
      },
    }
    const { conn, sendRawTransaction } = fakeConn({ status: () => confirmed() })
    const [r] = await executePlans(conn, [plan], new Map([[plan.owner, late]]), noJup(), () => {}, {
      ...fast,
      signTimeoutMs: 20,
    })
    expect(r.error).toBe('rejected')
    await new Promise((res) => setTimeout(res, 80))
    expect(sendRawTransaction).not.toHaveBeenCalled()
    expect(plan.tx.signatures[0].every((b) => b === 0)).toBe(true)
  })

  it('does not prompt a sponsor again after it timed out', async () => {
    const sponsor = Keypair.generate()
    const owners = [Keypair.generate(), Keypair.generate()]
    const plans = owners.map((owner) => makePlan({ owner, feePayer: sponsor }))
    const hungSponsor = { address: sponsor.publicKey.toBase58(), kind: 'wallet' as const, signAll: vi.fn(() => never<VersionedTransaction[]>()) }
    const signers = new Map<string, SolSigner>([
      ...owners.map((kp) => [kp.publicKey.toBase58(), testWallet(kp)] as [string, SolSigner]),
      [sponsor.publicKey.toBase58(), hungSponsor],
    ])
    const { conn } = fakeConn({ status: () => confirmed() })
    const res = await executePlans(conn, plans, signers, noJup(), () => {}, { ...fast, signTimeoutMs: 20 })
    expect(res.map((r) => r.error)).toEqual(['rejected', 'rejected'])
    expect(hungSponsor.signAll).toHaveBeenCalledTimes(1)
  })

  it('treats a jup.execute that never answers as ambiguous: confirmed if seen on chain', async () => {
    const owner = Keypair.generate()
    const plan = makePlan({ owner, via: 'jupiter' })
    const jup = fakeJup(() => never())
    const { conn } = fakeConn({ status: (_s, n) => (n < 1 ? null : confirmed()) })
    const [r] = await executePlans(conn, [plan], new Map([[plan.owner, testWallet(owner)]]), jup, () => {}, {
      ...fast,
      executeTimeoutMs: 20,
    })
    expect(r.status).toBe('confirmed')
    expect(jup.execute).toHaveBeenCalledTimes(1)
  })

  it('treats a jup.execute that never answers as ambiguous: outcome_unknown if never seen', async () => {
    const owner = Keypair.generate()
    const plan = makePlan({ owner, via: 'jupiter' })
    const jup = fakeJup(() => never())
    const { conn, sendRawTransaction } = fakeConn({ status: () => null })
    const [r] = await executePlans(conn, [plan], new Map([[plan.owner, testWallet(owner)]]), jup, () => {}, {
      ...fast,
      executeTimeoutMs: 20,
    })
    expect(r.error).toBe('outcome_unknown')
    expect(sendRawTransaction).not.toHaveBeenCalled()
  })

  it('treats a hung RPC call while landing as transient', async () => {
    const owner = Keypair.generate()
    const plan = makePlan({ owner })
    const f = fakeConn({ status: (_s, n) => (n < 1 ? null : confirmed()) })
    f.sendRawTransaction.mockImplementationOnce(() => never())
    f.getSignatureStatuses.mockImplementationOnce(() => never())
    f.getBlockHeight.mockImplementationOnce(() => never())
    const [r] = await executePlans(f.conn, [plan], new Map([[plan.owner, testWallet(owner)]]), noJup(), () => {}, {
      ...fast,
      rpcTimeoutMs: 20,
    })
    expect(r.status).toBe('confirmed')
  })

  it('fails with network when the fresh blockhash request hangs', async () => {
    const owner = Keypair.generate()
    const plan = makePlan({ owner })
    const f = fakeConn({})
    f.getLatestBlockhash.mockImplementationOnce(() => never())
    const [r] = await executePlans(f.conn, [plan], new Map([[plan.owner, testWallet(owner)]]), noJup(), () => {}, {
      ...fast,
      rpcTimeoutMs: 20,
    })
    expect(r).toEqual({ planId: plan.id, status: 'failed', error: 'network' })
  })
})

describe('executePlans — shared status polling', () => {
  /**
   * A tick fires once `ready()` holds (every plan has been sent or handed to Jupiter: signing is
   * CPU-bound, so under load a fixed timer can fire before the last plan joins), then after one
   * more real timer, by which time every waiter has registered (microtasks only).
   */
  const gatedTicks = (ready: () => boolean = () => true) => {
    const counter = { ticks: 0 }
    const sleep = async () => {
      counter.ticks++
      while (!ready()) await new Promise((r) => setTimeout(r, 2))
      await new Promise((r) => setTimeout(r, 20))
    }
    return { counter, sleep }
  }
  const signersOf = (kps: Keypair[]) => new Map<string, SolSigner>(kps.map((kp) => [kp.publicKey.toBase58(), testWallet(kp)]))

  it('asks for every in-flight signature in one getSignatureStatuses call per tick, not one per plan', async () => {
    const owners = Array.from({ length: BATCH_CONCURRENCY }, () => Keypair.generate())
    const plans = owners.flatMap((owner) => [makePlan({ owner }), makePlan({ owner })])
    const { conn, getSignatureStatuses, getBlockHeight, sendRawTransaction } = fakeConn({ status: (_s, n) => (n < 2 ? null : confirmed()) })
    const { counter, sleep } = gatedTicks(() => sendRawTransaction.mock.calls.length >= plans.length)
    const res = await executePlans(conn, plans, signersOf(owners), noJup(), () => {}, { pollMs: 2_000, sleep })
    expect(res.map((r) => r.status)).toEqual(plans.map(() => 'confirmed'))
    // 3 ticks (unknown, unknown, confirmed) for 8 plans: 3 calls of 8 signatures, not 24 calls.
    expect(counter.ticks).toBe(3)
    expect(getSignatureStatuses).toHaveBeenCalledTimes(3)
    for (const [sigs] of getSignatureStatuses.mock.calls) expect(new Set(sigs).size).toBe(plans.length)
    // The block height is read once per tick while something is still unsettled: 2, not 16.
    expect(getBlockHeight).toHaveBeenCalledTimes(2)
  })

  it('polls Jupiter transactions of uncertain outcome in the same tick as rpc ones', async () => {
    const a = Keypair.generate()
    const b = Keypair.generate()
    const rpcPlan = makePlan({ owner: a })
    const jupPlan = makePlan({ owner: b, via: 'jupiter' })
    const jup = fakeJup(async () => {
      throw new Error('fetch failed')
    })
    const { conn, getSignatureStatuses, sendRawTransaction } = fakeConn({ status: (_s, n) => (n < 1 ? null : confirmed()) })
    const { sleep } = gatedTicks(() => sendRawTransaction.mock.calls.length >= 1 && jup.execute.mock.calls.length >= 1)
    const res = await executePlans(conn, [rpcPlan, jupPlan], signersOf([a, b]), jup, () => {}, {
      pollMs: 2_000,
      sleep,
      jupiterUnknownWindowMs: 30_000,
    })
    expect(res.map((r) => r.status)).toEqual(['confirmed', 'confirmed'])
    expect(getSignatureStatuses).toHaveBeenCalledTimes(2)
    for (const [sigs] of getSignatureStatuses.mock.calls) expect(sigs).toHaveLength(2)
  })

  it('splits more than 256 waiting signatures into calls of at most 256 within one tick', async () => {
    const { conn, getSignatureStatuses, getBlockHeight } = fakeConn({ status: () => confirmed() })
    const { counter, sleep } = gatedTicks()
    const poller = createStatusPoller(conn, { pollMs: 2_000, sleep, rpcTimeoutMs: 1_000 })
    const sigs = Array.from({ length: 300 }, (_, k) => `sig-${k}`)
    const out = await Promise.all(sigs.map((sig) => poller.next(sig, true)))
    expect(out.every((t) => t.status?.confirmationStatus === 'confirmed')).toBe(true)
    expect(counter.ticks).toBe(1)
    expect(getSignatureStatuses.mock.calls.map(([batch]) => batch.length)).toEqual([256, 44])
    // Everything settled, so no block height was needed.
    expect(getBlockHeight).not.toHaveBeenCalled()
  })

  it('reads a failed or hung status call as unknown for that tick only', async () => {
    const { conn, getSignatureStatuses } = fakeConn({ status: () => confirmed() })
    getSignatureStatuses.mockImplementationOnce(() => never())
    const poller = createStatusPoller(conn, { pollMs: 0, sleep: async () => {}, rpcTimeoutMs: 20 })
    expect((await poller.next('s', false)).status).toBeNull()
    expect((await poller.next('s', false)).status?.confirmationStatus).toBe('confirmed')
  })
})

describe('selectRetryActions', () => {
  it('returns actions of failed plans only, never of outcome_unknown ones', () => {
    const kp = Keypair.generate()
    const [ok, bad, unknown, sent] = Array.from({ length: 4 }, () => makePlan({ owner: kp }))
    const results: TxResult[] = [
      { planId: ok.id, status: 'confirmed', signature: 's' },
      { planId: bad.id, status: 'failed', error: 'expired' },
      { planId: unknown.id, status: 'failed', error: 'outcome_unknown' },
      { planId: sent.id, status: 'sent', signature: 's2' },
    ]
    expect(selectRetryActions([ok, bad, unknown, sent], results)).toEqual(bad.actions)
  })
})

describe('signers', () => {
  const twoSignerTx = (a: Keypair, b: Keypair) =>
    new VersionedTransaction(
      new TransactionMessage({
        payerKey: b.publicKey,
        recentBlockhash: PLAN_BLOCKHASH,
        instructions: [
          new TransactionInstruction({
            programId: PROGRAM,
            keys: [{ pubkey: a.publicKey, isSigner: true, isWritable: true }],
            data: Buffer.from([1]),
          }),
        ],
      }).compileToV0Message(),
    )

  it('walletSigner prefers signAllTransactions', async () => {
    const kp = Keypair.generate()
    const txs = [twoSignerTx(kp, kp), twoSignerTx(kp, kp)]
    const signAllTransactions = vi.fn(async (t: VersionedTransaction[]) => t)
    const signTransaction = vi.fn(async (t: VersionedTransaction) => t)
    const s = walletSigner({ publicKey: kp.publicKey, signAllTransactions, signTransaction })
    expect(s).toMatchObject({ address: kp.publicKey.toBase58(), kind: 'wallet' })
    expect(await s.signAll(txs)).toEqual(txs)
    expect(signAllTransactions).toHaveBeenCalledTimes(1)
    expect(signTransaction).not.toHaveBeenCalled()
  })

  it('walletSigner falls back to one-by-one signing in input order', async () => {
    const kp = Keypair.generate()
    const txs = [twoSignerTx(kp, kp), twoSignerTx(kp, kp), twoSignerTx(kp, kp)]
    const order: VersionedTransaction[] = []
    const signTransaction = vi.fn(async (t: VersionedTransaction) => {
      order.push(t)
      await new Promise((r) => setTimeout(r, order.length === 1 ? 10 : 0))
      return t
    })
    const s = walletSigner({ publicKey: kp.publicKey, signTransaction })
    const out = await s.signAll(txs)
    expect(out).toEqual(txs)
    expect(out[0]).toBe(txs[0])
    expect(out[2]).toBe(txs[2])
    expect(order).toEqual(txs)
  })

  it('walletSigner rejects a wallet that returns the wrong number of transactions', async () => {
    const kp = Keypair.generate()
    const s = walletSigner({ publicKey: kp.publicKey, signAllTransactions: async () => [] })
    await expect(s.signAll([twoSignerTx(kp, kp)])).rejects.toThrow()
  })

  it('walletSigner throws without prompting once the wallet holds another key, or none', async () => {
    const kp = Keypair.generate()
    let current: PublicKey | null = new PublicKey(kp.publicKey.toBytes())
    const signAllTransactions = vi.fn(async (t: VersionedTransaction[]) => t)
    const signTransaction = vi.fn(async (t: VersionedTransaction) => t)
    const s = walletSigner({
      publicKey: kp.publicKey,
      signAllTransactions,
      signTransaction,
      currentPublicKey: () => current,
    })
    const txs = [twoSignerTx(kp, kp)]
    expect(await s.signAll(txs)).toEqual(txs)

    current = Keypair.generate().publicKey
    await expect(s.signAll(txs)).rejects.toThrow()
    current = null
    await expect(s.signAll(txs)).rejects.toThrow()
    expect(signAllTransactions).toHaveBeenCalledTimes(1)
    expect(signTransaction).not.toHaveBeenCalled()
  })

  it('a plan whose wallet switched account fails rejected, with no prompt and nothing sent', async () => {
    const owner = Keypair.generate()
    const plan = makePlan({ owner })
    const signAllTransactions = vi.fn(async (t: VersionedTransaction[]) => t)
    const switched = walletSigner({
      publicKey: owner.publicKey,
      signAllTransactions,
      currentPublicKey: () => Keypair.generate().publicKey,
    })
    const { conn, sendRawTransaction } = fakeConn({ status: () => confirmed() })
    const [r] = await executePlans(conn, [plan], new Map([[plan.owner, switched]]), noJup(), () => {}, fast)
    expect(r).toEqual({ planId: plan.id, status: 'failed', error: 'rejected' })
    expect(signAllTransactions).not.toHaveBeenCalled()
    expect(sendRawTransaction).not.toHaveBeenCalled()
  })
})
