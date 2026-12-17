'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { USDC_MINT, WSOL_MINT } from '@/config/constants'
import { canSign, isSendable, type RunApi } from '@/hooks/use-run'
import { lamportsToSol, rawToUi, shortAddr } from '@/lib/format'
import { t } from '@/lib/i18n'
import { sellErrorText } from '@/solana/ops/sell'
import type { SolSigner } from '@/solana/signer'
import { humanizeSimError } from '@/solana/tx/errors'
import { selectRetryActions } from '@/solana/tx/execute'
import type { Action, PlannedTx } from '@/solana/types'
import { ProgressList, txErrorText } from './progress-list'
import { isBurnConfirmed, TypedConfirm } from './typed-confirm'

type SignerFor = (address: string) => SolSigner | null

const OUTPUT_TOKENS: Record<string, { symbol: string; decimals: number }> = {
  [WSOL_MINT]: { symbol: 'SOL', decimals: 9 },
  [USDC_MINT]: { symbol: 'USDC', decimals: 6 },
}
/** Price impact (percent, negative = worse) beyond which a quote is highlighted. */
const IMPACT_WARN_PCT = -5

const isBurn = (a: Action) => a.kind === 'burn-close' || a.kind === 'burn-nft'
const sum = (values: bigint[]) => values.reduce((a, b) => a + b, 0n)
const sol = (lamports: bigint, estimate = false) => `${estimate ? '≈ ' : ''}${lamportsToSol(lamports)} SOL`

/** Jupiter's outAmount in the output token's units; null when it is not a plain integer. */
function outAmount(raw: string, outputMint: string): { amount: string; symbol: string } | null {
  const token = OUTPUT_TOKENS[outputMint]
  if (!token || !/^\d+$/.test(raw)) return null
  return { amount: rawToUi(BigInt(raw), token.decimals), symbol: token.symbol }
}

/** SOL returned by the plans given (pass only the ones that will be sent). */
function reclaimOf(plans: PlannedTx[]): { lamports: bigint; estimate: boolean } {
  const actions = plans.flatMap((p) => p.actions)
  return { lamports: sum(actions.map((a) => a.reclaimLamports)), estimate: actions.some((a) => a.reclaimIsEstimate) }
}

function ActionLine({ action }: { action: Action }) {
  const burn = isBurn(action)
  return (
    <li data-testid={`action-${action.id}`} className={burn ? 'text-brand' : undefined}>
      <span className={burn ? 'text-brand font-medium' : 'font-medium'}>{t(`action.${action.kind}`)}</span>{' '}
      <span className="break-all">{action.label}</span>
      {action.kind === 'burn-close' && action.burn?.usdValue === null ? <span> ({t('preview.noPrice')})</span> : null}
      {action.reclaimLamports > 0n ? (
        <span className="text-ink-muted font-mono text-[12px]">
          {' '}
          {action.reclaimIsEstimate ? '≈ ' : ''}+{sol(action.reclaimLamports)}
        </span>
      ) : null}
    </li>
  )
}

function SellQuote({ plan }: { plan: PlannedTx }) {
  const s = plan.sell
  if (!s) return null
  const out = outAmount(s.outAmount, s.outputMint)
  const impact = s.priceImpactPct
  return (
    <p className="font-mono text-[12px]">
      {t('preview.sellOut', { amount: out?.amount ?? '—', token: out?.symbol ?? '' })}
      {' · '}
      <span className={impact !== null && impact < IMPACT_WARN_PCT ? 'text-brand font-medium' : 'text-ink-muted'}>
        {t('preview.impact', { pct: impact === null ? '—' : `${impact.toFixed(2)} %` })}
      </span>
      {s.gasless ? <span className="text-ink-muted"> · {t('preview.gasless')}</span> : null}
    </p>
  )
}

function PlanLine({ plan, index, notConnected }: { plan: PlannedTx; index: number; notConnected: boolean }) {
  const sim = plan.simulation
  return (
    <li data-testid={`plan-${plan.id}`} className="border-rule space-y-1 rounded-md border px-3 py-2 text-sm">
      <div className="text-ink-faint font-mono text-[11.5px]">#{index + 1}</div>
      <ul className="space-y-0.5">
        {plan.actions.map((a) => (
          <ActionLine key={a.id} action={a} />
        ))}
      </ul>
      <SellQuote plan={plan} />
      <p className="font-mono text-[12px]">
        {sim.ok ? <span className="text-ink-muted">{t('preview.simOk')}</span> : null}
        {sim.ok && notConnected ? (
          <span className="text-brand">
            {' · '}
            {t('preview.notSent')}: {t('preview.notConnected')}
          </span>
        ) : null}
        {sim.ok ? null : (
          <span className="text-brand">
            {t('preview.notSent')}: {txErrorText(plan, sim.error, sim.logs)}
          </span>
        )}
        <span className="text-ink-muted">
          {' · '}
          {t('preview.fee')} {sol(plan.estFeeLamports)}
        </span>
      </p>
    </li>
  )
}

