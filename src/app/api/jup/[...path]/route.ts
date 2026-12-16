import { matchJupRoute, refuseRequest } from '@/server/allowlist'
import { getServerEnv } from '@/server/env'
import { readCappedBody } from '@/server/read-capped-body'
import { fetchUpstream, proxyAnswer, relay } from '@/server/upstream'

const MAX_POST_BYTES = 16_384
const UPSTREAM = 'https://api.jup.ag/'

type Ctx = { params: Promise<{ path: string[] }> }

async function proxy(request: Request, { params }: Ctx): Promise<Response> {
  const refused = refuseRequest(request)
  if (refused) return proxyAnswer({ error: refused.error }, refused.status)

  const env = getServerEnv()
  if (!env) return proxyAnswer({ error: 'not_configured' }, 503)

  const { path } = await params
  const route = matchJupRoute(request.method, path)
  if (!route) return proxyAnswer({ error: 'not_found' }, 404)

  const headers: Record<string, string> = { 'x-api-key': env.JUPITER_API_KEY }
  const init: RequestInit = { method: request.method, headers }
  if (request.method === 'POST') {
    headers['content-type'] = 'application/json'
    const body = await readCappedBody(request, MAX_POST_BYTES)
    if (body === null) return proxyAnswer({ error: 'too_large' }, 413)
    init.body = body
  }

  const upstream = await fetchUpstream(`${UPSTREAM}${route.upstreamPath}${new URL(request.url).search}`, init)
  if (!upstream.ok) return upstream.answer

  const res = upstream.response
  const out: Record<string, string> = {
    'cache-control': res.ok && route.cacheSeconds > 0 ? `public, s-maxage=${route.cacheSeconds}` : 'no-store',
  }
  const retryAfter = res.headers.get('retry-after')
  if (retryAfter) out['retry-after'] = retryAfter
  return relay(res, out)
}

export const GET = proxy
export const POST = proxy
