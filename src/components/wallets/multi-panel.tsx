'use client'

import { useId, useRef, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { fieldClass } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { repoUrl } from '@/config/constants'
import { t } from '@/lib/i18n'
import type { WalletScan } from '@/solana/scan/types'
import { useWallets, type WalletEntry } from '@/state/wallets'
import { VaultControls } from './vault-controls'

const MAX_KEY_FILE_BYTES = 1_000_000

const KEY_ERRORS = {
  looks_like_address: 'keys.err.looks_like_address',
  word_list: 'keys.err.word_list',
  bad_format: 'keys.err.bad_format',
} as const

const keyErrorText = (line: number, code: string) =>
  t(code in KEY_ERRORS ? KEY_ERRORS[code as keyof typeof KEY_ERRORS] : 'keys.err.bad_format', { line })

const labelClass = 'text-ink-muted block font-mono text-[12px]'

// Only counts are kept: unrecognized tokens may be fragments of a pasted key and are never rendered.
type AddressResult = { secret: true } | { secret?: false; added: number; invalidCount: number }

function AddressInput() {
  const addAddresses = useWallets((s) => s.addAddresses)
  const ref = useRef<HTMLTextAreaElement>(null)
  const [result, setResult] = useState<AddressResult | null>(null)
  const id = useId()

  function add() {
    const el = ref.current
    if (!el) return
    const r = addAddresses(el.value)
    // Clear in every case: if a key was pasted here, it must not stay on the page.
    el.value = ''
    setResult(r.secretDetected ? { secret: true } : { added: r.added, invalidCount: r.invalid.length })
  }

  return (
    <div className="space-y-2">
      <label htmlFor={id} className={labelClass}>
        {t('multi.addresses.label')}
      </label>
      <Textarea ref={ref} id={id} autoComplete="off" spellCheck={false} placeholder={t('multi.addresses.hint')} />
      <Button onClick={add}>{t('multi.addresses.add')}</Button>
      {result?.secret ? (
        <p role="alert" className="text-brand text-sm">
          {t('multi.addresses.secret')}
        </p>
      ) : result ? (
        <div role="status" className="text-ink-muted text-sm">
          <p>{t('multi.addresses.added', { count: result.added })}</p>
          {result.invalidCount > 0 ? (
            <p className="text-brand">{t('multi.addresses.invalid', { count: result.invalidCount })}</p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

type KeyResult = { added: number; errors: { line: number; error: string }[] } | { fileError: string }

function KeyImport() {
  const importSecrets = useWallets((s) => s.importSecrets)
  const ref = useRef<HTMLTextAreaElement>(null)
  const [result, setResult] = useState<KeyResult | null>(null)
  const id = useId()

  const repo = repoUrl()
  const importText = (text: string) => setResult(importSecrets(text))

  function importField() {
    const el = ref.current
    if (!el) return
    const text = el.value
    // Clear first, whatever the outcome: keys should not linger in the DOM.
    el.value = ''
    importText(text)
  }

  function importFile(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.currentTarget
    const file = input.files?.[0]
    input.value = ''
    if (!file) return
    if (file.size > MAX_KEY_FILE_BYTES) {
      setResult({ fileError: t('multi.keys.fileTooLarge') })
      return
    }
    // Read locally; nothing is uploaded.
    const reader = new FileReader()
    reader.onload = () => importText(typeof reader.result === 'string' ? reader.result : '')
    reader.onerror = () => setResult({ fileError: t('multi.keys.fileUnreadable') })
    reader.readAsText(file)
  }

  return (
    <div className="space-y-2">
      <label htmlFor={id} className={labelClass}>
        {t('multi.keys.label')}
      </label>
      <Textarea
        ref={ref}
        id={id}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        data-1p-ignore
        placeholder={t('multi.keys.hint')}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={importField}>{t('multi.keys.import')}</Button>
        <label className="border-rule hover:border-brand hover:text-brand focus-within:border-brand cursor-pointer rounded-md border px-3.5 py-2 font-mono text-[12.5px] transition-colors">
          {t('multi.keys.file')}
          <input type="file" accept=".txt,.json,text/plain,application/json" className="sr-only" onChange={importFile} />
        </label>
      </div>
      <p className="text-ink-muted text-sm">
        {t('multi.keys.note')}
        {repo ? (
          <>
            {' '}
            <a href={repo} target="_blank" rel="noreferrer">
              {t('multi.keys.noteLink')}
            </a>
          </>
        ) : null}
      </p>
      {result && 'fileError' in result ? (
        <p role="alert" className="text-brand text-sm">
          {result.fileError}
        </p>
      ) : result ? (
        <>
          {result.errors.length > 0 ? (
            <ul role="alert" className="text-brand space-y-0.5 text-sm">
              {result.errors.map((e) => (
                <li key={e.line}>{keyErrorText(e.line, e.error)}</li>
              ))}
            </ul>
          ) : null}
          <p role="status" className="text-ink-muted text-sm">
            {t('multi.keys.imported', { count: result.added })}
          </p>
        </>
      ) : null}
    </div>
  )
}

function scanStatus(e: WalletEntry, scans: Map<string, WalletScan>, errors: Map<string, string>) {
  if (e.chain === 'evm') return <span className="text-ink-faint">{t('wallets.evmSkipped')}</span>
  if (errors.has(e.address)) return <span className="text-brand">{t('wallets.scanFailed')}</span>
  const scan = scans.get(e.address)
  if (scan) {
    return (
      <span>
        {t('wallets.scanned')}
        {scan.dasAvailable ? null : <span className="text-brand"> · {t('wallets.nftsUnavailable')}</span>}
      </span>
    )
  }
  return <span className="text-ink-faint">{t('wallets.notScanned')}</span>
}

function WalletTable({ scans, errors }: { scans: Map<string, WalletScan>; errors: Map<string, string> }) {
  const entries = useWallets((s) => s.entries)
  const remove = useWallets((s) => s.remove)
  const th = 'text-ink-muted px-3 py-2 text-left font-mono text-[11.5px] font-normal tracking-[0.04em] uppercase'

  if (entries.length === 0) return <p className="text-ink-muted text-sm">{t('wallets.empty')}</p>
  return (
    <div className="border-rule overflow-x-auto rounded-lg border">
      <table className="w-full border-collapse text-sm">
        <caption className="sr-only">{t('wallets.caption')}</caption>
        <thead className="border-rule border-b">
          <tr>
            <th className={th}>{t('wallets.address')}</th>
            <th className={th}>{t('wallets.type')}</th>
            <th className={th}>{t('wallets.status')}</th>
            <th className={th}>
              <span className="sr-only">{t('wallets.remove')}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {entries.map((e) => (
            <tr key={`${e.chain}:${e.address}`} data-testid={`wallet-${e.address}`} className="border-rule border-b last:border-b-0">
              <td className="px-3 py-2 font-mono text-[12.5px] break-all">{e.address}</td>
              <td className="px-3 py-2">
                {e.chain === 'evm' ? (
                  <Badge>{t('wallets.evm')}</Badge>
                ) : e.keypair ? (
                  <Badge tone="brand">{t('wallets.sign')}</Badge>
                ) : (
                  <Badge>{t('wallets.view')}</Badge>
                )}
              </td>
              <td className="px-3 py-2 font-mono text-[12px]">{scanStatus(e, scans, errors)}</td>
              <td className="px-3 py-2 text-right">
                <Button
                  variant="link"
                  aria-label={t('wallets.removeLabel', { address: e.address })}
                  onClick={() => remove(e.address)}
                >
                  {t('wallets.remove')}
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function FeeSponsorSelect() {
  const entries = useWallets((s) => s.entries)
  const feeSponsor = useWallets((s) => s.feeSponsor)
  const setFeeSponsor = useWallets((s) => s.setFeeSponsor)
  const id = useId()
  const signers = entries.filter((e) => e.chain === 'solana' && e.keypair)

  if (signers.length === 0) return null
  return (
    <div className="max-w-md space-y-1.5">
      <label htmlFor={id} className={labelClass}>
        {t('sponsor.label')}
      </label>
      <select id={id} className={fieldClass} value={feeSponsor ?? ''} onChange={(e) => setFeeSponsor(e.target.value || null)}>
        <option value="">{t('sponsor.none')}</option>
        {signers.map((e) => (
          <option key={e.address} value={e.address}>
            {e.address}
          </option>
        ))}
      </select>
      <p className="text-ink-muted text-sm">{t('sponsor.hint')}</p>
    </div>
  )
}

/** Many-wallets mode: view-only addresses plus private keys that stay in this browser. */
export function MultiPanel({ scans, errors }: { scans: Map<string, WalletScan>; errors: Map<string, string> }) {
  return (
    <section className="space-y-6">
      <div className="grid gap-6 lg:grid-cols-2">
        <AddressInput />
        <KeyImport />
      </div>
      <WalletTable scans={scans} errors={errors} />
      <FeeSponsorSelect />
      <VaultControls />
    </section>
  )
}
