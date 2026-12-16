import { expect, test, type Page } from '@playwright/test'
import { Keypair } from '@solana/web3.js'
import bs58 from 'bs58'
import { addr, fixtureAccount, mockApis, NFT_IMAGE, OWNER, type MockOptions } from './fixtures/rpc-mock'

// Execution is unit-tested only: these tests stop at the preview and never press Sign & send.

const scanButton = (page: Page) => page.getByRole('button', { name: 'Scan', exact: true })
const reviewButton = (page: Page) => page.getByRole('main').getByRole('button', { name: 'Review', exact: true })
const preview = (page: Page) => page.getByRole('dialog', { name: 'Review' })
const signButton = (page: Page) => preview(page).getByTestId('sign-and-send')

async function openMany(page: Page) {
  await page.goto('/')
  await page.getByRole('tab', { name: 'Many wallets' }).click()
}

async function addAddresses(page: Page, text: string) {
  await page.getByLabel('Addresses (view only)').fill(text)
  await page.getByRole('button', { name: 'Add addresses' }).click()
}

async function scan(page: Page) {
  await scanButton(page).click()
  await expect(page.getByTestId('summary-reclaim')).toHaveText(/SOL/)
}

/** A wallet with a key generated here (never a real one) holding the fixture accounts, scanned. */
async function scanKeyedWallet(page: Page, opts: MockOptions = {}): Promise<string> {
  const kp = Keypair.generate()
  const owner = kp.publicKey.toBase58()
  await mockApis(page, { ...opts, owner })
  await openMany(page)
  await page.getByLabel('Private keys (stay in this browser)').fill(bs58.encode(kp.secretKey))
  await page.getByRole('button', { name: 'Import keys' }).click()
  await expect(page.getByTestId(`wallet-${owner}`)).toContainText('sign')
  await scan(page)
  return owner
}

