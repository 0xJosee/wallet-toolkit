const LAMPORTS_PER_SOL = 1_000_000_000n

export function lamportsToSol(l: bigint): string {
  const neg = l < 0n
  const a = neg ? -l : l
  const int = a / LAMPORTS_PER_SOL
  const frac = (a % LAMPORTS_PER_SOL).toString().padStart(9, '0').replace(/0+$/, '')
  return `${neg ? '-' : ''}${int}${frac ? '.' + frac : ''}`
}

export function rawToUi(raw: bigint, decimals: number): string {
  if (decimals === 0) return raw.toString()
  const d = 10n ** BigInt(decimals)
  const frac = (raw % d).toString().padStart(decimals, '0').replace(/0+$/, '')
  return `${raw / d}${frac ? '.' + frac : ''}`
}

export function uiToRaw(ui: string, decimals: number): bigint {
  const str = ui.trim()
  if (!/^\d+(\.\d+)?$/.test(str)) throw new Error(`Invalid amount: ${ui}`)
  const [int, frac = ''] = str.split('.')
  const fracPart = (frac + '0'.repeat(decimals)).slice(0, decimals)
  return BigInt(int) * 10n ** BigInt(decimals) + BigInt(fracPart || '0')
}

const usd = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

export function formatUsd(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return '—'
  if (v > 0 && v < 0.01) return '<$0.01'
  return usd.format(v)
}

export function shortAddr(a: string): string {
  return a.length <= 9 ? a : `${a.slice(0, 4)}…${a.slice(-4)}`
}
