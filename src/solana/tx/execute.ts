import { ed25519 } from '@noble/curves/ed25519'
import {
  VersionedMessage,
  VersionedTransaction,
  type Connection,
  type SignatureStatus,
} from '@solana/web3.js'
import bs58 from 'bs58'
import { BATCH_CONCURRENCY } from '@/config/constants'
import { runBatch } from '@/lib/batch'
import { en } from '@/lib/i18n'
import type { JupiterClient } from '@/solana/jupiter'
import type { SolSigner } from '@/solana/signer'
import type { Action, PlannedTx, TxResult, TxStatus } from '@/solana/types'
import { TX_ERROR, humanizeSimError } from './errors'

export interface ExecuteOptions {
  /** Interval between poll ticks (status polls and rebroadcasts), shared by every plan. Default 2000. */
  pollMs?: number
  sleep?: (ms: number) => Promise<void>
  /** How long to look for a Jupiter tx on chain after an ambiguous execute error. Default 30 000. */
  jupiterUnknownWindowMs?: number
  /** Per signAll call. On timeout the plans fail 'rejected'; a late signature is discarded. Default 300 000. */
  signTimeoutMs?: number
  /** Per jup.execute call. A timeout is treated as an ambiguous outcome. Default 30 000. */
  executeTimeoutMs?: number
  /** Per RPC call while landing. A timeout counts as a transient failure. Default 15 000. */
  rpcTimeoutMs?: number
}

/** Hard stop for the RPC confirmation loop (~5 min at 2 s) if the node never gives an answer. */
const MAX_RPC_POLLS = 150
/** Most signatures getSignatureStatuses accepts in one call. */
const MAX_STATUSES_PER_CALL = 256

interface Ctx {
  conn: Connection
  jup: JupiterClient
  pollMs: number
  poller: StatusPoller
  unknownWindowMs: number
  executeTimeoutMs: number
  rpcTimeoutMs: number
  /** signAll through the per-signer lock, with the sign timeout and a count check. */
  sign: (signer: SolSigner, txs: VersionedTransaction[]) => Promise<VersionedTransaction[]>
  update: (i: number, r: { status: TxStatus; signature?: string; error?: string }) => void
  isFinal: (i: number) => boolean
}

class TimeoutError extends Error {}

/** Rejects with TimeoutError after `ms`; whatever `run` produces later is ignored. */
function withTimeout<T>(run: () => Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new TimeoutError('timeout')), ms)
    let p: Promise<T>
    try {
      p = Promise.resolve(run())
    } catch (e) {
      p = Promise.reject(e)
    }
    p.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      (e) => {
        clearTimeout(timer)
        reject(e)
      },
    )
  })
}

function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s)
}

const isNonZero = (sig: Uint8Array | undefined) => !!sig && sig.length === 64 && sig.some((b) => b !== 0)

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return false
  return true
}

