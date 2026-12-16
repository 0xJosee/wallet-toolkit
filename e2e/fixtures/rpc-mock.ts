import type { Page } from '@playwright/test'
import { PublicKey } from '@solana/web3.js'

const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'

/** Deterministic, valid base58 address made of 32 identical bytes. */
export const addr = (n: number): string => new PublicKey(new Uint8Array(32).fill(n)).toBase58()

/** The fixture wallet: 2 empty accounts, 1 unpriced token, 1 dust token worth $0.40, 1 NFT without a collection. */
export const OWNER = addr(1)
export const EMPTY_RENT = 2_039_280

const MINT = { emptyA: addr(11), emptyB: addr(12), unpriced: addr(13), dust: addr(14), nft: addr(15) }
const DUST_PRICE = 0.2

function tokenAccount(n: number, mint: string, amount: string, decimals: number) {
  const ui = Number(amount) / 10 ** decimals
  return {
    pubkey: addr(n),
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
            mint,
            owner: OWNER,
            state: 'initialized',
            tokenAmount: { amount, decimals, uiAmount: ui, uiAmountString: String(ui) },
          },
        },
      },
    },
  }
}

const SPL_ACCOUNTS = [
  tokenAccount(21, MINT.emptyA, '0', 6),
  tokenAccount(22, MINT.emptyB, '0', 6),
  // Decimals 6 and more than one unit: a 0-decimal single unit would count as a possible NFT instead.
  tokenAccount(23, MINT.unpriced, '5000000', 6),
  // 2 units at $0.20 = $0.40.
  tokenAccount(24, MINT.dust, '2000000', 6),
  tokenAccount(25, MINT.nft, '1', 0),
]

const NFT_ASSET = {
  id: MINT.nft,
  interface: 'V1_NFT',
  content: { metadata: { name: 'Free Mint #1' }, links: {} },
  grouping: [],
  compression: { compressed: false },
  supply: { edition_number: null },
}

export interface MockOptions {
  /** Owners whose RPC calls answer with a JSON-RPC error. */
  failOwners?: string[]
  /** Every Jupiter request answers 502. */
  jupiterDown?: boolean
  /** The RPC has no DAS: getAssetsByOwner answers with a JSON-RPC error. */
  dasDown?: boolean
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
  const owner = ownerOf(call)
  if (owner && opts.failOwners?.includes(owner)) return fail(-32000, 'mock RPC failure')

  switch (call.method) {
    case 'getBalance':
      return ok({ context: { slot: 1 }, value: 50_000_000 })
    case 'getTokenAccountsByOwner': {
      const programId = ((call.params as unknown[])[1] as { programId?: string }).programId
      return ok({ context: { slot: 1 }, value: owner === OWNER && programId === TOKEN_PROGRAM ? SPL_ACCOUNTS : [] })
    }
    case 'getProgramAccounts':
      return ok([])
    case 'getEpochInfo':
      return ok({ absoluteSlot: 1000, blockHeight: 900, epoch: 600, slotIndex: 10, slotsInEpoch: 432000, transactionCount: 1 })
    case 'getAssetsByOwner':
      if (opts.dasDown) return fail(-32601, 'Method not found')
      return ok({ total: owner === OWNER ? 1 : 0, limit: 1000, page: 1, items: owner === OWNER ? [NFT_ASSET] : [] })
    default:
      return fail(-32601, 'Method not found')
  }
}

/** Answers the same-origin Solana RPC and Jupiter proxies with the fixture wallet. */
export async function mockApis(page: Page, opts: MockOptions = {}): Promise<void> {
  await page.route('**/api/sol/rpc', async (route) => {
    const body = route.request().postDataJSON() as RpcCall | RpcCall[]
    const json = Array.isArray(body) ? body.map((c) => answer(c, opts)) : answer(body, opts)
    await route.fulfill({ json })
  })

  await page.route('**/api/jup/**', async (route) => {
    if (opts.jupiterDown) return route.fulfill({ status: 502, json: { error: 'upstream_unreachable' } })
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/price/v3')) {
      const ids = url.searchParams.get('ids')?.split(',') ?? []
      const prices = Object.fromEntries(ids.filter((id) => id === MINT.dust).map((id) => [id, { usdPrice: DUST_PRICE }]))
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