async function openSettings(page: Page) {
  await page.getByRole('banner').getByRole('button', { name: 'settings', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
}

test('cleanup review shows the burn in red, the SOL returned and an enabled Sign & send', async ({ page }) => {
  const owner = await scanKeyedWallet(page)
  await expect(page.getByRole('tab', { name: 'Cleanup' })).toHaveAttribute('aria-selected', 'true')
  await reviewButton(page).click()

  const dialog = preview(page)
  await expect(dialog).toBeVisible()
  const burn = dialog.getByTestId(`action-burn-close:${owner}:${fixtureAccount(owner, 'unpriced')}`)
  await expect(burn.getByText('Burn', { exact: true })).toHaveClass(/\btext-brand\b/)
  await expect(dialog.getByTestId(`action-close-empty:${owner}:${fixtureAccount(owner, 'emptyA')}`)).toBeVisible()
  await expect(dialog.getByTestId(`action-close-empty:${owner}:${fixtureAccount(owner, 'emptyB')}`)).toBeVisible()
  // 2 empty accounts + the burned-and-closed unpriced one, 0.00203928 SOL each.
  await expect(dialog.getByTestId('preview-total-reclaim')).toHaveText(/0\.00611784 SOL/)
  await expect(dialog.getByTestId(`preview-wallet-${owner}`)).toContainText('Simulation OK')
  await expect(dialog.getByLabel('Type BURN to confirm')).toHaveCount(0)
  await expect(signButton(page)).toBeEnabled()
  await expect(signButton(page)).toHaveText('Sign & send')
})

test('burning a valuable token needs BURN typed exactly', async ({ page }) => {
  const owner = await scanKeyedWallet(page)
  const row = page.getByTestId(`token-${fixtureAccount(owner, 'valuable')}`)
  const burnBox = row.getByRole('checkbox', { name: /^Burn / })
  await expect(burnBox).not.toBeChecked()
  await burnBox.check()
  await reviewButton(page).click()

  const confirm = preview(page).getByLabel('Type BURN to confirm')
  await expect(confirm).toBeVisible()
  await expect(signButton(page)).toBeDisabled()
  await confirm.fill('burn')
  await expect(signButton(page)).toBeDisabled()
  await confirm.fill('BURN')
  await expect(signButton(page)).toBeEnabled()
})

test('a view-only wallet cannot be signed for', async ({ page }) => {
  await mockApis(page)
  await openMany(page)
  await addAddresses(page, OWNER)
  await scan(page)
  await reviewButton(page).click()

  await expect(preview(page)).toBeVisible()
  await expect(signButton(page)).toBeDisabled()
  await expect(signButton(page)).toHaveText('View-only — import the key or connect the wallet')
})

test('a failed simulation is explained in plain words and the transaction is not sent', async ({ page }) => {
  const owner = await scanKeyedWallet(page, { simErr: { InsufficientFundsForRent: { account_index: 0 } } })
  await reviewButton(page).click()

  const wallet = preview(page).getByTestId(`preview-wallet-${owner}`)
  await expect(wallet).toContainText(
    'An account would be left with less SOL than the minimum it must keep for rent. Add a little SOL to the wallet and try again.',
  )
  await expect(wallet).toContainText('Will not be sent')
  await expect(wallet).not.toContainText('InsufficientFundsForRent')
  await expect(signButton(page)).toBeDisabled()
})

test('a wallet with no SOL for fees is blocked with a hint', async ({ page }) => {
  const owner = await scanKeyedWallet(page, { balance: 0 })
  await reviewButton(page).click()

  const wallet = preview(page).getByTestId(`preview-wallet-${owner}`)
  await expect(wallet).toContainText(/needs SOL for fees/i)
  await expect(wallet).toContainText(/fee sponsor/i)
  await expect(signButton(page)).toBeDisabled()
})

test('more than 20 wallets need an own Jupiter key to sell', async ({ page }) => {
  test.setTimeout(120_000)
  const rpcUrl = 'https://mainnet.helius-rpc.com/?api-key=e2e-test'
  await mockApis(page, { rpcUrl })
  await openMany(page)
  await openSettings(page)
  await page.getByLabel('Custom Solana RPC').fill(rpcUrl)
  await page.getByRole('button', { name: 'Save' }).click()
  const others = Array.from({ length: 20 }, (_, i) => addr(100 + i))
  await addAddresses(page, [OWNER, ...others].join('\n'))
  await expect(page.getByTestId('own-keys-banner')).toBeHidden()
  await scanButton(page).click()
  await expect(page.getByTestId('summary-reclaim')).toHaveText(/SOL/, { timeout: 90_000 })

  await page.getByRole('tab', { name: 'Sell' }).click()
  const banner = page.getByTestId('sell-own-key-banner')
  await expect(banner).toBeVisible()
  await expect(banner.getByRole('button', { name: 'Open settings' })).toBeVisible()
  // The dust token is selected, so only the missing key keeps Review disabled.
  await expect(page.getByTestId(`sell-${fixtureAccount(OWNER, 'dust')}`).getByRole('checkbox')).toBeChecked()
  await expect(reviewButton(page)).toBeDisabled()

  await banner.getByRole('button', { name: 'Open settings' }).click()
  await page.getByLabel('Jupiter API key').fill('e2e-test-key')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(banner).toBeHidden()
  await expect(reviewButton(page)).toBeEnabled()
})

test('spam NFT candidates are selected on request and burned without typing BURN', async ({ page }) => {
  const owner = await scanKeyedWallet(page)
  await page.getByRole('tab', { name: 'NFTs' }).click()
  const card = page.getByTestId(`nft-${addr(15)}`)
  await expect(card).toContainText('Free Mint #1')
  await expect(card.getByRole('checkbox')).not.toBeChecked()
  await expect(reviewButton(page)).toBeDisabled()

  await page.getByRole('button', { name: 'Select spam candidates' }).click()
  await expect(card.getByRole('checkbox')).toBeChecked()
  await reviewButton(page).click()

  const dialog = preview(page)
  await expect(dialog.getByTestId(`action-burn-nft:${owner}:${addr(15)}`)).toBeVisible()
  await expect(dialog.getByTestId('preview-total-reclaim')).toHaveText(/≈/)
  await expect(dialog.getByLabel('Type BURN to confirm')).toHaveCount(0)
  await expect(signButton(page)).toBeEnabled()
})

test('NFT images are not loaded until the user turns them on', async ({ page }) => {
  const imageRequests: string[] = []
  page.on('request', (req) => {
    if (req.url() === NFT_IMAGE) imageRequests.push(req.url())
  })
  await mockApis(page)
  await openMany(page)
  await addAddresses(page, OWNER)
  await scan(page)
  await page.getByRole('tab', { name: 'NFTs' }).click()

  const card = page.getByTestId(`nft-${addr(15)}`)
  await card.scrollIntoViewIfNeeded()
  await expect(card).toContainText('Free Mint #1')
  const toggle = page.getByRole('checkbox', { name: 'Show images' })
  await expect(toggle).not.toBeChecked()
  await expect(card.getByTestId('nft-placeholder')).toBeVisible()
  await expect(card.locator('img')).toHaveCount(0)
  // Switching tabs and coming back renders the grid again; still nothing is fetched.
  await page.getByRole('tab', { name: 'Cleanup' }).click()
  await page.getByRole('tab', { name: 'NFTs' }).click()
  await expect(card.getByTestId('nft-placeholder')).toBeVisible()
  expect(imageRequests).toEqual([])

  // The same page does fetch the image once asked to, so the check above can see a request.
  const fetched = page.waitForRequest(NFT_IMAGE)
  await toggle.check()
  await card.scrollIntoViewIfNeeded()
  await fetched
  await expect(card.locator('img')).toHaveAttribute('src', NFT_IMAGE)
  await expect(card.getByTestId('nft-placeholder')).toHaveCount(0)
})
