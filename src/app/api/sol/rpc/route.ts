import { validateRpcPayload } from '@/server/allowlist'
import { getServerEnv } from '@/server/env'

const MAX_BODY_BYTES = 65_536
const NO_STORE = { 'cache-control': 'no-store' }

const json = (body: unknown, status: number) => Response.json(body, { status, headers: NO_STORE })

export async function POST(request: Request): Promise<Response> {
  const env = getServerEnv()
  if (!env) return json({ error: 'not_configured' }, 503)

  const declared = Number(request.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return json({ error: 'too_large' }, 413)
  const text = await request.text()
  if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) return json({ error: 'too_large' }, 413)

  let payload: unknown
  try {
    payload = JSON.parse(text)
  } catch {
    return json({ error: 'invalid_json' }, 400)
  }

  const validation = validateRpcPayload(payload)
  if (!validation.ok) return json({ error: 'forbidden_method', reason: validation.reason }, 400)

  let upstream: Response
  try {
    upstream = await fetch(env.HELIUS_RPC_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: text,
    })
  } catch {
    return json({ error: 'upstream_unreachable' }, 502)
  }

  return new Response(await upstream.text(), {
    status: upstream.status,
    headers: {
      'content-type': upstream.headers.get('content-type') ?? 'application/json',
      ...NO_STORE,
    },
  })
}
