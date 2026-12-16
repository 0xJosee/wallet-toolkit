import { validateRpcPayload } from '@/server/allowlist'
import { getServerEnv } from '@/server/env'
import { readCappedBody } from '@/server/read-capped-body'

const MAX_BODY_BYTES = 65_536
const NO_STORE = { 'cache-control': 'no-store' }

const json = (body: unknown, status: number) => Response.json(body, { status, headers: NO_STORE })

// Forward only validated fields so the upstream cannot see anything we did not check.
const pick = (call: unknown) => {
  const { jsonrpc, id, method, params } = call as Record<string, unknown>
  return { jsonrpc, id, method, params }
}

export async function POST(request: Request): Promise<Response> {
  const env = getServerEnv()
  if (!env) return json({ error: 'not_configured' }, 503)

  const text = await readCappedBody(request, MAX_BODY_BYTES)
  if (text === null) return json({ error: 'too_large' }, 413)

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
      body: JSON.stringify(Array.isArray(payload) ? payload.map(pick) : pick(payload)),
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
