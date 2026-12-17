import { expect, test, type Request } from '@playwright/test'
import { Keypair } from '@solana/web3.js'
import bs58 from 'bs58'
import { connectWallet, installWallet, newAddress } from './fixtures/fake-wallet'
import { mockApis } from './fixtures/rpc-mock'

// The page only ever has the connected wallet's public key. The scan and preview run against the mock RPC.

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]+$/

/** Shaped like a Solana secret key (64 bytes): base58, hex, base64 or a JSON byte array. */
function secretShaped(value: unknown): boolean {
  if (Array.isArray(value)) return value.length === 64 && value.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
  if (typeof value !== 'string') return false
  if (/^[0-9a-f]{128}$/i.test(value) || /^[A-Za-z0-9+/]{86}==$/.test(value)) return true
  if (!BASE58.test(value) || value.length < 80 || value.length > 90) return false
  return bs58.decode(value).length === 64
}

/** Every value a request carries: path segments, query values, header values and the parsed JSON body. */
function requestValues(r: Request): unknown[] {
  const url = new URL(r.url())
  const out: unknown[] = [...url.pathname.split('/'), ...[...url.searchParams.values()].flatMap((v) => v.split(','))]
  out.push(...Object.values(r.headers()))
  const body = r.postData()
  if (body) {
    try {
      const walk = (v: unknown): void => {
        out.push(v)
        if (v && typeof v === 'object') for (const child of Object.values(v)) walk(child)
      }
      walk(JSON.parse(body))
    } catch {
      out.push(body)
    }
  }
  return out
}

test('no textarea or password field on the page', async ({ page }) => {
  // The check below would catch a secret key in any of these forms, and passes a public key.
  const sample = Keypair.generate().secretKey
  for (const form of [bs58.encode(sample), Buffer.from(sample).toString('hex'), Buffer.from(sample).toString('base64'), Array.from(sample)]) {
    expect(secretShaped(form)).toBe(true)
  }
  const owner = newAddress()
  expect(secretShaped(owner)).toBe(false)

  const seen: Request[] = []
  page.on('request', (r) => seen.push(r))
  await mockApis(page, { owner })
  await installWallet(page, owner)
  // Hidden tab panels stay in the DOM, so each count covers every tool. A closed dialog renders
  // nothing (`Dialog` mounts its children only while open), so the review is counted while it is
  // open. Settings is left closed on purpose: its Jupiter API key field is a password input for an
  // API key, not for a wallet key. The same run also checks that requests carry public data only.
  const keyFields = page.locator('textarea, input[type="password"]')

  await page.goto('/')
  await expect(page.getByRole('main').getByRole('button', { name: 'Select Wallet' })).toBeVisible()
  await expect(keyFields).toHaveCount(0)

  await connectWallet(page, owner)
  await page.getByRole('button', { name: 'Scan', exact: true }).click()
  await expect(page.getByTestId('summary-reclaim')).toHaveText(/SOL/)
  await expect(keyFields).toHaveCount(0)

  await page.getByRole('main').getByRole('button', { name: 'Review', exact: true }).click()
  const preview = page.getByRole('dialog', { name: 'Review' })
  await expect(preview.getByTestId(`preview-wallet-${owner}`)).toContainText('Simulation OK')
  await expect(keyFields).toHaveCount(0)

  // The traffic was seen: the wallet was scanned and the preview was simulated through the RPC.
  const rpcBodies = seen.filter((r) => r.url().endsWith('/api/sol/rpc')).map((r) => r.postData() ?? '')
  expect(rpcBodies.some((b) => b.includes(owner))).toBe(true)
  expect(rpcBodies.some((b) => b.includes('"simulateTransaction"'))).toBe(true)

  const leaks = seen.flatMap((r) => (requestValues(r).some(secretShaped) ? [`${r.method()} ${r.url()}`] : []))
  expect(leaks).toEqual([])
})
