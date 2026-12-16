import {
  ComputeBudgetProgram,
  Keypair,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
  type Connection,
} from '@solana/web3.js'
import { describe, expect, it, vi } from 'vitest'
import { ORDER_MAX_AGE_MS, USDC_MINT, WSOL_MINT } from '@/config/constants'
import type { JupOrder, JupiterClient } from '@/solana/jupiter'
import { chunkSells, quoteSells, refreshStale, type SellRequest } from '@/solana/ops/sell'
import type { PlannedTx } from '@/solana/types'
import orderFixture from '../fixtures/jup-order.json'
import quoteOnlyFixture from '../fixtures/jup-order-quote-only.json'

const owner = Keypair.generate().publicKey
const MINT = Keypair.generate().publicKey.toBase58()
const MINT2 = Keypair.generate().publicKey.toBase58()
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
  rawAmount: BigInt(orderFixture.inAmount),
  label: 'TOK',
  usdValue: 1,
  ...over,
})

function fakeJup(impl: JupiterClient['getOrder']) {
  const getOrder = vi.fn(impl)
  return { jup: { getOrder } as unknown as JupiterClient, getOrder }
}

function fakeConn(err: unknown = null) {
  const simulateTransaction = vi.fn(async (_tx: VersionedTransaction, _cfg?: unknown) => ({
    context: { slot: 1 },
    value: { err, logs: ['log'], unitsConsumed: 5000 },
  }))
  return { conn: { simulateTransaction } as unknown as Connection, simulateTransaction }
}

describe('quoteSells', () => {
  it('builds a jupiter plan, simulates without replacing the blockhash, and asks USDC when requested', async () => {
    const { jup, getOrder } = fakeJup(async () => order())
    const { conn, simulateTransaction } = fakeConn()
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
    })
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
    const { conn } = fakeConn()
    const [g] = await quoteSells(fakeJup(async () => order({ gasless: true })).jup, conn, [req()], WSOL_MINT, null)
    expect((g as PlannedTx).estFeeLamports).toBe(0n)
    const plain = order({ transaction: makeTx(owner) })
    const [n] = await quoteSells(fakeJup(async () => plain).jup, conn, [req()], WSOL_MINT, null)
    expect((n as PlannedTx).estFeeLamports).toBe(5000n)
  })

  it('isolates a failing order, keeps input order, and rejects invalid requests without calling Jupiter', async () => {
    const { jup, getOrder } = fakeJup(async (p) => {
      if (p.inputMint === MINT2) throw new Error('No route')
      return order()
    })
    const { conn } = fakeConn()
    const bad = req(MINT, { rawAmount: 0n })
    const same = req(WSOL_MINT)
    const out = await quoteSells(jup, conn, [req(), req(MINT2), bad, same], WSOL_MINT, null)
    expect((out[0] as PlannedTx).via).toBe('jupiter')
    expect(out[1]).toEqual({ req: req(MINT2), error: 'No route' })
    expect(out[2]).toEqual({ req: bad, error: 'invalid_request' })
    expect(out[3]).toEqual({ req: same, error: 'invalid_request' })
    expect(getOrder).toHaveBeenCalledTimes(2)
  })

  it('falls back to order_failed for an error without a message', async () => {
    const { conn } = fakeConn()
    const [r] = await quoteSells(fakeJup(async () => Promise.reject(new Error(''))).jup, conn, [req()], WSOL_MINT, null)
    expect(r).toMatchObject({ error: 'order_failed' })
  })

  it('rejects an order whose transaction the owner does not sign', async () => {
    const other = Keypair.generate().publicKey
    const { jup } = fakeJup(async () => order({ transaction: makeTx(other) }))
    const { conn, simulateTransaction } = fakeConn()
    const [r] = await quoteSells(jup, conn, [req()], WSOL_MINT, null)
    expect(r).toMatchObject({ error: 'order_invalid' })
    expect(simulateTransaction).not.toHaveBeenCalled()
  })

  it('rejects an order that sells a different amount, or an undecodable transaction', async () => {
    const { conn } = fakeConn()
    const [a] = await quoteSells(fakeJup(async () => order({ inAmount: '999999' })).jup, conn, [req()], WSOL_MINT, null)
    expect(a).toMatchObject({ error: 'order_invalid' })
    const [b] = await quoteSells(fakeJup(async () => order({ transaction: 'AAAA' })).jup, conn, [req()], WSOL_MINT, null)
    expect(b).toMatchObject({ error: 'order_invalid' })
  })

  it('reports a quote-only order (no transaction) as order_unavailable', async () => {
    const { jup } = fakeJup(async () => order({ transaction: quoteOnlyFixture.transaction ?? '' }))
    const [r] = await quoteSells(jup, fakeConn().conn, [req()], WSOL_MINT, null)
    expect(r).toMatchObject({ error: 'order_unavailable' })
  })

  it('keeps a plan with a failed simulation instead of converting it to an error', async () => {
    const { jup } = fakeJup(async () => order())
    const [r] = await quoteSells(jup, fakeConn({ InstructionError: [0, 'Custom'] }).conn, [req()], WSOL_MINT, null)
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
    expect(out).toEqual({ ...stale, simulation: { ok: false, error: 'No route', logs: [] } })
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

describe('chunkSells', () => {
  it('splits into groups of SELL_CHUNK', () => {
    expect(chunkSells([1, 2, 3, 4, 5, 6, 7])).toEqual([[1, 2, 3, 4, 5], [6, 7]])
    expect(chunkSells([])).toEqual([])
  })
})
