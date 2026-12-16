import { createCloseAccountInstruction } from '@solana/spl-token'
import {
  ComputeBudgetInstruction,
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  type Connection,
  type SimulatedTransactionResponse,
} from '@solana/web3.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type Settings } from '@/lib/settings'
import { buildPlans, checkFeeFunding } from '@/solana/tx/build'
import { getPriorityMicroLamports } from '@/solana/tx/priority'
import type { Action, PlannedTx } from '@/solana/types'

const owner = Keypair.generate().publicKey
const BLOCKHASH = Keypair.generate().publicKey.toBase58()
const settings: Settings = { ...DEFAULT_SETTINGS, priorityLevel: 'High', maxPriorityMicroLamports: 1_000_000 }

function closeAction(o: PublicKey = owner): Action {
  const account = Keypair.generate().publicKey
  return {
    id: `close-empty:${o.toBase58()}:${account.toBase58()}`,
    kind: 'close-empty',
    owner: o.toBase58(),
    target: account.toBase58(),
    label: 'Close empty account',
    instructions: [createCloseAccountInstruction(account, o, o)],
    reclaimLamports: 2_039_280n,
    reclaimIsEstimate: false,
  }
}

type SimStep = Partial<SimulatedTransactionResponse> | Error

function fakeConn(steps: SimStep[]) {
  type SimResponse = { context: { slot: number }; value: SimulatedTransactionResponse }
  const simulateTransaction = vi.fn<(tx: VersionedTransaction, cfg: unknown) => Promise<SimResponse>>(async () => {
    const next = steps.shift() ?? { err: null, logs: [], unitsConsumed: 10_000 }
    if (next instanceof Error) throw next
    return { context: { slot: 1 }, value: { err: null, logs: [], ...next } }
  })
  const getLatestBlockhash = vi.fn<(c?: unknown) => Promise<{ blockhash: string; lastValidBlockHeight: number }>>(
    async () => ({ blockhash: BLOCKHASH, lastValidBlockHeight: 777 }),
  )
  const conn = { rpcEndpoint: 'https://rpc.test', simulateTransaction, getLatestBlockhash } as unknown as Connection
  return { conn, simulateTransaction, getLatestBlockhash }
}

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

