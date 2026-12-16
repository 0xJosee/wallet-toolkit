import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@/lib/settings'
import { scanAddresses } from '@/hooks/use-scans'
import { scanWallet } from '@/solana/scan/fetch'
import { enrichScans } from '@/solana/scan/enrich'
import { makeConnection } from '@/solana/connection'
import { createJupiterClient } from '@/solana/jupiter'
import type { ClassifiedToken, WalletScan } from '@/solana/scan/types'

vi.mock('@/solana/connection', () => ({ makeConnection: vi.fn(() => ({ fake: 'conn' })) }))
vi.mock('@/solana/jupiter', () => ({ createJupiterClient: vi.fn(() => ({ fake: 'jup' })) }))
vi.mock('@/solana/scan/fetch', () => ({ scanWallet: vi.fn() }))
vi.mock('@/solana/scan/enrich', () => ({ enrichScans: vi.fn() }))

const scanMock = vi.mocked(scanWallet)
const enrichMock = vi.mocked(enrichScans)

const scan = (owner: string): WalletScan => ({
  owner,
  solLamports: 0n,
  tokens: [],
  nfts: [],
  stakes: [],
  dasAvailable: true,
  scannedAt: 0,
})

const ORIGIN = 'https://tools.example'

beforeEach(() => {
  scanMock.mockReset()
  enrichMock.mockReset()
  scanMock.mockImplementation(async (_conn, owner) => {
    if (owner.startsWith('bad')) throw new Error(`rpc down for ${owner}`)
    return scan(owner)
  })
})

describe('scanAddresses', () => {
  it('keys failures by address and enriches the successful scans once', async () => {
    const classified = new Map<string, ClassifiedToken[]>([['good1', []]])
    enrichMock.mockResolvedValue(classified)
    const settings = { ...DEFAULT_SETTINGS, dustUsd: 3 }

    const r = await scanAddresses(['good1', 'bad1', 'good2'], settings, ORIGIN)

    expect(vi.mocked(makeConnection)).toHaveBeenCalledWith(settings, ORIGIN)
    expect(vi.mocked(createJupiterClient)).toHaveBeenCalledWith(settings, ORIGIN)
    expect([...r.scans.keys()]).toEqual(['good1', 'good2'])
    expect(r.errors).toEqual(new Map([['bad1', 'rpc down for bad1']]))
    expect(enrichMock).toHaveBeenCalledTimes(1)
    expect(enrichMock.mock.calls[0][0].map((s) => s.owner)).toEqual(['good1', 'good2'])
    expect(enrichMock.mock.calls[0][2]).toBe(3)
    expect(r.classified).toBe(classified)
    expect(r.enrichError).toBeNull()
  })

  it('keeps the scans and reports a global error when enrichment fails', async () => {
    enrichMock.mockRejectedValue(new Error('Jupiter HTTP 502'))

    const r = await scanAddresses(['good1'], DEFAULT_SETTINGS, ORIGIN)

    expect([...r.scans.keys()]).toEqual(['good1'])
    expect(r.classified.size).toBe(0)
    expect(r.enrichError).toBe('Jupiter HTTP 502')
    expect(r.errors.size).toBe(0)
  })

  it('skips enrichment when no wallet could be scanned', async () => {
    const r = await scanAddresses(['bad1', 'bad2'], DEFAULT_SETTINGS, ORIGIN)

    expect(enrichMock).not.toHaveBeenCalled()
    expect(r.scans.size).toBe(0)
    expect([...r.errors.keys()]).toEqual(['bad1', 'bad2'])
    expect(r.enrichError).toBeNull()
  })

  it('runs at most BATCH_CONCURRENCY wallet scans at once', async () => {
    let inFlight = 0
    let peak = 0
    scanMock.mockImplementation(async (_conn, owner) => {
      inFlight++
      peak = Math.max(peak, inFlight)
      await new Promise((r) => setTimeout(r, 5))
      inFlight--
      return scan(owner)
    })
    enrichMock.mockResolvedValue(new Map())

    await scanAddresses(Array.from({ length: 10 }, (_, i) => `w${i}`), DEFAULT_SETTINGS, ORIGIN)

    expect(peak).toBe(4)
  })
})
