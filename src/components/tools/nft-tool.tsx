'use client'

import { useMemo, useState } from 'react'
import Image from 'next/image'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { shortAddr } from '@/lib/format'
import { t } from '@/lib/i18n'
import { burnNftAction } from '@/solana/ops/nft'
import { isNftCandidate } from '@/solana/scan/classify'
import type { NftRow, WalletScan } from '@/solana/scan/types'
import type { Action } from '@/solana/types'
import { ReviewBar } from './cleanup-tool'

const keyOf = (n: NftRow) => `${n.owner}:${n.id}`

/** burnNftAction throws for NFTs it cannot burn (editions, compressed, missing token account). */
function tryBurn(n: NftRow): Action | null {
  try {
    return burnNftAction(n)
  } catch {
    return null
  }
}

function collectionText(n: NftRow): string {
  if (n.collection === null) return t('nft.noCollection')
  if (n.collectionVerified === true) return t('nft.verified')
  if (n.collectionVerified === false) return t('nft.unverified')
  return t('nft.unknown')
}

function notBurnableText(n: NftRow): string {
  if (n.standard === 'edition') return t('nft.notBurnable.edition')
  if (n.standard === 'cnft') return t('nft.notBurnable.cnft')
  return t('nft.notBurnable')
}

/** Only https and inline images: anything else would be blocked by the CSP or is not an image. */
const imageSrc = (n: NftRow) => (n.image && /^(https:\/\/|data:image\/)/i.test(n.image) ? n.image : null)

export function NftTool({
  scans,
  busy,
  showImages,
  onShowImagesChange,
  onReview,
}: {
  scans: Map<string, WalletScan>
  busy: boolean
  /** Off by default: an image URL points at a server of the NFT creator's choosing. */
  showImages: boolean
  onShowImagesChange: (on: boolean) => void
  onReview: (actionsByOwner: Map<string, Action[]>) => void
}) {
  const wallets = useMemo(
    () =>
      [...scans.values()].map((s) => ({
        owner: s.owner,
        dasAvailable: s.dasAvailable,
        items: s.nfts.map((n) => ({ n, burnable: tryBurn(n) !== null })),
      })),
    [scans],
  )
  const [selected, setSelected] = useState<Set<string>>(() => new Set())

  const items = wallets.flatMap((w) => w.items)
  const chosen = items.filter((i) => i.burnable && selected.has(keyOf(i.n)))

  const toggle = (id: string, on: boolean) =>
    setSelected((s) => {
      const next = new Set(s)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })

  const selectCandidates = () =>
    setSelected((s) => new Set([...s, ...items.filter((i) => i.burnable && isNftCandidate(i.n)).map((i) => keyOf(i.n))]))

  function actionsByOwner(): Map<string, Action[]> {
    const out = new Map<string, Action[]>()
    for (const { n } of chosen) {
      const action = tryBurn(n)
      if (action) out.set(n.owner, [...(out.get(n.owner) ?? []), action])
    }
    return out
  }

  return (
    <div className="space-y-5">
      <p className="text-ink-muted max-w-[70ch] text-sm">{t('nft.intro')}</p>
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <Button onClick={selectCandidates} disabled={busy || items.length === 0}>
            {t('nft.selectSpam')}
          </Button>
          <label className="inline-flex items-center gap-2 font-mono text-[12.5px]">
            <Checkbox
              checked={showImages}
              aria-describedby="nft-images-hint"
              onChange={(e) => onShowImagesChange(e.currentTarget.checked)}
            />
            {t('nft.showImages')}
          </label>
        </div>
        <p id="nft-images-hint" className="text-ink-faint text-[12.5px]">
          {t('nft.showImagesHint')}
        </p>
      </div>
      {items.length === 0 && wallets.every((w) => w.dasAvailable) ? (
        <p className="text-ink-muted text-sm">{t('nft.empty')}</p>
      ) : null}
      {wallets.map((w) =>
        w.items.length === 0 && w.dasAvailable ? null : (
          <section key={w.owner} className="space-y-3">
            <h3 className="text-ink-muted font-mono text-[12px]">{t('tools.walletHeading', { address: shortAddr(w.owner) })}</h3>
            {w.dasAvailable ? null : <p className="text-brand text-sm">{t('nft.unavailable')}</p>}
            <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {w.items.map(({ n, burnable }) => {
                // Hidden images are not rendered at all, so the browser makes no request for them.
                const src = showImages ? imageSrc(n) : null
                const name = n.name || t('nft.untitled')
                return (
                  <li
                    key={n.id}
                    data-testid={`nft-${n.id}`}
                    className={`border-rule rounded-lg border p-3 ${burnable ? '' : 'opacity-50'}`}
                  >
                    <div className="bg-brand-soft mb-2 aspect-square overflow-hidden rounded-md">
                      {showImages ? null : (
                        <div
                          data-testid="nft-placeholder"
                          className="border-rule bg-paper text-ink-faint flex size-full items-center justify-center rounded-md border font-mono text-[11.5px]"
                        >
                          {t('nft.imageHidden')}
                        </div>
                      )}
                      {src ? (
                        <Image
                          src={src}
                          alt={name}
                          width={240}
                          height={240}
                          unoptimized
                          referrerPolicy="no-referrer"
                          className="size-full object-cover"
                        />
                      ) : null}
                    </div>
                    <div className="truncate font-serif text-base" title={name}>
                      {name}
                    </div>
                    <div className="text-ink-muted mt-1 flex flex-wrap items-center gap-1.5 text-[12.5px]">
                      <Badge tone={n.collectionVerified === true ? 'brand' : 'muted'}>{collectionText(n)}</Badge>
                      {n.collection ? (
                        <span className="font-mono" title={n.collection}>
                          {shortAddr(n.collection)}
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-2">
                      {burnable ? (
                        <label className="inline-flex items-center gap-2 font-mono text-[12.5px]">
                          <Checkbox
                            aria-label={t('action.checkbox', { action: t('action.burn-nft'), target: name })}
                            checked={selected.has(keyOf(n))}
                            disabled={busy}
                            onChange={(e) => toggle(keyOf(n), e.currentTarget.checked)}
                          />
                          <span className="text-brand">{t('action.burn-nft')}</span>
                        </label>
                      ) : (
                        <span className="text-ink-faint text-[12.5px]">{notBurnableText(n)}</span>
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>
          </section>
        ),
      )}
      <ReviewBar count={chosen.length} disabled={busy || chosen.length === 0} onReview={() => onReview(actionsByOwner())} />
    </div>
  )
}