function WalletPreview({ owner, run, signerFor }: { owner: string; run: RunApi; signerFor: SignerFor }) {
  const plans = run.plans.filter((p) => p.owner === owner)
  const payers = [...new Set(plans.map((p) => p.feePayer))]
  const notConnected = !signerFor(owner) || payers.some((p) => !signerFor(p))
  const needsSol = payers.some((p) => run.funding.get(p) === 'needs_sol')
  const planError = run.planErrors.get(owner)
  const unquotable = run.unquotable.filter((u) => u.req.owner === owner)
  // Amounts cover only what Sign & send will send: not failed, unsignable or unfunded plans.
  const going = plans.filter((p) => isSendable(p, run.funding, signerFor))
  const reclaim = reclaimOf(going)
  const fee = sum(going.map((p) => p.estFeeLamports))
  const onlySells = plans.length > 0 && plans.every((p) => p.via === 'jupiter')

  return (
    <section data-testid={`preview-wallet-${owner}`} className="space-y-2">
      <h3 className="flex flex-wrap items-baseline gap-x-3 font-mono text-[12.5px]">
        <span title={owner}>{t('tools.walletHeading', { address: shortAddr(owner) })}</span>
        <span className="text-ink-muted">{t('preview.txCount', { count: plans.length })}</span>
      </h3>
      {payers.filter((p) => p !== owner).map((p) => (
        <p key={p} className="text-ink-muted font-mono text-[12px]">
          {t('preview.feePaidBy', { address: shortAddr(p) })}
        </p>
      ))}
      {notConnected ? <p className="text-brand text-sm">{t('preview.notConnected')}</p> : null}
      {needsSol ? <p className="text-brand text-sm">{t('preview.needsSol')}</p> : null}
      {planError ? (
        <p className="text-brand text-sm">{t('preview.planError', { error: humanizeSimError(planError, []) })}</p>
      ) : null}
      {plans.length > 0 ? (
        <ol className="space-y-2">
          {plans.map((p, i) => (
            <PlanLine key={p.id} plan={p} index={i} notConnected={!canSign(p, signerFor)} />
          ))}
        </ol>
      ) : null}
      {unquotable.length > 0 ? (
        <ul className="space-y-0.5 text-sm">
          {unquotable.map((u) => (
            <li key={u.req.tokenAccount} className="text-brand">
              {t('preview.unquotable')}: {u.req.label} — {sellErrorText(u.error)}
            </li>
          ))}
        </ul>
      ) : null}
      {plans.length > 0 ? (
        <dl className="text-ink-muted flex flex-wrap gap-x-5 font-mono text-[12px]">
          {onlySells ? null : (
            <div className="flex gap-2">
              <dt>{t('preview.returned')}</dt>
              <dd className="text-ink">{sol(reclaim.lamports, reclaim.estimate)}</dd>
            </div>
          )}
          <div className="flex gap-2">
            <dt>{t('preview.fee')}</dt>
            <dd className="text-ink">{sol(fee)}</dd>
          </div>
        </dl>
      ) : null}
    </section>
  )
}

/** Expected output of the sells given (pass only the ones that will be sent), per output token. */
function expectedOutputs(plans: PlannedTx[]): string[] {
  const totals = new Map<string, bigint>()
  for (const p of plans) {
    const s = p.sell
    if (!s || !OUTPUT_TOKENS[s.outputMint] || !/^\d+$/.test(s.outAmount)) continue
    totals.set(s.outputMint, (totals.get(s.outputMint) ?? 0n) + BigInt(s.outAmount))
  }
  return [...totals].map(([mint, raw]) => `${rawToUi(raw, OUTPUT_TOKENS[mint].decimals)} ${OUTPUT_TOKENS[mint].symbol}`)
}

