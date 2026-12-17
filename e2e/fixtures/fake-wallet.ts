import { expect, type Page } from '@playwright/test'
import { Keypair, PublicKey } from '@solana/web3.js'

/** The name the fake wallet registers under. The wallet modal lists it as "E2E Wallet Detected". */
export const FAKE_WALLET_NAME = 'E2E Wallet'

const ICON = `data:image/svg+xml;base64,${Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" rx="6" fill="#b4432a"/></svg>',
).toString('base64')}`

/** A new wallet address. Only the public key leaves this function: the fake wallet never holds a secret key. */
export const newAddress = (): string => Keypair.generate().publicKey.toBase58()

interface AccountInit {
  address: string
  publicKey: number[]
}

const accountInit = (address: string): AccountInit => ({
  address,
  publicKey: Array.from(new PublicKey(address).toBytes()),
})

declare global {
  interface Window {
    /** Test hooks of the fake wallet. */
    __e2eWallet?: { register(): void; switchAccount(account: AccountInit): void }
  }
}

/**
 * Runs in the page before any app script, so it must not use anything from this module. A minimal
 * Wallet Standard wallet (standard:connect, standard:events, solana:signTransaction) that registers
 * through the standard window events, as a browser extension does: at once, or with `late` only
 * when `register()` is called. It cannot sign: the e2e tests stop at the preview.
 */
function installFakeWallet({
  name,
  icon,
  account,
  late,
}: {
  name: string
  icon: string
  account: AccountInit
  late: boolean
}) {
  const chains = ['solana:mainnet', 'solana:devnet', 'solana:testnet', 'solana:localnet'] as const
  const toAccount = (a: AccountInit) =>
    Object.freeze({
      address: a.address,
      publicKey: new Uint8Array(a.publicKey),
      chains,
      features: ['solana:signTransaction'] as const,
    })
  type Account = ReturnType<typeof toAccount>
  type ChangeListener = (properties: { accounts: readonly Account[] }) => void

  // The account the wallet hands out on connect, and the accounts the app is connected to.
  let offered = toAccount(account)
  let accounts: readonly Account[] = []
  const listeners = new Set<ChangeListener>()

  const wallet = {
    version: '1.0.0' as const,
    name,
    icon,
    chains,
    get accounts() {
      return accounts
    },
    features: {
      'standard:connect': {
        version: '1.0.0',
        connect: async () => {
          accounts = [offered]
          return { accounts }
        },
      },
      'standard:events': {
        version: '1.0.0',
        on: (event: string, listener: ChangeListener) => {
          if (event !== 'change') return () => {}
          listeners.add(listener)
          return () => {
            listeners.delete(listener)
          }
        },
      },
      'solana:signTransaction': {
        version: '1.0.0',
        supportedTransactionVersions: ['legacy', 0],
        signTransaction: async () => {
          throw new Error('The e2e wallet does not sign')
        },
      },
    },
  }

  // Both halves of the handshake: announce the wallet to an app already listening, and answer an
  // app that starts later.
  let registered = false
  const callback = (api: { register(w: typeof wallet): unknown }) => api.register(wallet)
  const register = () => {
    if (registered) return
    registered = true
    window.dispatchEvent(new CustomEvent('wallet-standard:register-wallet', { detail: callback }))
    window.addEventListener('wallet-standard:app-ready', (e) => callback((e as CustomEvent).detail))
  }

  window.__e2eWallet = {
    register,
    // As an extension does when the user picks another account: the connected app gets a change event.
    switchAccount(next) {
      offered = toAccount(next)
      if (accounts.length === 0) return
      accounts = [offered]
      for (const listener of listeners) listener({ accounts })
    },
  }
  if (!late) register()
}

/**
 * Installs the fake wallet in every document `page` loads; it offers `address` on connect. By default
 * it registers before the app starts, as an extension does. With `late` it registers once the page
 * is running (in `connectWallet`). Account-switch tests that also run under `next dev` need `late`:
 * there, React Strict Mode makes the wallet adapter of a wallet registered before the app lose its
 * subscription to the wallet's change events. The early-registration switch test runs on the
 * production build only.
 */
export async function installWallet(page: Page, address: string, opts: { late?: boolean } = {}): Promise<void> {
  await page.addInitScript(installFakeWallet, {
    name: FAKE_WALLET_NAME,
    icon: ICON,
    account: accountInit(address),
    late: opts.late ?? false,
  })
}

/** Connects through the page's own button and the wallet modal, as a user does. */
export async function connectWallet(page: Page, address: string): Promise<void> {
  const button = page.getByRole('main').getByRole('button', { name: 'Select Wallet' })
  await expect(button).toBeVisible()
  // A no-op unless the wallet was installed with `late`.
  await page.evaluate(() => window.__e2eWallet?.register())
  await button.click()
  const modal = page.getByRole('dialog').filter({ hasText: 'Connect a wallet on Solana to continue' })
  await modal.getByRole('button', { name: new RegExp(FAKE_WALLET_NAME) }).click()
  await expect(page.getByTestId(`wallet-${address}`)).toBeVisible()
}

/** Switches the connected wallet to another account, as the extension does. */
export async function switchAccount(page: Page, address: string): Promise<void> {
  await page.evaluate((next) => window.__e2eWallet?.switchAccount(next), accountInit(address))
}
