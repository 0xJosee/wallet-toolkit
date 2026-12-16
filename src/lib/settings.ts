import { CUSTOM_RPC_HOSTS, DEFAULT_DUST_USD, MAX_SHARED_WALLETS } from '@/config/constants'

export interface Settings {
  customSolRpc: string | null
  jupiterApiKey: string | null
  jupiterRps: number
  dustUsd: number
  slippageBps: number | null
  priorityLevel: 'Low' | 'Medium' | 'High'
  maxPriorityMicroLamports: number
}

export const DEFAULT_SETTINGS: Settings = {
  customSolRpc: null,
  jupiterApiKey: null,
  jupiterRps: 1,
  dustUsd: DEFAULT_DUST_USD,
  slippageBps: null,
  priorityLevel: 'Medium',
  maxPriorityMicroLamports: 1_000_000,
}

export function isAllowedCustomRpc(url: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:') return false
  const host = parsed.hostname.toLowerCase()
  return CUSTOM_RPC_HOSTS.some((pattern) =>
    pattern.startsWith('*.') ? host.endsWith(pattern.slice(1)) : host === pattern,
  )
}

export function requiresOwnKeys(
  walletCount: number,
  s: Settings,
): { rpc: boolean; jupiter: boolean } {
  const over = walletCount > MAX_SHARED_WALLETS
  return { rpc: over && !s.customSolRpc, jupiter: over && !s.jupiterApiKey }
}
