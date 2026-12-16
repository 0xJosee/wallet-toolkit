import { expect, test, type Request } from '@playwright/test'
import { Keypair } from '@solana/web3.js'
import bs58 from 'bs58'
import { mockApis } from './fixtures/rpc-mock'

// Keys generated here, never a real one. The scan and preview run against the mock RPC.

/** Every text form of a secret key worth looking for, plus the same forms of its 32-byte seed. */
function secretForms(kp: Keypair): string[] {
  const forms = (bytes: Uint8Array) => [
    bs58.encode(bytes),
    JSON.stringify(Array.from(bytes)),
    JSON.stringify(Array.from(bytes)).replace(/,/g, ', '),
    Buffer.from(bytes).toString('hex'),
    Buffer.from(bytes).toString('base64'),
  ]
  // The JSON forms of the seed are prefixes of the full key's array, so look for them without the closing bracket.
  const seed = forms(kp.secretKey.slice(0, 32)).map((f) => f.replace(/]$/, ''))
  return [...forms(kp.secretKey), ...seed]
}

test('imported private keys never appear in a request URL, header or body (scan and preview)', async ({ page }) => {
  const asBase58 = Keypair.generate()
  const asJsonArray = Keypair.generate()
  const owner = asBase58.publicKey.toBase58()
  const other = asJsonArray.publicKey.toBase58()

  const seen: Request[] = []
  page.on('request', (r) => seen.push(r))
  await mockApis(page, { owner })

  await page.goto('/')
  await page.getByRole('tab', { name: 'Many wallets' }).click()
  await page
    .getByLabel('Private keys (stay in this browser)')
    .fill(`${bs58.encode(asBase58.secretKey)}\n${JSON.stringify(Array.from(asJsonArray.secretKey))}`)
  await page.getByRole('button', { name: 'Import keys' }).click()
  await expect(page.getByTestId(`wallet-${owner}`)).toContainText('sign')
  await expect(page.getByTestId(`wallet-${other}`)).toContainText('sign')

  await page.getByRole('button', { name: 'Scan', exact: true }).click()
  await expect(page.getByTestId('summary-reclaim')).toHaveText(/SOL/)
  await page.getByRole('main').getByRole('button', { name: 'Review', exact: true }).click()
  const preview = page.getByRole('dialog', { name: 'Review' })
  await expect(preview.getByTestId(`preview-wallet-${owner}`)).toContainText('Simulation OK')

  // The traffic was seen: both wallets were scanned and the preview was simulated through the RPC.
  const rpcBodies = seen.filter((r) => r.url().endsWith('/api/sol/rpc')).map((r) => r.postData() ?? '')
  expect(rpcBodies.some((b) => b.includes(owner))).toBe(true)
  expect(rpcBodies.some((b) => b.includes(other))).toBe(true)
  expect(rpcBodies.some((b) => b.includes('"simulateTransaction"'))).toBe(true)

  const secrets = [...secretForms(asBase58), ...secretForms(asJsonArray)]
  const leaks = seen.flatMap((r) => {
    const text = [r.url(), JSON.stringify(r.headers()), r.postData() ?? ''].join('\n')
    return secrets.filter((s) => text.includes(s)).map(() => `${r.method()} ${r.url()}`)
  })
  expect(leaks).toEqual([])
})
