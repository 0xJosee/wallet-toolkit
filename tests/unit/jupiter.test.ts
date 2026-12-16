import { describe, expect, it, vi } from 'vitest'
import { createJupiterClient } from '@/solana/jupiter'
import { DEFAULT_SETTINGS, type Settings } from '@/lib/settings'
import orderFixture from '../fixtures/jup-order.json'
import quoteOnlyFixture from '../fixtures/jup-order-quote-only.json'
import tokensFixture from '../fixtures/jup-tokens.json'

const ORIGIN = 'https://site.test'
const settings = (o: Partial<Settings> = {}): Settings => ({ ...DEFAULT_SETTINGS, jupiterRps: 1000, ...o })
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const mints = (n: number) => Array.from({ length: n }, (_, i) => `M${i}`)

describe('createJupiterClient', () => {
  it('uses the shared proxy without a key', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ M0: { usdPrice: 2, decimals: 6 } }))
    const c = createJupiterClient(settings(), ORIGIN, fetchMock)
    const prices = await c.getPrices(['M0', 'M1'])
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/jup/price/v3?ids='),
      expect.anything(),
    )
    expect(String(fetchMock.mock.calls[0][0]).startsWith(`${ORIGIN}/api/jup/`)).toBe(true)
    expect(prices.get('M0')).toBe(2)
    expect(prices.has('M1')).toBe(false)
  })

  it('uses own key directly with x-api-key', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({}))
    const c = createJupiterClient(settings({ jupiterApiKey: 'k123' }), ORIGIN, fetchMock)
    await c.getPrices(['M0'])
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toMatch(/^https:\/\/api\.jup\.ag\/price\/v3\?ids=/)
    expect(new Headers(init.headers).get('x-api-key')).toBe('k123')
  })

  it('batches prices by 50 and metadata by 100', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => json([]))
    const c = createJupiterClient(settings(), ORIGIN, fetchMock)
    fetchMock.mockImplementationOnce(async () => json({}))
    fetchMock.mockImplementationOnce(async () => json({}))
    fetchMock.mockImplementationOnce(async () => json({}))
    await c.getPrices(mints(120))
    expect(fetchMock).toHaveBeenCalledTimes(3)
    fetchMock.mockClear()
    await c.getTokenMeta(mints(120))
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('maps token metadata (isSus, isVerified null)', async () => {
    const body = [
      { id: 'A', name: 'A', symbol: 'A', icon: 'i', decimals: 6, isVerified: true, audit: { isSus: true } },
      { id: 'B', name: 'B', symbol: 'B', icon: null, decimals: 6, isVerified: null },
    ]
    const fetchMock = vi.fn().mockResolvedValue(json(body))
    const c = createJupiterClient(settings(), ORIGIN, fetchMock)
    const m = await c.getTokenMeta(['A', 'B'])
    expect(m.get('A')).toEqual({ mint: 'A', symbol: 'A', name: 'A', icon: 'i', isSus: true, isVerified: true })
    expect(m.get('B')).toMatchObject({ isSus: false, isVerified: false, icon: null })
  })

  it('maps the real token fixture', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json(tokensFixture))
    const c = createJupiterClient(settings(), ORIGIN, fetchMock)
    const m = await c.getTokenMeta(tokensFixture.map((t) => t.id))
    expect(m.size).toBe(tokensFixture.length)
    expect([...m.values()].every((t) => t.symbol && t.name)).toBe(true)
  })

  it('getOrder maps the real order fixture and omits slippageBps when null', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json(orderFixture))
    const c = createJupiterClient(settings(), ORIGIN, fetchMock)
    const o = await c.getOrder({ inputMint: 'IN', outputMint: 'OUT', amount: 1_000_000n, taker: 'T', slippageBps: null })
    const url = String(fetchMock.mock.calls[0][0])
    expect(url).toContain('/api/jup/swap/v2/order?')
    expect(url).toContain('amount=1000000')
    expect(url).toContain('taker=T')
    expect(url).not.toContain('slippageBps')
    expect(o.transaction).toBe('FAKE_TX_BASE64')
    expect(o.requestId).toBe(orderFixture.requestId)
    expect(o.inAmount).toBe(orderFixture.inAmount)
    expect(o.outAmount).toBe(orderFixture.outAmount)
    expect(o.gasless).toBe(orderFixture.gasless)
    expect(o.priceImpactPct).toBe(orderFixture.priceImpact)
    expect(typeof o.lastValidBlockHeight).toBe('number')
  })

  it('getOrder falls back to priceImpactPct * 100 when priceImpact is absent', async () => {
    const { priceImpact: _omit, ...rest } = orderFixture
    void _omit
    const fetchMock = vi.fn().mockResolvedValue(json(rest))
    const c = createJupiterClient(settings(), ORIGIN, fetchMock)
    const o = await c.getOrder({ inputMint: 'IN', outputMint: 'OUT', amount: 1n, taker: 'T', slippageBps: null })
    expect(o.priceImpactPct).toBe(Number(orderFixture.priceImpactPct) * 100)
  })

  it('getOrder sends slippageBps when set', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json(orderFixture))
    const c = createJupiterClient(settings(), ORIGIN, fetchMock)
    await c.getOrder({ inputMint: 'IN', outputMint: 'OUT', amount: 5n, taker: 'T', slippageBps: 100 })
    expect(String(fetchMock.mock.calls[0][0])).toContain('slippageBps=100')
  })

  it('getOrder throws errorMessage on errorCode', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ ...orderFixture, transaction: '', errorCode: 1, errorMessage: 'Insufficient funds' }))
    const c = createJupiterClient(settings(), ORIGIN, fetchMock)
    await expect(
      c.getOrder({ inputMint: 'IN', outputMint: 'OUT', amount: 1n, taker: 'T', slippageBps: null }),
    ).rejects.toThrow('Insufficient funds')
  })

  it('getOrder throws when transaction is empty or null (quote only)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json(quoteOnlyFixture))
    const c = createJupiterClient(settings(), ORIGIN, fetchMock)
    await expect(
      c.getOrder({ inputMint: 'IN', outputMint: 'OUT', amount: 1n, taker: 'T', slippageBps: null }),
    ).rejects.toThrow()
  })

  it('execute posts signedTransaction and requestId', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ status: 'Success', signature: 'SIG' }))
    const c = createJupiterClient(settings(), ORIGIN, fetchMock)
    const r = await c.execute('SIGNED', 'REQ')
    expect(r).toEqual({ status: 'Success', signature: 'SIG', error: undefined })
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe(`${ORIGIN}/api/jup/swap/v2/execute`)
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ signedTransaction: 'SIGNED', requestId: 'REQ' })
  })

  it('non-ok responses throw', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('nope', { status: 500 }))
    const c = createJupiterClient(settings(), ORIGIN, fetchMock)
    await expect(c.getPrices(['M0'])).rejects.toThrow()
  })
})
