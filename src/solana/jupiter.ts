import type { Settings } from '@/lib/settings'
import { createRateLimiter, fetchWithRetry } from '@/lib/rate-limit'

export interface JupOrder {
  transaction: string
  requestId: string
  lastValidBlockHeight: number
  inAmount: string
  outAmount: string
  /** Price impact in percent (e.g. -0.05 means -0.05 %); negative = worse for the taker. */
  priceImpactPct: number | null
  gasless: boolean
}

export interface TokenMeta {
  mint: string
  symbol: string
  name: string
  icon: string | null
  isSus: boolean
  isVerified: boolean
}

export interface JupiterClient {
  getOrder(p: {
    inputMint: string
    outputMint: string
    amount: bigint
    taker: string
    slippageBps: number | null
  }): Promise<JupOrder>
  execute(
    signedTx: string,
    requestId: string,
  ): Promise<{ status: 'Success' | 'Failed'; signature?: string; error?: string }>
  getPrices(mints: string[]): Promise<Map<string, number>>
  getTokenMeta(mints: string[]): Promise<Map<string, TokenMeta>>
}

const PRICE_BATCH = 50
const META_BATCH = 100

function chunk<T>(arr: T[], n: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n))
  return out
}

export function createJupiterClient(
  s: Settings,
  origin: string,
  fetchImpl?: typeof fetch,
): JupiterClient {
  const base = s.jupiterApiKey ? 'https://api.jup.ag' : `${origin}/api/jup`
  const limiter = createRateLimiter({ rps: s.jupiterRps, concurrency: 1 })
  const headers: Record<string, string> = {}
  if (s.jupiterApiKey) headers['x-api-key'] = s.jupiterApiKey

  const request = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
    const res = await fetchWithRetry(
      limiter,
      `${base}/${path}`,
      { ...init, headers: { ...headers, ...(init.headers as Record<string, string> | undefined) } },
      { fetchImpl },
    )
    if (!res.ok) throw new Error(`Jupiter HTTP ${res.status}`)
    return (await res.json()) as T
  }

  return {
    async getOrder(p) {
      const q = new URLSearchParams({
        inputMint: p.inputMint,
        outputMint: p.outputMint,
        amount: p.amount.toString(),
        taker: p.taker,
      })
      if (p.slippageBps !== null) q.set('slippageBps', String(p.slippageBps))
      const r = await request<Record<string, unknown>>(`swap/v2/order?${q}`)
      const tx = r.transaction
      if (r.errorCode || typeof tx !== 'string' || tx === '') {
        throw new Error(String(r.errorMessage ?? 'Jupiter returned no transaction'))
      }
      const toNum = (v: unknown) => (v === undefined || v === null || v === '' ? NaN : Number(v))
      const pct = toNum(r.priceImpact)
      const impactNum = Number.isFinite(pct) ? pct : toNum(r.priceImpactPct) * 100
      const lvbh = Number(r.lastValidBlockHeight)
      return {
        transaction: tx,
        requestId: String(r.requestId),
        lastValidBlockHeight: Number.isFinite(lvbh) ? lvbh : 0,
        inAmount: String(r.inAmount),
        outAmount: String(r.outAmount),
        priceImpactPct: Number.isFinite(impactNum) ? impactNum : null,
        gasless: Boolean(r.gasless),
      }
    },

    async execute(signedTx, requestId) {
      const r = await request<{ status: 'Success' | 'Failed'; signature?: string; error?: string }>(
        'swap/v2/execute',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ signedTransaction: signedTx, requestId }),
        },
      )
      return { status: r.status, signature: r.signature, error: r.error }
    },

    async getPrices(mints) {
      const out = new Map<string, number>()
      for (const part of chunk(mints, PRICE_BATCH)) {
        const r = await request<Record<string, { usdPrice?: number } | null>>(
          `price/v3?ids=${part.join(',')}`,
        )
        for (const [mint, v] of Object.entries(r)) {
          if (v && typeof v.usdPrice === 'number') out.set(mint, v.usdPrice)
        }
      }
      return out
    },

    async getTokenMeta(mints) {
      const out = new Map<string, TokenMeta>()
      for (const part of chunk(mints, META_BATCH)) {
        const r = await request<
          Array<{
            id: string
            name: string
            symbol: string
            icon?: string | null
            isVerified?: boolean | null
            audit?: { isSus?: boolean }
          }>
        >(`tokens/v2/search?query=${part.join(',')}`)
        for (const t of r) {
          out.set(t.id, {
            mint: t.id,
            symbol: t.symbol,
            name: t.name,
            icon: t.icon ?? null,
            isSus: Boolean(t.audit?.isSus),
            isVerified: t.isVerified === true,
          })
        }
      }
      return out
    },
  }
}
