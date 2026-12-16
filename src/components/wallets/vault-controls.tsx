'use client'

import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input, noTextAssist } from '@/components/ui/input'
import { t } from '@/lib/i18n'
import { useWallets } from '@/state/wallets'

const ERROR_KEYS = {
  weak_password: 'vault.err.weak_password',
  nothing_to_save: 'vault.err.nothing_to_save',
  no_vault: 'vault.err.no_vault',
  wrong_password: 'vault.err.wrong_password',
} as const

function errorText(e: unknown): string {
  const code = e instanceof Error ? e.message : ''
  return t(code in ERROR_KEYS ? ERROR_KEYS[code as keyof typeof ERROR_KEYS] : 'vault.err.generic')
}

type Message = { kind: 'ok' | 'error'; text: string }

/** "Remember on this device": encrypted with the password, kept in IndexedDB. */
export function VaultControls() {
  const saveToDevice = useWallets((s) => s.saveToDevice)
  const unlockFromDevice = useWallets((s) => s.unlockFromDevice)
  const forgetDevice = useWallets((s) => s.forgetDevice)
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<Message | null>(null)
  // Forget takes a second click on the same button; any other action cancels the first.
  const [confirmForget, setConfirmForget] = useState(false)
  const id = useId()

  async function run(action: () => Promise<string>) {
    setConfirmForget(false)
    setBusy(true)
    setMessage(null)
    try {
      setMessage({ kind: 'ok', text: await action() })
      setPassword('')
    } catch (e) {
      setMessage({ kind: 'error', text: errorText(e) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-labelledby={`${id}-title`} className="border-rule space-y-3 rounded-lg border p-4">
      <h3 id={`${id}-title`} className="font-serif text-lg font-medium">
        {t('vault.title')}
      </h3>
      <p className="text-ink-muted text-sm">{t('vault.hint')}</p>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          void run(async () => {
            await saveToDevice(password)
            return t('vault.saved')
          })
        }}
      >
        <label htmlFor={`${id}-password`} className="sr-only">
          {t('vault.password')}
        </label>
        <Input
          id={`${id}-password`}
          type="password"
          {...noTextAssist}
          placeholder={t('vault.password')}
          className="w-56"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <Button type="submit" variant="primary" disabled={busy}>
          {t('vault.save')}
        </Button>
        <Button
          disabled={busy}
          onClick={() =>
            void run(async () => t('vault.unlocked', { count: await unlockFromDevice(password) }))
          }
        >
          {t('vault.unlock')}
        </Button>
        <Button
          disabled={busy}
          onClick={() => {
            if (!confirmForget) {
              setConfirmForget(true)
              setMessage(null)
              return
            }
            void run(async () => {
              await forgetDevice()
              return t('vault.forgotten')
            })
          }}
        >
          {confirmForget ? t('vault.forgetConfirm') : t('vault.forget')}
        </Button>
      </form>
      {message ? (
        <p role={message.kind === 'error' ? 'alert' : 'status'} className={message.kind === 'error' ? 'text-brand text-sm' : 'text-ink-muted text-sm'}>
          {message.text}
        </p>
      ) : null}
    </section>
  )
}
