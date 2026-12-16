'use client'

import { Suspense, use, useMemo, useState } from 'react'
import { browser } from 'react-dom'
import { useWallet } from '@solana/wallet-adapter-react'
import { openSettings } from '@/components/settings/settings-dialog'
import { Summary } from '@/components/summary/summary'
import { Button } from '@/components/ui/button'
import { ConnectedPanel } from '@/components/wallets/connected-panel'
import { ModeSwitch, type WalletMode } from '@/components/wallets/mode-switch'
import { MultiPanel } from '@/components/wallets/multi-panel'
import { MAX_SHARED_WALLETS } from '@/config/constants'
import { useScans } from '@/hooks/use-scans'
import { t } from '@/lib/i18n'
import { requiresOwnKeys } from '@/lib/settings'
import { useSettings } from '@/state/settings'
import { useWallets } from '@/state/wallets'

function Workspace() {
  // Wallets, saved settings and the wallet button exist only in the browser.
  use(browser('The wallet workspace depends on browser-only state.'))

  const [mode, setMode] = useState<WalletMode>('connected')
  const { publicKey } = useWallet()
  const entries = useWallets((s) => s.entries)
  const connected = publicKey?.toBase58() ?? null
  const addresses = useMemo(
    () =>
      mode === 'connected'
        ? connected
          ? [connected]
          : []
        : entries.filter((e) => e.chain === 'solana').map((e) => e.address),
    [mode, connected, entries],
  )
  const needsOwnRpc = useSettings((s) => requiresOwnKeys(addresses.length, s.settings).rpc)
  const { scans, classified, errors, globalError, isLoading, refetch } = useScans(addresses)

  return (
    <div className="mt-12 space-y-8">
      <ModeSwitch mode={mode} onModeChange={setMode} />

      {mode === 'connected' ? (
        <ConnectedPanel
          scanError={connected ? errors.get(connected) : undefined}
          nftsUnavailable={connected ? scans.get(connected)?.dasAvailable === false : false}
        />
      ) : (
        <MultiPanel scans={scans} errors={errors} />
      )}

      {needsOwnRpc ? (
        <div
          role="status"
          data-testid="own-keys-banner"
          className="border-brand/50 bg-brand-soft flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-md border px-4 py-3 text-sm"
        >
          <span>{t('scan.ownRpc', { max: MAX_SHARED_WALLETS })}</span>
          <Button variant="link" onClick={openSettings}>
            {t('scan.ownRpcLink')}
          </Button>
        </div>
      ) : null}

      <Button variant="primary" onClick={refetch} disabled={addresses.length === 0 || needsOwnRpc || isLoading}>
        {isLoading ? t('scan.busy') : t('scan.button')}
      </Button>

      <Summary scans={scans} classified={classified} errors={errors} globalError={globalError} />
    </div>
  )
}

export default function Home() {
  return (
    <main className="mx-auto w-full max-w-[1080px] px-6 py-16">
      <h1 className="font-serif text-4xl font-medium tracking-tight">{t('app.title')}</h1>
      <p className="text-ink-muted mt-4 max-w-[60ch] font-serif text-lg">{t('app.tagline')}</p>
      <Suspense fallback={<p className="text-ink-muted mt-12 font-mono text-[12.5px]">{t('workspace.loading')}</p>}>
        <Workspace />
      </Suspense>
    </main>
  )
}