function verifies(sig: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean {
  try {
    return ed25519.verify(sig, message, publicKey, { zip215: false })
  } catch {
    return false
  }
}

/**
 * Checks the transaction a signer handed back before it may go out:
 * - an RPC plan must still be paid by plan.feePayer, and the owner must still be a signer;
 * - every slot we are responsible for must hold a signature that verifies over the final message
 *   (RPC: all required signers; Jupiter: owner and fee payer only, never Jupiter's own slot).
 *   An empty slot is 'no_signer', a non-verifying one 'bad_signature';
 * - 'modified' when the message differs from what we prepared (it must be re-simulated).
 */
function checkSigned(
  plan: PlannedTx,
  prepared: Uint8Array,
  tx: VersionedTransaction,
): 'ok' | 'modified' | typeof TX_ERROR.noSigner | typeof TX_ERROR.badSignature {
  try {
    const msg = tx.message
    const bytes = msg.serialize()
    const n = msg.header.numRequiredSignatures
    const signerKeys = msg.staticAccountKeys.slice(0, n).map((k) => k.toBase58())
    if (tx.signatures.length !== n) return TX_ERROR.badSignature
    if (plan.via === 'rpc' && signerKeys[0] !== plan.feePayer) return TX_ERROR.noSigner
    const ours = [...new Set([plan.owner, plan.feePayer])].map((a) => signerKeys.indexOf(a))
    if (ours.some((idx) => idx < 0)) return TX_ERROR.noSigner
    const expected = plan.via === 'rpc' ? signerKeys.map((_, idx) => idx) : ours
    for (const idx of expected) {
      const sig = tx.signatures[idx]
      if (!isNonZero(sig)) return TX_ERROR.noSigner
      if (!verifies(sig, bytes, msg.staticAccountKeys[idx].toBytes())) return TX_ERROR.badSignature
    }
    return sameBytes(bytes, prepared) ? 'ok' : 'modified'
  } catch {
    return TX_ERROR.badSignature // not a transaction we can read
  }
}

/** The wallet changed the message: only send it if the exact signed bytes simulate cleanly. */
async function resimulates(ctx: Ctx, tx: VersionedTransaction): Promise<boolean> {
  try {
    const { value } = await withTimeout(
      () =>
        ctx.conn.simulateTransaction(tx, {
          sigVerify: true,
          replaceRecentBlockhash: false,
          commitment: 'confirmed',
        }),
      ctx.rpcTimeoutMs,
    )
    return !value.err
  } catch {
    return false
  }
}

/**
 * A detached copy to sign, so the plan itself is never mutated. With a blockhash (our own RPC
 * transactions) the message is re-stamped and starts unsigned; without one (Jupiter) the
 * transaction is copied as is, keeping any signature Jupiter already put on it.
 */
function prepare(tx: VersionedTransaction, blockhash: string | null): VersionedTransaction {
  if (blockhash === null) return VersionedTransaction.deserialize(tx.serialize())
  const msg = VersionedMessage.deserialize(tx.message.serialize())
  msg.recentBlockhash = blockhash
  return new VersionedTransaction(msg)
}

/** Landed for good (with or without an error) at confirmed commitment or better. */
const isSettled = (st: SignatureStatus | null): st is SignatureStatus =>
  st?.confirmationStatus === 'confirmed' || st?.confirmationStatus === 'finalized'

/** One poll tick as seen by one signature. A failed or timed-out call reads as null. */
export interface PollTick {
  status: SignatureStatus | null
  /** The block height read in that tick; null when not asked for or when the call failed. */
  height: number | null
}

export interface StatusPoller {
  /** Waits for the next tick; `withHeight` asks for the block height too. */
  next(signature: string, withHeight: boolean): Promise<PollTick>
}

/**
 * One poll loop shared by every transaction being landed in a run. Each tick waits `pollMs`, then
 * asks for every signature waiting at that moment in one getSignatureStatuses call (per 256
 * signatures) and reads the block height at most once, only if a waiter that asked for it is
 * still unsettled. N transactions in flight therefore cost one status call per tick, not N.
 */
export function createStatusPoller(
  conn: Connection,
  o: { pollMs: number; sleep: (ms: number) => Promise<void>; rpcTimeoutMs: number },
): StatusPoller {
  type Waiter = { signature: string; withHeight: boolean; resolve: (t: PollTick) => void; reject: (e: unknown) => void }
  let waiting: Waiter[] = []
  let running = false

  const statuses = async (signatures: string[]) => {
    const out = new Map<string, SignatureStatus | null>()
    for (let k = 0; k < signatures.length; k += MAX_STATUSES_PER_CALL) {
      const part = signatures.slice(k, k + MAX_STATUSES_PER_CALL)
      try {
        const { value } = await withTimeout(() => conn.getSignatureStatuses(part), o.rpcTimeoutMs)
        part.forEach((sig, j) => out.set(sig, value[j] ?? null))
      } catch {
        // transient: these signatures read as unknown in this tick
      }
    }
    return out
  }

  const blockHeight = async () => {
    try {
      return await withTimeout(() => conn.getBlockHeight('confirmed'), o.rpcTimeoutMs)
    } catch {
      return null
    }
  }

  const loop = async () => {
    running = true
    let batch: Waiter[] = []
    try {
      while (waiting.length > 0) {
        await o.sleep(o.pollMs)
        batch = waiting
        waiting = []
        const found = await statuses([...new Set(batch.map((w) => w.signature))])
        const statusOf = (w: Waiter) => found.get(w.signature) ?? null
        const height = batch.some((w) => w.withHeight && !isSettled(statusOf(w))) ? await blockHeight() : null
        for (const w of batch) w.resolve({ status: statusOf(w), height: w.withHeight ? height : null })
        batch = []
      }
    } catch (e) {
      // Unexpected (e.g. the sleep threw): every waiter fails, and its landing job reports it.
      for (const w of [...batch, ...waiting]) w.reject(e)
      waiting = []
    } finally {
      running = false
    }
  }

  return {
    next(signature, withHeight) {
      return new Promise<PollTick>((resolve, reject) => {
        waiting.push({ signature, withHeight, resolve, reject })
        if (!running) void loop()
      })
    },
  }
}

function settle(ctx: Ctx, i: number, st: SignatureStatus, signature: string): void {
  if (st.err) {
    const error = typeof st.err === 'string' ? st.err : JSON.stringify(st.err)
    ctx.update(i, { status: 'failed', signature, error: humanizeSimError(error, []) })
  } else {
    ctx.update(i, { status: 'confirmed', signature })
  }
}

/** Our own transaction: send, rebroadcast the same bytes until it settles or its blockhash expires. */
async function sendViaRpc(ctx: Ctx, i: number, tx: VersionedTransaction, lastValidBlockHeight: number) {
  const raw = tx.serialize()
  const signature = bs58.encode(tx.signatures[0])
  let announced = false
  const broadcast = async () => {
    try {
      await withTimeout(
        () => ctx.conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }),
        ctx.rpcTimeoutMs,
      )
      if (!announced) {
        announced = true
        ctx.update(i, { status: 'sent', signature })
      }
    } catch {
      // transient: the next round rebroadcasts the same bytes
    }
  }

  await broadcast()
  for (let n = 0; n < MAX_RPC_POLLS; n++) {
    const { status: st, height } = await ctx.poller.next(signature, true)
    if (isSettled(st)) return settle(ctx, i, st, signature)
    if (height !== null && height > lastValidBlockHeight) {
      // It can no longer land; one last look (next tick) in case it landed right before expiry.
      const { status: last } = await ctx.poller.next(signature, false)
      if (isSettled(last)) return settle(ctx, i, last, signature)
      return ctx.update(i, { status: 'failed', signature, error: TX_ERROR.expired })
    }
    await broadcast()
  }
  ctx.update(i, { status: 'failed', signature, error: TX_ERROR.outcomeUnknown })
}

