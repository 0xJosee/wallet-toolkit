// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Keypair, type VersionedTransaction } from '@solana/web3.js'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { PreviewDialog } from '@/components/run/preview-dialog'
import { txErrorText } from '@/components/run/progress-list'
import { USDC_MINT, WSOL_MINT } from '@/config/constants'
import type { RunApi } from '@/hooks/use-run'
import { en } from '@/lib/i18n'
import type { SolSigner } from '@/solana/signer'
import type { Action, PlannedTx } from '@/solana/types'

const OWNER = Keypair.generate().publicKey.toBase58()
const signer: SolSigner = { address: OWNER, kind: 'wallet', signAll: vi.fn() }
const canSign = (a: string) => (a === OWNER ? signer : null)

beforeAll(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute('open')
  }
})
afterEach(cleanup)

let seq = 0
function action(o: Partial<Action> = {}): Action {
  const target = `acct-${++seq}`
  return {
    id: `close-empty:${OWNER}:${target}`,
    kind: 'close-empty',
    owner: OWNER,
    target,
    label: `Token ${seq}`,
    instructions: [],
    reclaimLamports: 2_039_280n,
    reclaimIsEstimate: false,
    ...o,
  }
}

function plan(o: Partial<PlannedTx> = {}): PlannedTx {
  return {
    id: `plan-${++seq}`,
    owner: OWNER,
    feePayer: OWNER,
    actions: [action()],
    tx: {} as VersionedTransaction,
    lastValidBlockHeight: 1,
    via: 'rpc',
    simulation: { ok: true, unitsConsumed: 20_000 },
    estFeeLamports: 5_240n,
    ...o,
  }
}

function sell(outputMint: string, outAmount: string, priceImpactPct: number | null, o: Partial<PlannedTx> = {}): PlannedTx {
  return plan({
    via: 'jupiter',
    actions: [action({ kind: 'sell', reclaimLamports: 0n, label: `DUST ${seq}` })],
    sell: {
      mint: `mint-${seq}`,
      tokenAccount: `ata-${seq}`,
      rawAmount: 1_000n,
      outputMint,
      slippageBps: null,
      inAmount: '1000',
      outAmount,
      priceImpactPct,
      gasless: false,
    },
    ...o,
  })
}

function runApi(o: Partial<RunApi>): RunApi {
  return {
    phase: 'preview',
    plans: [],
    results: [],
    funding: new Map([[OWNER, 'ok']]),
    unquotable: [],
    planErrors: new Map(),
    plan: vi.fn(),
    planSells: vi.fn(),
    run: vi.fn(async () => {}),
    retryFailed: vi.fn(async () => {}),
    reset: vi.fn(),
    ...o,
  }
}

const show = (run: RunApi, signerFor = canSign) =>
  render(<PreviewDialog run={run} open onClose={() => {}} signerFor={signerFor} />)
const signButton = () => screen.getByTestId('sign-and-send') as HTMLButtonElement

describe('PreviewDialog sells', () => {
  it('shows each quote in the output token units and flags a price impact worse than -5 %', () => {
    const toSol = sell(WSOL_MINT, '2000', -0.1)
    const toUsdc = sell(USDC_MINT, '1500000', -6.5)
    show(runApi({ plans: [toSol, toUsdc] }))

    expect(screen.getByTestId(`plan-${toSol.id}`).textContent).toContain('Expected 0.000002 SOL')
    expect(screen.getByTestId(`plan-${toUsdc.id}`).textContent).toContain('Expected 1.5 USDC')
    expect(screen.getByText('price impact -6.50 %').className).toMatch(/\btext-brand\b/)
    expect(screen.getByText('price impact -0.10 %').className).not.toMatch(/\btext-brand\b/)
    expect(screen.getByTestId('preview-total-output').textContent).toBe('0.000002 SOL + 1.5 USDC')
  })

  it('explains unsafe and unquotable sells with the sell texts', () => {
    const unsafe = sell(WSOL_MINT, '2000', -0.1, { simulation: { ok: false, error: 'order_unsafe', logs: [] } })
    const req = { owner: OWNER, mint: 'm', tokenAccount: 'ata-x', rawAmount: 5n, label: 'NOROUTE · 5', usdValue: 0.5 }
    show(runApi({ plans: [unsafe], unquotable: [{ req, error: 'order_failed' }] }))

    const wallet = screen.getByTestId(`preview-wallet-${OWNER}`).textContent
    expect(wallet).toContain(`Will not be sent: ${en['sell.err.order_unsafe']}`)
    expect(wallet).toContain(`NOROUTE · 5 — ${en['sell.err.order_failed']}`)
    expect(signButton().disabled).toBe(true)
  })
})

