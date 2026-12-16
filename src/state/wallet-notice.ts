import { create } from 'zustand'
import { t } from '@/lib/i18n'

/** wallet-adapter errors raised while connecting (signing errors are reported per transaction). */
const CONNECT_ERRORS: ReadonlySet<string> = new Set([
  'WalletConnectionError',
  'WalletWindowClosedError',
  'WalletWindowBlockedError',
  'WalletTimeoutError',
  'WalletLoadError',
  'WalletConfigError',
  'WalletAccountError',
  'WalletPublicKeyError',
  'WalletKeypairError',
])

/**
 * Short English text for a wallet-adapter connection error, matched by error name; null for
 * anything else. The error's own text comes from the wallet and is never shown.
 */
export function walletErrorText(e: unknown): string | null {
  const name = e instanceof Error ? e.name : ''
  if (name === 'WalletNotReadyError') return t('wallet.err.notReady')
  return CONNECT_ERRORS.has(name) ? t('wallet.err.connect') : null
}

interface WalletNotice {
  /** The last connection problem, as short text; null when there is none to show. */
  text: string | null
  report(e: unknown): void
  clear(): void
}

export const useWalletNotice = create<WalletNotice>((set) => ({
  text: null,
  report: (e) => {
    const text = walletErrorText(e)
    if (text) set({ text })
  },
  clear: () => set({ text: null }),
}))