function PreviewBody({ run, signerFor }: { run: RunApi; signerFor: SignerFor }) {
  const [typed, setTyped] = useState('')
  const { plans } = run
  const owners = [
    ...new Set([...plans.map((p) => p.owner), ...run.planErrors.keys(), ...run.unquotable.map((u) => u.req.owner)]),
  ]
  // Plans the connected wallet cannot sign are skipped; only a review with nothing signable is blocked.
  const nothingSignable = plans.length > 0 && !plans.some((p) => canSign(p, signerFor))
  const sendable = plans.filter((p) => isSendable(p, run.funding, signerFor))
  const needsConfirm = plans.some((p) => p.actions.some((a) => a.burn?.requiresTypedConfirm))
  const ready = run.phase === 'preview' && sendable.length > 0 && (!needsConfirm || isBurnConfirmed(typed))
  const reclaim = reclaimOf(sendable)
  const fees = sum(sendable.map((p) => p.estFeeLamports))
  const outputs = expectedOutputs(sendable)
  const hasRpc = plans.some((p) => p.via === 'rpc')

  if (owners.length === 0) return <p className="text-ink-muted text-sm">{t('preview.nothing')}</p>

  return (
    <div className="space-y-6">
      {owners.map((owner) => (
        <WalletPreview key={owner} owner={owner} run={run} signerFor={signerFor} />
      ))}

      <dl className="border-rule space-y-1 border-t pt-4 font-mono text-[12.5px]">
        {hasRpc ? (
          <div className="flex justify-between gap-4">
            <dt className="text-ink-muted">{t('preview.totalReturned')}</dt>
            <dd data-testid="preview-total-reclaim">{sol(reclaim.lamports, reclaim.estimate)}</dd>
          </div>
        ) : null}
        {outputs.length > 0 ? (
          <div className="flex justify-between gap-4">
            <dt className="text-ink-muted">{t('preview.expectedTotal')}</dt>
            <dd data-testid="preview-total-output">{outputs.join(' + ')}</dd>
          </div>
        ) : null}
        <div className="flex justify-between gap-4">
          <dt className="text-ink-muted">{t('preview.totalFee')}</dt>
          <dd>{sol(fees)}</dd>
        </div>
      </dl>

      {needsConfirm ? <TypedConfirm value={typed} onChange={setTyped} /> : null}

      <div className="flex flex-wrap items-center gap-4">
        <Button data-testid="sign-and-send" variant="primary" disabled={!ready} onClick={() => void run.run()}>
          {nothingSignable ? t('preview.notConnected') : t('preview.sign')}
        </Button>
        {!nothingSignable && plans.length > 0 && sendable.length === 0 ? (
          <span className="text-brand text-sm">{t('preview.noneSendable')}</span>
        ) : null}
      </div>
    </div>
  )
}

function ResultsBody({ run }: { run: RunApi }) {
  const confirmed = run.results.filter((r) => r.status === 'confirmed').length
  const failed = run.results.filter((r) => r.status === 'failed').length
  const retryable = run.phase === 'done' && selectRetryActions(run.plans, run.results).length > 0
  return (
    <div className="space-y-4">
      <ProgressList plans={run.plans} results={run.results} />
      {run.phase === 'done' ? (
        <div className="flex flex-wrap items-center gap-4">
          <span className="font-mono text-[12.5px]">{t('progress.summary', { confirmed, failed })}</span>
          {retryable ? <Button onClick={() => void run.retryFailed()}>{t('progress.retry')}</Button> : null}
          <span className="text-ink-muted text-sm">{t('progress.rescan')}</span>
        </div>
      ) : null}
    </div>
  )
}

const TITLE = {
  idle: 'preview.title',
  planning: 'preview.title',
  preview: 'preview.title',
  running: 'preview.titleRunning',
  done: 'preview.titleDone',
} as const

export function PreviewDialog({
  run,
  open,
  onClose,
  signerFor,
}: {
  run: RunApi
  open: boolean
  onClose: () => void
  signerFor: SignerFor
}) {
  // A new preview (new plan ids) starts with an empty confirmation field.
  const previewKey = run.plans.map((p) => p.id).join(',')
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t(TITLE[run.phase])}
      className="max-h-[90vh] w-[min(760px,calc(100vw-2rem))] overflow-y-auto"
    >
      {run.phase === 'planning' ? <p className="text-ink-muted text-sm">{t('preview.planning')}</p> : null}
      {run.phase === 'preview' ? <PreviewBody key={previewKey} run={run} signerFor={signerFor} /> : null}
      {run.phase === 'running' || run.phase === 'done' ? <ResultsBody run={run} /> : null}
    </Dialog>
  )
}