/** After an ambiguous Jupiter error: watch for the signature, never resend. */
async function watchUnknown(ctx: Ctx, i: number, signature: string | undefined) {
  if (signature === undefined) {
    // Gasless order: the first signature is Jupiter's and unknown to us, so there is nothing to poll.
    return ctx.update(i, { status: 'failed', error: TX_ERROR.outcomeUnknown })
  }
  const polls = Math.max(1, Math.ceil(ctx.unknownWindowMs / Math.max(1, ctx.pollMs)))
  for (let n = 0; n < polls; n++) {
    const { status: st } = await ctx.poller.next(signature, false)
    if (isSettled(st)) return settle(ctx, i, st, signature)
  }
  ctx.update(i, { status: 'failed', signature, error: TX_ERROR.outcomeUnknown })
}

/** Jupiter lands its own transactions; lastValidBlockHeight is not used (it can be 0 for RFQ orders). */
async function sendViaJupiter(ctx: Ctx, i: number, plan: PlannedTx, tx: VersionedTransaction) {
  const signature = isNonZero(tx.signatures[0]) ? bs58.encode(tx.signatures[0]) : undefined
  ctx.update(i, { status: 'sent', signature })
  let r: Awaited<ReturnType<JupiterClient['execute']>>
  try {
    r = await withTimeout(
      () => ctx.jup.execute(toBase64(tx.serialize()), plan.jupiterRequestId as string),
      ctx.executeTimeoutMs,
    )
  } catch {
    return watchUnknown(ctx, i, signature) // network error, 5xx or timeout: it may have landed
  }
  if (r?.status === 'Success') {
    ctx.update(i, { status: 'confirmed', signature: r.signature ?? signature })
  } else if (r?.status === 'Failed') {
    ctx.update(i, {
      status: 'failed',
      signature: r.signature ?? signature,
      error: r.error || en['tx.err.generic'],
    })
  } else {
    await watchUnknown(ctx, i, signature) // malformed answer: as ambiguous as a network error
  }
}

