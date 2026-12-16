import type { Page, Route } from '@playwright/test'
import { getAssociatedTokenAddressSync } from '@solana/spl-token'
import { PublicKey } from '@solana/web3.js'

const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'

/** Deterministic, valid base58 address made of 32 identical bytes. */
export const addr = (n: number): string => new PublicKey(new Uint8Array(32).fill(n)).toBase58()

/**
 * The fixture wallet: 2 empty accounts, 1 unpriced token, 1 dust token worth $0.40, 1 valuable token
 * worth $6 and 1 NFT without a collection. Every token account is the owner's associated account.
 */
export const OWNER = addr(1)
export const EMPTY_RENT = 2_039_280

export const MINT = {
  emptyA: addr(11),
  emptyB: addr(12),
  unpriced: addr(13),
  dust: addr(14),
  nft: addr(15),
  valuable: addr(16),
} as const
const PRICES: Record<string, number> = { [MINT.dust]: 0.2, [MINT.valuable]: 3 }

/** Address of the fixture token account for `mint` held by `owner`. */
export const fixtureAccount = (owner: string, mint: keyof typeof MINT): string =>
  getAssociatedTokenAddressSync(new PublicKey(MINT[mint]), new PublicKey(owner)).toBase58()

function tokenAccount(owner: string, mint: keyof typeof MINT, amount: string, decimals: number) {
  const ui = Number(amount) / 10 ** decimals
  return {
    pubkey: fixtureAccount(owner, mint),
    account: {
      executable: false,
      owner: TOKEN_PROGRAM,
      lamports: EMPTY_RENT,
      rentEpoch: 0,
      space: 165,
      data: {
        program: 'spl-token',
        space: 165,
        parsed: {
          type: 'account',
          info: {
            isNative: false,
            mint: MINT[mint],
            owner,
            state: 'initialized',
            tokenAmount: { amount, decimals, uiAmount: ui, uiAmountString: String(ui) },
          },
        },
      },
    },
  }
}

const splAccounts = (owner: string) => [
  tokenAccount(owner, 'emptyA', '0', 6),
  tokenAccount(owner, 'emptyB', '0', 6),
  // Decimals 6 and more than one unit: a 0-decimal single unit would count as a possible NFT instead.
  tokenAccount(owner, 'unpriced', '5000000', 6),
  // 2 units at $0.20 = $0.40.
  tokenAccount(owner, 'dust', '2000000', 6),
  tokenAccount(owner, 'nft', '1', 0),
  // 2 units at $3 = $6.
  tokenAccount(owner, 'valuable', '2000000', 6),
]

/** Image URL of the fixture NFT. `.invalid` never resolves, and mockApis answers it with a 1×1 PNG. */
export const NFT_IMAGE = 'https://nft-images.e2e.invalid/free-mint-1.png'
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
)

const NFT_ASSET = {
  id: MINT.nft,
  interface: 'V1_NFT',
  content: { metadata: { name: 'Free Mint #1' }, links: { image: NFT_IMAGE } },
  grouping: [],
  compression: { compressed: false },
  supply: { edition_number: null },
}

export interface MockOptions {
  /** Owner of the fixture accounts (default OWNER). */
  owner?: string
  /** Owners whose RPC calls answer with a JSON-RPC error. */
  failOwners?: string[]
  /** Every Jupiter request answers 502. */
  jupiterDown?: boolean
  /** The RPC has no DAS: getAssetsByOwner answers with a JSON-RPC error. */
  dasDown?: boolean
  /** SOL balance (lamports) getBalance reports for every wallet (default 0.05 SOL). */
  balance?: number
  /** `err` of every simulateTransaction answer (default null: success). */
  simErr?: unknown
  /** A custom RPC URL (as entered in settings) that gets the same answers as the proxy. */
  rpcUrl?: string
}

type RpcCall = { jsonrpc: '2.0'; id: unknown; method: string; params?: unknown }

