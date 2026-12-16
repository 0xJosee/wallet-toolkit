/** Upper bound for one upstream call, body included. */
export const UPSTREAM_TIMEOUT_MS = 20_000

const NO_STORE = 'no-store'

/** An answer from the proxy itself (JSON, never cached). */
export function proxyAnswer(body: Record<string, unknown>, status: number): Response {
  return Response.json(body, { status, headers: { 'cache-control': NO_STORE } })
}

type Upstream = { ok: true; response: Response } | { ok: false; answer: Response }

/**
 * Calls an upstream without following redirects and with a 20 s limit that also covers reading the
 * body. A network error answers 502, a timeout 504, and a 3xx 502: a redirect never reaches the
 * browser and is never followed with the server's credentials.
 */
export async function fetchUpstream(url: string, init: RequestInit): Promise<Upstream> {
  let response: Response
  try {
    response = await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) })
  } catch (e) {
    // AbortSignal.timeout rejects the fetch with a DOMException named TimeoutError.
    const timedOut = typeof e === 'object' && e !== null && (e as { name?: unknown }).name === 'TimeoutError'
    return {
      ok: false,
      answer: proxyAnswer({ error: timedOut ? 'upstream_timeout' : 'upstream_unreachable' }, timedOut ? 504 : 502),
    }
  }
  if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
    await response.body?.cancel().catch(() => {})
    return { ok: false, answer: proxyAnswer({ error: 'upstream_redirect' }, 502) }
  }
  return { ok: true, response }
}

/**
 * Passes the upstream status and body through as a stream (neither proxy inspects responses, so
 * nothing is buffered), always labelled application/json whatever the upstream claims.
 */
export function relay(upstream: Response, headers: Record<string, string>): Response {
  return new Response(upstream.body, {
    status: upstream.status,
    headers: { ...headers, 'content-type': 'application/json' },
  })
}
