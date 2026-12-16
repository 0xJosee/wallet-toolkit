import { matchJupRoute } from '@/server/allowlist'
import { getServerEnv } from '@/server/env'
import { readCappedBody } from '@/server/read-capped-body'

const MAX_POST_BYTES = 16_384
const UPSTREAM = 'https://api.jup.ag/'

type Ctx = { params: Promise<{ path: string[] }> }

async function proxy(request: Request, { params }: Ctx): Promise<Response> {
  const env = getServerEnv()
  if (!env) return Response.json({ error: 'not_configured' }, { status: 503, headers: { 'cache-control': 'no-store' } })

  const { path } = await params
  const route = matchJupRoute(request.method, path)
  if (!route) return Response.json({ error: 'not_found' }, { status: 404, headers: { 'cache-control': 'no-store' } })

  const headers: Record<string, string> = { 'x-api-key': env.JUPITER_API_KEY }
  const init: RequestInit = { method: request.method, headers }
  if (request.method === 'POST') {
    headers['content-type'] = 'application/json'
    const body = await readCappedBody(request, MAX_POST_BYTES)
    if (body === null) return Response.json({ error: 'too_large' }, { status: 413, headers: { 'cache-control': 'no-store' } })
    init.body = body
  }

  let upstream: Response
  try {
    upstream = await fetch(`${UPSTREAM}${route.upstreamPath}${new URL(request.url).search}`, init)
  } catch {
    return Response.json({ error: 'upstream_unreachable' }, { status: 502, headers: { 'cache-control': 'no-store' } })
  }

  const out: Record<string, string> = {
    'cache-control': upstream.ok && route.cacheSeconds > 0 ? `public, s-maxage=${route.cacheSeconds}` : 'no-store',
  }
  const contentType = upstream.headers.get('content-type')
  if (contentType) out['content-type'] = contentType
  const retryAfter = upstream.headers.get('retry-after')
  if (retryAfter) out['retry-after'] = retryAfter

  return new Response(await upstream.text(), { status: upstream.status, headers: out })
}

export const GET = proxy
export const POST = proxy
