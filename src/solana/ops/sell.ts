import { ComputeBudgetProgram, PublicKey, VersionedTransaction, type Connection } from '@solana/web3.js'
import { ORDER_MAX_AGE_MS, SELL_CHUNK } from '@/config/constants'
import type { JupiterClient, JupOrder } from '@/solana/jupiter'
import { en } from '@/lib/i18n'
import { simulateTxWithState } from '@/solana/tx/build'
import type { Action, PlannedTx } from '@/solana/types'

export interface SellRequest {
  owner: string
  mint: string
  /** Token account the amount is sold from (known from the scan). */
  tokenAccount: string
  rawAmount: bigint
  label: string
  usdValue: number | null
}

export type SellQuote = PlannedTx | { req: SellRequest; error: string }

const LAMPORTS_PER_SIGNATURE = 5000n
const SET_COMPUTE_UNIT_LIMIT = 2
const SET_COMPUTE_UNIT_PRICE = 3
/** Allowance for up to two token-account rents (2 x 2_039_280) the swap may legitimately fund. */
const RENT_ALLOWANCE = 4_078_560n

const SELL_ERR = {
  invalid_request: en['sell.err.invalid_request'],
  order_failed: en['sell.err.order_failed'],
  order_unavailable: en['sell.err.order_unavailable'],
  order_invalid: en['sell.err.order_invalid'],
  order_unsafe: en['sell.err.order_unsafe'],
} as const

/** English text for a sell error code; unknown codes get the generic transaction error. */
export function sellErrorText(code: string): string {
  return (SELL_ERR as Record<string, string>)[code] ?? en['tx.err.generic']
}

