import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  PublicKey,
  VersionedTransaction,
  type Connection,
} from '@solana/web3.js'
import { getAssociatedTokenAddressSync } from '@solana/spl-token'
import { ORDER_MAX_AGE_MS, SELL_CHUNK, WSOL_MINT } from '@/config/constants'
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
/** A sell whose estimated fee (signatures + priority) exceeds this is treated as hostile. */
export const MAX_SELL_FEE_LAMPORTS = 10_000_000n
const MAX_WRITABLE_ACCOUNTS = 64
const ACCOUNTS_PER_CALL = 100
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
const SYSTEM_PROGRAM = '11111111111111111111111111111111'
const ADDRESS_LOOKUP_TABLE_PROGRAM = 'AddressLookupTab1e1111111111111111111111111'
/** The runtime clamps any requested compute-unit limit to this. */
const MAX_COMPUTE_UNIT_LIMIT = 1_400_000n
/** The simulated proceeds must reach this share (in percent) of the quoted outAmount. */
const MIN_PROCEEDS_PCT = 97n

const SELL_ERR = {
  invalid_request: en['sell.err.invalid_request'],
  order_failed: en['sell.err.order_failed'],
  order_unavailable: en['sell.err.order_unavailable'],
  order_invalid: en['sell.err.order_invalid'],
  order_unsafe: en['sell.err.order_unsafe'],
  /** A stale order was re-quoted right before signing at a materially worse price. Not sent. */
  price_moved: en['sell.err.price_moved'],
} as const

/** English text for a sell error code; unknown codes get the generic transaction error. */
export function sellErrorText(code: string): string {
  if (code === 'network') return en['tx.err.network']
  return Object.hasOwn(SELL_ERR, code) ? SELL_ERR[code as keyof typeof SELL_ERR] : en['tx.err.generic']
}

/**
 * Base signature fees plus the priority fee from the message's ComputeBudget instructions, with the
 * limit clamped as the runtime does. This equals the runtime fee; signature-precompile instructions
 * would make the real fee higher, which only makes the drain check stricter. A price without an
 * explicit limit returns null: Jupiter always sets both, and the runtime default must not be guessed.
 */
