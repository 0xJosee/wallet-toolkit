import { Connection } from '@solana/web3.js'
import type { Settings } from '@/lib/settings'
import { createRateLimiter, fetchWithRetry } from '@/lib/rate-limit'

const RPS = 8
const CONCURRENCY = 4

const limiters = new WeakMap<Connection, ReturnType<typeof createRateLimiter>>()

export function makeConnection(s: Settings, origin: string): Connection {
  const url = s.customSolRpc ?? `${origin}/api/sol/rpc`
  const limiter = createRateLimiter({ rps: RPS, concurrency: CONCURRENCY })
  const conn = new Connection(url, {
    commitment: 'confirmed',
    fetch: ((input: RequestInfo | URL, init?: RequestInit) =>
      fetchWithRetry(limiter, input, init)) as typeof fetch,
  })
  limiters.set(conn, limiter)
  return conn
}

export async function rpcCall<T>(conn: Connection, method: string, params: unknown): Promise<T> {
  const limiter = limiters.get(conn) ?? createRateLimiter({ rps: RPS, concurrency: CONCURRENCY })
  const res = await fetchWithRetry(limiter, conn.rpcEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  if (!res.ok) throw new Error(`RPC HTTP ${res.status}`)
  const body = (await res.json()) as { result?: T; error?: { code?: number; message?: string } }
  if (body.error) {
    throw Object.assign(new Error(body.error.message ?? 'RPC error'), { code: body.error.code })
  }
  return body.result as T
}
