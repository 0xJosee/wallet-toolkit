import type { JupiterClient, TokenMeta } from '@/solana/jupiter'
import { classifyToken } from './classify'
import type { ClassifiedToken, WalletScan } from './types'

function nftMintsFor(scan: WalletScan): Set<string> {
  const mints = new Set<string>()
  for (const n of scan.nfts) {
    if (n.standard === 'nft' || n.standard === 'pnft' || n.standard === 'edition') mints.add(n.id)
  }
  // Without DAS data, any 0-decimal single-unit account might be an NFT: keep it out of the dust-burn path.
  if (!scan.dasAvailable) {
    for (const t of scan.tokens) if (t.decimals === 0 && t.rawAmount === 1n) mints.add(t.mint)
  }
  return mints
}

export async function enrichScans(
  scans: WalletScan[],
  jup: JupiterClient,
  dustUsd: number,
): Promise<Map<string, ClassifiedToken[]>> {
  const nftMintsByOwner = new Map(scans.map((s) => [s.owner, nftMintsFor(s)]))
  const priceMints = new Set<string>()
  const metaMints = new Set<string>()
  for (const s of scans) {
    const nftMints = nftMintsByOwner.get(s.owner)!
    for (const t of s.tokens) {
      if (t.isNative || nftMints.has(t.mint)) continue
      metaMints.add(t.mint)
      if (t.rawAmount > 0n) priceMints.add(t.mint)
    }
  }
  const [prices, metas] = await Promise.all([
    priceMints.size ? jup.getPrices([...priceMints]) : Promise.resolve(new Map<string, number>()),
    metaMints.size ? jup.getTokenMeta([...metaMints]) : Promise.resolve(new Map<string, TokenMeta>()),
  ])
  const out = new Map<string, ClassifiedToken[]>()
  for (const s of scans) {
    const nftMints = nftMintsByOwner.get(s.owner)!
    out.set(
      s.owner,
      s.tokens.map((t) => {
        const skip = t.isNative || nftMints.has(t.mint)
        const usdPrice = skip ? null : (prices.get(t.mint) ?? null)
        const meta = skip ? null : (metas.get(t.mint) ?? null)
        const usdValue =
          usdPrice === null ? null : usdPrice * (Number(t.rawAmount) / 10 ** t.decimals)
        return {
          ...t,
          category: classifyToken(t, usdPrice, meta, nftMints, dustUsd),
          usdPrice,
          usdValue,
          meta,
        }
      }),
    )
  }
  return out
}
