'use client'

import { formatUsd, lamportsToSol } from '@/lib/format'
import { t } from '@/lib/i18n'
import type { Settings } from '@/lib/settings'
import { isNftCandidate } from '@/solana/scan/classify'
import type { ClassifiedToken, WalletScan } from '@/solana/scan/types'
import { useSettings } from '@/state/settings'

export interface SummaryTotals {
  reclaimableLamports: bigint
  dustUsd: number
  dustCount: number
  burnableNfts: number
  delegations: number
  withdrawableStakeLamports: bigint
  /** Scanned wallets whose RPC returned no NFT data (no DAS), so `burnableNfts` is incomplete. */
  walletsWithoutNftData: number
}

/**
 * Dust is the `dust` category under the current threshold: `dust` and `valuable` differ only by
 * `settings.dustUsd`, so a threshold changed after the scan is honoured without rescanning.
 */
function isDust(tok: ClassifiedToken, dustUsd: number): boolean {
  return (tok.category === 'dust' || tok.category === 'valuable') && tok.usdValue !== null && tok.usdValue < dustUsd
}

export function computeSummary(
  classified: Map<string, ClassifiedToken[]>,
  scans: Map<string, WalletScan>,
  settings: Settings,
): SummaryTotals {
  const totals: SummaryTotals = {
    reclaimableLamports: 0n,
    dustUsd: 0,
    dustCount: 0,
    burnableNfts: 0,
    delegations: 0,
    withdrawableStakeLamports: 0n,
    walletsWithoutNftData: 0,
  }
  for (const tokens of classified.values()) {
    for (const tok of tokens) {
      // Rent only from accounts that can be closed as they are: empty ones and wrapped SOL.
      if (tok.category === 'empty') totals.reclaimableLamports += tok.rentLamports
      // A wSOL account's lamports include the wrapped balance, which is the user's SOL and not rent.
      if (tok.category === 'wsol' && tok.rentLamports > tok.rawAmount) {
        totals.reclaimableLamports += tok.rentLamports - tok.rawAmount
      }
      if (isDust(tok, settings.dustUsd)) {
        totals.dustUsd += tok.usdValue!
        totals.dustCount++
      }
    }
  }
  // These need no prices, so they come from the raw scans and survive a price outage.
  for (const scan of scans.values()) {
    if (!scan.dasAvailable) totals.walletsWithoutNftData++
    totals.burnableNfts += scan.nfts.filter(isNftCandidate).length
    totals.delegations += scan.tokens.filter((tok) => tok.delegate !== null).length
    for (const s of scan.stakes) if (s.canWithdraw) totals.withdrawableStakeLamports += s.lamports
  }
  return totals
}

function Card({ id, label, value, hint }: { id: string; label: string; value: string; hint: string }) {
  return (
    <div className="border-rule rounded-lg border p-4">
      <div className="text-ink-muted font-mono text-[11.5px] tracking-[0.04em] uppercase">{label}</div>
      <div data-testid={id} className="mt-2 font-serif text-2xl font-medium tracking-tight">
        {value}
      </div>
      <div data-testid={`${id}-hint`} className="text-ink-muted mt-1 text-sm">
        {hint}
      </div>
    </div>
  )
}

export function Summary({
  scans,
  classified,
  errors,
  globalError,
}: {
  scans: Map<string, WalletScan>
  classified: Map<string, ClassifiedToken[]>
  errors: Map<string, string>
  globalError: string | null
}) {
  const settings = useSettings((s) => s.settings)
  if (scans.size === 0 && errors.size === 0 && !globalError) return null

  const totals = computeSummary(classified, scans, settings)
  // Without prices there are no categories: show "unavailable", never a zero that reads as "nothing to clean".
  const priced = scans.size > 0 && classified.size > 0
  const na = t('summary.unavailable')
  const sol = (l: bigint) => `${lamportsToSol(l)} SOL`
  const counted = scans.size > 0
  // Missing NFT data must not read as "no spam NFTs".
  const nftsKnown = counted && totals.walletsWithoutNftData === 0

  return (
    <section aria-labelledby="summary-title" className="space-y-4">
      <h2 id="summary-title" className="font-serif text-2xl font-medium tracking-tight">
        {t('summary.title')}
      </h2>
      {globalError ? (
        <p role="alert" className="border-brand/50 bg-brand-soft rounded-md border px-4 py-3 text-sm">
          {classified.size === 0 && scans.size > 0 ? t('summary.enrichFailed') : t('summary.scanFailed')}
        </p>
      ) : null}
      {errors.size > 0 ? (
        <p data-testid="summary-wallet-errors" className="text-brand text-sm">
          {t('summary.walletErrors', { count: errors.size })}
        </p>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Card
          id="summary-reclaim"
          label={t('summary.reclaim')}
          value={priced ? sol(totals.reclaimableLamports) : na}
          hint={t('summary.reclaimHint')}
        />
        <Card
          id="summary-dust"
          label={t('summary.dust')}
          value={priced ? formatUsd(totals.dustUsd) : na}
          hint={t('summary.dustHint', { count: priced ? totals.dustCount : na, threshold: formatUsd(settings.dustUsd) })}
        />
        <Card
          id="summary-nfts"
          label={t('summary.nfts')}
          value={nftsKnown ? String(totals.burnableNfts) : na}
          hint={
            totals.walletsWithoutNftData > 0
              ? t('summary.nftsUnavailable', { count: totals.walletsWithoutNftData })
              : t('summary.nftsHint')
          }
        />
        <Card
          id="summary-delegations"
          label={t('summary.delegations')}
          value={counted ? String(totals.delegations) : na}
          hint={t('summary.delegationsHint')}
        />
        <Card
          id="summary-stake"
          label={t('summary.stake')}
          value={counted ? sol(totals.withdrawableStakeLamports) : na}
          hint={t('summary.stakeHint')}
        />
      </div>
    </section>
  )
}