/** Base signature fees plus the priority fee from the message's ComputeBudget instructions. */
function estimateFee(tx: VersionedTransaction): bigint {
  const msg = tx.message
  const keys = msg.staticAccountKeys
  const budgetProgram = ComputeBudgetProgram.programId.toBase58()
  let limit: bigint | undefined
  let price: bigint | undefined
  for (const ix of msg.compiledInstructions) {
    if (keys[ix.programIdIndex]?.toBase58() !== budgetProgram) continue
    const d = ix.data
    const view = new DataView(d.buffer, d.byteOffset, d.byteLength)
    if (d[0] === SET_COMPUTE_UNIT_LIMIT && d.length >= 5) limit = BigInt(view.getUint32(1, true))
    else if (d[0] === SET_COMPUTE_UNIT_PRICE && d.length >= 9) price = view.getBigUint64(1, true)
  }
  const priority = limit !== undefined && price !== undefined ? (price * limit + 999_999n) / 1_000_000n : 0n
  return LAMPORTS_PER_SIGNATURE * BigInt(msg.header.numRequiredSignatures) + priority
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/**
 * Jupiter's response is untrusted. This only guarantees that the transaction decodes, that the
 * owner is one of its required signers (and the fee payer unless the order is gasless), and that
 * the quoted inAmount equals the requested amount. It says nothing about what the transaction
 * does; that is checked against the simulated post-state (see `postStateSafe`).
 */
function parseOrder(order: JupOrder, req: SellRequest): VersionedTransaction | null {
  if (order.inAmount !== req.rawAmount.toString()) return null
  let tx: VersionedTransaction
  try {
    tx = VersionedTransaction.deserialize(fromBase64(order.transaction))
  } catch {
    return null
  }
  const idx = tx.message.staticAccountKeys.findIndex((k) => k.toBase58() === req.owner)
  if (idx < 0 || idx >= tx.message.header.numRequiredSignatures) return null
  if (!order.gasless && idx !== 0) return null
  return tx
}

type Acct = { lamports: number; data: Uint8Array } | null
const sameBytes = (a: Uint8Array, b: Uint8Array, from: number, to: number) => {
  for (let i = from; i < to; i++) if (a[i] !== b[i]) return false
  return true
}
const TOKEN_LAYOUT_LEN = 165

/**
 * Compares the simulated post-state with the pre-state. Guarantees: the token account still
 * exists and is initialized; exactly rawAmount left it; its mint, owner, delegate and close
 * authority are unchanged; and the owner's SOL did not fall by more than the estimated fee plus
 * two token-account rents.
 */
function postStateSafe(
  pre: Acct[],
  post: Acct[] | null,
  rawAmount: bigint,
  estFee: bigint,
): boolean {
  const [preOwner, preTok] = pre
  const postOwner = post?.[0]
  const postTok = post?.[1]
  if (!preOwner || !preTok || !postOwner || !postTok) return false
  if (preTok.data.length < TOKEN_LAYOUT_LEN || postTok.data.length < TOKEN_LAYOUT_LEN) return false
  if (postTok.data[108] === 0) return false
  const amount = (d: Uint8Array) => new DataView(d.buffer, d.byteOffset, d.byteLength).getBigUint64(64, true)
  if (amount(preTok.data) - amount(postTok.data) !== rawAmount) return false
  for (const [from, to] of [[0, 32], [32, 64], [72, 108], [129, 165]] as const) {
    if (!sameBytes(preTok.data, postTok.data, from, to)) return false
  }
  return BigInt(preOwner.lamports) - BigInt(postOwner.lamports) <= estFee + RENT_ALLOWANCE
}

async function quoteOne(
  jup: JupiterClient,
  conn: Connection,
  req: SellRequest,
  outputMint: string,
  slippageBps: number | null,
  now: () => number,
): Promise<SellQuote> {
  if (req.rawAmount <= 0n || req.mint === outputMint) return { req, error: 'invalid_request' }
  let ownerKey: PublicKey
  let tokenKey: PublicKey
  try {
    ownerKey = new PublicKey(req.owner)
    tokenKey = new PublicKey(req.tokenAccount)
  } catch {
    return { req, error: 'invalid_request' }
  }

  let order: JupOrder
  try {
    order = await jup.getOrder({
      inputMint: req.mint,
      outputMint,
      amount: req.rawAmount,
      taker: req.owner,
      slippageBps,
    })
  } catch {
    return { req, error: 'order_failed' }
  }
  const fetchedAt = now()
  if (!order.transaction) return { req, error: 'order_unavailable' }
  const tx = parseOrder(order, req)
  if (!tx) return { req, error: 'order_invalid' }

  let pre: Acct[]
  try {
    pre = await conn.getMultipleAccountsInfo([ownerKey, tokenKey], 'confirmed')
  } catch {
    return { req, error: 'order_failed' }
  }
  if (!pre[0] || !pre[1]) return { req, error: 'order_unsafe' }

  const estFeeLamports = order.gasless ? 0n : estimateFee(tx)
  const { sim: simulation, accounts } = await simulateTxWithState(conn, tx, {
    replaceRecentBlockhash: false,
    addresses: [req.owner, req.tokenAccount],
  })
  if (simulation.ok && !postStateSafe(pre, accounts, req.rawAmount, estFeeLamports)) {
    return { req, error: 'order_unsafe' }
  }
  const action: Action = {
    kind: 'sell',
    id: `sell:${req.owner}:${req.mint}`,
    owner: req.owner,
    target: req.mint,
    label: req.label,
    instructions: [],
    reclaimLamports: 0n,
    reclaimIsEstimate: false,
  }
  return {
    id: crypto.randomUUID(),
    owner: req.owner,
    feePayer: req.owner,
    actions: [action],
    tx,
    lastValidBlockHeight: order.lastValidBlockHeight,
    via: 'jupiter',
    jupiterRequestId: order.requestId,
    orderFetchedAt: fetchedAt,
    simulation,
    estFeeLamports,
    sell: {
      mint: req.mint,
      tokenAccount: req.tokenAccount,
      rawAmount: req.rawAmount,
      outputMint,
      slippageBps,
      inAmount: order.inAmount,
      outAmount: order.outAmount,
      priceImpactPct: order.priceImpactPct,
      gasless: order.gasless,
    },
  }
}

/** One Jupiter order per token, requested concurrently (the client rate-limits); output order = input order. */
export function quoteSells(
  jup: JupiterClient,
  conn: Connection,
  reqs: SellRequest[],
  outputMint: string,
  slippageBps: number | null,
  now: () => number = Date.now,
): Promise<SellQuote[]> {
  return Promise.all(reqs.map((r) => quoteOne(jup, conn, r, outputMint, slippageBps, now)))
}

/** Re-quotes Jupiter plans older than ORDER_MAX_AGE_MS; a failed re-quote leaves the old plan marked unsendable. */
export function refreshStale(
  jup: JupiterClient,
  conn: Connection,
  plans: PlannedTx[],
  now: number,
): Promise<PlannedTx[]> {
  return Promise.all(
    plans.map(async (plan) => {
      const s = plan.sell
      if (
        plan.via !== 'jupiter' ||
        plan.orderFetchedAt === undefined ||
        !s ||
        now - plan.orderFetchedAt <= ORDER_MAX_AGE_MS
      ) {
        return plan
      }
      const label = plan.actions[0]?.label ?? s.mint
      const req: SellRequest = {
        owner: plan.owner,
        mint: s.mint,
        tokenAccount: s.tokenAccount,
        rawAmount: s.rawAmount,
        label,
        usdValue: null,
      }
      const r = await quoteOne(jup, conn, req, s.outputMint, s.slippageBps, () => now)
      if ('error' in r) return { ...plan, simulation: { ok: false as const, error: r.error, logs: [] } }
      return r
    }),
  )
}

export function chunkSells<T>(items: T[]): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += SELL_CHUNK) out.push(items.slice(i, i + SELL_CHUNK))
  return out
}
