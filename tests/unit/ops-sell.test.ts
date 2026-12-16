import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  type Connection,
} from '@solana/web3.js'
import { getAssociatedTokenAddressSync } from '@solana/spl-token'
import { describe, expect, it, vi } from 'vitest'
import { en } from '@/lib/i18n'
import { ORDER_MAX_AGE_MS, USDC_MINT, WSOL_MINT } from '@/config/constants'
import type { JupOrder, JupiterClient } from '@/solana/jupiter'
import { MAX_SELL_FEE_LAMPORTS, chunkSells, quoteSells, refreshStale, sellErrorText, type SellRequest } from '@/solana/ops/sell'
import type { PlannedTx } from '@/solana/types'
import orderFixture from '../fixtures/jup-order.json'
import quoteOnlyFixture from '../fixtures/jup-order-quote-only.json'

const owner = Keypair.generate().publicKey
const MINT = Keypair.generate().publicKey.toBase58()
const MINT2 = Keypair.generate().publicKey.toBase58()
const TOKEN_ACCOUNT = Keypair.generate().publicKey.toBase58()
const BLOCKHASH = Keypair.generate().publicKey.toBase58()

// The captured fixture carries a placeholder transaction, so a real one is built here.
function makeTx(signer: Keypair['publicKey'], opts: { price?: number; limit?: number } = {}): string {
  const ixs = [
    ...(opts.limit ? [ComputeBudgetProgram.setComputeUnitLimit({ units: opts.limit })] : []),
    ...(opts.price ? [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: opts.price })] : []),
    SystemProgram.transfer({ fromPubkey: signer, toPubkey: Keypair.generate().publicKey, lamports: 1 }),
  ]
  const msg = new TransactionMessage({ payerKey: signer, recentBlockhash: BLOCKHASH, instructions: ixs }).compileToV0Message()
  return Buffer.from(new VersionedTransaction(msg).serialize()).toString('base64')
}

// Gasless: a third party pays; the owner signs but is not account 0. `writable` are extra writable accounts.
function makeGaslessTx(writable: PublicKey[] = []): string {
  const payer = Keypair.generate().publicKey
  const msg = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: BLOCKHASH,
    instructions: [
      SystemProgram.transfer({ fromPubkey: owner, toPubkey: payer, lamports: 1 }),
      ...(writable.length
        ? [
            new TransactionInstruction({
              programId: Keypair.generate().publicKey,
              keys: writable.map((w) => ({ pubkey: w, isSigner: false, isWritable: true })),
              data: Buffer.alloc(1),
            }),
          ]
        : []),
    ],
  }).compileToV0Message()
  return Buffer.from(new VersionedTransaction(msg).serialize()).toString('base64')
}

// Owner is the payer; `hidden` is writable and only reachable through a lookup table.
// Same compute budget as `order()` (fee 5200), so the default post-state fits it exactly.
function makeLookupTx(hidden: PublicKey[]): { tx: string; table: AddressLookupTableAccount } {
  const table = new AddressLookupTableAccount({
    key: Keypair.generate().publicKey,
    state: { deactivationSlot: 2n ** 64n - 1n, lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, addresses: hidden },
  })
  const msg = new TransactionMessage({
    payerKey: owner,
    recentBlockhash: BLOCKHASH,
    instructions: [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1000 }),
      new TransactionInstruction({
        programId: Keypair.generate().publicKey,
        keys: [
          { pubkey: owner, isSigner: true, isWritable: true },
          ...hidden.map((h) => ({ pubkey: h, isSigner: false, isWritable: true })),
        ],
        data: Buffer.alloc(1),
      }),
    ],
  }).compileToV0Message([table])
  return { tx: Buffer.from(new VersionedTransaction(msg).serialize()).toString('base64'), table }
}

function order(over: Partial<JupOrder> = {}): JupOrder {
  return {
    transaction: makeTx(owner, { price: 1000, limit: 200_000 }),
    requestId: orderFixture.requestId,
    lastValidBlockHeight: 0,
    inAmount: orderFixture.inAmount,
    outAmount: orderFixture.outAmount,
    priceImpactPct: orderFixture.priceImpact,
    gasless: false,
    ...over,
  }
}

const req = (mint = MINT, over: Partial<SellRequest> = {}): SellRequest => ({
  owner: owner.toBase58(),
  mint,
  tokenAccount: TOKEN_ACCOUNT,
  rawAmount: BigInt(orderFixture.inAmount),
  label: 'TOK',
  usdValue: 1,
  ...over,
})

function fakeJup(impl: JupiterClient['getOrder']) {
  const getOrder = vi.fn(impl)
  return { jup: { getOrder } as unknown as JupiterClient, getOrder }
}

const MINT_KEY = Keypair.generate().publicKey
const OTHER_KEY = Keypair.generate().publicKey

function tokenData(o: {
  mint?: Uint8Array
  owner?: Uint8Array
  amount: bigint
  delegate?: Uint8Array
  closeAuth?: Uint8Array
  state?: number
}) {
  const d = new Uint8Array(165)
  d.set(o.mint ?? MINT_KEY.toBytes(), 0)
  d.set(o.owner ?? owner.toBytes(), 32)
  new DataView(d.buffer).setBigUint64(64, o.amount, true)
  if (o.delegate) {
    d[72] = 1
    d.set(o.delegate, 76)
  }
  d[108] = o.state ?? 1
  if (o.closeAuth) {
    d[129] = 1
    d.set(o.closeAuth, 133)
  }
  return d
}

type Acct = { lamports: number; data: Uint8Array; owner?: string } | null
const b64 = (d: Uint8Array) => Buffer.from(d).toString('base64')
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const SYSTEM = '11111111111111111111111111111111'

/** The order's quoted output, in output-mint base units. */
const OUT = BigInt(orderFixture.outAmount)
/** The owner's USDC and wSOL associated token accounts (classic Token program). */
const USDC_ATA = getAssociatedTokenAddressSync(new PublicKey(USDC_MINT), owner).toBase58()
const WSOL_ATA = getAssociatedTokenAddressSync(new PublicKey(WSOL_MINT), owner).toBase58()
/** A user token account of `mint` holding `amount`. */
const userTok = (mint: string, amount: bigint, lamports = 2_039_280): Acct => ({
  lamports,
  data: tokenData({ mint: new PublicKey(mint).toBytes(), amount }),
  owner: TOKEN_PROGRAM,
})

function encodeTable(t: AddressLookupTableAccount): Uint8Array {
  const out = new Uint8Array(56 + 32 * t.state.addresses.length)
  const v = new DataView(out.buffer)
  v.setUint32(0, 1, true)
  v.setBigUint64(4, t.state.deactivationSlot, true)
  t.state.addresses.forEach((a, i) => out.set(a.toBytes(), 56 + 32 * i))
  return out
}