describe('txErrorText', () => {
  it('uses the sell texts for sell codes and never echoes raw errors', () => {
    const s = sell(WSOL_MINT, '1', 0)
    expect(txErrorText(s, 'order_invalid')).toBe(en['sell.err.order_invalid'])
    expect(txErrorText(s, 'network')).toBe(en['tx.err.network'])
    expect(txErrorText(s, 'rejected')).toBe(en['tx.err.rejected'])
    expect(txErrorText(s, 'outcome_unknown')).toBe(en['tx.err.outcomeUnknown'])
    expect(txErrorText(s, 'price_moved')).toBe(en['sell.err.price_moved'])
    expect(txErrorText(s, 'no_signer')).toBe(en['tx.err.noSigner'])
    expect(txErrorText(s, 'Slippage exceeded <b>raw</b>')).toBe(en['tx.err.generic'])
  })

  it('uses humanizeSimError for rpc plans', () => {
    const p = plan()
    expect(txErrorText(p, '{"InsufficientFundsForRent":{"account_index":0}}')).toBe(en['tx.err.rent'])
    expect(txErrorText(p, en['tx.err.noFeeSol'])).toBe(en['tx.err.noFeeSol'])
    expect(txErrorText(p, 'something raw')).toBe(en['tx.err.generic'])
  })
})

describe('PreviewDialog Sign & send', () => {
  it('needs BURN typed exactly when an action requires it', () => {
    const burn = action({
      kind: 'burn-close',
      burn: { mint: 'm', uiAmount: '2', usdValue: 6, requiresTypedConfirm: true },
    })
    const run = runApi({ plans: [plan({ actions: [burn] })] })
    show(run)

    expect(signButton().disabled).toBe(true)
    const field = screen.getByLabelText('Type BURN to confirm')
    fireEvent.change(field, { target: { value: 'burn' } })
    expect(signButton().disabled).toBe(true)
    fireEvent.change(field, { target: { value: 'BURNED' } })
    expect(signButton().disabled).toBe(true)
    fireEvent.change(field, { target: { value: ' BURN ' } })
    expect(signButton().disabled).toBe(false)
    fireEvent.click(signButton())
    expect(run.run).toHaveBeenCalledTimes(1)
  })

  it('asks for nothing typed when no action requires it', () => {
    show(runApi({ plans: [plan()] }))
    expect(screen.queryByLabelText('Type BURN to confirm')).toBeNull()
    expect(signButton().disabled).toBe(false)
  })

  it('is disabled with the not-connected text when an owner has no signer', () => {
    show(runApi({ plans: [plan()] }), () => null)
    expect(signButton().disabled).toBe(true)
    expect(signButton().textContent).toBe(en['preview.notConnected'])
  })

  it('goes ahead for the wallet that can sign and marks the others as skipped', () => {
    const OTHER = Keypair.generate().publicKey.toBase58()
    const keyed = plan()
    const unsignable = plan({ owner: OTHER, feePayer: OTHER, actions: [action({ owner: OTHER })] })
    const run = runApi({ plans: [keyed, unsignable] })
    show(run)

    expect(signButton().disabled).toBe(false)
    expect(signButton().textContent).toBe(en['preview.sign'])
    expect(screen.getByTestId(`preview-wallet-${OTHER}`).textContent).toContain(en['preview.notConnected'])
    expect(screen.getByTestId(`plan-${unsignable.id}`).textContent).toContain(
      `${en['preview.notSent']}: ${en['preview.notConnected']}`,
    )
    expect(screen.getByTestId(`preview-wallet-${OWNER}`).textContent).not.toContain(en['preview.notConnected'])
    expect(screen.getByTestId(`plan-${keyed.id}`).textContent).not.toContain(en['preview.notSent'])
    // Totals cover what this click sends: the keyed wallet only.
    expect(screen.getByTestId('preview-total-reclaim').textContent).toBe('0.00203928 SOL')
    fireEvent.click(signButton())
    expect(run.run).toHaveBeenCalledTimes(1)
  })

  it('blocks a wallet whose fee payer needs SOL', () => {
    show(runApi({ plans: [plan()], funding: new Map([[OWNER, 'needs_sol']]) }))
    expect(screen.getByTestId(`preview-wallet-${OWNER}`).textContent).toContain(en['preview.needsSol'])
    expect(signButton().disabled).toBe(true)
  })

  it('counts SOL returned only from plans that passed simulation, with ≈ for estimates', () => {
    const nft = action({ kind: 'burn-nft', reclaimLamports: 10_000_000n, reclaimIsEstimate: true })
    const failed = plan({ simulation: { ok: false, error: 'x', logs: [] } })
    show(runApi({ plans: [plan(), plan({ actions: [nft] }), failed] }))
    expect(screen.getByTestId('preview-total-reclaim').textContent).toBe('≈ 0.01203928 SOL')
  })
})
