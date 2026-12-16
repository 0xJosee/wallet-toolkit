import {
  type AddressLookupTableAccount,
  ComputeBudgetProgram,
  PublicKey,
  VersionedTransaction,
  type Connection,
} from '@solana/web3.js'
import { ORDER_MAX_AGE_MS, SELL_CHUNK, STAKE_PROGRAM_ID } from '@/config/constants'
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
/** A sell whose estimated fee (signatures + priority) exceeds this is treated as hostile. */
export const MAX_SELL_FEE_LAMPORTS = 10_000_000n
const MAX_WRITABLE_ACCOUNTS = 64
const ACCOUNTS_PER_CALL = 100
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
const BPF_UPGRADEABLE_LOADER = 'BPFLoaderUpgradeab1e11111111111111111111111'

const SELL_ERR = {
  invalid_request: en['sell.err.invalid_request'],
  order_failed: en['sell.err.order_failed'],
  order_unavailable: en['sell.err.order_unavailable'],
  order_invalid: en['sell.err.order_invalid'],
  order_unsafe: en['sell.err.order_unsafe'],
} as const

/** English text for a sell error code; unknown codes get the generic transaction error. */
export function sellErrorText(code: string): string {
  if (code === 'network') return en['tx.err.network']
  return Object.hasOwn(SELL_ERR, code) ? SELL_ERR[code as keyof typeof SELL_ERR] : en['tx.err.generic']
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
 * does; that is checked against the simulated post-state (see `stateSafe`).
 */
function parseOrder(
  order: JupOrder,
  req: SellRequest,
): { tx: VersionedTransaction; ownerIdx: number } | null {
  if (order.inAmount !== req.rawAmount.toString()) return null
  let tx: VersionedTransaction
  try {
    tx = VersionedTransaction.deserialize(fromBase64(order.transaction))
  } catch {
    return null
  }
  const ownerIdx = tx.message.staticAccountKeys.findIndex((k) => k.toBase58() === req.owner)
  if (ownerIdx < 0 || ownerIdx >= tx.message.header.numRequiredSignatures) return null
  if (!order.gasless && ownerIdx !== 0) return null
  return { tx, ownerIdx }
}

type Acct = { lamports: number; data: Uint8Array; owner?: string } | null
const sameBytes = (a: Uint8Array, b: Uint8Array, from: number, to: number) => {
  for (let i = from; i < to; i++) if (a[i] !== b[i]) return false
  return true
}
const TOKEN_LAYOUT_LEN = 165
/** Mint, owner, delegate (COption) and close authority (COption) ranges of a token account. */
const IDENTITY_RANGES = [
  [0, 32],
  [32, 64],
  [72, 108],
  [129, 165],
] as const
const tokenAmount = (d: Uint8Array) => new DataView(d.buffer, d.byteOffset, d.byteLength).getBigUint64(64, true)
const identityKept = (a: Uint8Array, b: Uint8Array) => IDENTITY_RANGES.every(([f, t]) => sameBytes(a, b, f, t))

/**
 * Compares simulated post-state with pre-state for the owner, the sold token account and every
 * writable account of the transaction (including ones reached through lookup tables).
 *
 * Verified:
 * - sold token account: still exists and is initialized, exactly rawAmount left it, mint / owner /
 *   delegate / close authority unchanged;
 * - owner SOL (missing account = 0): did not fall by more than estFee plus two token-account rents;
 * - every other writable SPL token account (Token or Token-2022, owned by the user) still exists,
 *   keeps mint / owner / delegate / close authority, and its amount did not decrease;
 * - no writable account is owned by the Stake or upgradeable-loader program.
 * Not verified: the sale proceeds (what the user receives), and writable accounts the user does
 * not own or that do not exist before the swap.
 * `addrs[0]` is the owner and `addrs[1]` the sold token account.
 */
function stateSafe(
  addrs: string[],
  pre: Acct[],
  post: Acct[] | null,
  rawAmount: bigint,
  estFee: bigint,
  owner: string,
): boolean {
  if (!post) return false
  const preTok = pre[1]
  const postTok = post[1]
  if (!preTok || !postTok) return false
  if (preTok.data.length < TOKEN_LAYOUT_LEN || postTok.data.length < TOKEN_LAYOUT_LEN) return false
  if (postTok.data[108] === 0) return false
  if (tokenAmount(preTok.data) - tokenAmount(postTok.data) !== rawAmount) return false
  if (!identityKept(preTok.data, postTok.data)) return false
  const lamports = (a: Acct) => BigInt(a?.lamports ?? 0)
  if (lamports(pre[0]) - lamports(post[0]) > estFee + RENT_ALLOWANCE) return false

  const ownerBytes = new PublicKey(owner).toBytes()
  for (let i = 2; i < addrs.length; i++) {
    const p = pre[i]
    if (!p) continue
    if (p.owner === STAKE_PROGRAM_ID || p.owner === BPF_UPGRADEABLE_LOADER) return false
    const isUserToken =
      (p.owner === TOKEN_PROGRAM || p.owner === TOKEN_2022_PROGRAM) &&
      p.data.length >= TOKEN_LAYOUT_LEN &&
      ownerBytes.every((b, j) => p.data[32 + j] === b)
    if (!isUserToken) continue
    const q = post[i]
    if (!q || q.data.length < TOKEN_LAYOUT_LEN || q.data[108] === 0) return false
    if (!identityKept(p.data, q.data)) return false
    if (tokenAmount(q.data) < tokenAmount(p.data)) return false
  }
  return true
}

/** Addresses of all writable accounts, resolving lookup tables; null if the order cannot be fully resolved. */
async function writableAccounts(conn: Connection, tx: VersionedTransaction): Promise<string[] | null> {
  const msg = tx.message
  const tables: AddressLookupTableAccount[] = []
  for (const l of msg.addressTableLookups) {
    const { value } = await conn.getAddressLookupTable(l.accountKey)
    if (!value) return null
    tables.push(value)
  }
  try {
    const keys = msg.getAccountKeys({ addressLookupTableAccounts: tables })
    const out: string[] = []
    for (let i = 0; i < keys.length; i++) {
      if (!msg.isAccountWritable(i)) continue
      const k = keys.get(i)
      if (k) out.push(k.toBase58())
    }
    return out
  } catch {
    return null
  }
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
  try {
    new PublicKey(req.owner)
    new PublicKey(req.tokenAccount)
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
  const parsed = parseOrder(order, req)
  if (!parsed) return { req, error: 'order_invalid' }
  const { tx, ownerIdx } = parsed

  // `gasless` is the order's own claim: honour it only when the owner is not the fee payer.
  const estFeeLamports = order.gasless && ownerIdx !== 0 ? 0n : estimateFee(tx)
  if (estFeeLamports > MAX_SELL_FEE_LAMPORTS) return { req, error: 'order_unsafe' }

  let addrs: string[]
  let pre: Acct[]
  try {
    const writable = await writableAccounts(conn, tx)
    if (!writable || writable.length > MAX_WRITABLE_ACCOUNTS) return { req, error: 'order_unsafe' }
    addrs = [...new Set([req.owner, req.tokenAccount, ...writable])]
    pre = []
    for (let i = 0; i < addrs.length; i += ACCOUNTS_PER_CALL) {
      const part = await conn.getMultipleAccountsInfo(
        addrs.slice(i, i + ACCOUNTS_PER_CALL).map((a) => new PublicKey(a)),
        'confirmed',
      )
      pre.push(...part.map((a) => (a ? { lamports: a.lamports, data: a.data, owner: a.owner.toBase58() } : null)))
    }
  } catch {
    return { req, error: 'network' }
  }
  // A wallet with 0 SOL has no account (valid for gasless sales); a missing input token account is fatal.
  if (!pre[1]) return { req, error: 'order_unsafe' }

  const { sim: simulation, accounts } = await simulateTxWithState(conn, tx, {
    replaceRecentBlockhash: false,
    addresses: addrs,
  })
  if (simulation.ok && !stateSafe(addrs, pre, accounts, req.rawAmount, estFeeLamports, req.owner)) {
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