function stubPriority(result: unknown) {
  const fetchMock = vi.fn<(url: unknown, init?: RequestInit) => Promise<Response>>(async () =>
    json({ jsonrpc: '2.0', id: 1, result }),
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function budget(tx: VersionedTransaction) {
  const ixs = TransactionMessage.decompile(tx.message).instructions.filter((ix) =>
    ix.programId.equals(ComputeBudgetProgram.programId),
  )
  let limit: number | undefined
  let price: bigint | undefined
  for (const ix of ixs) {
    const type = ComputeBudgetInstruction.decodeInstructionType(ix)
    if (type === 'SetComputeUnitLimit') limit = ComputeBudgetInstruction.decodeSetComputeUnitLimit(ix).units
    if (type === 'SetComputeUnitPrice')
      price = BigInt(ComputeBudgetInstruction.decodeSetComputeUnitPrice(ix).microLamports)
  }
  return { count: ixs.length, limit, price }
}

beforeEach(() => {
  stubPriority({ priorityFeeEstimate: 5000.4 })
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('buildPlans', () => {
  it('re-sizes the CU limit from simulation and sets the CU price', async () => {
    const { conn, simulateTransaction, getLatestBlockhash } = fakeConn([
      { unitsConsumed: 10_000 },
      { unitsConsumed: 9_800 },
    ])
    const actions = [closeAction(), closeAction()]
    const plans = await buildPlans(conn, {
      owner: owner.toBase58(),
      feePayer: owner.toBase58(),
      actions,
      settings,
    })
    expect(plans).toHaveLength(1)
    const [p] = plans
    expect(budget(p.tx)).toEqual({ count: 2, limit: 12_500, price: 5001n })
    expect(p.simulation).toEqual({ ok: true, unitsConsumed: 9_800 })
    expect(p.estFeeLamports).toBe(5000n + 63n) // ceil(5001 * 12_500 / 1e6) = ceil(62.5125)
    expect(p).toMatchObject({
      owner: owner.toBase58(),
      feePayer: owner.toBase58(),
      via: 'rpc',
      lastValidBlockHeight: 777,
      actions,
    })
    expect(p.tx.message.recentBlockhash).toBe(BLOCKHASH)
    expect(p.id).toMatch(/^[0-9a-f-]{36}$/)

    expect(getLatestBlockhash).toHaveBeenCalledTimes(1)
    expect(getLatestBlockhash).toHaveBeenCalledWith('confirmed')
    expect(simulateTransaction).toHaveBeenCalledTimes(2)
    for (const [, cfg] of simulateTransaction.mock.calls) {
      expect(cfg).toEqual({ sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' })
    }
    // first pass: placeholder 1.4M CU limit
    expect(budget(simulateTransaction.mock.calls[0][0]).limit).toBe(1_400_000)
    expect(simulateTransaction.mock.calls[1][0]).toBe(p.tx)
  })

  it('keeps a failed simulation with its logs and skips the second pass', async () => {
    const fetchMock = stubPriority({ priorityFeeEstimate: 1 })
    const { conn, simulateTransaction } = fakeConn([
      { err: { InstructionError: [0, { Custom: 1 }] }, logs: ['Program log: Error: insufficient funds'] },
    ])
    const [p] = await buildPlans(conn, {
      owner: owner.toBase58(),
      feePayer: owner.toBase58(),
      actions: [closeAction()],
      settings,
    })
    expect(p.simulation).toEqual({
      ok: false,
      error: '{"InstructionError":[0,{"Custom":1}]}',
      logs: ['Program log: Error: insufficient funds'],
    })
    expect(simulateTransaction).toHaveBeenCalledTimes(1)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('keeps a string error as is and reports a failing second simulation', async () => {
    const { conn } = fakeConn([{ err: 'AccountNotFound', logs: null }])
    const [p1] = await buildPlans(conn, {
      owner: owner.toBase58(),
      feePayer: owner.toBase58(),
      actions: [closeAction()],
      settings,
    })
    expect(p1.simulation).toEqual({ ok: false, error: 'AccountNotFound', logs: [] })

    const second = fakeConn([{ unitsConsumed: 5_000 }, { err: 'InsufficientFundsForFee', logs: ['l'] }])
    const [p2] = await buildPlans(second.conn, {
      owner: owner.toBase58(),
      feePayer: owner.toBase58(),
      actions: [closeAction()],
      settings,
    })
    expect(p2.simulation).toEqual({ ok: false, error: 'InsufficientFundsForFee', logs: ['l'] })
    expect(second.simulateTransaction).toHaveBeenCalledTimes(2)
  })

  it('reports (not throws) a simulation RPC failure', async () => {
    const { conn } = fakeConn([new Error('failed to simulate transaction: boom')])
    const [p] = await buildPlans(conn, {
      owner: owner.toBase58(),
      feePayer: owner.toBase58(),
      actions: [closeAction()],
      settings,
    })
    expect(p.simulation).toEqual({ ok: false, error: 'failed to simulate transaction: boom', logs: [] })
  })

  it('reports an oversized action without simulating it', async () => {
    const target = Keypair.generate().publicKey
    const huge: Action = {
      id: `burn-nft:${owner.toBase58()}:${target.toBase58()}`,
      kind: 'burn-nft',
      owner: owner.toBase58(),
      target: target.toBase58(),
      label: 'Huge',
      instructions: [
        new TransactionInstruction({
          programId: Keypair.generate().publicKey,
          keys: [{ pubkey: owner, isSigner: true, isWritable: true }],
          data: Buffer.alloc(3000),
        }),
      ],
      reclaimLamports: 0n,
      reclaimIsEstimate: true,
    }
    const ok = closeAction()
    const { conn, simulateTransaction } = fakeConn([{ unitsConsumed: 10_000 }, { unitsConsumed: 10_000 }])
    const plans = await buildPlans(conn, {
      owner: owner.toBase58(),
      feePayer: owner.toBase58(),
      actions: [huge, ok],
      settings,
    })
    expect(plans).toHaveLength(2)
    expect(plans[0].actions).toEqual([huge])
    expect(plans[0].simulation).toEqual({ ok: false, error: 'tx_too_large', logs: [] })
    expect(plans[1].actions).toEqual([ok])
    expect(plans[1].simulation.ok).toBe(true)
    expect(simulateTransaction).toHaveBeenCalledTimes(2)
  })

  it('makes one blockhash call for several groups and counts the sponsor signature in the fee', async () => {
    const sponsor = Keypair.generate().publicKey
    const { conn, getLatestBlockhash } = fakeConn([])
    const actions = Array.from({ length: 40 }, () => closeAction())
    const plans = await buildPlans(conn, {
      owner: owner.toBase58(),
      feePayer: sponsor.toBase58(),
      actions,
      settings,
    })
    expect(plans.length).toBeGreaterThan(1)
    expect(getLatestBlockhash).toHaveBeenCalledTimes(1)
    expect(plans.flatMap((p) => p.actions)).toEqual(actions)
    for (const p of plans) {
      expect(p.tx.message.header.numRequiredSignatures).toBe(2)
      expect(p.tx.message.staticAccountKeys[0].equals(sponsor)).toBe(true)
      expect(p.estFeeLamports).toBe(10_000n + 63n)
      expect(p.tx.serialize().length).toBeLessThanOrEqual(1232)
    }
    expect(new Set(plans.map((p) => p.id)).size).toBe(plans.length)
  })

  it('caps the CU limit at 1.4M', async () => {
    const { conn } = fakeConn([{ unitsConsumed: 1_300_000 }, { unitsConsumed: 1_300_000 }])
    const [p] = await buildPlans(conn, {
      owner: owner.toBase58(),
      feePayer: owner.toBase58(),
      actions: [closeAction()],
      settings,
    })
    expect(budget(p.tx).limit).toBe(1_400_000)
  })

  it('returns nothing for no actions', async () => {
    const { conn, getLatestBlockhash } = fakeConn([])
    expect(
      await buildPlans(conn, { owner: owner.toBase58(), feePayer: owner.toBase58(), actions: [], settings }),
    ).toEqual([])
    expect(getLatestBlockhash).not.toHaveBeenCalled()
  })
})

describe('getPriorityMicroLamports', () => {
  const tx = () =>
    new VersionedTransaction(
      new TransactionMessage({
        payerKey: owner,
        recentBlockhash: BLOCKHASH,
        instructions: closeAction().instructions,
      }).compileToV0Message(),
    )
  const conn = { rpcEndpoint: 'https://rpc.test' } as unknown as Connection

  it('asks Helius with the serialized tx and the configured level, rounding up', async () => {
    const fetchMock = stubPriority({ priorityFeeEstimate: 1234.2 })
    const t = tx()
    expect(await getPriorityMicroLamports(conn, t, settings)).toBe(1235)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://rpc.test')
    const body = JSON.parse(String(init?.body))
    expect(body.method).toBe('getPriorityFeeEstimate')
    expect(body.params).toEqual([
      {
        transaction: Buffer.from(t.serialize()).toString('base64'),
        options: { priorityLevel: 'High', transactionEncoding: 'base64' },
      },
    ])
  })

  it('caps at maxPriorityMicroLamports', async () => {
    stubPriority({ priorityFeeEstimate: 5_000_000 })
    expect(await getPriorityMicroLamports(conn, tx(), { ...settings, maxPriorityMicroLamports: 200_000 })).toBe(
      200_000,
    )
  })

  it('falls back to 10 000 on any error or a malformed answer, still capped', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network down')
      }),
    )
    expect(await getPriorityMicroLamports(conn, tx(), settings)).toBe(10_000)
    stubPriority({})
    expect(await getPriorityMicroLamports(conn, tx(), settings)).toBe(10_000)
    stubPriority({ priorityFeeEstimate: -5 })
    expect(await getPriorityMicroLamports(conn, tx(), settings)).toBe(10_000)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'no' } })),
    )
    expect(await getPriorityMicroLamports(conn, tx(), settings)).toBe(10_000)
    expect(await getPriorityMicroLamports(conn, tx(), { ...settings, maxPriorityMicroLamports: 500 })).toBe(500)
  })
})

