import { expect, test, type Page } from '@playwright/test'
import { connectWallet, installWallet, newAddress, switchAccount } from './fixtures/fake-wallet'
import { addr, fixtureAccount, mockApis, NFT_IMAGE, type MockOptions } from './fixtures/rpc-mock'

// Execution is unit-tested only: these tests stop at the preview and never press Sign & send.

const scanButton = (page: Page) => page.getByRole('button', { name: 'Scan', exact: true })
const reviewButton = (page: Page) => page.getByRole('main').getByRole('button', { name: 'Review', exact: true })
const preview = (page: Page) => page.getByRole('dialog', { name: 'Review' })
const signButton = (page: Page) => preview(page).getByTestId('sign-and-send')

/** The fake wallet connected with a fresh address that holds the fixture accounts, scanned. */
async function scanConnectedWallet(page: Page, opts: MockOptions = {}, wallet: { late?: boolean } = {}): Promise<string> {
  const owner = newAddress()
  await mockApis(page, { ...opts, owner })
  await installWallet(page, owner, wallet)
  await page.goto('/')
  await connectWallet(page, owner)
  await scanButton(page).click()
  await expect(page.getByTestId('summary-reclaim')).toHaveText(/SOL/)
  return owner
}

test('cleanup review shows the burn in red, the SOL returned and an enabled Sign & send', async ({ page }) => {
  const owner = await scanConnectedWallet(page)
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
  const owner = await scanConnectedWallet(page)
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

const NOT_CONNECTED = 'Wallet not connected — connect it or switch back to this account.'

test('an open review cannot be signed once the wallet switches to another account', async ({ page }) => {
  const owner = await scanConnectedWallet(page, {}, { late: true })
  await reviewButton(page).click()
  await expect(signButton(page)).toBeEnabled()

  await switchAccount(page, newAddress())
  await expect(preview(page).getByTestId(`preview-wallet-${owner}`)).toContainText(NOT_CONNECTED)
  await expect(signButton(page)).toBeDisabled()
  await expect(signButton(page)).toHaveText(NOT_CONNECTED)
})

test('a failed simulation is explained in plain words and the transaction is not sent', async ({ page }) => {
  const owner = await scanConnectedWallet(page, { simErr: { InsufficientFundsForRent: { account_index: 0 } } })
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
  const owner = await scanConnectedWallet(page, { balance: 0 })
  await reviewButton(page).click()

  const wallet = preview(page).getByTestId(`preview-wallet-${owner}`)
  await expect(wallet).toContainText(/needs SOL for fees/i)
  await expect(wallet).not.toContainText(/sponsor/i)
  await expect(signButton(page)).toBeDisabled()
})

test('spam NFT candidates are selected on request and burned without typing BURN', async ({ page }) => {
  const owner = await scanConnectedWallet(page)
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
  await scanConnectedWallet(page)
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
