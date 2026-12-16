'use client'

import { useId, useMemo, useState } from 'react'
import { getAssociatedTokenAddressSync, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from '@solana/spl-token'
import { PublicKey } from '@solana/web3.js'
import { openSettings } from '@/components/settings/settings-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { MAX_SHARED_WALLETS, USDC_MINT, WSOL_MINT } from '@/config/constants'
import { formatUsd, shortAddr } from '@/lib/format'
import { t } from '@/lib/i18n'
import type { SellRequest } from '@/solana/ops/sell'
import type { ClassifiedToken } from '@/solana/scan/types'
import { ReviewBar } from './cleanup-tool'

/** True when the row is the owner's associated token account for its mint and token program. */
export function isOwnerAta(row: ClassifiedToken): boolean {
  try {
    const program = row.program === 'token2022' ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID
    const ata = getAssociatedTokenAddressSync(new PublicKey(row.mint), new PublicKey(row.owner), false, program)
    return ata.toBase58() === row.address
  } catch {
    return false // invalid key, or an owner off the curve that has no ATA
  }
}

/** Priced, unflagged tokens that are not wrapped SOL (that is unwrapped in Cleanup). */
function isPricedToken(row: ClassifiedToken): boolean {
  return (
    (row.category === 'dust' || row.category === 'valuable') &&
    !row.isNative &&
    row.state === 'initialized' &&
    row.rawAmount > 0n &&
    row.usdValue !== null &&
    row.usdValue > 0
  )
}

/**
 * Preselected: dust with a positive value, held in the owner's ATA (Jupiter sells from the ATA, so
 * any other account would fail the order's safety check). Ids are token-account addresses.
 */
export function defaultSellSelection(classified: ClassifiedToken[]): string[] {
  return classified.filter((r) => r.category === 'dust' && isPricedToken(r) && isOwnerAta(r)).map((r) => r.address)
}

const OUTPUTS = { sol: { mint: WSOL_MINT, label: 'sell.outSol' }, usdc: { mint: USDC_MINT, label: 'sell.outUsdc' } } as const
type Output = keyof typeof OUTPUTS

function sellLabel(row: ClassifiedToken): string {
  return `${row.meta?.symbol ?? shortAddr(row.mint)} · ${row.uiAmount} (${formatUsd(row.usdValue)})`
}

const th = 'text-ink-muted px-3 py-2 text-left font-mono text-[11.5px] font-normal tracking-[0.04em] uppercase'
const td = 'px-3 py-2 align-top'

export function SellTool({
  classified,
  busy,
  blocked,
  onReview,
}: {
  classified: Map<string, ClassifiedToken[]>
  busy: boolean
  /** More wallets than the shared Jupiter key allows: an own key is required. */
  blocked: boolean
  onReview: (reqs: SellRequest[], outputMint: string) => void
}) {
  const wallets = useMemo(
    () =>
      [...classified].map(([owner, tokens]) => ({
        owner,
        rows: tokens.filter(isPricedToken).map((row) => ({ row, ata: isOwnerAta(row) })),
      })),
    [classified],
  )
  const [selected, setSelected] = useState(() => new Set(defaultSellSelection([...classified.values()].flat())))
  const [output, setOutput] = useState<Output>('sol')
  const outputMint = OUTPUTS[output].mint
  const radioName = useId()

  const sellable = (r: { row: ClassifiedToken; ata: boolean }) => r.ata && r.row.mint !== outputMint
  const chosen = wallets.flatMap((w) => w.rows).filter((r) => sellable(r) && selected.has(r.row.address))
  const expectedUsd = chosen.reduce((sum, r) => sum + (r.row.usdValue ?? 0), 0)

  const toggle = (id: string, on: boolean) =>
    setSelected((s) => {
      const next = new Set(s)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })

  function requests(): SellRequest[] {
    return chosen.map(({ row }) => ({
      owner: row.owner,
      mint: row.mint,
      tokenAccount: row.address,
      rawAmount: row.rawAmount,
      label: sellLabel(row),
      usdValue: row.usdValue,
    }))
  }

  const rowCount = wallets.reduce((n, w) => n + w.rows.length, 0)

  return (
    <div className="space-y-5">
      <p className="text-ink-muted max-w-[70ch] text-sm">{t('sell.intro')}</p>
      {blocked ? (
        <div
          role="status"
          data-testid="sell-own-key-banner"
          className="border-brand/50 bg-brand-soft flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-md border px-4 py-3 text-sm"
        >
          <span>{t('sell.ownKey', { max: MAX_SHARED_WALLETS })}</span>
          <Button variant="link" onClick={openSettings}>
            {t('sell.ownKeyLink')}
          </Button>
        </div>
      ) : null}

      <fieldset className="flex flex-wrap items-center gap-4">
        <legend className="text-ink-muted float-left mr-2 font-mono text-[12px]">{t('sell.output')}</legend>
        {(Object.keys(OUTPUTS) as Output[]).map((o) => (
          <label key={o} className="inline-flex cursor-pointer items-center gap-2 font-mono text-[12.5px]">
            <input
              type="radio"
              name={radioName}
              value={o}
              checked={output === o}
              disabled={busy}
              onChange={() => setOutput(o)}
              className="accent-brand"
            />
            {t(OUTPUTS[o].label)}
          </label>
        ))}
      </fieldset>

      {rowCount === 0 ? <p className="text-ink-muted text-sm">{t('sell.empty')}</p> : null}
      {wallets.map(({ owner, rows }) =>
        rows.length === 0 ? null : (
          <div key={owner} className="border-rule overflow-x-auto rounded-lg border">
            <table className="w-full border-collapse text-sm">
              <caption className="text-ink-muted px-3 pt-3 text-left font-mono text-[12px]">
                {t('sell.caption', { address: shortAddr(owner) })}
              </caption>
              <thead className="border-rule border-b">
                <tr>
                  <th className={th}>{t('cleanup.token')}</th>
                  <th className={th}>{t('cleanup.balance')}</th>
                  <th className={th}>{t('cleanup.value')}</th>
                  <th className={th}>{t('cleanup.category')}</th>
                  <th className={th}>{t('cleanup.action')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const { row } = r
                  const symbol = row.meta?.symbol ?? shortAddr(row.mint)
                  return (
                    <tr key={row.address} data-testid={`sell-${row.address}`} className="border-rule border-b last:border-b-0">
                      <td className={`${td} max-w-[16ch] truncate font-mono text-[12.5px]`} title={row.mint}>
                        {symbol}
                      </td>
                      <td className={`${td} font-mono text-[12.5px]`}>{row.uiAmount}</td>
                      <td className={`${td} font-mono text-[12.5px]`}>{formatUsd(row.usdValue)}</td>
                      <td className={td}>
                        <Badge>{t(`category.${row.category}`)}</Badge>
                      </td>
                      <td className={td}>
                        {sellable(r) ? (
                          <label className="inline-flex items-center gap-2 font-mono text-[12.5px]">
                            <Checkbox
                              aria-label={t('action.checkbox', { action: t('action.sell'), target: symbol })}
                              checked={selected.has(row.address)}
                              disabled={busy}
                              onChange={(e) => toggle(row.address, e.currentTarget.checked)}
                            />
                            {t('action.sell')}
                          </label>
                        ) : (
                          <span className="text-ink-faint text-[12.5px]">
                            {r.ata ? t('sell.isOutput') : t('sell.notAta')}
                          </span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ),
      )}

      <ReviewBar
        count={chosen.length}
        disabled={busy || blocked || chosen.length === 0}
        onReview={() => onReview(requests(), outputMint)}
      >
        {chosen.length > 0 ? (
          <span data-testid="sell-expected" className="text-ink-muted text-sm">
            {t('sell.expected', { value: formatUsd(expectedUsd), token: t(OUTPUTS[output].label) })}
          </span>
        ) : null}
      </ReviewBar>
    </div>
  )
}
