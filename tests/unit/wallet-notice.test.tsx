// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import {
  WalletConnectionError,
  WalletNotReadyError,
  WalletSignTransactionError,
  WalletWindowClosedError,
} from '@solana/wallet-adapter-base'
import { ConnectionProvider, WalletProvider } from '@solana/wallet-adapter-react'
import { WalletModalProvider } from '@solana/wallet-adapter-react-ui'
import { afterEach, describe, expect, it } from 'vitest'
import { ConnectedPanel } from '@/components/wallets/connected-panel'
import { en } from '@/lib/i18n'
import { useWalletNotice, walletErrorText } from '@/state/wallet-notice'

afterEach(() => {
  cleanup()
  useWalletNotice.getState().clear()
})

const RAW = 'raw wallet text 0xdeadbeef'

describe('walletErrorText', () => {
  it('gives a short message for connection errors, never the raw error text', () => {
    expect(walletErrorText(new WalletNotReadyError(RAW))).toBe(en['wallet.err.notReady'])
    expect(walletErrorText(new WalletConnectionError(RAW))).toBe(en['wallet.err.connect'])
    expect(walletErrorText(new WalletWindowClosedError(RAW))).toBe(en['wallet.err.connect'])
    for (const text of [en['wallet.err.notReady'], en['wallet.err.connect']]) expect(text).not.toContain(RAW)
  })
  it('ignores signing errors (each transaction reports those) and anything that is not a wallet error', () => {
    expect(walletErrorText(new WalletSignTransactionError(RAW))).toBeNull()
    expect(walletErrorText(new Error(RAW))).toBeNull()
    expect(walletErrorText(RAW)).toBeNull()
  })
})

describe('connected panel', () => {
  const panel = () =>
    render(
      <ConnectionProvider endpoint="http://localhost/api/sol/rpc">
        <WalletProvider wallets={[]} onError={(e) => useWalletNotice.getState().report(e)}>
          <WalletModalProvider>
            <ConnectedPanel />
          </WalletModalProvider>
        </WalletProvider>
      </ConnectionProvider>,
    )

  it('shows a reported connection error as a short alert', () => {
    panel()
    expect(screen.queryByRole('alert')).toBeNull()
    act(() => useWalletNotice.getState().report(new WalletConnectionError(RAW)))
    expect(screen.getByRole('alert').textContent).toBe(en['wallet.err.connect'])
    expect(document.body.textContent).not.toContain(RAW)
  })
  it('shows nothing for a signing error', () => {
    panel()
    act(() => useWalletNotice.getState().report(new WalletSignTransactionError(RAW)))
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