function estimateFee(tx: VersionedTransaction): bigint | null {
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
  const base = LAMPORTS_PER_SIGNATURE * BigInt(msg.header.numRequiredSignatures)
  if (price === undefined) return base
  if (limit === undefined) return null
  const effLimit = limit > MAX_COMPUTE_UNIT_LIMIT ? MAX_COMPUTE_UNIT_LIMIT : limit
  return base + (price * effLimit + 999_999n) / 1_000_000n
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
/** The amount (u64 LE at 64..72) of a token account. */
const tokenAmount = (d: Uint8Array) => new DataView(d.buffer, d.byteOffset, d.byteLength).getBigUint64(64, true)
/** Everything in a token account except the amount (64..72): mint, owner, delegate, state, delegatedAmount, isNative, closeAuthority. */
const tokenIdentityKept = (a: Uint8Array, b: Uint8Array) =>
  sameBytes(a, b, 0, 64) && sameBytes(a, b, 72, TOKEN_LAYOUT_LEN)

/** Token-2022: account-type byte at 165, then TLV entries (type u16 LE, length u16 LE, value) from 166. */
const TLV_START = TOKEN_LAYOUT_LEN + 1
const ACCOUNT_TYPE_ACCOUNT = 2
/** Token / Token-2022 Multisig size; Token-2022 never gives a token account this length. */
const MULTISIG_LEN = 355
const EXT_UNINITIALIZED = 0
const EXT_TRANSFER_FEE_AMOUNT = 2
const TRANSFER_FEE_AMOUNT_LEN = 8

/**
 * [from, to) value ranges of the TransferFeeAmount entries in a token account's TLV area, or null
 * when the TLV is malformed (an entry runs past the end). Parsing stops at an Uninitialized entry,
 * as Token-2022 does.
 */
function transferFeeAmountRanges(d: Uint8Array): Array<[number, number]> | null {
  const out: Array<[number, number]> = []
  const view = new DataView(d.buffer, d.byteOffset, d.byteLength)
  let i = TLV_START
  while (i < d.length) {
    if (i + 4 > d.length) return null
    const type = view.getUint16(i, true)
    if (type === EXT_UNINITIALIZED) break
    const end = i + 4 + view.getUint16(i + 2, true)
    if (end > d.length) return null
    if (type === EXT_TRANSFER_FEE_AMOUNT && end - i - 4 === TRANSFER_FEE_AMOUNT_LEN) out.push([i + 4, end])
    i = end
  }
  return out
}

/**
 * Same data length, and every byte from 165 on (account type and Token-2022 extensions) unchanged
 * except TransferFeeAmount values, which a transfer into the account raises. The TLV is read from
 * the pre-state; if it does not parse, every byte must be equal.
 */
function extensionsKept(pre: Uint8Array, post: Uint8Array): boolean {
  if (pre.length !== post.length) return false
  let from = TOKEN_LAYOUT_LEN
  for (const [start, end] of transferFeeAmountRanges(pre) ?? []) {
    if (!sameBytes(pre, post, from, start)) return false
    from = end
  }
  return sameBytes(pre, post, from, pre.length)
}

/** True when `needle` occurs anywhere in `haystack`. */
function containsBytes(haystack: Uint8Array, needle: Uint8Array): boolean {
  const last = haystack.length - needle.length
  for (let i = 0; i <= last; i++) {
    if (haystack[i] !== needle[0]) continue
    let j = 1
    while (j < needle.length && haystack[i + j] === needle[j]) j++
    if (j === needle.length) return true
  }
  return false
}

const sameData = (a: Uint8Array, b: Uint8Array) => a.length === b.length && sameBytes(a, b, 0, a.length)

const STATE_INITIALIZED = 1
/** Rent-exempt minimum for `len` bytes of data: (128-byte overhead + len) x 3480 lamports/byte-year x 2 years. */
const rentExemptMinimum = (len: number) => 6960n * (128n + BigInt(len))

/**
 * Lamports the owner may have paid into a new user token account `q` at `addr`. Only the clean output
 * ATA earns credit: mint == outputMint, `addr` is the owner's associated address for its token
 * program, state Initialized (not frozen). The credit is what it gained, at most its rent-exempt
 * minimum. Any other new user token account earns none, so owner SOL moved into it counts as a drain.
 */
function outputAtaCredit(addr: string, p: Acct, q: NonNullable<Acct>, owner: string, outputMint: string): bigint {
  let mint: PublicKey
  let ata: string
  try {
    mint = new PublicKey(outputMint)
    ata = getAssociatedTokenAddressSync(mint, new PublicKey(owner), false, new PublicKey(q.owner ?? '')).toBase58()
  } catch {
    return 0n
  }
  if (addr !== ata || !sameBytes(q.data, mint.toBytes(), 0, 32) || q.data[108] !== STATE_INITIALIZED) return 0n
  const gained = BigInt(q.lamports) - BigInt(p?.lamports ?? 0)
  const cap = rentExemptMinimum(q.data.length)
  return gained < cap ? gained : cap
}

/**
 * Compares simulated post-state with pre-state for the owner, the sold token account and every
 * writable account of the transaction (including ones reached through lookup tables).
 *
 * Verified:
 * - owner account: same program owner and data length (no assign/allocate); a missing owner stays
 *   missing or becomes an empty System account; SOL (missing = 0) did not fall by more than estFee
 *   plus the rent paid into a new clean output ATA (see `outputAtaCredit`);
 * - sold token account: exists, same program owner, exactly rawAmount left it, nothing but the
 *   amount changed (mint, owner, delegate, delegatedAmount, state, isNative, close authority, data
 *   length and Token-2022 extensions), lamports not lower;
 * - every other writable user-owned SPL token account (Token / Token-2022): exists, same program
 *   owner, only the amount and TransferFeeAmount values changed, the amount and the lamports did not
 *   decrease;
 * - every other pre-existing writable account whose data contains the user's pubkey (stake, nonce,
 *   vote, mints, lookup tables, ...): same program owner, identical data, lamports not lower;
 * - accounts that became user token accounts (created, or not a user token account before: e.g. a
 *   pre-funded address or a token account handed over) have no delegate and no close authority.
 * Not verified here: the sale proceeds (checked afterwards by `simulatedProceeds`), the extensions of
 * accounts that became user token accounts, and writable accounts that neither hold the user's pubkey
 * nor end up as user token accounts.
 * `addrs[0]` is the owner and `addrs[1]` the sold token account. On success `out.rentCredit` holds
 * the rent credited to the owner for a new clean output ATA (the figure the owner SOL rule used).
 */
function stateSafe(
  addrs: string[],
  pre: Acct[],
  post: Acct[] | null,
  rawAmount: bigint,
  estFee: bigint,
  owner: string,
  outputMint: string,
  out: { rentCredit: bigint },
): boolean {
  if (!post) return false
  const lamports = (a: Acct) => BigInt(a?.lamports ?? 0)

  const preOwner = pre[0]
  const postOwner = post[0]
  if (preOwner) {
    if (!postOwner || postOwner.owner !== preOwner.owner || postOwner.data.length !== preOwner.data.length) return false
  } else if (postOwner && (postOwner.owner !== SYSTEM_PROGRAM || postOwner.data.length !== 0)) {
    return false
  }

  const preTok = pre[1]
  const postTok = post[1]
  if (!preTok || !postTok) return false
  if (preTok.data.length < TOKEN_LAYOUT_LEN || postTok.data.length < TOKEN_LAYOUT_LEN) return false
  if (postTok.owner !== preTok.owner || postTok.lamports < preTok.lamports) return false
  if (postTok.data[108] === 0) return false
  if (tokenAmount(preTok.data) - tokenAmount(postTok.data) !== rawAmount) return false
  if (!tokenIdentityKept(preTok.data, postTok.data) || !extensionsKept(preTok.data, postTok.data)) return false

  const ownerBytes = new PublicKey(owner).toBytes()
  // A token account (not a mint or a multisig, whose signer bytes an attacker can choose so that
  // bytes 32..64 equal the user's key): 165 bytes, or Token-2022 with the Account type byte.
  const isTokenAccount = (a: NonNullable<Acct>) =>
    a.data.length === TOKEN_LAYOUT_LEN
      ? a.owner === TOKEN_PROGRAM || a.owner === TOKEN_2022_PROGRAM
      : a.owner === TOKEN_2022_PROGRAM &&
        a.data.length > TOKEN_LAYOUT_LEN &&
        a.data.length !== MULTISIG_LEN &&
        a.data[TOKEN_LAYOUT_LEN] === ACCOUNT_TYPE_ACCOUNT
  const tokenOwnedByUser = (a: NonNullable<Acct>) => isTokenAccount(a) && ownerBytes.every((b, j) => a.data[32 + j] === b)
  // Rent the owner may have paid into a new clean output ATA.
  let rentCredit = 0n
  for (let i = 2; i < addrs.length; i++) {
    const p = pre[i]
    const q = post[i]
    if (q && tokenOwnedByUser(q) && !(p && tokenOwnedByUser(p))) {
      // Became a user token account in this transaction: no delegate / close authority may come with it.
      if (q.data.slice(72, 76).some((b) => b !== 0) || q.data.slice(129, 133).some((b) => b !== 0)) return false
      rentCredit += outputAtaCredit(addrs[i], p, q, owner, outputMint)
    }
    if (!p) continue
    if (tokenOwnedByUser(p)) {
      if (!q || q.owner !== p.owner || q.data.length < TOKEN_LAYOUT_LEN || q.data[108] === 0) return false
      if (!tokenIdentityKept(p.data, q.data) || !extensionsKept(p.data, q.data)) return false
      if (tokenAmount(q.data) < tokenAmount(p.data) || q.lamports < p.lamports) return false
    } else if (containsBytes(p.data, ownerBytes)) {
      if (!q || q.owner !== p.owner || !sameData(p.data, q.data) || q.lamports < p.lamports) return false
    }
  }
  out.rentCredit = rentCredit
  // The simulated post-state already has the fee deducted, and estFee is the exact runtime fee.
  return lamports(preOwner) - lamports(postOwner) <= estFee + rentCredit
}

/**
 * Amount of `mint` the owner holds in `a`, an account at the owner's associated address for `mint`
 * (classic Token program): 0 when there is no account or only a funded empty System account there,
 * the amount of an initialized 165-byte Token account of that mint and owner, and null for anything
 * else (unreadable, so the caller refuses the order).
 */
function heldAmount(a: Acct, mint: Uint8Array, owner: Uint8Array): bigint | null {
  if (!a) return 0n
  if (a.owner === SYSTEM_PROGRAM && a.data.length === 0) return 0n
  if (a.owner !== TOKEN_PROGRAM || a.data.length !== TOKEN_LAYOUT_LEN || a.data[108] === 0) return null
  if (!mint.every((b, j) => a.data[j] === b) || !owner.every((b, j) => a.data[32 + j] === b)) return null
  return tokenAmount(a.data)
}

/**
 * What the owner received in the simulation, in base units of the output mint, or null when a
 * figure is missing or unreadable. Index 0 of `pre`/`post` is the owner and index `ataIdx` the
 * owner's associated token account for `outputMint` (classic Token program; both supported outputs,
 * wSOL and USDC, are classic mints, so any other output fails closed).
 * - SPL output (USDC): that account's amount after minus before (no account before counts as 0).
 * - SOL output: owner lamports after minus before, plus `estFee` (0 when a gasless order's payer
 *   pays it), plus `rentCredit` (rent the owner paid into a new clean output ATA, see `stateSafe`),
 *   plus what the owner's wSOL account gained when it still exists after the swap.
 */
function simulatedProceeds(
  pre: Acct[],
  post: Acct[],
  ataIdx: number,
  owner: string,
  outputMint: string,
  estFee: bigint,
  rentCredit: bigint,
): bigint | null {
  const mintBytes = new PublicKey(outputMint).toBytes()
  const ownerBytes = new PublicKey(owner).toBytes()
  const before = heldAmount(pre[ataIdx], mintBytes, ownerBytes)
  const after = heldAmount(post[ataIdx], mintBytes, ownerBytes)
  if (before === null || after === null) return null
  if (outputMint !== WSOL_MINT) return after - before
  const lamports = (a: Acct) => BigInt(a?.lamports ?? 0)
  const wrapped = post[ataIdx] ? after - before : 0n
  return lamports(post[0]) - lamports(pre[0]) + estFee + rentCredit + wrapped
}

/** True when `proceeds` reach MIN_PROCEEDS_PCT of the quoted `outAmount` (a decimal integer string). */
function coversQuote(proceeds: bigint, outAmount: string): boolean {
  if (!/^\d+$/.test(outAmount)) return false
  return proceeds * 100n >= BigInt(outAmount) * MIN_PROCEEDS_PCT
}

/**
 * Addresses of all writable accounts, resolving lookup tables from their on-chain accounts.
 * Returns null when the order cannot be resolved safely; throws only on RPC failure.
 */
async function writableAccounts(conn: Connection, tx: VersionedTransaction): Promise<string[] | null> {
  const msg = tx.message
  const tables: AddressLookupTableAccount[] = []
  for (const l of msg.addressTableLookups) {
    const info = await conn.getAccountInfo(l.accountKey, 'confirmed')
    if (!info || info.owner.toBase58() !== ADDRESS_LOOKUP_TABLE_PROGRAM) return null
    try {
      tables.push(
        new AddressLookupTableAccount({
          key: l.accountKey,
          state: AddressLookupTableAccount.deserialize(info.data),
        }),
      )
    } catch {
      return null
    }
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
  if (req.rawAmount <= 0n || req.mint === outputMint || req.owner === req.tokenAccount) return { req, error: 'invalid_request' }
  // Where the proceeds land: the owner's associated token account for the output mint (for SOL, the
  // wSOL account). It is read before and after the simulation even when the order does not write it.
  let outputAta: string
  try {
    new PublicKey(req.tokenAccount)
    outputAta = getAssociatedTokenAddressSync(new PublicKey(outputMint), new PublicKey(req.owner), true).toBase58()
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

  const fee = estimateFee(tx)
  if (fee === null) return { req, error: 'order_unsafe' }
  // `gasless` is the order's own claim: honour it only when the owner is not the fee payer.
  const estFeeLamports = order.gasless && ownerIdx !== 0 ? 0n : fee
  if (estFeeLamports > MAX_SELL_FEE_LAMPORTS) return { req, error: 'order_unsafe' }

  let addrs: string[]
  let pre: Acct[]
  try {
    const writable = await writableAccounts(conn, tx)
    if (!writable || writable.length > MAX_WRITABLE_ACCOUNTS) return { req, error: 'order_unsafe' }
    addrs = [...new Set([req.owner, req.tokenAccount, ...writable, outputAta])]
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
  if (simulation.ok) {
    const credit = { rentCredit: 0n }
    if (!accounts || !stateSafe(addrs, pre, accounts, req.rawAmount, estFeeLamports, req.owner, outputMint, credit)) {
      return { req, error: 'order_unsafe' }
    }
    // What the user receives must be close to what the preview shows ("Expected ..."): imported keys
    // sign without a wallet preview, so this is the only guard against an order that pays too little.
    const proceeds = simulatedProceeds(
      pre,
      accounts,
      addrs.indexOf(outputAta),
      req.owner,
      outputMint,
      estFeeLamports,
      credit.rentCredit,
    )
    if (proceeds === null || !coversQuote(proceeds, order.outAmount)) return { req, error: 'order_unsafe' }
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
