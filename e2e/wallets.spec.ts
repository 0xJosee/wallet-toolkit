import { expect, test, type Page } from '@playwright/test'
import { Keypair } from '@solana/web3.js'
import bs58 from 'bs58'
import { addr, mockApis, OWNER } from './fixtures/rpc-mock'

const addressField = (page: Page) => page.getByLabel('Addresses (view only)')
const keysField = (page: Page) => page.getByLabel('Private keys (stay in this browser)')
const scanButton = (page: Page) => page.getByRole('button', { name: 'Scan', exact: true })
// Next's route announcer is also role="alert", so look for our alerts inside the page content.
const alert = (page: Page) => page.getByRole('main').getByRole('alert')

async function openMany(page: Page) {
  await page.goto('/')
  await page.getByRole('tab', { name: 'Many wallets' }).click()
}

async function addAddresses(page: Page, text: string) {
  await addressField(page).fill(text)
  await page.getByRole('button', { name: 'Add addresses' }).click()
}

test('loading the page triggers no CSP violations', async ({ page }) => {
  const violations: string[] = []
  page.on('console', (m) => {
    if (m.type() === 'error' && /Content Security Policy|Refused to/i.test(m.text())) violations.push(m.text())
  })
  await page.goto('/', { waitUntil: 'networkidle' })
  await expect(page.getByRole('tab', { name: 'Connected wallet' })).toBeVisible()

  expect(violations).toEqual([])
})

test('view-only address shows summary', async ({ page }) => {
  await mockApis(page)
  await openMany(page)
  await addAddresses(page, OWNER)
  await scanButton(page).click()

  await expect(page.getByTestId('summary-reclaim')).toHaveText(/0\.00407856 SOL/)
  await expect(page.getByTestId('summary-dust')).toHaveText(/\$0\.40/)
  await expect(page.getByTestId('summary-nfts')).toHaveText('1')
})

test('address in key field is rejected', async ({ page }) => {
  await openMany(page)
  await keysField(page).fill(OWNER)
  await page.getByRole('button', { name: 'Import keys' }).click()

  await expect(alert(page)).toHaveText(/looks like an address/i)
  await expect(keysField(page)).toHaveValue('')
})

test('more than 20 wallets requires own RPC', async ({ page }) => {
  await openMany(page)
  const many = Array.from({ length: 21 }, (_, i) => addr(100 + i))
  await addAddresses(page, many.join('\n'))

  await expect(scanButton(page)).toBeDisabled()
  const banner = page.getByTestId('own-keys-banner')
  await expect(banner).toBeVisible()
  await banner.getByRole('button', { name: 'Open settings' }).click()
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
  await page.keyboard.press('Escape')

  await page.getByRole('button', { name: `Remove ${many[0]}` }).click()
  await expect(banner).toBeHidden()
  await expect(scanButton(page)).toBeEnabled()
})

test('without NEXT_PUBLIC_REPO_URL no link to github.com is rendered', async ({ page }) => {
  await openMany(page)
  await expect(keysField(page)).toBeVisible()
  await expect(page.getByRole('main')).toContainText('Keys never leave this browser.')
  await expect(page.locator('a[href*="github.com" i]')).toHaveCount(0)
  await expect(page.getByText('Code is open source')).toHaveCount(0)
})

test('page has no seed/recovery phrase wording', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('tab', { name: 'Connected wallet' })).toBeVisible()
  await expect(page.locator('body')).not.toContainText(/seed phrase|recovery phrase/i)

  await page.getByRole('tab', { name: 'Many wallets' }).click()
  await expect(keysField(page)).toBeVisible()
  await expect(page.locator('body')).not.toContainText(/seed phrase|recovery phrase/i)

  await page.getByRole('banner').getByRole('button', { name: 'settings', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
  await expect(page.locator('body')).not.toContainText(/seed phrase|recovery phrase/i)
})

test('a private key pasted as an address is refused and never echoed', async ({ page }) => {
  const secret = bs58.encode(Keypair.fromSeed(new Uint8Array(32).fill(7)).secretKey)
  await openMany(page)
  await addAddresses(page, secret)

  await expect(alert(page)).toHaveText('This looks like a private key. Paste keys into the Private keys field.')
  await expect(addressField(page)).toHaveValue('')
  await expect(page.locator('body')).not.toContainText(secret)
  await expect(page.getByTestId(/^wallet-/)).toHaveCount(0)
})

test('key file is read in the browser and adds a signing wallet', async ({ page }) => {
  const kp = Keypair.fromSeed(new Uint8Array(32).fill(9))
  const address = kp.publicKey.toBase58()
  await openMany(page)
  const file = page.getByLabel('Import from file (.txt, .json)')
  await file.setInputFiles({
    name: 'keys.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(Array.from(kp.secretKey))),
  })

  await expect(page.getByTestId(`wallet-${address}`)).toContainText('sign')
  await expect(file).toHaveValue('')
  await page.getByLabel('Fee sponsor').selectOption(address)
  await expect(page.getByLabel('Fee sponsor')).toHaveValue(address)
})

test('a wallet that fails to scan is flagged next to it', async ({ page }) => {
  const broken = addr(2)
  await mockApis(page, { failOwners: [broken] })
  await openMany(page)
  await addAddresses(page, `${OWNER}\n${broken}`)
  await scanButton(page).click()

  await expect(page.getByTestId(`wallet-${broken}`)).toContainText(/scan failed/i)
  const good = page.getByTestId(`wallet-${OWNER}`)
  await expect(good).toContainText('scanned')
  await expect(good).not.toContainText(/not scanned|scan failed/i)
  await expect(page.getByTestId('summary-reclaim')).toHaveText(/0\.00407856 SOL/)
  await expect(page.getByTestId('summary-wallet-errors')).toContainText(/could not be scanned/i)
})

test('a price outage is reported instead of reading as nothing to clean', async ({ page }) => {
  await mockApis(page, { jupiterDown: true })
  await openMany(page)
  await addAddresses(page, OWNER)
  await scanButton(page).click()

  await expect(alert(page)).toContainText(/prices could not be loaded/i)
  await expect(page.getByTestId('summary-reclaim')).toHaveText('—')
  await expect(page.getByTestId('summary-dust')).toHaveText('—')
  await expect(page.getByTestId('summary-nfts')).toHaveText('1')
})

test('missing NFT data reads as unavailable, not as zero', async ({ page }) => {
  await mockApis(page, { dasDown: true })
  await openMany(page)
  await addAddresses(page, OWNER)
  await scanButton(page).click()

  await expect(page.getByTestId('summary-reclaim')).toHaveText(/0\.00407856 SOL/)
  await expect(page.getByTestId('summary-nfts')).toHaveText('—')
  await expect(page.getByTestId('summary-nfts-hint')).toHaveText('NFT data unavailable from this RPC for 1 wallet(s)')
  await expect(page.getByTestId(`wallet-${OWNER}`)).toContainText('NFTs unavailable')
})

test('unrecognized address entries are counted, never shown', async ({ page }) => {
  // Shaped like a pasted JSON key after an address. The address parser never decodes it, so any 64 numbers do;
  // three-digit values keep the word-boundary check below free of false matches.
  const numbers = Array.from({ length: 64 }, (_, i) => 150 + i)
  await openMany(page)
  await addAddresses(page, `${OWNER}\n[${numbers.join(',')}]`)

  const main = page.getByRole('main')
  await expect(main).toContainText('Addresses added: 1')
  await expect(main).toContainText('Entries not recognized: 64')
  await expect(main).not.toContainText('[')
  await expect(main).not.toContainText(new RegExp(`\\b(${numbers.join('|')})\\b`))
})
