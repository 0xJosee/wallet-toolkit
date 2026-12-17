'use client'

import { useEffect } from 'react'
import { useWallet } from '@solana/wallet-adapter-react'
import { WalletMultiButton } from '@solana/wallet-adapter-react-ui'
import { t } from '@/lib/i18n'
import { useWalletNotice } from '@/state/wallet-notice'

const BUTTON_STYLE: React.CSSProperties = {
  backgroundColor: 'var(--ink)',
  color: 'var(--paper)',
  fontFamily: 'var(--font-plex-mono)',
  fontSize: '13px',
  height: '40px',
  borderRadius: '6px',
}

/** The one wallet the site works with, connected through its browser extension (Wallet Standard). */
export function ConnectedPanel({ scanError, nftsUnavailable }: { scanError?: string; nftsUnavailable?: boolean }) {
  const { publicKey, connecting } = useWallet()
  const address = publicKey?.toBase58()
  const notice = useWalletNotice((s) => s.text)
  const clearNotice = useWalletNotice((s) => s.clear)
  // A new attempt or a connection clears the last error, so it cannot resurface after a disconnect.
  useEffect(() => {
    if (connecting || address) clearNotice()
  }, [connecting, address, clearNotice])

  return (
    <section className="space-y-4">
      <p className="text-ink-muted max-w-[60ch]">{t('connected.intro')}</p>
      <WalletMultiButton style={BUTTON_STYLE} />
      {!address && notice ? (
        <p role="alert" className="text-brand text-sm">
          {notice}
        </p>
      ) : null}
      {address ? (
        <p data-testid={`wallet-${address}`} className="font-mono text-[13px] break-all">
          <span className="text-ink-muted">{t('connected.address')}: </span>
          {address}
        </p>
      ) : (
        <p className="text-ink-muted text-sm">{t('connected.noKeys')}</p>
      )}
      {scanError ? <p className="text-brand text-sm">{t('connected.scanFailed')}</p> : null}
      {nftsUnavailable ? <p className="text-brand text-sm">{t('connected.nftsUnavailable')}</p> : null}
    </section>
  )
}
