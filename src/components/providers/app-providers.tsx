'use client'

import { useMemo, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ConnectionConfig } from '@solana/web3.js'
import type { Adapter } from '@solana/wallet-adapter-base'
import { ConnectionProvider, WalletProvider } from '@solana/wallet-adapter-react'
import { WalletModalProvider } from '@solana/wallet-adapter-react-ui'
import { useSettings } from '@/state/settings'
import { useWalletNotice } from '@/state/wallet-notice'
// Vendored copy without the remote font @import that the CSP blocks.
import '@/styles/wallet-adapter.css'
import { ThemeProvider } from './theme-provider'

// Wallet Standard only: wallets announce themselves, nothing is bundled per wallet.
const WALLETS: Adapter[] = []
const CONNECTION_CONFIG: ConnectionConfig = { commitment: 'confirmed' }
// Instead of the default handler (console log, opening wallet sites): a short message in the
// connected-wallet panel for connection errors, never the wallet's own error text.
const reportWalletError = (e: unknown) => useWalletNotice.getState().report(e)

let browserQueryClient: QueryClient | undefined

function getQueryClient(): QueryClient {
  // Keep server renders isolated and the browser cache stable across renders.
  if (typeof window === 'undefined') return new QueryClient()
  browserQueryClient ??= new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false } } })
  return browserQueryClient
}

/** Same RPC the scans use: the custom one from settings, else the same-origin proxy. */
function useRpcEndpoint(): string {
  const custom = useSettings((s) => s.settings.customSolRpc)
  return useMemo(() => {
    if (custom) return custom
    // The server render never sends RPC requests; it only needs a well-formed URL.
    const origin = typeof window === 'undefined' ? 'http://localhost' : window.location.origin
    return `${origin}/api/sol/rpc`
  }, [custom])
}

export function AppProviders({ children }: { children: ReactNode }) {
  const endpoint = useRpcEndpoint()
  return (
    <QueryClientProvider client={getQueryClient()}>
      <ConnectionProvider endpoint={endpoint} config={CONNECTION_CONFIG}>
        <WalletProvider wallets={WALLETS} autoConnect onError={reportWalletError}>
          <WalletModalProvider>
            <ThemeProvider attribute="class" defaultTheme="light" enableSystem={false} disableTransitionOnChange>
              {children}
            </ThemeProvider>
          </WalletModalProvider>
        </WalletProvider>
      </ConnectionProvider>
    </QueryClientProvider>
  )
}
