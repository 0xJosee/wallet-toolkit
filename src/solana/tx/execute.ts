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
  /** Interval between rebroadcasts / status polls. Default 2000. */
  pollMs?: number
  sleep?: (ms: number) => Promise<void>
  /** How long to look for a Jupiter tx on chain after an ambiguous execute error. Default 30 000. */
  jupiterUnknownWindowMs?: number
}

/** Hard stop for the RPC confirmation loop (~5 min at 2 s) if the node never gives an answer. */
const MAX_RPC_POLLS = 150

interface Ctx {
  conn: Connection
  jup: JupiterClient
  pollMs: number
  sleep: (ms: number) => Promise<void>
  unknownWindowMs: number
  update: (i: number, r: { status: TxStatus; signature?: string; error?: string }) => void
  isFinal: (i: number) => boolean
}

function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s)
}

const isNonZero = (sig: Uint8Array | undefined) => !!sig && sig.length === 64 && sig.some((b) => b !== 0)

function hasSignature(tx: VersionedTransaction, address: string): boolean {
  const { header, staticAccountKeys } = tx.message
  const idx = staticAccountKeys
    .slice(0, header.numRequiredSignatures)
    .findIndex((k) => k.toBase58() === address)
  return idx >= 0 && isNonZero(tx.signatures[idx])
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

async function signAllChecked(
  signer: SolSigner,
  txs: VersionedTransaction[],
): Promise<VersionedTransaction[]> {
  const out = await signer.signAll(txs)
  if (!Array.isArray(out) || out.length !== txs.length) throw new Error('signer returned a wrong count')
  return out
}

async function statusOf(conn: Connection, signature: string): Promise<SignatureStatus | null> {
  try {
    const { value } = await conn.getSignatureStatuses([signature])
    return value[0] ?? null
  } catch {
    return null
  }
}

/** Landed for good (with or without an error) at confirmed commitment or better. */
const isSettled = (st: SignatureStatus | null): st is SignatureStatus =>
  st?.confirmationStatus === 'confirmed' || st?.confirmationStatus === 'finalized'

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
      await ctx.conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 })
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
    await ctx.sleep(ctx.pollMs)
    const st = await statusOf(ctx.conn, signature)
    if (isSettled(st)) return settle(ctx, i, st, signature)

    let height: number | null = null
    try {
      height = await ctx.conn.getBlockHeight('confirmed')
    } catch {
      height = null
    }
    if (height !== null && height > lastValidBlockHeight) {
      // It can no longer land; one last look in case it landed right before expiry.
      const last = await statusOf(ctx.conn, signature)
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
    await ctx.sleep(ctx.pollMs)
    const st = await statusOf(ctx.conn, signature)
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
    r = await ctx.jup.execute(toBase64(tx.serialize()), plan.jupiterRequestId as string)
  } catch {
    return watchUnknown(ctx, i, signature)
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
        fresh = await ctx.conn.getLatestBlockhash('confirmed')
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
    for (const i of ready) ctx.update(i, { status: 'signing' })

    let signed: VersionedTransaction[]
    try {
      signed = await signAllChecked(ownerSigner, unsigned)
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
        const out = await signAllChecked(signerFor(payer) as SolSigner, ks.map((k) => signed[k]))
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
      if (!hasSignature(tx, owner) || !hasSignature(tx, p.feePayer)) {
        ctx.update(i, { status: 'failed', error: TX_ERROR.noSigner })
        return
      }
      launch(i, () =>
        p.via === 'jupiter'
          ? sendViaJupiter(ctx, i, p, tx)
          : sendViaRpc(ctx, i, tx, (fresh as { lastValidBlockHeight: number }).lastValidBlockHeight),
      )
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
 * Signs and lands the plans. Plans whose simulation failed are never signed. Owners are processed
 * up to BATCH_CONCURRENCY at a time; each owner signs all its plans in one signAll call, then each
 * distinct fee payer signs its share. Returns one result per plan, in input order.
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
  const ctx: Ctx = {
    conn,
    jup,
    pollMs: opts.pollMs ?? 2000,
    sleep: opts.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms))),
    unknownWindowMs: opts.jupiterUnknownWindowMs ?? 30_000,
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
