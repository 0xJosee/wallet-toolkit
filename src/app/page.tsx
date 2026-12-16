'use client'

import { Suspense, use, useCallback, useMemo, useState } from 'react'
import { browser } from 'react-dom'
import { useWallet } from '@solana/wallet-adapter-react'
import { PreviewDialog } from '@/components/run/preview-dialog'
import { openSettings } from '@/components/settings/settings-dialog'
import { Summary } from '@/components/summary/summary'
import { CleanupTool } from '@/components/tools/cleanup-tool'
import { NftTool } from '@/components/tools/nft-tool'
import { SellTool } from '@/components/tools/sell-tool'
import { StakeTool } from '@/components/tools/stake-tool'
import { Button } from '@/components/ui/button'
import { Tabs } from '@/components/ui/tabs'
import { ConnectedPanel } from '@/components/wallets/connected-panel'
import { ModeSwitch, type WalletMode } from '@/components/wallets/mode-switch'
import { MultiPanel } from '@/components/wallets/multi-panel'
import { MAX_SHARED_WALLETS } from '@/config/constants'
import { useRun } from '@/hooks/use-run'
import { useScans } from '@/hooks/use-scans'
import { t } from '@/lib/i18n'
import { requiresOwnKeys } from '@/lib/settings'
import { makeConnection } from '@/solana/connection'
import { createJupiterClient } from '@/solana/jupiter'
import type { SellRequest } from '@/solana/ops/sell'
import type { ClassifiedToken, WalletScan } from '@/solana/scan/types'
import { walletSigner, type SolSigner } from '@/solana/signer'
import type { Action } from '@/solana/types'
import { useSettings } from '@/state/settings'
import { useWallets } from '@/state/wallets'

/**
 * The connected wallet as a signer: one object per connected key (and adapter), because the
 * executor serializes wallet prompts per signer object.
 */
function useConnectedSigner(): SolSigner | null {
  const { publicKey, signAllTransactions, signTransaction } = useWallet()
  return useMemo(
    () => (publicKey ? walletSigner({ publicKey, signAllTransactions, signTransaction }) : null),
    [publicKey, signAllTransactions, signTransaction],
  )
}

type ToolId = 'cleanup' | 'sell' | 'nfts' | 'stake'

function Tools({
  stamp,
  scans,
  classified,
  dustUsd,
  busy,
  sellBlocked,
  onReview,
  onReviewSells,
}: {
  /** Changes with every scan, so each tool starts again from its default selection. */
  stamp: number
  scans: Map<string, WalletScan>
  classified: Map<string, ClassifiedToken[]>
  dustUsd: number
  busy: boolean
  sellBlocked: boolean
  onReview: (actionsByOwner: Map<string, Action[]>) => void
  onReviewSells: (reqs: SellRequest[], outputMint: string) => void
}) {
  const [tool, setTool] = useState<ToolId>('cleanup')
  // NFT images stay off until asked for, for this page visit only (never saved).
  const [showNftImages, setShowNftImages] = useState(false)
  return (
    <section aria-labelledby="tools-title" className="space-y-5">
      <h2 id="tools-title" className="font-serif text-2xl font-medium tracking-tight">
        {t('tools.title')}
      </h2>
      <Tabs
        label={t('tools.label')}
        value={tool}
        onChange={setTool}
        items={[
          { value: 'cleanup', label: t('tools.cleanup') },
          { value: 'sell', label: t('tools.sell') },
          { value: 'nfts', label: t('tools.nfts') },
          { value: 'stake', label: t('tools.stake') },
        ]}
      />
      {/* Every tool stays mounted so its selection survives switching tabs. */}
      <div role="tabpanel" hidden={tool !== 'cleanup'}>
        <CleanupTool key={stamp} classified={classified} dustUsd={dustUsd} busy={busy} onReview={onReview} />
      </div>
      <div role="tabpanel" hidden={tool !== 'sell'}>
        <SellTool key={stamp} classified={classified} busy={busy} blocked={sellBlocked} onReview={onReviewSells} />
      </div>
      <div role="tabpanel" hidden={tool !== 'nfts'}>
        <NftTool
          key={stamp}
          scans={scans}
          busy={busy}
          showImages={showNftImages}
          onShowImagesChange={setShowNftImages}
          onReview={onReview}
        />
      </div>
      <div role="tabpanel" hidden={tool !== 'stake'}>
        <StakeTool key={stamp} scans={scans} busy={busy} onReview={onReview} />
      </div>
    </section>
  )
}