function ownerOf(call: RpcCall): string | undefined {
  const p = call.params
  if (call.method === 'getAssetsByOwner') return (p as { ownerAddress?: string }).ownerAddress
  return Array.isArray(p) && typeof p[0] === 'string' ? p[0] : undefined
}

function answer(call: RpcCall, opts: MockOptions): object {
  const ok = (result: unknown) => ({ jsonrpc: '2.0', id: call.id, result })
  const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id: call.id, error: { code, message } })
  const fixtureOwner = opts.owner ?? OWNER
  const owner = ownerOf(call)
  if (owner && opts.failOwners?.includes(owner)) return fail(-32000, 'mock RPC failure')

  switch (call.method) {
    case 'getBalance':
      return ok({ context: { slot: 1 }, value: opts.balance ?? 50_000_000 })
    case 'getTokenAccountsByOwner': {
      const programId = ((call.params as unknown[])[1] as { programId?: string }).programId
      return ok({ context: { slot: 1 }, value: owner === fixtureOwner && programId === TOKEN_PROGRAM ? splAccounts(owner) : [] })
    }
    case 'getProgramAccounts':
      return ok([])
    case 'getEpochInfo':
      return ok({ absoluteSlot: 1000, blockHeight: 900, epoch: 600, slotIndex: 10, slotsInEpoch: 432000, transactionCount: 1 })
    case 'getAssetsByOwner':
      if (opts.dasDown) return fail(-32601, 'Method not found')
      return ok({ total: owner === fixtureOwner ? 1 : 0, limit: 1000, page: 1, items: owner === fixtureOwner ? [NFT_ASSET] : [] })
    case 'getLatestBlockhash':
      return ok({ context: { slot: 1 }, value: { blockhash: addr(200), lastValidBlockHeight: 1_000 } })
    case 'simulateTransaction':
      return ok({
        context: { slot: 1 },
        value: { err: opts.simErr ?? null, logs: [], accounts: null, unitsConsumed: 20_000, returnData: null },
      })
    case 'getPriorityFeeEstimate':
      return ok({ priorityFeeEstimate: 10_000 })
    default:
      return fail(-32601, 'Method not found')
  }
}

/** Answers the same-origin Solana RPC and Jupiter proxies with the fixture wallet. Nothing is ever sent. */
export async function mockApis(page: Page, opts: MockOptions = {}): Promise<void> {
  const rpc = async (route: Route) => {
    const body = route.request().postDataJSON() as RpcCall | RpcCall[]
    const json = Array.isArray(body) ? body.map((c) => answer(c, opts)) : answer(body, opts)
    await route.fulfill({ json })
  }
  await page.route('**/api/sol/rpc', rpc)
  const custom = opts.rpcUrl
  if (custom) await page.route((url) => url.href.startsWith(custom), rpc)

  await page.route(NFT_IMAGE, (route) => route.fulfill({ contentType: 'image/png', body: PNG_1X1 }))

  await page.route('**/api/jup/**', async (route) => {
    if (opts.jupiterDown) return route.fulfill({ status: 502, json: { error: 'upstream_unreachable' } })
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/price/v3')) {
      const ids = url.searchParams.get('ids')?.split(',') ?? []
      const prices = Object.fromEntries(ids.filter((id) => id in PRICES).map((id) => [id, { usdPrice: PRICES[id] }]))
      return route.fulfill({ json: prices })
    }
    if (url.pathname.endsWith('/tokens/v2/search')) {
      const ids = url.searchParams.get('query')?.split(',') ?? []
      const metas = ids.map((id) => ({ id, name: `Token ${id.slice(0, 4)}`, symbol: id.slice(0, 4), icon: null, isVerified: false, audit: {} }))
      return route.fulfill({ json: metas })
    }
    return route.fulfill({ status: 404, json: { error: 'not_found' } })
  })
}
