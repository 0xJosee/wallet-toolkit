import { Keypair } from '@solana/web3.js'
import bs58 from 'bs58'
import { describe, expect, it } from 'vitest'
import { parseAddressList, parseSecretList, parseSolanaSecret } from '@/lib/keys/parse'

const kp = Keypair.generate()
const b58 = bs58.encode(kp.secretKey)

describe('parseSolanaSecret', () => {
  it('accepts base58 and JSON array', () => {
    expect(parseSolanaSecret(b58)).toMatchObject({ ok: true })
    expect(parseSolanaSecret(`  ${b58}\n`)).toMatchObject({ ok: true })
    expect(parseSolanaSecret(JSON.stringify(Array.from(kp.secretKey)))).toMatchObject({ ok: true })
  })
  it('classifies address, word list, garbage', () => {
    expect(parseSolanaSecret(kp.publicKey.toBase58())).toEqual({ ok: false, error: 'looks_like_address' })
    expect(parseSolanaSecret('abandon '.repeat(11) + 'about')).toEqual({ ok: false, error: 'word_list' })
    expect(parseSolanaSecret('garbage-secret-123')).toEqual({ ok: false, error: 'bad_format' })
    expect(parseSolanaSecret('[1,2,3]')).toEqual({ ok: false, error: 'bad_format' })
    expect(parseSolanaSecret(JSON.stringify(Array(64).fill(300)))).toEqual({ ok: false, error: 'bad_format' })
  })
  it('rejects a secret whose public half does not match', () => {
    const bad = Uint8Array.from(kp.secretKey)
    bad[63] ^= 1
    expect(parseSolanaSecret(bs58.encode(bad))).toEqual({ ok: false, error: 'bad_format' })
  })
})

describe('parseSecretList', () => {
  it('never leaks input in errors', () => {
    const r = parseSecretList('garbage-secret-123\n' + b58)
    expect(r.keypairs).toHaveLength(1)
    expect(r.errors).toEqual([{ line: 1, error: 'bad_format' }])
    expect(JSON.stringify(r.errors)).not.toContain('garbage-secret-123')
  })
  it('accepts JSON array of arrays and dedupes', () => {
    const kp2 = Keypair.generate()
    const json = JSON.stringify([Array.from(kp.secretKey), Array.from(kp2.secretKey), Array.from(kp.secretKey)])
    const r = parseSecretList(json)
    expect(r.keypairs).toHaveLength(2)
    expect(r.errors).toEqual([])
    expect(parseSecretList(`${b58}\n\n${b58}`).keypairs).toHaveLength(1)
  })
})

describe('parseAddressList', () => {
  it('splits and classifies', () => {
    const sol = 'So11111111111111111111111111111111111111112'
    const evm = '0x52908400098527886E0F7030069857D2E4169EE7'
    expect(parseAddressList(`${sol}, ${evm}\nnope ${sol}`)).toEqual({ solana: [sol], evm: [evm], invalid: ['nope'] })
  })
  it('never echoes secrets', () => {
    const sol = 'So11111111111111111111111111111111111111112'
    const empty = { solana: [], evm: [], invalid: [], secretDetected: true }
    const r1 = parseAddressList(`${sol} ${b58}`)
    expect(r1).toEqual(empty)
    expect(JSON.stringify(r1)).not.toContain(b58)
    const arr = JSON.stringify(Array.from(kp.secretKey))
    const r2 = parseAddressList(arr)
    expect(r2).toEqual(empty)
    expect(JSON.stringify(r2)).not.toContain(arr)
    const words = 'abandon '.repeat(11) + 'about'
    expect(parseAddressList(words)).toEqual(empty)
    const r3 = parseAddressList('abcdefghijklmnopqrst')
    expect(r3).toEqual({ solana: [], evm: [], invalid: ['abcdef\u2026'] })
    expect('secretDetected' in r3).toBe(false)
  })
})
