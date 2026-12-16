import 'fake-indexeddb/auto'
import { Keypair } from '@solana/web3.js'
import bs58 from 'bs58'
import { beforeEach, describe, expect, it } from 'vitest'
import { clearVault, decryptVault, encryptVault, loadVault, saveVault } from '@/lib/keys/vault'

const secret = bs58.encode(Keypair.generate().secretKey)

describe('vault', () => {
  beforeEach(async () => {
    await clearVault()
  })
  it('round-trips and rejects wrong password', async () => {
    const blob = await encryptVault([{ label: 'w1', secret }], 'pw')
    expect(blob.v).toBe(1)
    expect(blob.data).not.toContain(secret)
    expect(await decryptVault(blob, 'pw')).toEqual([{ label: 'w1', secret }])
    await expect(decryptVault(blob, 'wrong')).rejects.toThrow('wrong_password')
  })
  it('uses fresh salt and iv each time', async () => {
    const a = await encryptVault([], 'pw')
    const b = await encryptVault([], 'pw')
    expect(a.salt).not.toBe(b.salt)
    expect(a.iv).not.toBe(b.iv)
  })
  it('rejects tampered or malformed blobs as wrong_password', async () => {
    const blob = await encryptVault([{ label: 'w1', secret }], 'pw')
    await expect(decryptVault({ ...blob, data: 'AAAA' }, 'pw')).rejects.toThrow('wrong_password')
    await expect(decryptVault({ ...blob, iv: '!!' }, 'pw')).rejects.toThrow('wrong_password')
  })
  it('saves, loads and clears', async () => {
    expect(await loadVault()).toBeNull()
    const blob = await encryptVault([{ label: 'w1', secret }], 'pw')
    await saveVault(blob)
    expect(await loadVault()).toEqual(blob)
    await clearVault()
    expect(await loadVault()).toBeNull()
  })
})
