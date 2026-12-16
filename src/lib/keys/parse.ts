import { Keypair } from '@solana/web3.js'
import bs58 from 'bs58'

export type ParseSecretResult =
  | { ok: true; keypair: Keypair }
  | { ok: false; error: 'looks_like_address' | 'word_list' | 'bad_format' }

const BAD: ParseSecretResult = { ok: false, error: 'bad_format' }

function fromBytes(arr: unknown): ParseSecretResult {
  if (
    !Array.isArray(arr) ||
    arr.length !== 64 ||
    !arr.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
  ) {
    return BAD
  }
  try {
    return { ok: true, keypair: Keypair.fromSecretKey(Uint8Array.from(arr as number[])) }
  } catch {
    return BAD
  }
}

function tryJson(text: string): { value: unknown } | null {
  try {
    return { value: JSON.parse(text) }
  } catch {
    return null
  }
}

export function parseSolanaSecret(input: string): ParseSecretResult {
  const text = input.trim()
  if (!text) return BAD

  if (text.startsWith('[')) {
    const json = tryJson(text)
    if (json && Array.isArray(json.value)) return fromBytes(json.value)
  }

  const tokens = text.split(/\s+/)
  if (tokens.length >= 12 && tokens.every((t) => /^[a-z]+$/.test(t))) {
    return { ok: false, error: 'word_list' }
  }

  let bytes: Uint8Array
  try {
    bytes = bs58.decode(text)
  } catch {
    return BAD
  }
  if (bytes.length === 32) return { ok: false, error: 'looks_like_address' }
  if (bytes.length !== 64) return BAD
  return fromBytes(Array.from(bytes))
}

export function parseSecretList(text: string): {
  keypairs: Keypair[]
  errors: { line: number; error: string }[]
} {
  const keypairs: Keypair[] = []
  const errors: { line: number; error: string }[] = []
  const seen = new Set<string>()

  const add = (line: number, result: ParseSecretResult) => {
    if (!result.ok) {
      errors.push({ line, error: result.error })
      return
    }
    const key = result.keypair.publicKey.toBase58()
    if (seen.has(key)) return
    seen.add(key)
    keypairs.push(result.keypair)
  }

  const trimmed = text.trim()
  const json = trimmed.startsWith('[') ? tryJson(trimmed) : null
  if (json && Array.isArray(json.value) && json.value.length > 0 && json.value.every(Array.isArray)) {
    json.value.forEach((inner, i) => add(i + 1, fromBytes(inner)))
  } else {
    text.split(/\r?\n/).forEach((raw, i) => {
      if (raw.trim()) add(i + 1, parseSolanaSecret(raw))
    })
  }
  return { keypairs, errors }
}

const EVM_RE = /^0x[0-9a-fA-F]{40}$/

function isSolanaAddress(s: string): boolean {
  if (s.length < 32 || s.length > 44) return false
  try {
    return bs58.decode(s).length === 32
  } catch {
    return false
  }
}

function decodesTo64(token: string): boolean {
  try {
    return bs58.decode(token).length === 64
  } catch {
    return false
  }
}

export function parseAddressList(text: string): {
  solana: string[]
  evm: string[]
  invalid: string[]
  secretDetected?: true
} {
  const tokens = text.split(/[\s,]+/).filter(Boolean)
  const isAddress = (t: string) => EVM_RE.test(t) || isSolanaAddress(t)
  const looksSecret =
    text.trim().startsWith('[') ||
    tokens.some(decodesTo64) ||
    (tokens.filter((t) => /^[a-z]+$/i.test(t)).length >= 12 && !tokens.some(isAddress))
  if (looksSecret) return { solana: [], evm: [], invalid: [], secretDetected: true }

  const solana = new Set<string>()
  const evm = new Set<string>()
  const invalid = new Set<string>()
  for (const token of tokens) {
    if (EVM_RE.test(token)) evm.add(token)
    else if (isSolanaAddress(token)) solana.add(token)
    else invalid.add(token.length > 12 ? token.slice(0, 6) + '\u2026' : token)
  }
  return { solana: [...solana], evm: [...evm], invalid: [...invalid] }
}
