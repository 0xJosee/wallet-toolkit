'use client'

import { useMemo, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { formatUsd, shortAddr } from '@/lib/format'
import { t } from '@/lib/i18n'
import { burnCloseAction, closeEmptyAction, revokeDelegateAction, unwrapWsolAction } from '@/solana/ops/cleanup'
import type { ClassifiedToken } from '@/solana/scan/types'
import type { Action } from '@/solana/types'

export interface CleanupSelection {
  close: string[]
  burn: string[]
  unwrap: string[]
  revoke: string[]
}

/** The action that removes the account: one per category, none for frozen and NFT accounts. */
type Removal = 'close' | 'burn' | 'unwrap'

const REMOVAL_KIND = { close: 'close-empty', burn: 'burn-close', unwrap: 'unwrap-wsol' } as const

function removalOf(tok: ClassifiedToken): Removal | null {
  switch (tok.category) {
    case 'empty':
      return 'close'
    case 'wsol':
      return 'unwrap'
    case 'unpriced':
    case 'sus':
    case 'dust':
    case 'valuable':
      return 'burn'
    default:
      return null
  }
}

function buildRemoval(kind: Removal, tok: ClassifiedToken, dustUsd: number): Action {
  if (kind === 'close') return closeEmptyAction(tok)
  if (kind === 'unwrap') return unwrapWsolAction(tok)
  return burnCloseAction(tok, dustUsd)
}

/** The builders throw a code Error for an ineligible row; such a row is never offered. */
function tryBuild(build: () => Action): Action | null {
  try {
    return build()
  } catch {
    return null
  }
}

/**
 * Preselected by category: empty → close, wsol → unwrap, unpriced → burn, sus → burn only when it
 * has no price or is worth less than `dustUsd`, and every delegation except on frozen and NFT
 * accounts → revoke. Dust and valuable tokens are never preselected. Ids are token-account addresses.
 */
export function defaultSelection(classified: ClassifiedToken[], dustUsd: number): CleanupSelection {
  const ids = (keep: (tok: ClassifiedToken) => boolean) => classified.filter(keep).map((tok) => tok.address)
  const cheapSus = (tok: ClassifiedToken) => tok.category === 'sus' && (tok.usdValue === null || tok.usdValue < dustUsd)
  return {
    close: ids((tok) => tok.category === 'empty'),
    unwrap: ids((tok) => tok.category === 'wsol'),
    burn: ids((tok) => tok.category === 'unpriced' || cheapSus(tok)),
    revoke: ids(
      (tok) => tok.delegate !== null && tok.category !== 'frozen' && tok.category !== 'nft' && tok.state !== 'frozen',
    ),
  }
}

interface Row {
  tok: ClassifiedToken
  removal: Removal | null
  canRemove: boolean
  canRevoke: boolean
}

type Selected = Record<keyof CleanupSelection, Set<string>>

const th = 'text-ink-muted px-3 py-2 text-left font-mono text-[11.5px] font-normal tracking-[0.04em] uppercase'
const td = 'px-3 py-2 align-top'

export function CleanupTool({
  classified,
  dustUsd,
  busy,
  onReview,
}: {
  classified: Map<string, ClassifiedToken[]>
  dustUsd: number
  busy: boolean
  onReview: (actionsByOwner: Map<string, Action[]>) => void
}) {
  const wallets = useMemo(
    () =>
      [...classified].map(([owner, tokens]) => ({
        owner,
        rows: tokens.map((tok): Row => {
          const removal = removalOf(tok)
          return {
            tok,
            removal,
            canRemove: removal !== null && tryBuild(() => buildRemoval(removal, tok, dustUsd)) !== null,
            canRevoke: tryBuild(() => revokeDelegateAction(tok)) !== null,
          }
        }),
      })),
    [classified, dustUsd],
  )

  const [selected, setSelected] = useState<Selected>(() => {
    const rows = wallets.flatMap((w) => w.rows)
    const removable = new Set(rows.filter((r) => r.canRemove).map((r) => r.tok.address))
    const revocable = new Set(rows.filter((r) => r.canRevoke).map((r) => r.tok.address))
    const d = defaultSelection(rows.map((r) => r.tok), dustUsd)
    return {
      close: new Set(d.close.filter((id) => removable.has(id))),
      burn: new Set(d.burn.filter((id) => removable.has(id))),
      unwrap: new Set(d.unwrap.filter((id) => removable.has(id))),
      revoke: new Set(d.revoke.filter((id) => revocable.has(id))),
    }
  })

  const toggle = (kind: keyof CleanupSelection, id: string, on: boolean) =>
    setSelected((s) => {
      const next = new Set(s[kind])
      if (on) next.add(id)
      else next.delete(id)
      return { ...s, [kind]: next }
    })

  const removing = (r: Row) => r.canRemove && r.removal !== null && selected[r.removal].has(r.tok.address)
  // Closing the account removes its delegation, so a revoke is only built for accounts that stay.
  const revoking = (r: Row) => r.canRevoke && !removing(r) && selected.revoke.has(r.tok.address)

  function actionsByOwner(): Map<string, Action[]> {
    const out = new Map<string, Action[]>()
    for (const { owner, rows } of wallets) {
      const actions: Action[] = []
      for (const r of rows) {
        const { removal, tok } = r
        let built: Action | null = null
        if (removal && removing(r)) built = tryBuild(() => buildRemoval(removal, tok, dustUsd))
        else if (revoking(r)) built = tryBuild(() => revokeDelegateAction(tok))
        if (built) actions.push(built)
      }
      if (actions.length > 0) out.set(owner, actions)
    }
    return out
  }

  const count = wallets.reduce((n, w) => n + w.rows.filter((r) => removing(r) || revoking(r)).length, 0)
  const rowCount = wallets.reduce((n, w) => n + w.rows.length, 0)

  return (
    <div className="space-y-5">
      <p className="text-ink-muted max-w-[70ch] text-sm">{t('cleanup.intro')}</p>
      {rowCount === 0 ? <p className="text-ink-muted text-sm">{t('cleanup.empty')}</p> : null}
      {wallets.map(({ owner, rows }) =>
        rows.length === 0 ? null : (
          <div key={owner} className="border-rule overflow-x-auto rounded-lg border">
            <table className="w-full border-collapse text-sm">
              <caption className="text-ink-muted px-3 pt-3 text-left font-mono text-[12px]">
                {t('cleanup.caption', { address: shortAddr(owner) })}
              </caption>
              <thead className="border-rule border-b">
                <tr>
                  <th className={th}>{t('cleanup.token')}</th>
                  <th className={th}>{t('cleanup.balance')}</th>
                  <th className={th}>{t('cleanup.value')}</th>
                  <th className={th}>{t('cleanup.category')}</th>
                  <th className={th}>{t('cleanup.action')}</th>
                  <th className={th}>{t('cleanup.revoke')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const { tok } = r
                  const symbol = tok.meta?.symbol ?? shortAddr(tok.mint)
                  const kind = r.removal ? REMOVAL_KIND[r.removal] : null
                  return (
                    <tr key={tok.address} data-testid={`token-${tok.address}`} className="border-rule border-b last:border-b-0">
                      <td className={`${td} max-w-[16ch] truncate font-mono text-[12.5px]`} title={tok.mint}>
                        {symbol}
                      </td>
                      <td className={`${td} font-mono text-[12.5px]`}>{tok.uiAmount}</td>
                      <td className={`${td} font-mono text-[12.5px]`}>{formatUsd(tok.usdValue)}</td>
                      <td className={td}>
                        <Badge tone={tok.category === 'valuable' ? 'brand' : 'muted'}>{t(`category.${tok.category}`)}</Badge>
                      </td>
                      <td className={td}>
                        {r.canRemove && r.removal && kind ? (
                          <label className="inline-flex items-center gap-2 font-mono text-[12.5px]">
                            <Checkbox
                              aria-label={t('action.checkbox', { action: t(`action.${kind}`), target: symbol })}
                              checked={removing(r)}
                              disabled={busy}
                              onChange={(e) => toggle(r.removal as Removal, tok.address, e.currentTarget.checked)}
                            />
                            <span className={kind === 'burn-close' ? 'text-brand' : undefined}>{t(`action.${kind}`)}</span>
                          </label>
                        ) : (
                          <span className="text-ink-faint text-[12.5px]">
                            {tok.category === 'nft' ? t('cleanup.nft') : t('cleanup.frozen')}
                          </span>
                        )}
                      </td>
                      <td className={td}>
                        {!r.canRevoke ? null : removing(r) ? (
                          <span className="text-ink-faint text-[12.5px]">{t('cleanup.revokeByClose')}</span>
                        ) : (
                          <label className="inline-flex items-center gap-2 font-mono text-[12.5px]">
                            <Checkbox
                              aria-label={t('action.checkbox', { action: t('action.revoke-delegate'), target: symbol })}
                              checked={revoking(r)}
                              disabled={busy}
                              onChange={(e) => toggle('revoke', tok.address, e.currentTarget.checked)}
                            />
                            {t('action.revoke-delegate')}
                          </label>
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
      <ReviewBar count={count} disabled={busy || count === 0} onReview={() => onReview(actionsByOwner())} />
    </div>
  )
}

export function ReviewBar({
  count,
  disabled,
  onReview,
  children,
}: {
  count: number
  disabled: boolean
  onReview: () => void
  children?: React.ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center gap-4">
      <Button variant="primary" disabled={disabled} onClick={onReview}>
        {t('tools.review')}
      </Button>
      <span className="text-ink-muted font-mono text-[12.5px]">{t('tools.selected', { count })}</span>
      {children}
    </div>
  )
}
