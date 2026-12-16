import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as rpcPost } from '@/app/api/sol/rpc/route'
import { GET as jupGet, POST as jupPost } from '@/app/api/jup/[...path]/route'

const HELIUS = 'https://helius.example/?api-key=secret'
const ctx = (...path: string[]) => ({ params: Promise.resolve({ path }) })
const rpcReq = (body: string, headers: Record<string, string> = { 'content-type': 'application/json' }) =>
  new Request('http://localhost/api/sol/rpc', { method: 'POST', body, headers })
const balance = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getBalance', params: ['x'] })
const jupGetReq = (path: string, headers: Record<string, string> = {}) => new Request(`http://localhost/api/jup/${path}`, { headers })
const jupPostReq = (body: string, headers: Record<string, string> = { 'content-type': 'application/json' }) =>
  new Request('http://localhost/api/jup/swap/v2/execute', { method: 'POST', body, headers })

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

const streamed = (size: number, url: string) =>
  new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: new ReadableStream({
      start(c) {
        c.enqueue(new Uint8Array(size).fill(97))
        c.close()
      },
    }),
    duplex: 'half',
  } as RequestInit)

describe('hardening', () => {
  it('forwards only validated fields for duplicate-key bodies', async () => {
    fetchMock.mockResolvedValue(new Response('{}', { status: 200 }))
    const raw = '{"method":"requestAirdrop","method":"getBalance","id":1,"jsonrpc":"2.0","params":[],"extra":1}'
    await rpcPost(rpcReq(raw))
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(sent).toEqual({ jsonrpc: '2.0', id: 1, method: 'getBalance', params: [] })
  })
  it('refuses JSON-RPC batches, even of one call', async () => {
    const call = { jsonrpc: '2.0', id: 1, method: 'getBalance', params: [] }
    for (const batch of [[call], [call, call]]) {
      const res = await rpcPost(rpcReq(JSON.stringify(batch)))
      expect(res.status).toBe(400)
      expect(await res.json()).toMatchObject({ error: 'batch_not_supported' })
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('caps streamed RPC bodies without content-length', async () => {
    const res = await rpcPost(streamed(65_537, 'http://localhost/api/sol/rpc'))
    expect(res.status).toBe(413)
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('caps streamed Jupiter POST bodies', async () => {
    const res = await jupPost(streamed(16_385, 'http://localhost/api/jup/swap/v2/execute'), ctx('swap', 'v2', 'execute'))
    expect(res.status).toBe(413)
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('does not cache non-ok Jupiter responses', async () => {
    fetchMock.mockResolvedValue(new Response('{}', { status: 429, headers: { 'retry-after': '3' } }))
    const res = await jupGet(new Request('http://localhost/api/jup/price/v3?ids=a'), ctx('price', 'v3'))
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('retry-after')).toBe('3')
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

describe('request hygiene (both proxies)', () => {
  // A fresh upstream response per call: a body can be read only once.
  const okUpstream = () =>
    fetchMock.mockImplementation(async () => new Response('{"result":1}', { status: 200, headers: { 'content-type': 'application/json' } }))

  it('refuses a request whose sec-fetch-site is anything but same-origin with 403', async () => {
    for (const site of ['cross-site', 'same-site', 'none']) {
      const rpc = await rpcPost(rpcReq(balance, { 'content-type': 'application/json', 'sec-fetch-site': site }))
      expect(rpc.status).toBe(403)
      expect(await rpc.json()).toEqual({ error: 'cross_site' })
      const get = await jupGet(jupGetReq('price/v3?ids=a', { 'sec-fetch-site': site }), ctx('price', 'v3'))
      expect(get.status).toBe(403)
      const post = await jupPost(jupPostReq('{}', { 'content-type': 'application/json', 'sec-fetch-site': site }), ctx('swap', 'v2', 'execute'))
      expect(post.status).toBe(403)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('accepts the app\'s own requests: same-origin, or no sec-fetch-site at all (curl, server tools)', async () => {
    okUpstream()
    expect((await rpcPost(rpcReq(balance, { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' }))).status).toBe(200)
    expect((await rpcPost(rpcReq(balance))).status).toBe(200)
    expect((await jupGet(jupGetReq('price/v3?ids=a', { 'sec-fetch-site': 'same-origin' }), ctx('price', 'v3'))).status).toBe(200)
    expect((await jupGet(jupGetReq('price/v3?ids=a'), ctx('price', 'v3'))).status).toBe(200)
    expect((await jupPost(jupPostReq('{}', { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' }), ctx('swap', 'v2', 'execute'))).status).toBe(200)
  })
  it('refuses a POST that is not declared JSON with 415 (a no-cors request cannot declare it)', async () => {
    const notJson: Record<string, string>[] = [{}, { 'content-type': 'text/plain' }, { 'content-type': 'application/x-www-form-urlencoded' }, { 'content-type': 'multipart/form-data; boundary=x' }]
    for (const headers of notJson) {
      const rpc = await rpcPost(rpcReq(balance, headers))
      expect(rpc.status).toBe(415)
      expect(rpc.headers.get('content-type')).toBe('application/json')
      expect((await jupPost(jupPostReq('{}', headers), ctx('swap', 'v2', 'execute'))).status).toBe(415)
    }
    expect(fetchMock).not.toHaveBeenCalled()
    okUpstream()
    expect((await rpcPost(rpcReq(balance, { 'content-type': 'application/json; charset=utf-8' }))).status).toBe(200)
    expect((await jupPost(jupPostReq('{}', { 'content-type': 'Application/JSON' }), ctx('swap', 'v2', 'execute'))).status).toBe(200)
  })
  it('always answers with content-type application/json, whatever the upstream says', async () => {
    fetchMock.mockImplementation(async () => new Response('<html>oops</html>', { status: 502, headers: { 'content-type': 'text/html' } }))
    const rpc = await rpcPost(rpcReq(balance))
    expect(rpc.status).toBe(502)
    expect(rpc.headers.get('content-type')).toBe('application/json')
    const jup = await jupGet(jupGetReq('price/v3?ids=a'), ctx('price', 'v3'))
    expect(jup.headers.get('content-type')).toBe('application/json')
    fetchMock.mockImplementation(async () => new Response('{}', { status: 200 }))
    expect((await rpcPost(rpcReq(balance))).headers.get('content-type')).toBe('application/json')
    expect((await jupGet(jupGetReq('price/v3?ids=a'), ctx('price', 'v3'))).headers.get('content-type')).toBe('application/json')
    expect((await jupGet(jupGetReq('swap/v1/quote'), ctx('swap', 'v1', 'quote'))).headers.get('content-type')).toBe('application/json')
  })
  it('does not follow upstream redirects and answers a 3xx with 502', async () => {
    fetchMock.mockImplementation(async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }))
    const rpc = await rpcPost(rpcReq(balance))
    expect(fetchMock.mock.calls[0][1].redirect).toBe('manual')
    expect(rpc.status).toBe(502)
    expect(await rpc.json()).toEqual({ error: 'upstream_redirect' })
    expect(rpc.headers.get('location')).toBeNull()
    const jup = await jupGet(jupGetReq('price/v3?ids=a'), ctx('price', 'v3'))
    expect(fetchMock.mock.calls[1][1].redirect).toBe('manual')
    expect(jup.status).toBe(502)
    expect(jup.headers.get('cache-control')).toBe('no-store')
  })
  it('gives the upstream 20 s and answers a timeout with 504', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    fetchMock.mockRejectedValue(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
    const rpc = await rpcPost(rpcReq(balance))
    expect(rpc.status).toBe(504)
    expect(await rpc.json()).toEqual({ error: 'upstream_timeout' })
    const jup = await jupGet(jupGetReq('price/v3?ids=a'), ctx('price', 'v3'))
    expect(jup.status).toBe(504)
    expect(timeout).toHaveBeenCalledWith(20_000)
    expect(timeout).toHaveBeenCalledTimes(2)
    for (const [, init] of fetchMock.mock.calls) expect(init.signal).toBeInstanceOf(AbortSignal)
    timeout.mockRestore()
  })
  it('streams the upstream body instead of waiting for all of it', async () => {
    // An upstream body that sends one chunk and never ends: a buffering proxy would never answer.
    const endless = () =>
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode('{"result":'))
        },
      })
    fetchMock.mockImplementation(async () => new Response(endless(), { status: 200 }))
    for (const res of [await rpcPost(rpcReq(balance)), await jupGet(jupGetReq('price/v3?ids=a'), ctx('price', 'v3'))]) {
      const reader = (res.body as ReadableStream<Uint8Array>).getReader()
      const { value } = await reader.read()
      expect(new TextDecoder().decode(value)).toBe('{"result":')
      await reader.cancel()
    }
  })
})
