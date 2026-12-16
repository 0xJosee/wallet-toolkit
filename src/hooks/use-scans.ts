import { useCallback } from 'react'
import { useQuery } from '@tanstack/react-query'
import { BATCH_CONCURRENCY } from '@/config/constants'
import { runBatch } from '@/lib/batch'
import { requiresOwnKeys, type Settings } from '@/lib/settings'
import { makeConnection } from '@/solana/connection'
import { createJupiterClient } from '@/solana/jupiter'
import { enrichScans } from '@/solana/scan/enrich'
import { scanWallet } from '@/solana/scan/fetch'
import type { ClassifiedToken, WalletScan } from '@/solana/scan/types'
import { useSettings } from '@/state/settings'

export interface ScanResult {
  scans: Map<string, WalletScan>
  classified: Map<string, ClassifiedToken[]>
  /** Wallets whose scan failed, by address. */
  errors: Map<string, string>
  /** Set when prices and metadata could not be loaded; `classified` is then empty. */
  enrichError: string | null
}

/** Scans every address (at most BATCH_CONCURRENCY at once), then enriches the successful scans in one pass. */
export async function scanAddresses(addresses: string[], settings: Settings, origin: string): Promise<ScanResult> {
  const conn = makeConnection(settings, origin)
  const settled = await runBatch(addresses, (owner) => scanWallet(conn, owner), {
    concurrency: BATCH_CONCURRENCY,
  })

  const scans = new Map<string, WalletScan>()
  const errors = new Map<string, string>()
  settled.forEach((r, i) => {
    if (r.ok) scans.set(addresses[i], r.value)
    else errors.set(addresses[i], r.error)
  })

  let classified = new Map<string, ClassifiedToken[]>()
  let enrichError: string | null = null
  if (scans.size > 0) {
    try {
      classified = await enrichScans([...scans.values()], createJupiterClient(settings, origin), settings.dustUsd)
    } catch (e) {
      enrichError = e instanceof Error ? e.message : String(e)
    }
  }
  return { scans, classified, errors, enrichError }
}

const NO_SCANS = new Map<string, WalletScan>()
const NO_CLASSIFIED = new Map<string, ClassifiedToken[]>()
const NO_ERRORS = new Map<string, string>()

/**
 * Scans on demand only (`refetch`). The query key holds the addresses and nothing else:
 * no settings, keypairs or other secrets.
 */
export function useScans(addresses: string[]): {
  scans: Map<string, WalletScan>
  classified: Map<string, ClassifiedToken[]>
  isLoading: boolean
  errors: Map<string, string>
  /** Failure that is not tied to one wallet: prices could not be loaded, or the scan itself threw. */
  globalError: string | null
  refetch(): void
} {
  const blocked = useSettings((s) => requiresOwnKeys(addresses.length, s.settings).rpc)
  const query = useQuery({
    queryKey: ['scans', ...addresses],
    queryFn: () => scanAddresses(addresses, useSettings.getState().settings, window.location.origin),
    enabled: false,
    retry: false,
  })
  const { refetch: run } = query
  const canScan = !blocked && addresses.length > 0

  const refetch = useCallback(() => {
    if (canScan) void run()
  }, [canScan, run])

  return {
    scans: query.data?.scans ?? NO_SCANS,
    classified: query.data?.classified ?? NO_CLASSIFIED,
    isLoading: query.isFetching,
    errors: query.data?.errors ?? NO_ERRORS,
    globalError: query.data?.enrichError ?? (query.error ? query.error.message : null),
    refetch,
  }
}
