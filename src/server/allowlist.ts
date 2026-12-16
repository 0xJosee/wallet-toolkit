import bs58 from 'bs58'
import { STAKE_PROGRAM_ID } from '@/config/constants'

export const SOL_RPC_METHODS: ReadonlySet<string> = new Set([
  'getBalance',
  'getAccountInfo',
  'getMultipleAccounts',
  'getTokenAccountsByOwner',
  'getProgramAccounts',
  'getLatestBlockhash',
  'getBlockHeight',
  'getEpochInfo',
  'getSignatureStatuses',
  'sendTransaction',
  'simulateTransaction',
  'getMinimumBalanceForRentExemption',
  'getFeeForMessage',
  'getRecentPrioritizationFees',
  'getPriorityFeeEstimate',
  'getAssetsByOwner',
  'getAsset',
  'getAssetBatch',
])

type Validation = { ok: true } | { ok: false; reason: string }

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function isStakeOwnerMemcmp(filter: unknown): boolean {
  if (!isRecord(filter) || !isRecord(filter.memcmp)) return false
  const { offset, bytes } = filter.memcmp
  if (offset !== 12 && offset !== 44) return false
  if (typeof bytes !== 'string') return false
  try {
    return bs58.decode(bytes).length === 32
  } catch {
    return false
  }
}

function validateCall(call: unknown): Validation {
  if (!isRecord(call)) return { ok: false, reason: 'request must be an object' }
  const { method, params } = call
  if (typeof method !== 'string' || !SOL_RPC_METHODS.has(method)) {
    return { ok: false, reason: `method not allowed: ${String(method)}` }
  }
  if (method === 'getProgramAccounts') {
    const list = Array.isArray(params) ? params : []
    if (list[0] !== STAKE_PROGRAM_ID) {
      return { ok: false, reason: 'getProgramAccounts is only allowed for the stake program' }
    }
    const config = list[1]
    const filters = isRecord(config) ? config.filters : undefined
    const hasOwnerFilter = Array.isArray(filters) && filters.some(isStakeOwnerMemcmp)
    if (!hasOwnerFilter) {
      return { ok: false, reason: 'getProgramAccounts requires a memcmp filter on a stake authority' }
    }
  }
  return { ok: true }
}

/** One JSON-RPC call. Batches are refused: the app never sends one. */
export function validateRpcPayload(body: unknown): Validation {
  if (Array.isArray(body)) return { ok: false, reason: 'batch requests are not supported' }
  return validateCall(body)
}

/**
 * Refusals shared by both proxies, checked before anything else. Browsers send Sec-Fetch-Site on
 * every request; any value but same-origin means another site made the visitor's browser send it
 * (a no-cors POST, an <img> GET), which per-IP limits cannot stop. Without the header (curl,
 * server-side tools) the request goes on, bounded by the firewall. A POST must declare a JSON body,
 * which a no-cors request cannot do.
 */
export function refuseRequest(request: Request): { status: 403 | 415; error: string } | null {
  const site = request.headers.get('sec-fetch-site')
  if (site !== null && site !== 'same-origin') return { status: 403, error: 'cross_site' }
  if (request.method === 'POST') {
    const type = (request.headers.get('content-type') ?? '').trim().toLowerCase()
    if (!type.startsWith('application/json')) return { status: 415, error: 'unsupported_media_type' }
  }
  return null
}

type JupRoute = { method: string; path: string; cacheSeconds: number }

const JUP_ROUTES: readonly JupRoute[] = [
  { method: 'GET', path: 'swap/v2/order', cacheSeconds: 0 },
  { method: 'POST', path: 'swap/v2/execute', cacheSeconds: 0 },
  { method: 'GET', path: 'price/v3', cacheSeconds: 30 },
  { method: 'GET', path: 'tokens/v2/search', cacheSeconds: 3600 },
]

export function matchJupRoute(
  method: string,
  path: string[],
): { upstreamPath: string; cacheSeconds: number } | null {
  const joined = path.join('/')
  const route = JUP_ROUTES.find((r) => r.method === method && r.path === joined)
  return route ? { upstreamPath: route.path, cacheSeconds: route.cacheSeconds } : null
}
