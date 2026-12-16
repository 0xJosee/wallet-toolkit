'use client'

import { Badge } from '@/components/ui/badge'
import { shortAddr } from '@/lib/format'
import { en, t } from '@/lib/i18n'
import { sellErrorText } from '@/solana/ops/sell'
import { humanizeSimError } from '@/solana/tx/errors'
import type { PlannedTx, TxResult, TxStatus } from '@/solana/types'

/**
 * English text for an error of this plan. rpc plans: `humanizeSimError`. Sell plans: `sellErrorText`
 * for sell codes; the executor's own codes (rejected, outcome unknown, …) still go through
 * `humanizeSimError`, which never echoes a raw error.
 */
export function txErrorText(plan: PlannedTx, error: string, logs: string[] = []): string {
  if (plan.via === 'jupiter') {
    const text = sellErrorText(error)
    if (text !== en['tx.err.generic']) return text
  }
  return humanizeSimError(error, logs)
}

/** Why a plan was not sent or failed: its simulation error, else the error of its result. */
export function planErrorText(plan: PlannedTx, result: TxResult | undefined): string | null {
  if (!plan.simulation.ok) return txErrorText(plan, plan.simulation.error, plan.simulation.logs)
  return result?.error ? txErrorText(plan, result.error) : null
}

const STATUS_TEXT: Record<TxStatus, Parameters<typeof t>[0]> = {
  pending: 'progress.waiting',
  signing: 'progress.signing',
  sent: 'progress.sent',
  confirmed: 'progress.confirmed',
  failed: 'progress.failed',
}

/** Signatures are base58 (64 bytes → 87–88 chars); anything else is not linked. */
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{43,90}$/

export const explorerUrl = (signature: string) => `https://solscan.io/tx/${encodeURIComponent(signature)}`

export function describePlan(plan: PlannedTx): string {
  const [first, ...rest] = plan.actions
  if (!first) return ''
  const head = `${t(`action.${first.kind}`)} ${first.label}`
  return rest.length > 0 ? `${head} ${t('progress.more', { count: rest.length })}` : head
}

export function ProgressList({ plans, results }: { plans: PlannedTx[]; results: TxResult[] }) {
  const byId = new Map(results.map((r) => [r.planId, r]))
  return (
    <ol className="space-y-2">
      {plans.map((plan) => {
        const r = byId.get(plan.id)
        const status = r?.status ?? 'pending'
        const error = status === 'failed' ? planErrorText(plan, r) : null
        const signature = r?.signature && SIGNATURE.test(r.signature) ? r.signature : null
        return (
          <li key={plan.id} data-testid={`progress-${plan.id}`} className="border-rule rounded-md border px-3 py-2 text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="min-w-0 truncate">{describePlan(plan)}</span>
              <Badge tone={status === 'failed' ? 'brand' : 'muted'}>{t(STATUS_TEXT[status])}</Badge>
            </div>
            <div className="text-ink-muted mt-1 flex flex-wrap gap-x-3 font-mono text-[12px]">
              <span>{shortAddr(plan.owner)}</span>
              {signature ? (
                <a href={explorerUrl(signature)} target="_blank" rel="noreferrer">
                  {t('progress.explorer')}
                </a>
              ) : null}
            </div>
            {error ? <p className="text-brand mt-1 text-sm">{error}</p> : null}
          </li>
        )
      })}
    </ol>
  )
}