/** Time of the latest scan. */
const scanStamp = (scans: Map<string, WalletScan>) =>
  [...scans.values()].reduce((latest, s) => Math.max(latest, s.scannedAt), 0)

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
  const settings = useSettings((s) => s.settings)
  const needsOwnRpc = requiresOwnKeys(addresses.length, settings).rpc
  const needsOwnJupiter = requiresOwnKeys(addresses.length, settings).jupiter
  const { scans, classified, errors, globalError, isLoading, refetch } = useScans(addresses)

  const keySigner = useWallets((s) => s.signerFor)
  const feeSponsor = useWallets((s) => s.feeSponsor)
  const connectedSigner = useConnectedSigner()
  // Connected mode signs with the wallet only; many-wallets mode prefers an imported key and falls
  // back to the connected wallet for its own address. Anything else is view-only.
  const signerFor = useCallback(
    (address: string): SolSigner | null => {
      const wallet = connectedSigner?.address === address ? connectedSigner : null
      return mode === 'connected' ? wallet : (keySigner(address) ?? wallet)
    },
    [mode, connectedSigner, keySigner],
  )
  // The fee sponsor is a many-wallets setting; it pays only when it can sign.
  const feePayerFor = useCallback(
    (owner: string) => (mode === 'many' && feeSponsor !== null && signerFor(feeSponsor) ? feeSponsor : owner),
    [mode, feeSponsor, signerFor],
  )
  const origin = window.location.origin
  const conn = useMemo(() => makeConnection(settings, origin), [settings, origin])
  const jup = useMemo(() => createJupiterClient(settings, origin), [settings, origin])
  const balances = useMemo(() => new Map([...scans].map(([owner, s]) => [owner, s.solLamports])), [scans])
  const run = useRun({ conn, jup, settings, signerFor, feePayerFor, balances, onFinished: refetch })

  // Closing the dialog during a run only hides it: the run cannot be abandoned halfway.
  const [hidden, setHidden] = useState(false)
  const busy = run.phase === 'planning' || run.phase === 'running'
  const review = (actionsByOwner: Map<string, Action[]>) => {
    setHidden(false)
    void run.plan(actionsByOwner)
  }
  const reviewSells = (reqs: SellRequest[], outputMint: string) => {
    setHidden(false)
    void run.planSells(reqs, outputMint)
  }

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

      {hidden && (run.phase === 'running' || run.phase === 'done') ? (
        <div role="status" className="flex flex-wrap items-baseline gap-x-3 text-sm">
          <span>{run.phase === 'running' ? t('tools.inProgress') : t('tools.finished')}</span>
          <Button variant="link" onClick={() => setHidden(false)}>
            {t('tools.showRun')}
          </Button>
        </div>
      ) : null}

      {scans.size > 0 ? (
        <Tools
          stamp={scanStamp(scans)}
          scans={scans}
          classified={classified}
          dustUsd={settings.dustUsd}
          busy={busy}
          sellBlocked={needsOwnJupiter}
          onReview={review}
          onReviewSells={reviewSells}
        />
      ) : null}

      <PreviewDialog
        run={run}
        open={run.phase !== 'idle' && !hidden}
        onClose={() => (run.phase === 'running' ? setHidden(true) : run.reset())}
        signerFor={signerFor}
      />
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
