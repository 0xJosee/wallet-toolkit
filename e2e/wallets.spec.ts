import { expect, test, type Page } from '@playwright/test'
import { connectWallet, FAKE_WALLET_NAME, installWallet, newAddress, switchAccount } from './fixtures/fake-wallet'
import { mockApis } from './fixtures/rpc-mock'

const scanButton = (page: Page) => page.getByRole('button', { name: 'Scan', exact: true })
// Next's route announcer is also role="alert", so look for our alerts inside the page content.
const alert = (page: Page) => page.getByRole('main').getByRole('alert')
const PRIVACY_LINE = 'This site never asks for your private key.'

/** Opens the page with the fake wallet offering `owner`, and connects it. */
async function openConnected(page: Page, owner: string, opts: { late?: boolean } = {}) {
  await installWallet(page, owner, opts)
  await page.goto('/')
  await connectWallet(page, owner)
}

test('loading the page and listing the wallet trigger no CSP violations', async ({ page }) => {
  const violations: string[] = []
  page.on('console', (m) => {
    if (m.type() === 'error' && /Content Security Policy|Refused to/i.test(m.text())) violations.push(m.text())
  })
  await installWallet(page, newAddress())
  await page.goto('/', { waitUntil: 'networkidle' })
  await page.getByRole('main').getByRole('button', { name: 'Select Wallet' }).click()
  // The wallet's icon is a data: URI, as Wallet Standard requires.
  await expect(page.getByRole('img', { name: `${FAKE_WALLET_NAME} icon` })).toBeVisible()

  expect(violations).toEqual([])
})

test('disconnected, the page offers the wallet connection and nothing else', async ({ page }) => {
  await page.goto('/')
  const main = page.getByRole('main')
  await expect(main.getByRole('button', { name: 'Select Wallet' })).toBeVisible()
  await expect(main).toContainText(PRIVACY_LINE)
  await expect(scanButton(page)).toHaveCount(0)
  await expect(main.getByRole('tab')).toHaveCount(0)
})

test('the connected wallet is scanned and summarized', async ({ page }) => {
  const owner = newAddress()
  await mockApis(page, { owner })
  await openConnected(page, owner)
  await scanButton(page).click()

  await expect(page.getByTestId('summary-reclaim')).toHaveText(/0\.00407856 SOL/)
  await expect(page.getByTestId('summary-dust')).toHaveText(/\$0\.40/)
  await expect(page.getByTestId('summary-nfts')).toHaveText('1')
})

/** Connects `first`, scans it, switches the wallet to `second` and expects `second` rescanned without a click. */
async function expectSwitchRescans(page: Page, opts: { late: boolean }) {
  const first = newAddress()
  const second = newAddress()
  // Only the second account holds the fixture accounts.
  await mockApis(page, { owner: second })
  await openConnected(page, first, opts)
  await scanButton(page).click()
  await expect(page.getByTestId('summary-nfts')).toHaveText('0')

  await switchAccount(page, second)
  await expect(page.getByTestId(`wallet-${second}`)).toBeVisible()
  await expect(page.getByTestId(`wallet-${first}`)).toHaveCount(0)
  await expect(page.getByTestId('summary-nfts')).toHaveText('1')
  await expect(page.getByTestId('summary-reclaim')).toHaveText(/0\.00407856 SOL/)
}

test('switching account in the wallet rescans the new address', async ({ page }) => {
  await expectSwitchRescans(page, { late: true })
})

test('switching account in a wallet registered before the app, as an extension is, rescans the new address', async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.config.metadata.build !== 'production',
    'Production build only: under React Strict Mode (next dev), @solana/wallet-standard-wallet-adapter-react ' +
      'destroys the adapter of a wallet registered before the app, which drops its subscription to the ' +
      "wallet's change events, so account switches never reach the page.",
  )
  await expectSwitchRescans(page, { late: false })
})

test('without NEXT_PUBLIC_REPO_URL no link to github.com is rendered', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('main')).toContainText(PRIVACY_LINE)
  await expect(page.locator('a[href*="github.com" i]')).toHaveCount(0)
})

test('page has no seed/recovery phrase wording', async ({ page }) => {
  const owner = newAddress()
  await mockApis(page, { owner })
  await installWallet(page, owner)
  await page.goto('/')
  await expect(page.getByRole('main')).toContainText(PRIVACY_LINE)
  await expect(page.locator('body')).not.toContainText(/seed phrase|recovery phrase/i)

  await connectWallet(page, owner)
  await scanButton(page).click()
  await expect(page.getByTestId('summary-reclaim')).toHaveText(/SOL/)
  await expect(page.locator('body')).not.toContainText(/seed phrase|recovery phrase/i)

  await page.getByRole('banner').getByRole('button', { name: 'settings', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
  await expect(page.locator('body')).not.toContainText(/seed phrase|recovery phrase/i)
})

test('a wallet that fails to scan is flagged', async ({ page }) => {
  const owner = newAddress()
  await mockApis(page, { owner, failOwners: [owner] })
  await openConnected(page, owner)
  await scanButton(page).click()

  await expect(page.getByRole('main')).toContainText('Scan failed. Scan again to retry.')
  await expect(page.getByTestId('summary-wallet-errors')).toContainText(/could not be scanned/i)
})

test('a price outage is reported instead of reading as nothing to clean', async ({ page }) => {
  const owner = newAddress()
  await mockApis(page, { owner, jupiterDown: true })
  await openConnected(page, owner)
  await scanButton(page).click()

  await expect(alert(page)).toContainText(/prices could not be loaded/i)
  await expect(page.getByTestId('summary-reclaim')).toHaveText('—')
  await expect(page.getByTestId('summary-dust')).toHaveText('—')
  await expect(page.getByTestId('summary-nfts')).toHaveText('1')
})

test('missing NFT data reads as unavailable, not as zero', async ({ page }) => {
  const owner = newAddress()
  await mockApis(page, { owner, dasDown: true })
  await openConnected(page, owner)
  await scanButton(page).click()

  await expect(page.getByTestId('summary-reclaim')).toHaveText(/0\.00407856 SOL/)
  await expect(page.getByTestId('summary-nfts')).toHaveText('—')
  await expect(page.getByTestId('summary-nfts-hint')).toHaveText('NFT data is unavailable from this RPC for this wallet')
  await expect(page.getByRole('main')).toContainText('NFTs unavailable')
})