async function runOwner(
  ctx: Ctx,
  owner: string,
  indices: number[],
  plans: PlannedTx[],
  signers: Map<string, SolSigner>,
) {
  const signerFor = (address: string) => {
    const s = signers.get(address)
    return s && s.address === address ? s : undefined
  }
  const ownerSigner = signerFor(owner)
  const jobs: Promise<void>[] = []
  const started = new Set<number>()
  const launch = (i: number, job: () => Promise<void>) => {
    started.add(i)
    jobs.push(
      job().catch(() => {
        // Unexpected error once sending began: it may have landed, so it must never be retried.
        if (!ctx.isFinal(i)) ctx.update(i, { status: 'failed', error: TX_ERROR.outcomeUnknown })
      }),
    )
  }
  try {
    let ready = indices.filter((i) => {
      const p = plans[i]
      if (!ownerSigner || (p.feePayer !== owner && !signerFor(p.feePayer))) {
        ctx.update(i, { status: 'failed', error: TX_ERROR.noSigner })
        return false
      }
      if (p.via === 'jupiter' && !p.jupiterRequestId) {
        ctx.update(i, { status: 'failed', error: en['tx.err.generic'] })
        return false
      }
      return true
    })
    if (!ownerSigner || ready.length === 0) return

    // Fresh blockhash for our own transactions right before signing: plans may have waited in the
    // preview and owners run in rounds, so the build-time blockhash can be close to expiry.
    // (Simulation used replaceRecentBlockhash, so this changes nothing that was checked.)
    let fresh: { blockhash: string; lastValidBlockHeight: number } | null = null
    if (ready.some((i) => plans[i].via === 'rpc')) {
      try {
        fresh = await withTimeout(() => ctx.conn.getLatestBlockhash('confirmed'), ctx.rpcTimeoutMs)
      } catch {
        ready = ready.filter((i) => {
          if (plans[i].via !== 'rpc') return true
          ctx.update(i, { status: 'failed', error: TX_ERROR.network })
          return false
        })
        if (ready.length === 0) return
      }
    }

    const unsigned = ready.map((i) =>
      prepare(plans[i].tx, plans[i].via === 'rpc' ? (fresh as { blockhash: string }).blockhash : null),
    )
    const preparedBytes = unsigned.map((tx) => tx.message.serialize())
    for (const i of ready) ctx.update(i, { status: 'signing' })

    let signed: VersionedTransaction[]
    try {
      signed = await ctx.sign(ownerSigner, unsigned)
    } catch {
      for (const i of ready) ctx.update(i, { status: 'failed', error: TX_ERROR.rejected })
      return
    }

    const byPayer = new Map<string, number[]>() // fee payer -> positions in `ready`
    ready.forEach((i, k) => {
      const payer = plans[i].feePayer
      if (payer !== owner) byPayer.set(payer, [...(byPayer.get(payer) ?? []), k])
    })
    const dropped = new Set<number>()
    for (const [payer, ks] of byPayer) {
      try {
        const out = await ctx.sign(signerFor(payer) as SolSigner, ks.map((k) => signed[k]))
        ks.forEach((k, j) => {
          signed[k] = out[j]
        })
      } catch {
        for (const k of ks) {
          dropped.add(k)
          ctx.update(ready[k], { status: 'failed', error: TX_ERROR.rejected })
        }
      }
    }

    ready.forEach((i, k) => {
      if (dropped.has(k)) return
      const p = plans[i]
      const tx = signed[k]
      const check = checkSigned(p, preparedBytes[k], tx)
      if (check !== 'ok' && check !== 'modified') {
        ctx.update(i, { status: 'failed', error: check })
        return
      }
      launch(i, async () => {
        if (check === 'modified' && !(await resimulates(ctx, tx))) {
          return ctx.update(i, { status: 'failed', error: TX_ERROR.modifiedByWallet })
        }
        return p.via === 'jupiter'
          ? sendViaJupiter(ctx, i, p, tx)
          : sendViaRpc(ctx, i, tx, (fresh as { lastValidBlockHeight: number }).lastValidBlockHeight)
      })
    })
  } catch {
    // Unexpected failure while preparing or signing: these plans were never sent.
    for (const i of indices) {
      if (!started.has(i) && !ctx.isFinal(i)) ctx.update(i, { status: 'failed', error: en['tx.err.generic'] })
    }
  }
  await Promise.all(jobs)
}