describe('checkFeeFunding', () => {
  const plan = (o: Partial<PlannedTx>): PlannedTx =>
    ({
      id: crypto.randomUUID(),
      owner: 'A',
      feePayer: 'A',
      actions: [],
      tx: undefined as unknown as VersionedTransaction,
      lastValidBlockHeight: 0,
      via: 'rpc',
      simulation: { ok: true, unitsConsumed: 1 },
      estFeeLamports: 5000n,
      ...o,
    }) as PlannedTx

  it('flags a fee payer whose balance is below the summed fees', () => {
    expect(
      checkFeeFunding([plan({ feePayer: 'A', estFeeLamports: 10_000n })], new Map([['A', 0n]])).get('A'),
    ).toBe('needs_sol')
    const r = checkFeeFunding(
      [
        plan({ feePayer: 'A', estFeeLamports: 6_000n }),
        plan({ feePayer: 'A', estFeeLamports: 6_000n }),
        plan({ owner: 'C', feePayer: 'B', estFeeLamports: 6_000n }),
      ],
      new Map([
        ['A', 11_999n],
        ['B', 6_000n],
      ]),
    )
    expect(r.get('A')).toBe('needs_sol')
    expect(r.get('B')).toBe('ok')
    expect(r.has('C')).toBe(false)
  })

  it('treats an unknown balance as zero', () => {
    expect(checkFeeFunding([plan({ feePayer: 'Z' })], new Map()).get('Z')).toBe('needs_sol')
  })
})
