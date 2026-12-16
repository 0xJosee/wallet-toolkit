import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as rpcPost } from '@/app/api/sol/rpc/route'
import { GET as jupGet, POST as jupPost } from '@/app/api/jup/[...path]/route'

const HELIUS = 'https://helius.example/?api-key=secret'
const ctx = (...path: string[]) => ({ params: Promise.resolve({ path }) })
const rpcReq = (body: string) =>
  new Request('http://localhost/api/sol/rpc', { method: 'POST', body, headers: { 'content-type': 'application/json' } })
const balance = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getBalance', params: ['x'] })

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  vi.stubEnv('HELIUS_RPC_URL', HELIUS)
  vi.stubEnv('JUPITER_API_KEY', 'server-key')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('POST /api/sol/rpc', () => {
  it('forwards to Helius and returns the upstream body', async () => {
    fetchMock.mockResolvedValue(new Response('{"result":1}', { status: 200, headers: { 'content-type': 'application/json' } }))
    const res = await rpcPost(rpcReq(balance))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(HELIUS)
    expect(init.method).toBe('POST')
    expect(init.headers['content-type']).toBe('application/json')
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('{"result":1}')
    expect(res.headers.get('cache-control')).toBe('no-store')
  })
  it('rejects bodies over 64 KB with 413', async () => {
    const res = await rpcPost(rpcReq('x'.repeat(65_537)))
    expect(res.status).toBe(413)
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('returns 400 for invalid JSON', async () => {
    const res = await rpcPost(rpcReq('{nope'))
    expect(res.status).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('returns 400 forbidden_method for disallowed methods', async () => {
    const res = await rpcPost(rpcReq(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'requestAirdrop', params: [] })))
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toBe('forbidden_method')
    expect(typeof body.reason).toBe('string')
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('returns 503 when not configured', async () => {
    vi.stubEnv('HELIUS_RPC_URL', '')
    const res = await rpcPost(rpcReq(balance))
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ error: 'not_configured' })
  })
  it('passes through upstream error status', async () => {
    fetchMock.mockResolvedValue(new Response('{"error":"rate"}', { status: 429 }))
    const res = await rpcPost(rpcReq(balance))
    expect(res.status).toBe(429)
  })
})

describe('/api/jup/*', () => {
  it('proxies GET with server key, query string and cache header', async () => {
    fetchMock.mockResolvedValue(new Response('{"a":1}', { status: 200, headers: { 'content-type': 'application/json' } }))
    const req = new Request('http://localhost/api/jup/price/v3?ids=a,b', {
      headers: { 'x-api-key': 'client-key', cookie: 'sid=1' },
    })
    const res = await jupGet(req, ctx('price', 'v3'))
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://api.jup.ag/price/v3?ids=a,b')
    expect(init.method).toBe('GET')
    expect(init.headers['x-api-key']).toBe('server-key')
    expect(JSON.stringify(init.headers)).not.toContain('client-key')
    expect(JSON.stringify(init.headers).toLowerCase()).not.toContain('cookie')
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('{"a":1}')
    expect(res.headers.get('cache-control')).toBe('public, s-maxage=30')
  })
  it('uses no-store for uncached routes', async () => {
    fetchMock.mockResolvedValue(new Response('{}', { status: 200 }))
    const res = await jupGet(new Request('http://localhost/api/jup/swap/v2/order?x=1'), ctx('swap', 'v2', 'order'))
    expect(res.headers.get('cache-control')).toBe('no-store')
  })
  it('forwards POST JSON body', async () => {
    fetchMock.mockResolvedValue(new Response('{"ok":true}', { status: 200 }))
    const req = new Request('http://localhost/api/jup/swap/v2/execute', {
      method: 'POST',
      body: '{"signedTransaction":"abc"}',
      headers: { 'content-type': 'application/json' },
    })
    await jupPost(req, ctx('swap', 'v2', 'execute'))
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://api.jup.ag/swap/v2/execute')
    expect(init.method).toBe('POST')
    expect(init.body).toBe('{"signedTransaction":"abc"}')
    expect(init.headers['content-type']).toBe('application/json')
  })
  it('passes through 429 and Retry-After', async () => {
    fetchMock.mockResolvedValue(new Response('{"e":1}', { status: 429, headers: { 'retry-after': '2', 'content-type': 'application/json' } }))
    const res = await jupGet(new Request('http://localhost/api/jup/price/v3?ids=a'), ctx('price', 'v3'))
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toBe('2')
    expect(res.headers.get('content-type')).toBe('application/json')
  })
  it('returns 404 for routes outside the allowlist', async () => {
    const res = await jupGet(new Request('http://localhost/api/jup/swap/v1/quote'), ctx('swap', 'v1', 'quote'))
    expect(res.status).toBe(404)
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('returns 503 when not configured', async () => {
    vi.stubEnv('JUPITER_API_KEY', '')
    const res = await jupGet(new Request('http://localhost/api/jup/price/v3?ids=a'), ctx('price', 'v3'))
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ error: 'not_configured' })
  })
})