/**
 * signAll calls go through one queue per signer object, so a wallet shared by several owners (a
 * sponsor, or an owner that also sponsors) never gets overlapping prompts. A signer that timed out
 * is not prompted again in this run: its unanswered prompt may still be open.
 */
function makeSign(timeoutMs: number): Ctx['sign'] {
  const queues = new Map<SolSigner, Promise<void>>()
  const timedOut = new Set<SolSigner>()
  return async (signer, txs) => {
    const previous = queues.get(signer) ?? Promise.resolve()
    let release!: () => void
    const mine = new Promise<void>((r) => {
      release = r
    })
    queues.set(
      signer,
      previous.then(() => mine),
    )
    await previous
    try {
      if (timedOut.has(signer)) throw new Error('signer timed out earlier in this run')
      const out = await withTimeout(() => signer.signAll(txs), timeoutMs).catch((e: unknown) => {
        if (e instanceof TimeoutError) timedOut.add(signer)
        throw e
      })
      if (!Array.isArray(out) || out.length !== txs.length) throw new Error('signer returned a wrong count')
      return out
    } finally {
      release()
    }
  }
}

/**
 * Signs and lands the plans. Plans whose simulation failed are never signed. Owners are processed
 * up to BATCH_CONCURRENCY at a time; each owner signs all its plans in one signAll call, then each
 * distinct fee payer signs its share. Signed bytes are verified before anything is sent. Returns
 * one result per plan, in input order.
 */
export async function executePlans(
  conn: Connection,
  plans: PlannedTx[],
  signers: Map<string, SolSigner>,
  jup: JupiterClient,
  onUpdate: (r: TxResult) => void,
  opts: ExecuteOptions = {},
): Promise<TxResult[]> {
  const results: (TxResult | undefined)[] = plans.map(() => undefined)
  const isFinal = (i: number) => results[i]?.status === 'confirmed' || results[i]?.status === 'failed'
  const update: Ctx['update'] = (i, r) => {
    const res: TxResult = { planId: plans[i].id, status: r.status }
    if (r.signature !== undefined) res.signature = r.signature
    if (r.error !== undefined) res.error = r.error
    results[i] = res
    try {
      onUpdate({ ...res })
    } catch {
      // a UI callback error must not interrupt transactions in flight
    }
  }
  const pollMs = opts.pollMs ?? 2000
  const rpcTimeoutMs = opts.rpcTimeoutMs ?? 15_000
  const ctx: Ctx = {
    conn,
    jup,
    pollMs,
    poller: createStatusPoller(conn, {
      pollMs,
      sleep: opts.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms))),
      rpcTimeoutMs,
    }),
    unknownWindowMs: opts.jupiterUnknownWindowMs ?? 30_000,
    executeTimeoutMs: opts.executeTimeoutMs ?? 30_000,
    rpcTimeoutMs,
    sign: makeSign(opts.signTimeoutMs ?? 300_000),
    update,
    isFinal,
  }

  const byOwner = new Map<string, number[]>()
  plans.forEach((p, i) => {
    if (!p.simulation.ok) {
      update(i, { status: 'failed', error: humanizeSimError(p.simulation.error, p.simulation.logs) })
      return
    }
    byOwner.set(p.owner, [...(byOwner.get(p.owner) ?? []), i])
  })

  await runBatch([...byOwner], ([owner, indices]) => runOwner(ctx, owner, indices, plans, signers), {
    concurrency: BATCH_CONCURRENCY,
  })

  // Safety net for an unexpected error after sending began: it may have landed, so never retry it.
  plans.forEach((_, i) => {
    if (!isFinal(i)) {
      update(i, { status: 'failed', signature: results[i]?.signature, error: TX_ERROR.outcomeUnknown })
    }
  })
  return results as TxResult[]
}

/** Actions to rebuild for a retry: failed plans only, never those whose outcome is unknown. */
export function selectRetryActions(plans: PlannedTx[], results: TxResult[]): Action[] {
  const byId = new Map(results.map((r) => [r.planId, r]))
  return plans.flatMap((p) => {
    const r = byId.get(p.id)
    return r?.status === 'failed' && r.error !== TX_ERROR.outcomeUnknown ? p.actions : []
  })
}
