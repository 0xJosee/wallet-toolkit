'use client'

import { useMemo, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { lamportsToSol, shortAddr } from '@/lib/format'
import { t } from '@/lib/i18n'
import { deactivateStakeAction, withdrawStakeAction } from '@/solana/ops/stake'
import type { StakeRow, WalletScan } from '@/solana/scan/types'
import type { Action } from '@/solana/types'
import { ReviewBar } from './cleanup-tool'

type StakeOp = 'withdraw' | 'deactivate'

const BUILD: Record<StakeOp, (owner: string, s: StakeRow) => Action> = {
  withdraw: withdrawStakeAction,
  deactivate: deactivateStakeAction,
}
const KIND = { withdraw: 'stake-withdraw', deactivate: 'stake-deactivate' } as const

/** The builders throw for a stake account this owner cannot withdraw or deactivate. */
function tryBuild(op: StakeOp, owner: string, s: StakeRow): Action | null {
  try {
    return BUILD[op](owner, s)
  } catch {
    return null
  }
}

const th = 'text-ink-muted px-3 py-2 text-left font-mono text-[11.5px] font-normal tracking-[0.04em] uppercase'
const td = 'px-3 py-2 align-top'
const OPS: StakeOp[] = ['withdraw', 'deactivate']

export function StakeTool({
  scans,
  busy,
  onReview,
}: {
  scans: Map<string, WalletScan>
  busy: boolean
  onReview: (actionsByOwner: Map<string, Action[]>) => void
}) {
  const wallets = useMemo(
    () =>
      [...scans.values()].map((scan) => ({
        owner: scan.owner,
        rows: scan.stakes.map((s) => ({
          s,
          ops: OPS.filter((op) => tryBuild(op, scan.owner, s) !== null),
        })),
      })),
    [scans],
  )
  // Nothing is preselected. Keys: `${op}:${owner}:${stake address}`.
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const keyOf = (op: StakeOp, owner: string, s: StakeRow) => `${op}:${owner}:${s.address}`

  const toggle = (id: string, on: boolean) =>
    setSelected((cur) => {
      const next = new Set(cur)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })

  function actionsByOwner(): Map<string, Action[]> {
    const out = new Map<string, Action[]>()
    for (const { owner, rows } of wallets) {
      const actions = rows.flatMap(({ s, ops }) =>
        ops.filter((op) => selected.has(keyOf(op, owner, s))).flatMap((op) => tryBuild(op, owner, s) ?? []),
      )
      if (actions.length > 0) out.set(owner, actions)
    }
    return out
  }

  const count = wallets.reduce(
    (n, { owner, rows }) => n + rows.reduce((m, { s, ops }) => m + ops.filter((op) => selected.has(keyOf(op, owner, s))).length, 0),
    0,
  )
  const rowCount = wallets.reduce((n, w) => n + w.rows.length, 0)

  return (
    <div className="space-y-5">
      <p className="text-ink-muted max-w-[70ch] text-sm">{t('stake.intro')}</p>
      {rowCount === 0 ? <p className="text-ink-muted text-sm">{t('stake.empty')}</p> : null}
      {wallets.map(({ owner, rows }) =>
        rows.length === 0 ? null : (
          <div key={owner} className="border-rule overflow-x-auto rounded-lg border">
            <table className="w-full border-collapse text-sm">
              <caption className="text-ink-muted px-3 pt-3 text-left font-mono text-[12px]">
                {t('stake.caption', { address: shortAddr(owner) })}
              </caption>
              <thead className="border-rule border-b">
                <tr>
                  <th className={th}>{t('stake.account')}</th>
                  <th className={th}>{t('stake.amount')}</th>
                  <th className={th}>{t('stake.status')}</th>
                  <th className={th}>{t('stake.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ s, ops }) => (
                  <tr key={s.address} data-testid={`stake-${s.address}`} className="border-rule border-b last:border-b-0">
                    <td className={`${td} font-mono text-[12.5px]`} title={s.address}>
                      {shortAddr(s.address)}
                    </td>
                    <td className={`${td} font-mono text-[12.5px]`}>{lamportsToSol(s.lamports)} SOL</td>
                    <td className={td}>
                      <span className="inline-flex flex-wrap gap-1.5">
                        <Badge>{t(`stake.status.${s.status}`)}</Badge>
                        {s.locked ? <Badge tone="brand">{t('stake.locked')}</Badge> : null}
                      </span>
                    </td>
                    <td className={td}>
                      <span className="inline-flex flex-wrap gap-4">
                        {ops.map((op) => (
                          <label key={op} className="inline-flex items-center gap-2 font-mono text-[12.5px]">
                            <Checkbox
                              aria-label={t('action.checkbox', { action: t(`action.${KIND[op]}`), target: shortAddr(s.address) })}
                              checked={selected.has(keyOf(op, owner, s))}
                              disabled={busy}
                              onChange={(e) => toggle(keyOf(op, owner, s), e.currentTarget.checked)}
                            />
                            {t(`action.${KIND[op]}`)}
                          </label>
                        ))}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ),
      )}
      <ReviewBar count={count} disabled={busy || count === 0} onReview={() => onReview(actionsByOwner())} />
    </div>
  )
}