function fakeConn(
  err: unknown = null,
  o: {
    pre?: Acct[]
    post?: Acct[] | null
    extraPre?: Record<string, Acct>
    extraPost?: Record<string, Acct>
    tables?: AddressLookupTableAccount[]
  } = {},
) {
  const pre = o.pre ?? [
    { lamports: 1_000_000_000, data: new Uint8Array(0) },
    { lamports: 2_039_280, data: tokenData({ amount: 5_000_000n }), owner: TOKEN_PROGRAM },
  ]
  const post =
    o.post === undefined
      ? [
          { lamports: 1_000_000_000 - 5200, data: new Uint8Array(0) },
          { lamports: 2_039_280, data: tokenData({ amount: 4_000_000n }), owner: TOKEN_PROGRAM },
        ]
      : o.post
  // By default the owner already holds an empty USDC account and a USDC sale pays exactly the quote
  // into it, so proceeds are honest unless a test says otherwise (a null entry removes an account).
  const preMap: Record<string, Acct> = {
    [owner.toBase58()]: pre[0],
    [TOKEN_ACCOUNT]: pre[1],
    [USDC_ATA]: userTok(USDC_MINT, 0n),
    ...o.extraPre,
  }
  const postMap: Record<string, Acct> | null = post
    ? { [owner.toBase58()]: post[0], [TOKEN_ACCOUNT]: post[1], [USDC_ATA]: userTok(USDC_MINT, OUT), ...o.extraPost }
    : null
  const simulateTransaction = vi.fn(
    async (_tx: VersionedTransaction, cfg?: { accounts?: { addresses: string[] } }) => ({
      context: { slot: 1 },
      value: {
        err,
        logs: ['log'],
        unitsConsumed: 5000,
        accounts: postMap
          ? (cfg?.accounts?.addresses ?? []).map((a) => {
              const x = postMap[a]
              return x ? { lamports: x.lamports, data: [b64(x.data), 'base64'], owner: x.owner ?? SYSTEM, executable: false } : null
            })
          : null,
      },
    }),
  )
  const getMultipleAccountsInfo = vi.fn(async (...[keys]: [keys: Array<{ toBase58(): string }>, commitment?: unknown]) =>
    keys.map((k) => {
      const x = preMap[k.toBase58()]
      return x ? { lamports: x.lamports, data: x.data, owner: new PublicKey(x.owner ?? SYSTEM) } : null
    }),
  )
  const getAccountInfo = vi.fn(async (...[key]: [key: PublicKey, commitment?: unknown]) => {
    const t = o.tables?.find((x) => x.key.equals(key))
    if (t) return { lamports: 1, data: encodeTable(t), owner: new PublicKey('AddressLookupTab1e1111111111111111111111111') }
    const x = o.extraPre?.[key.toBase58()]
    return x ? { lamports: x.lamports, data: x.data, owner: new PublicKey(x.owner ?? SYSTEM) } : null
  })
  return {
    conn: { simulateTransaction, getMultipleAccountsInfo, getAccountInfo } as unknown as Connection,
    simulateTransaction,
    getMultipleAccountsInfo,
    getAccountInfo,
  }
}

