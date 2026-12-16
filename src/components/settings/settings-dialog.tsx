'use client'

import { useId, useState } from 'react'
import { create } from 'zustand'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog } from '@/components/ui/dialog'
import { fieldClass, Input } from '@/components/ui/input'
import { CUSTOM_RPC_HOSTS } from '@/config/constants'
import { t } from '@/lib/i18n'
import { isAllowedCustomRpc, type Settings } from '@/lib/settings'
import { useSettings } from '@/state/settings'

const useSettingsDialog = create<{ open: boolean }>(() => ({ open: false }))

/** Opens the settings dialog from anywhere, e.g. a banner that asks for an own RPC. */
export const openSettings = () => useSettingsDialog.setState({ open: true })
const closeSettings = () => useSettingsDialog.setState({ open: false })

const LEVELS: Settings['priorityLevel'][] = ['Low', 'Medium', 'High']

type Errors = Partial<Record<'rpc' | 'rps' | 'dust' | 'slippage', string>>

function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string
  hint?: React.ReactNode
  error?: string
  children: (ids: { id: string; describedBy: string | undefined }) => React.ReactNode
}) {
  const id = useId()
  const describedBy = [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-ink-muted block font-mono text-[12px]">
        {label}
      </label>
      {children({ id, describedBy })}
      {hint ? (
        <p id={`${id}-hint`} className="text-ink-muted text-sm">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="text-brand text-sm">
          {error}
        </p>
      ) : null}
    </div>
  )
}

function SettingsForm() {
  const settings = useSettings((s) => s.settings)
  const update = useSettings((s) => s.update)
  const [rpc, setRpc] = useState(settings.customSolRpc ?? '')
  const [jupKey, setJupKey] = useState(settings.jupiterApiKey ?? '')
  const [rps, setRps] = useState(String(settings.jupiterRps))
  const [dust, setDust] = useState(String(settings.dustUsd))
  const [autoSlippage, setAutoSlippage] = useState(settings.slippageBps === null)
  const [bps, setBps] = useState(String(settings.slippageBps ?? 50))
  const [level, setLevel] = useState(settings.priorityLevel)
  const [errors, setErrors] = useState<Errors>({})

  function save(e: React.FormEvent) {
    e.preventDefault()
    const next: Errors = {}
    const rpcUrl = rpc.trim()
    if (rpcUrl && !isAllowedCustomRpc(rpcUrl)) next.rpc = t('settings.rpcError')
    const rpsNum = Number(rps)
    if (!(rpsNum > 0)) next.rps = t('settings.err.rps')
    const dustNum = Number(dust)
    if (dust.trim() === '' || !(dustNum >= 0)) next.dust = t('settings.err.dust')
    const bpsNum = Number(bps)
    if (!autoSlippage && !(Number.isInteger(bpsNum) && bpsNum >= 0 && bpsNum <= 5000 && bps.trim() !== '')) {
      next.slippage = t('settings.err.slippage')
    }
    setErrors(next)
    if (Object.keys(next).length > 0) return
    update({
      customSolRpc: rpcUrl || null,
      jupiterApiKey: jupKey.trim() || null,
      jupiterRps: rpsNum,
      dustUsd: dustNum,
      slippageBps: autoSlippage ? null : bpsNum,
      priorityLevel: level,
    })
    closeSettings()
  }

  return (
    <form onSubmit={save} noValidate className="space-y-5">
      <Field
        label={t('settings.rpc')}
        error={errors.rpc}
        hint={
          <>
            {t('settings.rpcHint', { hosts: CUSTOM_RPC_HOSTS.join(', ') })} {t('settings.localStorage')}
          </>
        }
      >
        {({ id, describedBy }) => (
          <Input
            id={id}
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://mainnet.helius-rpc.com/?api-key=…"
            value={rpc}
            onChange={(e) => setRpc(e.target.value)}
            aria-invalid={errors.rpc ? true : undefined}
            aria-describedby={describedBy}
          />
        )}
      </Field>

      <Field label={t('settings.jupKey')} hint={t('settings.localStorage')}>
        {({ id, describedBy }) => (
          <Input
            id={id}
            type="password"
            autoComplete="off"
            spellCheck={false}
            data-1p-ignore
            value={jupKey}
            onChange={(e) => setJupKey(e.target.value)}
            aria-describedby={describedBy}
          />
        )}
      </Field>

      <div className="grid gap-5 sm:grid-cols-2">
        <Field label={t('settings.jupRps')} error={errors.rps}>
          {({ id, describedBy }) => (
            <Input
              id={id}
              type="number"
              min={0}
              step="any"
              value={rps}
              onChange={(e) => setRps(e.target.value)}
              aria-invalid={errors.rps ? true : undefined}
              aria-describedby={describedBy}
            />
          )}
        </Field>
        <Field label={t('settings.dust')} error={errors.dust}>
          {({ id, describedBy }) => (
            <Input
              id={id}
              type="number"
              min={0}
              step="0.01"
              value={dust}
              onChange={(e) => setDust(e.target.value)}
              aria-invalid={errors.dust ? true : undefined}
              aria-describedby={describedBy}
            />
          )}
        </Field>
      </div>

      <fieldset className="space-y-1.5">
        <legend className="text-ink-muted mb-1.5 font-mono text-[12px]">{t('settings.slippage')}</legend>
        <div className="flex items-center gap-4">
          <label className="flex items-center gap-2 font-mono text-[13px]">
            <Checkbox checked={autoSlippage} onChange={(e) => setAutoSlippage(e.target.checked)} />
            {t('settings.slippageAuto')}
          </label>
          <Input
            type="number"
            min={0}
            max={5000}
            step={1}
            aria-label={t('settings.slippageBps')}
            className="w-32"
            disabled={autoSlippage}
            value={bps}
            onChange={(e) => setBps(e.target.value)}
            aria-invalid={errors.slippage ? true : undefined}
          />
          <span className="text-ink-muted font-mono text-[12px]">bps</span>
        </div>
        {errors.slippage ? <p className="text-brand text-sm">{errors.slippage}</p> : null}
      </fieldset>

      <Field label={t('settings.priority')}>
        {({ id }) => (
          <select
            id={id}
            className={fieldClass}
            value={level}
            onChange={(e) => setLevel(e.target.value as Settings['priorityLevel'])}
          >
            {LEVELS.map((l) => (
              <option key={l} value={l}>
                {t(`settings.priority.${l}`)}
              </option>
            ))}
          </select>
        )}
      </Field>

      <div className="flex justify-end gap-2 pt-2">
        <Button onClick={closeSettings}>{t('settings.cancel')}</Button>
        <Button type="submit" variant="primary">
          {t('settings.save')}
        </Button>
      </div>
    </form>
  )
}

/** Header trigger; also hosts the one settings dialog that `openSettings` opens. */
export function SettingsButton() {
  const open = useSettingsDialog((s) => s.open)
  return (
    <>
      <button
        type="button"
        onClick={openSettings}
        className="text-ink-muted hover:text-brand cursor-pointer transition-colors"
      >
        {t('header.settings')}
      </button>
      <Dialog open={open} onClose={closeSettings} title={t('settings.title')}>
        <SettingsForm />
      </Dialog>
    </>
  )
}
