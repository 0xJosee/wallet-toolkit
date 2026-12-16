import { del, get, set } from 'idb-keyval'

export type VaultEntry = { label: string; secret: string }
export type VaultBlob = { v: 1; salt: string; iv: string; data: string }

const STORE_KEY = 'wt-vault-v1'
const ITERATIONS = 600_000

function toB64(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s)
}

function fromB64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

async function deriveKey(password: string, salt: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const subtle = globalThis.crypto.subtle
  const base = await subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, [
    'deriveKey',
  ])
  return subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

export async function encryptVault(entries: VaultEntry[], password: string): Promise<VaultBlob> {
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16))
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12))
  const key = await deriveKey(password, salt)
  const plaintext = new TextEncoder().encode(JSON.stringify(entries))
  const cipher = await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext)
  return { v: 1, salt: toB64(salt), iv: toB64(iv), data: toB64(new Uint8Array(cipher)) }
}

export async function decryptVault(blob: VaultBlob, password: string): Promise<VaultEntry[]> {
  try {
    const key = await deriveKey(password, fromB64(blob.salt))
    const plain = await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromB64(blob.iv) },
      key,
      fromB64(blob.data),
    )
    return JSON.parse(new TextDecoder().decode(plain)) as VaultEntry[]
  } catch {
    throw new Error('wrong_password')
  }
}

export async function saveVault(blob: VaultBlob): Promise<void> {
  await set(STORE_KEY, blob)
}

export async function loadVault(): Promise<VaultBlob | null> {
  return (await get<VaultBlob>(STORE_KEY)) ?? null
}

export async function clearVault(): Promise<void> {
  await del(STORE_KEY)
}
