import { refuseRequest, validateRpcPayload } from '@/server/allowlist'
import { getServerEnv } from '@/server/env'
import { readCappedBody } from '@/server/read-capped-body'
import { fetchUpstream, proxyAnswer, relay } from '@/server/upstream'

const MAX_BODY_BYTES = 65_536

// Forward only validated fields so the upstream cannot see anything we did not check.
const pick = (call: unknown) => {
  const { jsonrpc, id, method, params } = call as Record<string, unknown>
  return { jsonrpc, id, method, params }
}

export async function POST(request: Request): Promise<Response> {
  const refused = refuseRequest(request)
  if (refused) return proxyAnswer({ error: refused.error }, refused.status)

  const env = getServerEnv()
  if (!env) return proxyAnswer({ error: 'not_configured' }, 503)

  // The request body is validated, so it is read in full, capped.
  const text = await readCappedBody(request, MAX_BODY_BYTES)
  if (text === null) return proxyAnswer({ error: 'too_large' }, 413)

  let payload: unknown
  try {
    payload = JSON.parse(text)
  } catch {
    return proxyAnswer({ error: 'invalid_json' }, 400)
  }
  if (Array.isArray(payload)) return proxyAnswer({ error: 'batch_not_supported' }, 400)

  const validation = validateRpcPayload(payload)
  if (!validation.ok) return proxyAnswer({ error: 'forbidden_method', reason: validation.reason }, 400)

  const upstream = await fetchUpstream(env.HELIUS_RPC_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(pick(payload)),
  })
  if (!upstream.ok) return upstream.answer
  return relay(upstream.response, { 'cache-control': 'no-store' })
}