describe('quoteSells', () => {
  it('builds a jupiter plan, simulates without replacing the blockhash, and asks USDC when requested', async () => {
    const { jup, getOrder } = fakeJup(async () => order())
    const { conn, simulateTransaction, getMultipleAccountsInfo } = fakeConn()
    const [p] = await quoteSells(jup, conn, [req()], USDC_MINT, 50, () => 123)
    expect(getOrder).toHaveBeenCalledWith({
      inputMint: MINT,
      outputMint: USDC_MINT,
      amount: 1_000_000n,
      taker: owner.toBase58(),
      slippageBps: 50,
    })
    expect(simulateTransaction.mock.calls[0][1]).toEqual({
      sigVerify: false,
      replaceRecentBlockhash: false,
      commitment: 'confirmed',
      accounts: { encoding: 'base64', addresses: expect.arrayContaining([owner.toBase58(), TOKEN_ACCOUNT]) },
    })
    expect((simulateTransaction.mock.calls[0][1] as { accounts: { addresses: string[] } }).accounts.addresses.slice(0, 2)).toEqual([owner.toBase58(), TOKEN_ACCOUNT])
    expect(getMultipleAccountsInfo.mock.calls[0][1]).toBe('confirmed')
    const plan = p as PlannedTx
    expect(plan).toMatchObject({
      owner: owner.toBase58(),
      feePayer: owner.toBase58(),
      via: 'jupiter',
      jupiterRequestId: orderFixture.requestId,
      orderFetchedAt: 123,
      lastValidBlockHeight: 0,
      simulation: { ok: true, unitsConsumed: 5000 },
      // 5000 base + ceil(1000 * 200000 / 1e6) = 200
      estFeeLamports: 5200n,
      sell: {
        mint: MINT,
        rawAmount: 1_000_000n,
        outputMint: USDC_MINT,
        slippageBps: 50,
        inAmount: '1000000',
        outAmount: orderFixture.outAmount,
        gasless: false,
        tokenAccount: TOKEN_ACCOUNT,
      },
    })
    expect(plan.actions).toEqual([
      {
        kind: 'sell',
        id: `sell:${owner.toBase58()}:${MINT}`,
        owner: owner.toBase58(),
        target: MINT,
        label: 'TOK',
        instructions: [],
        reclaimLamports: 0n,
        reclaimIsEstimate: false,
      },
    ])
  })

  it('charges no fee for gasless orders and nothing extra without compute budget', async () => {
    const soldPost = { lamports: 2_039_280, data: tokenData({ amount: 4_000_000n }), owner: TOKEN_PROGRAM }
    // Gasless: the payer covers the fee, so the owner's SOL is unchanged.
    const { conn } = fakeConn(null, { post: [{ lamports: 1_000_000_000, data: new Uint8Array(0) }, soldPost] })
    const [g] = await quoteSells(fakeJup(async () => order({ gasless: true, transaction: makeGaslessTx() })).jup, conn, [req()], USDC_MINT, null)
    expect((g as PlannedTx).estFeeLamports).toBe(0n)
    const plain = order({ transaction: makeTx(owner) })
    const paid5000 = fakeConn(null, { post: [{ lamports: 1_000_000_000 - 5000, data: new Uint8Array(0) }, soldPost] })
    const [n] = await quoteSells(fakeJup(async () => plain).jup, paid5000.conn, [req()], USDC_MINT, null)
    expect((n as PlannedTx).estFeeLamports).toBe(5000n)
  })

  it('isolates a failing order, keeps input order, and rejects invalid requests without calling Jupiter', async () => {
    const { jup, getOrder } = fakeJup(async (p) => {
      if (p.inputMint === MINT2) throw new Error('No route')
      return order()
    })
    const { conn } = fakeConn()
    const bad = req(MINT, { rawAmount: 0n })
    const same = req(USDC_MINT)
    const out = await quoteSells(jup, conn, [req(), req(MINT2), bad, same], USDC_MINT, null)
    expect((out[0] as PlannedTx).via).toBe('jupiter')
    expect(out[1]).toEqual({ req: req(MINT2), error: 'order_failed' })
    expect(out[2]).toEqual({ req: bad, error: 'invalid_request' })
    expect(out[3]).toEqual({ req: same, error: 'invalid_request' })
    expect(getOrder).toHaveBeenCalledTimes(2)
  })

  it('never leaks Jupiter error text into the result', async () => {
    const { conn } = fakeConn()
    const [r] = await quoteSells(fakeJup(async () => Promise.reject(new Error('secret upstream text'))).jup, conn, [req()], USDC_MINT, null)
    expect(r).toMatchObject({ error: 'order_failed' })
  })

  it('rejects a non-gasless order whose fee payer is not the owner', async () => {
    const tx = makeTx(owner)
    // owner signs but is not account 0: payer is another signer
    const other = Keypair.generate().publicKey
    const msg = new TransactionMessage({
      payerKey: other,
      recentBlockhash: BLOCKHASH,
      instructions: [SystemProgram.transfer({ fromPubkey: owner, toPubkey: other, lamports: 1 })],
    }).compileToV0Message()
    const t2 = Buffer.from(new VersionedTransaction(msg).serialize()).toString('base64')
    expect(tx).not.toBe(t2)
    const { conn } = fakeConn()
    const [r] = await quoteSells(fakeJup(async () => order({ transaction: t2 })).jup, conn, [req()], USDC_MINT, null)
    expect(r).toMatchObject({ error: 'order_invalid' })
  })

  it('stamps orderFetchedAt when the order arrives, before simulation', async () => {
    const { conn, simulateTransaction } = fakeConn()
    const now = () => (simulateTransaction.mock.calls.length > 0 ? 99 : 10)
    const [r] = await quoteSells(fakeJup(async () => order()).jup, conn, [req()], USDC_MINT, null, now)
    expect((r as PlannedTx).orderFetchedAt).toBe(10)
  })

  it('rejects an order whose transaction the owner does not sign', async () => {
    const other = Keypair.generate().publicKey
    const { jup } = fakeJup(async () => order({ transaction: makeTx(other) }))
    const { conn, simulateTransaction } = fakeConn()
    const [r] = await quoteSells(jup, conn, [req()], USDC_MINT, null)
    expect(r).toMatchObject({ error: 'order_invalid' })
    expect(simulateTransaction).not.toHaveBeenCalled()
  })

  it('rejects an order that sells a different amount, or an undecodable transaction', async () => {
    const { conn } = fakeConn()
    const [a] = await quoteSells(fakeJup(async () => order({ inAmount: '999999' })).jup, conn, [req()], USDC_MINT, null)
    expect(a).toMatchObject({ error: 'order_invalid' })
    const [b] = await quoteSells(fakeJup(async () => order({ transaction: 'AAAA' })).jup, conn, [req()], USDC_MINT, null)
    expect(b).toMatchObject({ error: 'order_invalid' })
  })

  it('reports a quote-only order (no transaction) as order_unavailable', async () => {
    const { jup } = fakeJup(async () => order({ transaction: quoteOnlyFixture.transaction ?? '' }))
    const [r] = await quoteSells(jup, fakeConn().conn, [req()], USDC_MINT, null)
    expect(r).toMatchObject({ error: 'order_unavailable' })
  })

  describe('post-state safety', () => {
    const unsafe = async (c: ReturnType<typeof fakeConn>) => {
      const [r] = await quoteSells(fakeJup(async () => order()).jup, c.conn, [req()], USDC_MINT, null)
      expect(r).toEqual({ req: req(), error: 'order_unsafe' })
    }
    const ownerAcct = (lamports: number): Acct => ({ lamports, data: new Uint8Array(0) })
    const tokAcct = (d: Uint8Array): Acct => ({ lamports: 2_039_280, data: d, owner: TOKEN_PROGRAM })

    it('rejects a SOL drain of 1 lamport beyond the fee when no account is created', async () => {
      await unsafe(fakeConn(null, { post: [ownerAcct(1_000_000_000 - 5200 - 1), tokAcct(tokenData({ amount: 4_000_000n }))] }))
    })
    it('allows a SOL decrease of exactly the fee and any increase', async () => {
      for (const l of [1_000_000_000 - 5200, 2_000_000_000]) {
        const c = fakeConn(null, { post: [ownerAcct(l), tokAcct(tokenData({ amount: 4_000_000n }))] })
        const [r] = await quoteSells(fakeJup(async () => order()).jup, c.conn, [req()], USDC_MINT, null)
        expect((r as PlannedTx).via).toBe('jupiter')
      }
    })
    it('rejects the wrong amount debited', async () => {
      await unsafe(fakeConn(null, { post: [ownerAcct(1_000_000_000), tokAcct(tokenData({ amount: 3_000_000n }))] }))
      await unsafe(fakeConn(null, { post: [ownerAcct(1_000_000_000), tokAcct(tokenData({ amount: 5_000_000n }))] }))
    })
    it('rejects a delegate being set', async () => {
      await unsafe(fakeConn(null, { post: [ownerAcct(1_000_000_000), tokAcct(tokenData({ amount: 4_000_000n, delegate: OTHER_KEY.toBytes() }))] }))
    })
    it('rejects a close authority being set', async () => {
      await unsafe(fakeConn(null, { post: [ownerAcct(1_000_000_000), tokAcct(tokenData({ amount: 4_000_000n, closeAuth: OTHER_KEY.toBytes() }))] }))
    })
    it('rejects the token account owner changing', async () => {
      await unsafe(fakeConn(null, { post: [ownerAcct(1_000_000_000), tokAcct(tokenData({ amount: 4_000_000n, owner: OTHER_KEY.toBytes() }))] }))
    })
    it('rejects the token account being closed', async () => {
      await unsafe(fakeConn(null, { post: [ownerAcct(1_000_000_000), null] }))
    })
    it('rejects a missing token account before simulating', async () => {
      const c = fakeConn(null, { pre: [ownerAcct(1_000_000_000), null] })
      await unsafe(c)
      expect(c.simulateTransaction).not.toHaveBeenCalled()
    })
    it('rejects when the simulation returns no post-state', async () => {
      await unsafe(fakeConn(null, { post: null }))
    })
    it('does not check post-state when the simulation failed', async () => {
      const c = fakeConn({ InstructionError: [0, 'Custom'] }, { post: null })
      const [r] = await quoteSells(fakeJup(async () => order()).jup, c.conn, [req()], USDC_MINT, null)
      expect((r as PlannedTx).simulation.ok).toBe(false)
    })
  })

  describe('writable-account guards', () => {
    const OTHER_TOK = Keypair.generate().publicKey
    const sold = (): Acct => ({ lamports: 2_039_280, data: tokenData({ amount: 4_000_000n }), owner: TOKEN_PROGRAM })
    const other = (d: Uint8Array): Acct => ({ lamports: 2_039_280, data: d, owner: TOKEN_PROGRAM })
    const base = tokenData({ amount: 7n })
    const run = async (c: ReturnType<typeof fakeConn>, tx: string) =>
      (await quoteSells(fakeJup(async () => order({ transaction: tx })).jup, c.conn, [req()], USDC_MINT, null))[0]

    function lookupConn(post: Acct, extraPre: Record<string, Acct> = {}) {
      const { tx, table } = makeLookupTx([OTHER_TOK])
      const c = fakeConn(null, {
        tables: [table],
        extraPre: { [OTHER_TOK.toBase58()]: other(base), ...extraPre },
        extraPost: { [OTHER_TOK.toBase58()]: post },
      })
      return { c, tx }
    }

    it('rejects a delegate set on another owner token account behind a lookup table', async () => {
      const { c, tx } = lookupConn(other(tokenData({ amount: 7n, delegate: OTHER_KEY.toBytes() })))
      expect(await run(c, tx)).toEqual({ req: req(), error: 'order_unsafe' })
    })
    it('rejects draining another owner token account', async () => {
      const { c, tx } = lookupConn(other(tokenData({ amount: 6n })))
      expect(await run(c, tx)).toEqual({ req: req(), error: 'order_unsafe' })
    })
    it('rejects closing another owner token account', async () => {
      const { c, tx } = lookupConn(null)
      expect(await run(c, tx)).toEqual({ req: req(), error: 'order_unsafe' })
    })
    it('accepts an increase on another owner token account', async () => {
      const { c, tx } = lookupConn(other(tokenData({ amount: 900n })))
      expect((await run(c, tx) as PlannedTx).via).toBe('jupiter')
      // Owner, sold account, the account behind the lookup table, and the owner's output ATA.
      expect(c.getMultipleAccountsInfo.mock.calls[0][0]).toHaveLength(4)
    })
    const STAKE = 'Stake11111111111111111111111111111111111111'
    const withKey = (key: PublicKey, extra = 0) => {
      const d = new Uint8Array(200 + extra)
      d.set(key.toBytes(), 44)
      return d
    }
    const referencing = (pre: Acct, post: Acct) => lookupConn(post, { [OTHER_TOK.toBase58()]: pre })

    it('rejects a stake account the user controls when its authority changes', async () => {
      const { c, tx } = referencing(
        { lamports: 5, data: withKey(owner), owner: STAKE },
        { lamports: 5, data: withKey(OTHER_KEY), owner: STAKE },
      )
      expect(await run(c, tx)).toEqual({ req: req(), error: 'order_unsafe' })
    })
    it('rejects a nonce-like system account holding the user key when lamports drop', async () => {
      const { c, tx } = referencing(
        { lamports: 1000, data: withKey(owner), owner: SYSTEM },
        { lamports: 10, data: withKey(owner), owner: SYSTEM },
      )
      expect(await run(c, tx)).toEqual({ req: req(), error: 'order_unsafe' })
    })
    it('rejects a mint whose authority is the user when it changes', async () => {
      const { c, tx } = referencing(
        { lamports: 5, data: withKey(owner), owner: TOKEN_PROGRAM },
        { lamports: 5, data: withKey(OTHER_KEY), owner: TOKEN_PROGRAM },
      )
      expect(await run(c, tx)).toEqual({ req: req(), error: 'order_unsafe' })
    })
    it('rejects a reassigned program owner on a user-referencing account', async () => {
      const { c, tx } = referencing(
        { lamports: 5, data: withKey(owner), owner: STAKE },
        { lamports: 5, data: withKey(owner), owner: SYSTEM },
      )
      expect(await run(c, tx)).toEqual({ req: req(), error: 'order_unsafe' })
    })
    it('allows changes to a stake-pool account that does not reference the user', async () => {
      const { c, tx } = referencing(
        { lamports: 5, data: new Uint8Array(200), owner: STAKE },
        { lamports: 1, data: new Uint8Array(200).fill(9), owner: STAKE },
      )
      expect((await run(c, tx) as PlannedTx).via).toBe('jupiter')
    })
    it('rejects delegatedAmount being raised on a delegated user token account', async () => {
      const del = tokenData({ amount: 7n, delegate: OTHER_KEY.toBytes() })
      const raised = del.slice()
      raised[121] = 5 // delegatedAmount at 121..129
      const { c, tx } = referencing(other(del), other(raised))
      expect(await run(c, tx)).toEqual({ req: req(), error: 'order_unsafe' })
    })
    it('rejects a user token account moved to another program owner', async () => {
      const { c, tx } = referencing(other(base), { lamports: 2_039_280, data: base, owner: SYSTEM })
      expect(await run(c, tx)).toEqual({ req: req(), error: 'order_unsafe' })
    })
    it('rejects excess lamports withdrawn from another user token account or the sold one', async () => {
      // e.g. Token-2022 WithdrawExcessLamports signed by the user; the owner's own SOL only pays the fee.
      const { c, tx } = referencing(
        { lamports: 2_039_280 + 1_000_000, data: base, owner: TOKEN_PROGRAM },
        { lamports: 2_039_280, data: base, owner: TOKEN_PROGRAM },
      )
      expect(await run(c, tx)).toEqual({ req: req(), error: 'order_unsafe' })
      const soldExcess = fakeConn(null, {
        pre: [
          { lamports: 1_000_000_000, data: new Uint8Array(0) },
          { lamports: 2_039_280 + 1_000_000, data: tokenData({ amount: 5_000_000n }), owner: TOKEN_PROGRAM },
        ],
      })
      expect(await run(soldExcess, order().transaction)).toEqual({ req: req(), error: 'order_unsafe' })
    })
    it('checks newly created user token accounts for delegate and close authority', async () => {
      const mk = (d: Uint8Array) => {
        const { tx, table } = makeLookupTx([OTHER_TOK])
        return { tx, c: fakeConn(null, { tables: [table], extraPost: { [OTHER_TOK.toBase58()]: other(d) } }) }
      }
      const bad = mk(tokenData({ amount: 900n, delegate: OTHER_KEY.toBytes() }))
      expect(await run(bad.c, bad.tx)).toEqual({ req: req(), error: 'order_unsafe' })
      const bad2 = mk(tokenData({ amount: 900n, closeAuth: OTHER_KEY.toBytes() }))
      expect(await run(bad2.c, bad2.tx)).toEqual({ req: req(), error: 'order_unsafe' })
      const ok = mk(tokenData({ amount: 900n }))
      expect((await run(ok.c, ok.tx) as PlannedTx).via).toBe('jupiter')
    })
    it('rejects reassigning or allocating the owner account', async () => {
      const mkOwner = (post: Acct) =>
        fakeConn(null, {
          post: [post, sold()],
        })
      const assign = mkOwner({ lamports: 1_000_000_000 - 5200, data: new Uint8Array(0), owner: TOKEN_PROGRAM })
      expect(await run(assign, order().transaction)).toEqual({ req: req(), error: 'order_unsafe' })
      const alloc = mkOwner({ lamports: 1_000_000_000 - 5200, data: new Uint8Array(10), owner: SYSTEM })
      expect(await run(alloc, order().transaction)).toEqual({ req: req(), error: 'order_unsafe' })
      const none = fakeConn(null, { pre: [null, other(tokenData({ amount: 5_000_000n }))], post: [{ lamports: 1, data: new Uint8Array(0), owner: TOKEN_PROGRAM }, sold()] })
      const [g] = await quoteSells(fakeJup(async () => order({ gasless: true, transaction: makeGaslessTx() })).jup, none.conn, [req()], USDC_MINT, null)
      expect(g).toEqual({ req: req(), error: 'order_unsafe' })
    })
    it('rejects a sold token account moved to another program owner or with delegatedAmount changed', async () => {
      const moved = fakeConn(null, { post: [{ lamports: 1_000_000_000 - 5200, data: new Uint8Array(0) }, { lamports: 1, data: tokenData({ amount: 4_000_000n }), owner: SYSTEM }] })
      expect(await run(moved, order().transaction)).toEqual({ req: req(), error: 'order_unsafe' })
      const d = tokenData({ amount: 4_000_000n })
      d[121] = 1
      const dm = fakeConn(null, { post: [{ lamports: 1_000_000_000 - 5200, data: new Uint8Array(0) }, other(d)] })
      expect(await run(dm, order().transaction)).toEqual({ req: req(), error: 'order_unsafe' })
    })
    it('rejects a lookup table address that is not a lookup table, and reports RPC errors as network', async () => {
      const { tx } = makeLookupTx([OTHER_TOK])
      const fake = fakeConn()
      const tableKey = (VersionedTransaction.deserialize(Buffer.from(tx, 'base64')).message.addressTableLookups[0].accountKey)
      fake.getAccountInfo.mockResolvedValueOnce({ lamports: 1, data: new Uint8Array(100), owner: new PublicKey(SYSTEM) })
      expect(await run(fake, tx)).toEqual({ req: req(), error: 'order_unsafe' })
      expect(tableKey).toBeDefined()
      const fake2 = fakeConn()
      fake2.getAccountInfo.mockRejectedValueOnce(new Error('rpc'))
      expect(await run(fake2, tx)).toEqual({ req: req(), error: 'network' })
    })
    it('rejects a request whose token account is the owner', async () => {
      const c = fakeConn()
      const { jup, getOrder } = fakeJup(async () => order())
      const bad = req(MINT, { tokenAccount: owner.toBase58() })
      expect((await quoteSells(jup, c.conn, [bad], USDC_MINT, null))[0]).toEqual({ req: bad, error: 'invalid_request' })
      expect(getOrder).not.toHaveBeenCalled()
    })
    it('rejects a priority price without a compute-unit limit before simulating', async () => {
      const c = fakeConn()
      const tx = makeTx(owner, { price: 5_000_000 })
      const [r] = await quoteSells(fakeJup(async () => order({ transaction: tx })).jup, c.conn, [req()], USDC_MINT, null)
      expect(r).toEqual({ req: req(), error: 'order_unsafe' })
      expect(c.simulateTransaction).not.toHaveBeenCalled()
    })
    it('caps the compute-unit limit at the runtime maximum when estimating the fee', async () => {
      // The runtime clamps the limit to 1_400_000: 5000 + ceil(2000 * 1_400_000 / 1e6) = 7800.
      const tx = makeTx(owner, { price: 2000, limit: 4_294_967_295 })
      const withDrop = (drop: number) => fakeConn(null, { post: [{ lamports: 1_000_000_000 - drop, data: new Uint8Array(0) }, sold()] })
      const [a] = await quoteSells(fakeJup(async () => order({ transaction: tx })).jup, withDrop(7800).conn, [req()], USDC_MINT, null)
      expect((a as PlannedTx).estFeeLamports).toBe(7800n)
      // Uncapped, the estimate would be ~8.6M lamports and hide a skim of that size.
      expect(await run(withDrop(7800 + 1_000_000), tx)).toEqual({ req: req(), error: 'order_unsafe' })
    })

    describe('accounts that become user token accounts', () => {
      const START = 1_000_000_000
      const FEE = 5200
      const RENT = 2_039_280
      const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
      const USDC = new PublicKey(USDC_MINT)
      const prefunded = (): Acct => ({ lamports: 1_000_000, data: new Uint8Array(0), owner: SYSTEM })
      /** The owner's associated token address for `mint` under `program`. */
      const ataOf = (program: string, mint = USDC) => getAssociatedTokenAddressSync(mint, owner, false, new PublicKey(program))
      /** A user token account of the output mint (USDC), Initialized unless `state` says otherwise. */
      const outTok = (o: { lamports?: number; state?: number; mint?: PublicKey } = {}): Acct => ({
        lamports: o.lamports ?? RENT,
        data: tokenData({ mint: (o.mint ?? USDC).toBytes(), amount: OUT, state: o.state }),
        owner: TOKEN_PROGRAM,
      })
      // `addr` (default OTHER_TOK) behind a lookup table with the given pre/post state; the owner goes
      // from `ownerPre` (default START) to `ownerPost` lamports.
      const withOwnerPost = (ownerPost: number, pre: Acct, post: Acct, o: { addr?: PublicKey; ownerPre?: number } = {}) => {
        const addr = o.addr ?? OTHER_TOK
        const { tx, table } = makeLookupTx([addr])
        const c = fakeConn(null, {
          tables: [table],
          pre: [
            { lamports: o.ownerPre ?? START, data: new Uint8Array(0) },
            { lamports: RENT, data: tokenData({ amount: 5_000_000n }), owner: TOKEN_PROGRAM },
          ],
          // An explicit null keeps `addr` missing before the swap (it may be the default USDC ATA).
          extraPre: { [addr.toBase58()]: pre },
          extraPost: { [addr.toBase58()]: post },
          post: [{ lamports: ownerPost, data: new Uint8Array(0) }, sold()],
        })
        return { c, tx }
      }
      /** Sells into USDC, so the output ATA is the owner's USDC associated token account. */
      const sellToUsdc = async (c: ReturnType<typeof fakeConn>, tx: string) =>
        (await quoteSells(fakeJup(async () => order({ transaction: tx })).jup, c.conn, [req()], USDC_MINT, null))[0]
      const unsafeResult = { req: req(), error: 'order_unsafe' }

      it('rejects a delegate on a user token account created at a pre-funded address', async () => {
        const { c, tx } = referencing(prefunded(), other(tokenData({ amount: 900n, delegate: OTHER_KEY.toBytes() })))
        expect(await run(c, tx)).toEqual({ req: req(), error: 'order_unsafe' })
      })
      it('rejects an attacker token account handed to the user with its close authority', async () => {
        const pre = other(tokenData({ amount: 0n, owner: OTHER_KEY.toBytes(), closeAuth: OTHER_KEY.toBytes() }))
        const post = other(tokenData({ amount: 900n, closeAuth: OTHER_KEY.toBytes() }))
        const { c, tx } = referencing(pre, post)
        expect(await run(c, tx)).toEqual({ req: req(), error: 'order_unsafe' })
      })
      it('accepts a clean output ATA created at a pre-funded address, owner paying the top-up', async () => {
        const { c, tx } = withOwnerPost(START - FEE - (RENT - 1_000_000), prefunded(), outTok(), { addr: ataOf(TOKEN_PROGRAM) })
        expect(((await sellToUsdc(c, tx)) as PlannedTx).via).toBe('jupiter')
      })
      it('rejects an owner SOL drop of 1 lamport beyond the fee plus output-ATA rent', async () => {
        const addr = ataOf(TOKEN_PROGRAM)
        const fresh = withOwnerPost(START - FEE - RENT - 1, null, outTok(), { addr })
        expect(await sellToUsdc(fresh.c, fresh.tx)).toEqual(unsafeResult)
        // At a pre-funded address only the top-up counts, not the full rent.
        const topUp = withOwnerPost(START - FEE - RENT, prefunded(), outTok(), { addr })
        expect(await sellToUsdc(topUp.c, topUp.tx)).toEqual(unsafeResult)
      })
      it('accepts a clean output ATA funded at exactly its rent from the owner SOL', async () => {
        const { c, tx } = withOwnerPost(START - FEE - RENT, null, outTok(), { addr: ataOf(TOKEN_PROGRAM) })
        expect(((await sellToUsdc(c, tx)) as PlannedTx).via).toBe('jupiter')
      })
      it('accepts a Token-2022 output ATA with extensions at its own rent minimum', async () => {
        // 170 bytes: base, account type 2 (Account), ImmutableOwner (type 7, length 0); rent (128 + 170) * 6960.
        const d = new Uint8Array(170)
        d.set(tokenData({ mint: USDC.toBytes(), amount: 900n }), 0)
        d[165] = 2
        d[166] = 7
        const t22Rent = 2_074_080
        const ata: Acct = { lamports: t22Rent, data: d, owner: TOKEN_2022 }
        const { c, tx } = withOwnerPost(START - FEE - t22Rent, null, ata, { addr: ataOf(TOKEN_2022) })
        expect(((await sellToUsdc(c, tx)) as PlannedTx).via).toBe('jupiter')
      })
      it('rejects owner SOL moved into a frozen new output ATA', async () => {
        const { c, tx } = withOwnerPost(START - FEE - RENT, null, outTok({ state: 2 }), { addr: ataOf(TOKEN_PROGRAM) })
        expect(await sellToUsdc(c, tx)).toEqual(unsafeResult)
      })
      it('rejects owner SOL moved into a new user token account of a different mint', async () => {
        const otherMint = Keypair.generate().publicKey
        // At that mint's own associated address...
        const own = withOwnerPost(START - FEE - RENT, null, outTok({ mint: otherMint }), { addr: ataOf(TOKEN_PROGRAM, otherMint) })
        expect(await sellToUsdc(own.c, own.tx)).toEqual(unsafeResult)
        // ...and with a different mint at the output ATA address (mint check alone).
        const atOut = withOwnerPost(START - FEE - RENT, null, outTok({ mint: otherMint }), { addr: ataOf(TOKEN_PROGRAM) })
        expect(await sellToUsdc(atOut.c, atOut.tx)).toEqual(unsafeResult)
      })
      it('rejects owner SOL moved into a new output-mint token account at a non-ATA address', async () => {
        const { c, tx } = withOwnerPost(START - FEE - RENT, null, outTok(), { addr: OTHER_TOK })
        expect(await sellToUsdc(c, tx)).toEqual(unsafeResult)
      })
      it('rejects an output ATA funded above its rent-exempt minimum from the owner SOL', async () => {
        const extra = 1_000_000_000
        const { c, tx } = withOwnerPost(10 * START - FEE - RENT - extra, null, outTok({ lamports: RENT + extra }), {
          addr: ataOf(TOKEN_PROGRAM),
          ownerPre: 10 * START,
        })
        expect(await sellToUsdc(c, tx)).toEqual(unsafeResult)
      })
      it('does not credit owner SOL moved into a multisig crafted to look like a user token account', async () => {
        // 355-byte Multisig: signers from byte 3 are attacker-chosen, so bytes 32..64 can equal the user's
        // key, the delegate / close-authority tag bytes can be zero and byte 165 can read as "Account".
        const d = new Uint8Array(355)
        d[0] = 1
        d[1] = 11
        d[2] = 1
        d.set(owner.toBytes(), 32)
        d[165] = 2
        d.set(OTHER_KEY.toBytes(), 3 + 32 * 10)
        const skim = 500_000_000
        for (const program of [TOKEN_PROGRAM, 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb']) {
          const multisig: Acct = { lamports: 3_361_680 + skim, data: d, owner: program }
          const { c, tx } = withOwnerPost(START - FEE - 3_361_680 - skim, null, multisig)
          expect(await run(c, tx)).toEqual({ req: req(), error: 'order_unsafe' })
        }
      })
      it('plans a gasless sale for a 0-SOL owner whose output ATA the payer creates', async () => {
        const ata = ataOf(TOKEN_PROGRAM)
        const c = fakeConn(null, {
          pre: [null, { lamports: RENT, data: tokenData({ amount: 5_000_000n }), owner: TOKEN_PROGRAM }],
          post: [null, sold()],
          extraPre: { [ata.toBase58()]: null },
          extraPost: { [ata.toBase58()]: outTok() },
        })
        const gasless = order({ gasless: true, transaction: makeGaslessTx([ata]) })
        const [r] = await quoteSells(fakeJup(async () => gasless).jup, c.conn, [req()], USDC_MINT, null)
        expect((r as PlannedTx).estFeeLamports).toBe(0n)
        expect(c.simulateTransaction.mock.calls[0][1]?.accounts?.addresses).toContain(ata.toBase58())
      })
    })

    describe('Token-2022 extensions on user token accounts', () => {
      const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
      const TRANSFER_FEE_AMOUNT = 2
      const IMMUTABLE_OWNER = 7
      const MEMO_TRANSFER = 8
      const CPI_GUARD = 11
      // Base layout, account-type byte (2 = Account) at 165, then TLV entries: type u16 LE, length u16 LE, value.
      const withExt = (base: Uint8Array, entries: Array<[number, number[]]>) => {
        const d = new Uint8Array(166 + entries.reduce((n, [, v]) => n + 4 + v.length, 0))
        d.set(base, 0)
        d[165] = 2
        let i = 166
        for (const [type, value] of entries) {
          new DataView(d.buffer).setUint16(i, type, true)
          new DataView(d.buffer).setUint16(i + 2, value.length, true)
          d.set(value, i + 4)
          i += 4 + value.length
        }
        return d
      }
      const t22 = (d: Uint8Array): Acct => ({ lamports: 2_074_080, data: d, owner: TOKEN_2022 })
      const fee = (n: number) => [n, 0, 0, 0, 0, 0, 0, 0]
      const unsafeResult = { req: req(), error: 'order_unsafe' }

      it('rejects a CpiGuard-like extension byte flipped on another user token account or the sold one', async () => {
        const ext = (amount: bigint, guard: number) => withExt(tokenData({ amount }), [[IMMUTABLE_OWNER, []], [CPI_GUARD, [guard]]])
        const a = referencing(t22(ext(7n, 0)), t22(ext(7n, 1)))
        expect(await run(a.c, a.tx)).toEqual(unsafeResult)
        const b = fakeConn(null, {
          pre: [{ lamports: 1_000_000_000, data: new Uint8Array(0) }, t22(ext(5_000_000n, 0))],
          post: [{ lamports: 1_000_000_000 - 5200, data: new Uint8Array(0) }, t22(ext(4_000_000n, 1))],
        })
        expect(await run(b, order().transaction)).toEqual(unsafeResult)
      })
      it('rejects a user token account whose data length grows', async () => {
        const pre = withExt(tokenData({ amount: 7n }), [[IMMUTABLE_OWNER, []]])
        const post = withExt(tokenData({ amount: 7n }), [[IMMUTABLE_OWNER, []], [MEMO_TRANSFER, [1]]])
        const { c, tx } = referencing(t22(pre), t22(post))
        expect(await run(c, tx)).toEqual(unsafeResult)
      })
      it('accepts a TransferFeeAmount change on the output account', async () => {
        const pre = withExt(tokenData({ amount: 7n }), [[IMMUTABLE_OWNER, []], [TRANSFER_FEE_AMOUNT, fee(0)], [CPI_GUARD, [0]]])
        const post = withExt(tokenData({ amount: 900n }), [[IMMUTABLE_OWNER, []], [TRANSFER_FEE_AMOUNT, fee(5)], [CPI_GUARD, [0]]])
        const { c, tx } = referencing(t22(pre), t22(post))
        expect(((await run(c, tx)) as PlannedTx).via).toBe('jupiter')
      })
      it('requires every extension byte to stay equal when the TLV does not parse', async () => {
        // TransferFeeAmount, then an entry whose declared length (50) runs past the end of the data.
        const mk = (amount: bigint, withheld: number) => {
          const d = withExt(tokenData({ amount }), [[TRANSFER_FEE_AMOUNT, fee(withheld)], [CPI_GUARD, [0]]])
          new DataView(d.buffer).setUint16(166 + 4 + 8 + 2, 50, true)
          return d
        }
        const { c, tx } = referencing(t22(mk(7n, 0)), t22(mk(900n, 5)))
        expect(await run(c, tx)).toEqual(unsafeResult)
      })
    })

    it('rejects a missing lookup table', async () => {
      const { tx } = makeLookupTx([OTHER_TOK])
      expect(await run(fakeConn(), tx)).toEqual({ req: req(), error: 'order_unsafe' })
    })
    it('rejects more than 64 writable accounts', async () => {
      const { tx, table } = makeLookupTx(Array.from({ length: 65 }, () => Keypair.generate().publicKey))
      expect(await run(fakeConn(null, { tables: [table] }), tx)).toEqual({ req: req(), error: 'order_unsafe' })
    })
    it('reports an RPC failure while reading pre-state as network', async () => {
      const c = fakeConn()
      c.getMultipleAccountsInfo.mockRejectedValueOnce(new Error('boom'))
      expect(await run(c, makeTx(owner))).toEqual({ req: req(), error: 'network' })
    })
    it('plans a gasless sale for an owner with 0 SOL (no account)', async () => {
      const c = fakeConn(null, {
        pre: [null, { lamports: 2_039_280, data: tokenData({ amount: 5_000_000n }), owner: TOKEN_PROGRAM }],
        post: [null, sold()],
      })
      const r = await quoteSells(fakeJup(async () => order({ gasless: true, transaction: makeGaslessTx() })).jup, c.conn, [req()], USDC_MINT, null)
      expect((r[0] as PlannedTx).estFeeLamports).toBe(0n)
    })
    it('ignores gasless when the owner is the fee payer, and caps the fee', async () => {
      const c = fakeConn()
      const [a] = await quoteSells(fakeJup(async () => order({ gasless: true })).jup, c.conn, [req()], USDC_MINT, null)
      expect((a as PlannedTx).estFeeLamports).toBe(5200n)
      // 5000 base + 10_000_000_000 micro-lamports/CU * 1_400_000 CU / 1e6 = 14_000_000_000 lamports
      const hostile = makeTx(owner, { price: 10_000_000_000, limit: 1_400_000 })
      const [b] = await quoteSells(fakeJup(async () => order({ transaction: hostile })).jup, c.conn, [req()], USDC_MINT, null)
      expect(b).toEqual({ req: req(), error: 'order_unsafe' })
      expect(MAX_SELL_FEE_LAMPORTS).toBe(10_000_000n)
    })
  })

  describe('sale proceeds', () => {
    const START = 1_000_000_000
    const FEE = 5200
    const RENT = 2_039_280
    const unsafeResult = { req: req(), error: 'order_unsafe' }
    const soldPost = (): Acct => ({ lamports: RENT, data: tokenData({ amount: 4_000_000n }), owner: TOKEN_PROGRAM })
    const ownerAt = (lamports: number): Acct => ({ lamports, data: new Uint8Array(0) })
    /** Quotes `outAmount` (default the fixture's) and sells into `outputMint` with the given simulated state. */
    const sell = async (
      outputMint: string,
      o: Parameters<typeof fakeConn>[1],
      ord: Partial<JupOrder> = {},
    ) => {
      const c = fakeConn(null, o)
      const [r] = await quoteSells(fakeJup(async () => order(ord)).jup, c.conn, [req()], outputMint, null)
      return { r, c }
    }
    const ok = (r: unknown) => expect((r as PlannedTx).via).toBe('jupiter')

    describe('USDC output: the owner USDC account must gain at least 97 % of the quote', () => {
      const usdcGain = (amount: bigint, preAmount: bigint | null = 0n) => ({
        extraPre: { [USDC_ATA]: preAmount === null ? null : userTok(USDC_MINT, preAmount) },
        extraPost: { [USDC_ATA]: userTok(USDC_MINT, (preAmount ?? 0n) + amount) },
      })

      it('accepts honest proceeds, and reads the USDC account before and after even when it is not writable', async () => {
        const { r, c } = await sell(USDC_MINT, usdcGain(OUT, 7n))
        ok(r)
        // order() writes only the owner and a random account: the USDC account is fetched anyway.
        expect(c.getMultipleAccountsInfo.mock.calls[0][0].map((k) => k.toBase58())).toContain(USDC_ATA)
        expect(c.simulateTransaction.mock.calls[0][1]?.accounts?.addresses).toContain(USDC_ATA)
      })
      it('counts a USDC account missing before the swap as 0', async () => {
        const { r } = await sell(USDC_MINT, usdcGain(OUT, null))
        ok(r)
      })
      it('refuses 96 % of the quote, accepts 97 % and 97.5 %', async () => {
        const quote = { outAmount: '1000000' }
        expect((await sell(USDC_MINT, usdcGain(960_000n), quote)).r).toEqual(unsafeResult)
        expect((await sell(USDC_MINT, usdcGain(969_999n), quote)).r).toEqual(unsafeResult)
        ok((await sell(USDC_MINT, usdcGain(970_000n), quote)).r)
        ok((await sell(USDC_MINT, usdcGain(975_000n), quote)).r)
      })
      it('refuses a sale that pays nothing, or whose USDC account is missing or unreadable after it', async () => {
        expect((await sell(USDC_MINT, usdcGain(0n))).r).toEqual(unsafeResult)
        expect((await sell(USDC_MINT, { extraPre: { [USDC_ATA]: null }, extraPost: { [USDC_ATA]: null } })).r).toEqual(unsafeResult)
        const wrongMint = userTok(Keypair.generate().publicKey.toBase58(), OUT)
        expect((await sell(USDC_MINT, { extraPre: { [USDC_ATA]: null }, extraPost: { [USDC_ATA]: wrongMint } })).r).toEqual(unsafeResult)
        const notToken: Acct = { lamports: RENT, data: new Uint8Array(165), owner: Keypair.generate().publicKey.toBase58() }
        expect((await sell(USDC_MINT, { extraPre: { [USDC_ATA]: null }, extraPost: { [USDC_ATA]: notToken } })).r).toEqual(unsafeResult)
      })
      it('refuses an order whose quoted output is not a whole number', async () => {
        for (const outAmount of ['', 'undefined', '1e6', '-5', '1.5']) {
          expect((await sell(USDC_MINT, {}, { outAmount })).r).toEqual(unsafeResult)
        }
      })
    })

    describe('SOL output: owner lamports gained + fee + new output-account rent + wSOL gained', () => {
      it('accepts honest proceeds paid out as SOL (the wSOL account opened and closed in the swap)', async () => {
        const { r } = await sell(WSOL_MINT, { post: [ownerAt(START - FEE + Number(OUT)), soldPost()] })
        ok(r)
      })
      it('refuses 96 % of the quote, accepts exactly 97 % and 97.5 %, counting the fee the owner paid', async () => {
        // The owner's SOL rises by the payout minus the 5200-lamport fee; without the fee term the
        // exact-97 % case would read as 96.48 %.
        const quote = { outAmount: '1000000' }
        const paid = (lamports: number) => sell(WSOL_MINT, { post: [ownerAt(START - FEE + lamports), soldPost()] }, quote)
        expect((await paid(960_000)).r).toEqual(unsafeResult)
        expect((await paid(969_999)).r).toEqual(unsafeResult)
        ok((await paid(970_000)).r)
        ok((await paid(975_000)).r)
      })
      it('refuses a sale whose SOL proceeds do not cover the fee', async () => {
        // The owner only pays the fee: proceeds are 0.
        expect((await sell(WSOL_MINT, { post: [ownerAt(START - FEE), soldPost()] })).r).toEqual(unsafeResult)
      })
      it('accepts proceeds that land in an existing wSOL account', async () => {
        const { r } = await sell(WSOL_MINT, {
          post: [ownerAt(START - FEE), soldPost()],
          extraPre: { [WSOL_ATA]: userTok(WSOL_MINT, 5n) },
          extraPost: { [WSOL_ATA]: userTok(WSOL_MINT, 5n + OUT, RENT + Number(OUT)) },
        })
        ok(r)
      })
      it('refuses too little landing in an existing wSOL account', async () => {
        const { r } = await sell(WSOL_MINT, {
          post: [ownerAt(START - FEE), soldPost()],
          extraPre: { [WSOL_ATA]: userTok(WSOL_MINT, 5n) },
          extraPost: { [WSOL_ATA]: userTok(WSOL_MINT, 5n + (OUT * 96n) / 100n) },
        })
        expect(r).toEqual(unsafeResult)
      })
      it('credits the rent the owner paid for a new wSOL account left open with the proceeds', async () => {
        // The owner pays the fee and the new account's rent; the proceeds stay wrapped in it.
        const left = (wsol: bigint) =>
          sell(WSOL_MINT, {
            post: [ownerAt(START - FEE - RENT), soldPost()],
            extraPost: { [WSOL_ATA]: userTok(WSOL_MINT, wsol, RENT + Number(wsol)) },
          })
        ok((await left(OUT)).r)
        expect((await left((OUT * 96n) / 100n)).r).toEqual(unsafeResult)
      })
      it('refuses an unreadable wSOL account after the swap', async () => {
        const { r } = await sell(WSOL_MINT, {
          post: [ownerAt(START - FEE + Number(OUT)), soldPost()],
          extraPost: { [WSOL_ATA]: userTok(Keypair.generate().publicKey.toBase58(), 0n) },
        })
        expect(r).toEqual(unsafeResult)
      })
      it('handles a gasless order: no fee is added for the owner', async () => {
        // makeGaslessTx has two signatures, so a wrongly added fee would be 10 000 lamports.
        const quote = { outAmount: '100000', gasless: true, transaction: makeGaslessTx() }
        const gasless = (gain: number) =>
          sell(WSOL_MINT, { pre: [null, { lamports: RENT, data: tokenData({ amount: 5_000_000n }), owner: TOKEN_PROGRAM }], post: [ownerAt(gain), soldPost()] }, quote)
        const paid = await gasless(97_000)
        ok(paid.r)
        expect((paid.r as PlannedTx).estFeeLamports).toBe(0n)
        expect((await gasless(96_999)).r).toEqual(unsafeResult)
      })
    })

    it('does not look at proceeds when the simulation failed', async () => {
      const c = fakeConn({ InstructionError: [0, 'Custom'] }, { post: [ownerAt(START - FEE), soldPost()] })
      const [r] = await quoteSells(fakeJup(async () => order()).jup, c.conn, [req()], WSOL_MINT, null)
      expect((r as PlannedTx).simulation.ok).toBe(false)
    })
  })

  it('keeps a plan with a failed simulation instead of converting it to an error', async () => {
    const { jup } = fakeJup(async () => order())
    const [r] = await quoteSells(jup, fakeConn({ InstructionError: [0, 'Custom'] }).conn, [req()], USDC_MINT, null)
    const plan = r as PlannedTx
    expect(plan.via).toBe('jupiter')
    expect(plan.simulation).toMatchObject({ ok: false, logs: ['log'] })
  })
})

describe('refreshStale', () => {
  const NOW = 1_000_000

  async function planAt(fetchedAt: number): Promise<PlannedTx> {
    const [p] = await quoteSells(fakeJup(async () => order()).jup, fakeConn().conn, [req()], USDC_MINT, 100, () => fetchedAt)
    return p as PlannedTx
  }

  it('re-quotes plans older than the max age with the original request, leaves fresh ones', async () => {
    const stale = await planAt(NOW - 31_000)
    const fresh = await planAt(NOW - 5_000)
    const { jup, getOrder } = fakeJup(async () => order({ requestId: 'new-id' }))
    const out = await refreshStale(jup, fakeConn().conn, [stale, fresh], NOW)
    expect(getOrder).toHaveBeenCalledTimes(1)
    expect(getOrder).toHaveBeenCalledWith({
      inputMint: MINT,
      outputMint: USDC_MINT,
      amount: 1_000_000n,
      taker: owner.toBase58(),
      slippageBps: 100,
    })
    expect(out[0].sell?.tokenAccount).toBe(TOKEN_ACCOUNT)
    expect(out[0].jupiterRequestId).toBe('new-id')
    expect(out[0].orderFetchedAt).toBe(NOW)
    expect(out[0].id).not.toBe(stale.id)
    expect(out[1]).toBe(fresh)
  })

  it('treats exactly ORDER_MAX_AGE_MS as fresh and one ms more as stale', async () => {
    const edge = await planAt(NOW - ORDER_MAX_AGE_MS)
    const over = await planAt(NOW - ORDER_MAX_AGE_MS - 1)
    const { jup, getOrder } = fakeJup(async () => order({ requestId: 'new-id' }))
    const out = await refreshStale(jup, fakeConn().conn, [edge, over], NOW)
    expect(out[0]).toBe(edge)
    expect(out[1]).not.toBe(over)
    expect(getOrder).toHaveBeenCalledTimes(1)
  })

  it('marks the old plan unsendable when the re-quote fails', async () => {
    const stale = await planAt(NOW - 60_000)
    const { jup } = fakeJup(async () => {
      throw new Error('No route')
    })
    const [out] = await refreshStale(jup, fakeConn().conn, [stale], NOW)
    expect(out).toEqual({ ...stale, simulation: { ok: false, error: 'order_failed', logs: [] } })
  })

  it('returns rpc plans and plans without a sell request untouched', async () => {
    const stale = await planAt(NOW - 60_000)
    const rpc: PlannedTx = { ...stale, via: 'rpc' }
    const noSell: PlannedTx = { ...stale, sell: undefined }
    const { jup, getOrder } = fakeJup(async () => order())
    const out = await refreshStale(jup, fakeConn().conn, [rpc, noSell], NOW)
    expect(out[0]).toBe(rpc)
    expect(out[1]).toBe(noSell)
    expect(getOrder).not.toHaveBeenCalled()
  })
})

describe('sellErrorText', () => {
  it('maps every code to English text and falls back to the generic error', () => {
    for (const c of ['invalid_request', 'order_failed', 'order_unavailable', 'order_invalid', 'order_unsafe']) {
      expect(sellErrorText(c)).not.toBe(sellErrorText('nope'))
    }
    expect(sellErrorText('nope')).toBe(en['tx.err.generic'])
    expect(sellErrorText('toString')).toBe(en['tx.err.generic'])
    expect(sellErrorText('network')).toBe(en['tx.err.network'])
  })
})

describe('chunkSells', () => {
  it('splits into groups of SELL_CHUNK', () => {
    expect(chunkSells([1, 2, 3, 4, 5, 6, 7])).toEqual([[1, 2, 3, 4, 5], [6, 7]])
    expect(chunkSells([])).toEqual([])
  })
})
