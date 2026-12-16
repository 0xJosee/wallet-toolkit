// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react'
import { Keypair, type Connection, type VersionedTransaction } from '@solana/web3.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WSOL_MINT } from '@/config/constants'
import { en } from '@/lib/i18n'
import { DEFAULT_SETTINGS } from '@/lib/settings'
import { useRun, PREVIEW_MAX_AGE_MS, type RunDeps } from '@/hooks/use-run'
import type { JupiterClient } from '@/solana/jupiter'
import { quoteSells, refreshStale, type SellRequest } from '@/solana/ops/sell'
import type { SolSigner } from '@/solana/signer'
import { buildPlans } from '@/solana/tx/build'
import { TX_ERROR } from '@/solana/tx/errors'
import { executePlans } from '@/solana/tx/execute'
import type { Action, PlannedTx, TxResult } from '@/solana/types'

vi.mock('@/solana/tx/build', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/solana/tx/build')>()),
  buildPlans: vi.fn(),
}))
vi.mock('@/solana/tx/execute', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/solana/tx/execute')>()),
  executePlans: vi.fn(),
}))
vi.mock('@/solana/ops/sell', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/solana/ops/sell')>()),
  quoteSells: vi.fn(),
  refreshStale: vi.fn(),
}))

const buildMock = vi.mocked(buildPlans)
const executeMock = vi.mocked(executePlans)
const quoteMock = vi.mocked(quoteSells)
const refreshMock = vi.mocked(refreshStale)

const OWNER = Keypair.generate().publicKey.toBase58()
const SPONSOR = Keypair.generate().publicKey.toBase58()
const CONN = { fake: 'conn' } as unknown as Connection
const JUP = { fake: 'jup' } as unknown as JupiterClient

let seq = 0
const uid = (p: string) => `${p}-${++seq}`

function action(owner = OWNER, kind: Action['kind'] = 'close-empty'): Action {
  const target = uid('acct')
  return {
    id: `${kind}:${owner}:${target}`,
    kind,
    owner,
    target,
    label: target,
    instructions: [],
    reclaimLamports: 2_039_280n,
    reclaimIsEstimate: false,
  }
}

function rpcPlan(actions: Action[], o: Partial<PlannedTx> = {}): PlannedTx {
  return {
    id: uid('plan'),
    owner: actions[0].owner,
    feePayer: actions[0].owner,
    actions,
    tx: {} as VersionedTransaction,
    lastValidBlockHeight: 100,
    via: 'rpc',
    simulation: { ok: true, unitsConsumed: 20_000 },
    estFeeLamports: 10_000n,
    ...o,
  }
}

function sellReq(owner = OWNER): SellRequest {
  return { owner, mint: uid('mint'), tokenAccount: uid('ata'), rawAmount: 1_000n, label: 'DUST', usdValue: 0.4 }
}

function sellPlan(req: SellRequest, o: Partial<PlannedTx> = {}): PlannedTx {
  return {
    id: uid('sell'),
    owner: req.owner,
    feePayer: req.owner,
    actions: [{ ...action(req.owner, 'sell'), id: `sell:${req.owner}:${req.mint}`, target: req.mint, label: req.label }],
    tx: {} as VersionedTransaction,
    lastValidBlockHeight: 0,
    via: 'jupiter',
    jupiterRequestId: uid('req'),
    orderFetchedAt: 0,
    simulation: { ok: true, unitsConsumed: 50_000 },
    estFeeLamports: 5_000n,
    sell: {
      mint: req.mint,
      tokenAccount: req.tokenAccount,
      rawAmount: req.rawAmount,
      outputMint: WSOL_MINT,
      slippageBps: null,
      inAmount: '1000',
      outAmount: '2000',
      priceImpactPct: -0.1,
      gasless: false,
    },
    ...o,
  }
}

const confirmedAll = async (...args: Parameters<typeof executePlans>) => {
  const [, plans, , , onUpdate] = args
  return plans.map((p) => {
    const r: TxResult = { planId: p.id, status: 'confirmed', signature: `sig-${p.id}` }
    onUpdate(r)
    return r
  })
}

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

let clock = 0
const signer = (address: string): SolSigner => ({ address, kind: 'keypair', signAll: vi.fn() })
let signers: Map<string, SolSigner>
let deps: RunDeps

beforeEach(() => {
  seq = 0
  clock = 1_000_000
  buildMock.mockReset()
  executeMock.mockReset()
  quoteMock.mockReset()
  refreshMock.mockReset()
  executeMock.mockImplementation(confirmedAll)
  refreshMock.mockImplementation(async (_j, _c, plans) => plans)
  signers = new Map([
    [OWNER, signer(OWNER)],
    [SPONSOR, signer(SPONSOR)],
  ])
  deps = {
    conn: CONN,
    jup: JUP,
    settings: { ...DEFAULT_SETTINGS, slippageBps: 75 },
    signerFor: (a) => signers.get(a) ?? null,
    feePayerFor: (o) => o,
    balances: new Map([
      [OWNER, 1_000_000_000n],
      [SPONSOR, 1_000_000_000n],
    ]),
    onFinished: vi.fn(),
    now: () => clock,
  }
})

afterEach(() => vi.clearAllMocks())

function setup() {
  return renderHook(() => useRun(deps))
}

describe('useRun planning', () => {
  it('builds one set of plans per owner with the chosen fee payer and shows the preview', async () => {
    const a = [action(), action()]
    const plans = [rpcPlan(a, { feePayer: SPONSOR })]
    buildMock.mockResolvedValue(plans)
    deps.feePayerFor = () => SPONSOR
    const { result } = setup()

    await act(() => result.current.plan(new Map([[OWNER, a]])))

    expect(buildMock).toHaveBeenCalledTimes(1)
    expect(buildMock.mock.calls[0][0]).toBe(CONN)
    expect(buildMock.mock.calls[0][1]).toEqual({ owner: OWNER, feePayer: SPONSOR, actions: a, settings: deps.settings })
    expect(result.current.phase).toBe('preview')
    expect(result.current.plans).toEqual(plans)
    expect(result.current.funding.get(SPONSOR)).toBe('ok')
  })

  it('reports a wallet whose plans could not be built instead of dropping it silently', async () => {
    buildMock.mockRejectedValue(new Error('fetch failed'))
    const { result } = setup()

    await act(() => result.current.plan(new Map([[OWNER, [action()]]])))

    expect(result.current.phase).toBe('preview')
    expect(result.current.plans).toEqual([])
    expect(result.current.planErrors.get(OWNER)).toBe(TX_ERROR.network)
  })

  it('flags a fee payer whose scanned balance cannot cover the fees', async () => {
    buildMock.mockResolvedValue([rpcPlan([action()])])
    deps.balances = new Map([[OWNER, 0n]])
    const { result } = setup()

    await act(() => result.current.plan(new Map([[OWNER, [action()]]])))

    expect(result.current.funding.get(OWNER)).toBe('needs_sol')
  })

  it('keeps unquotable sells apart from the plans', async () => {
    const ok = sellReq()
    const bad = sellReq()
    const okPlan = sellPlan(ok)
    quoteMock.mockResolvedValue([okPlan, { req: bad, error: 'order_unsafe' }])
    const { result } = setup()

    await act(() => result.current.planSells([ok, bad], WSOL_MINT))

    expect(quoteMock).toHaveBeenCalledWith(JUP, CONN, [ok, bad], WSOL_MINT, 75)
    expect(result.current.plans).toEqual([okPlan])
    expect(result.current.unquotable).toEqual([{ req: bad, error: 'order_unsafe' }])
    expect(result.current.phase).toBe('preview')
  })
})

describe('useRun execution', () => {
  it('ignores run() and retryFailed() while a run is in progress, and run() after it is done', async () => {
    const plan = rpcPlan([action()])
    buildMock.mockResolvedValue([plan])
    const gate = deferred<void>()
    executeMock.mockImplementation(async (...args) => {
      await gate.promise
      return confirmedAll(...args)
    })
    const { result } = setup()
    await act(() => result.current.plan(new Map([[OWNER, plan.actions]])))

    let first!: Promise<void>
    act(() => {
      first = result.current.run()
    })
    await act(() => result.current.run())
    await act(() => result.current.retryFailed())
    expect(result.current.phase).toBe('running')
    expect(executeMock).toHaveBeenCalledTimes(1)

    await act(async () => {
      gate.resolve()
      await first
    })
    expect(result.current.phase).toBe('done')
    expect(result.current.results).toEqual([{ planId: plan.id, status: 'confirmed', signature: `sig-${plan.id}` }])
    expect(deps.onFinished).toHaveBeenCalledTimes(1)

    await act(() => result.current.run())
    expect(executeMock).toHaveBeenCalledTimes(1)
  })

  it('does not plan while running, and reset() cannot abandon a run', async () => {
    const plan = rpcPlan([action()])
    buildMock.mockResolvedValue([plan])
    const gate = deferred<void>()
    executeMock.mockImplementation(async (...args) => {
      await gate.promise
      return confirmedAll(...args)
    })
    const { result } = setup()
    await act(() => result.current.plan(new Map([[OWNER, plan.actions]])))
    let running!: Promise<void>
    act(() => {
      running = result.current.run()
    })

    await act(() => result.current.plan(new Map([[OWNER, [action()]]])))
    act(() => result.current.reset())
    expect(buildMock).toHaveBeenCalledTimes(1)
    expect(result.current.phase).toBe('running')

    await act(async () => {
      gate.resolve()
      await running
    })
    expect(result.current.phase).toBe('done')
  })

  it('sends rpc plans first, then sells, never plans that failed simulation', async () => {
    const simError = '{"InsufficientFundsForRent":{"account_index":0}}'
    const good = rpcPlan([action()])
    const failed = rpcPlan([action()], { simulation: { ok: false, error: simError, logs: [] } })
    buildMock.mockResolvedValue([good, failed])
    const { result } = setup()
    await act(() => result.current.plan(new Map([[OWNER, [...good.actions, ...failed.actions]]])))

    await act(() => result.current.run())

    expect(executeMock).toHaveBeenCalledTimes(1)
    expect(executeMock.mock.calls[0][1]).toEqual([good])
    const byId = new Map(result.current.results.map((r) => [r.planId, r]))
    expect(byId.get(good.id)?.status).toBe('confirmed')
    expect(byId.get(failed.id)).toEqual({ planId: failed.id, status: 'failed', error: simError })
  })

  it('blocks the plans of a fee payer without SOL and sends the rest', async () => {
    const OTHER = Keypair.generate().publicKey.toBase58()
    signers.set(OTHER, signer(OTHER))
    const funded = rpcPlan([action()])
    const broke = rpcPlan([action(OTHER)])
    buildMock.mockImplementation(async (_c, p) => (p.owner === OWNER ? [funded] : [broke]))
    deps.balances = new Map([[OWNER, 1_000_000_000n]])
    const { result } = setup()
    await act(() =>
      result.current.plan(
        new Map([
          [OWNER, funded.actions],
          [OTHER, broke.actions],
        ]),
      ),
    )
    expect(result.current.funding.get(OTHER)).toBe('needs_sol')

    await act(() => result.current.run())

    expect(executeMock.mock.calls.flatMap((c) => c[1])).toEqual([funded])
    expect(result.current.results.find((r) => r.planId === broke.id)).toEqual({
      planId: broke.id,
      status: 'failed',
      error: en['tx.err.noFeeSol'],
    })
  })

  it('passes one signer object per address, as returned by signerFor', async () => {
    const plan = rpcPlan([action()], { feePayer: SPONSOR })
    buildMock.mockResolvedValue([plan])
    const { result } = setup()
    await act(() => result.current.plan(new Map([[OWNER, plan.actions]])))

    await act(() => result.current.run())

    const passed = executeMock.mock.calls[0][2]
    expect(passed.get(OWNER)).toBe(signers.get(OWNER))
    expect(passed.get(SPONSOR)).toBe(signers.get(SPONSOR))
    expect(executeMock.mock.calls[0][3]).toBe(JUP)
  })

  it('rebuilds an rpc preview older than 60 s before signing, keeping its fee payer', async () => {
    const a = [action(), action()]
    const old = rpcPlan(a, { feePayer: SPONSOR })
    const rebuilt = rpcPlan(a, { feePayer: SPONSOR })
    buildMock.mockResolvedValueOnce([old]).mockResolvedValueOnce([rebuilt])
    const { result } = setup()
    await act(() => result.current.plan(new Map([[OWNER, a]])))

    clock += PREVIEW_MAX_AGE_MS + 1
    await act(() => result.current.run())

    expect(buildMock).toHaveBeenCalledTimes(2)
    expect(buildMock.mock.calls[1][1]).toEqual({ owner: OWNER, feePayer: SPONSOR, actions: a, settings: deps.settings })
    expect(executeMock.mock.calls[0][1]).toEqual([rebuilt])
    expect(result.current.plans).toEqual([rebuilt])
  })

  it('does not rebuild a preview that is at most 60 s old', async () => {
    const plan = rpcPlan([action()])
    buildMock.mockResolvedValue([plan])
    const { result } = setup()
    await act(() => result.current.plan(new Map([[OWNER, plan.actions]])))

    clock += PREVIEW_MAX_AGE_MS
    await act(() => result.current.run())

    expect(buildMock).toHaveBeenCalledTimes(1)
    expect(executeMock.mock.calls[0][1]).toEqual([plan])
  })

  it('never sends a plan whose simulation failed in the preview, even when the stale rebuild would pass', async () => {
    const good = rpcPlan([action()])
    const failed = rpcPlan([action()], { simulation: { ok: false, error: 'boom', logs: [] } })
    const rebuilt = rpcPlan(good.actions)
    buildMock.mockResolvedValueOnce([good, failed]).mockResolvedValueOnce([rebuilt])
    const { result } = setup()
    await act(() => result.current.plan(new Map([[OWNER, [...good.actions, ...failed.actions]]])))

    clock += PREVIEW_MAX_AGE_MS + 1
    await act(() => result.current.run())

    expect(buildMock.mock.calls[1][1].actions).toEqual(good.actions)
    expect(executeMock.mock.calls[0][1]).toEqual([rebuilt])
  })

  it('refreshes each sell chunk right before it is executed, one chunk at a time', async () => {
    const reqs = Array.from({ length: 7 }, () => sellReq())
    const quoted = reqs.map((r) => sellPlan(r))
    quoteMock.mockResolvedValue(quoted)
    refreshMock.mockImplementation(async (_j, _c, plans, now) =>
      plans.map((p) => ({ ...p, id: `fresh-${p.id}`, orderFetchedAt: now })),
    )
    const firstChunk = deferred<void>()
    executeMock.mockImplementationOnce(async (...args) => {
      await firstChunk.promise
      return confirmedAll(...args)
    })
    const { result } = setup()
    await act(() => result.current.planSells(reqs, WSOL_MINT))

    let running!: Promise<void>
    act(() => {
      running = result.current.run()
    })
    await waitFor(() => expect(executeMock).toHaveBeenCalledTimes(1))
    expect(refreshMock).toHaveBeenCalledTimes(1)
    expect(refreshMock.mock.calls[0][2]).toEqual(quoted.slice(0, 5))
    expect(refreshMock.mock.calls[0][3]).toBe(clock)
    expect(executeMock.mock.calls[0][1]).toEqual(await refreshMock.mock.results[0].value)

    clock += 5_000
    await act(async () => {
      firstChunk.resolve()
      await running
    })

    expect(refreshMock).toHaveBeenCalledTimes(2)
    expect(refreshMock.mock.calls[1][2]).toEqual(quoted.slice(5))
    expect(refreshMock.mock.calls[1][3]).toBe(clock)
    expect(executeMock).toHaveBeenCalledTimes(2)
    expect(executeMock.mock.calls[1][1]).toEqual(await refreshMock.mock.results[1].value)
    const [r1, r2] = refreshMock.mock.invocationCallOrder
    const [e1, e2] = executeMock.mock.invocationCallOrder
    expect(r1 < e1 && e1 < r2 && r2 < e2).toBe(true)
    expect(result.current.plans.map((p) => p.id)).toEqual(quoted.map((p) => `fresh-${p.id}`))
    expect(result.current.results.every((r) => r.status === 'confirmed')).toBe(true)
  })

  it('never refreshes or sends a sell whose quote failed simulation in the preview', async () => {
    const ok = sellPlan(sellReq())
    const unsafe = sellPlan(sellReq(), { simulation: { ok: false, error: 'order_unsafe', logs: [] } })
    quoteMock.mockResolvedValue([ok, unsafe])
    const { result } = setup()
    await act(() => result.current.planSells([sellReq(), sellReq()], WSOL_MINT))

    await act(() => result.current.run())

    expect(refreshMock.mock.calls.flatMap((c) => c[2])).toEqual([ok])
    expect(executeMock.mock.calls.flatMap((c) => c[1])).toEqual([ok])
    expect(result.current.results.find((r) => r.planId === unsafe.id)).toEqual({
      planId: unsafe.id,
      status: 'failed',
      error: 'order_unsafe',
    })
  })

  it('does not send a sell chunk whose refresh fails, and leaves it retryable', async () => {
    const quoted = [sellPlan(sellReq()), sellPlan(sellReq())]
    quoteMock.mockResolvedValue(quoted)
    refreshMock.mockRejectedValueOnce(new Error('network down'))
    const { result } = setup()
    await act(() => result.current.planSells([sellReq(), sellReq()], WSOL_MINT))

    await act(() => result.current.run())

    expect(executeMock).not.toHaveBeenCalled()
    expect(result.current.results).toEqual(quoted.map((p) => ({ planId: p.id, status: 'failed', error: TX_ERROR.network })))
  })

  it('does not prompt an owner again in this run once it declined: its later sell chunks fail rejected', async () => {
    const OTHER = Keypair.generate().publicKey.toBase58()
    signers.set(OTHER, signer(OTHER))
    deps.balances.set(OTHER, 1_000_000_000n)
    // Chunk 1: OWNER x3 and OTHER x2; chunk 2: OWNER x1 and OTHER x1.
    const owners = [OWNER, OWNER, OWNER, OTHER, OTHER, OWNER, OTHER]
    const quoted = owners.map((o) => sellPlan(sellReq(o)))
    quoteMock.mockResolvedValue(quoted)
    executeMock.mockImplementationOnce(async (_c, plans, _s, _j, onUpdate) =>
      plans.map((p) => {
        const r: TxResult =
          p.owner === OWNER ? { planId: p.id, status: 'failed', error: TX_ERROR.rejected } : { planId: p.id, status: 'confirmed', signature: 's' }
        onUpdate(r)
        return r
      }),
    )
    const { result } = setup()
    await act(() => result.current.planSells(owners.map((o) => sellReq(o)), WSOL_MINT))

    await act(() => result.current.run())

    const later = quoted.slice(5)
    expect(executeMock).toHaveBeenCalledTimes(2)
    // Only OTHER's sell of the second chunk is refreshed and sent.
    expect(refreshMock.mock.calls[1][2]).toEqual([later[1]])
    expect(executeMock.mock.calls[1][1]).toEqual([later[1]])
    expect(result.current.results.find((r) => r.planId === later[0].id)).toEqual({
      planId: later[0].id,
      status: 'failed',
      error: TX_ERROR.rejected,
    })
    expect(result.current.results.find((r) => r.planId === later[1].id)?.status).toBe('confirmed')
  })

  it('marks plans without a final result as outcome unknown if execution throws', async () => {
    const plan = rpcPlan([action()])
    buildMock.mockResolvedValue([plan])
    executeMock.mockImplementation(async (_c, plans, _s, _j, onUpdate) => {
      onUpdate({ planId: plans[0].id, status: 'sent', signature: 'sig' })
      throw new Error('unexpected')
    })
    const { result } = setup()
    await act(() => result.current.plan(new Map([[OWNER, plan.actions]])))

    await act(() => result.current.run())

    expect(result.current.phase).toBe('done')
    expect(result.current.results).toEqual([
      { planId: plan.id, status: 'failed', signature: 'sig', error: TX_ERROR.outcomeUnknown },
    ])
  })
})

describe('useRun price guard on re-quoted sells', () => {
  const quotedAt = (plan: PlannedTx, outAmount: string): PlannedTx => ({ ...plan, sell: { ...plan.sell!, outAmount } })
  const requote = (outAmount: string) => (p: PlannedTx): PlannedTx => ({ ...quotedAt(p, outAmount), id: `fresh-${p.id}` })

  async function runWithRequotes(previewed: PlannedTx[], fresh: string[]) {
    quoteMock.mockResolvedValue(previewed)
    refreshMock.mockImplementation(async (_j, _c, plans) => plans.map((p, i) => requote(fresh[i])(p)))
    const hook = setup()
    await act(() => hook.result.current.planSells(previewed.map(() => sellReq()), WSOL_MINT))
    await act(() => hook.result.current.run())
    return hook
  }

  it('sends a re-quoted sell whose output is at most 1 % below the previewed one', async () => {
    const previewed = [quotedAt(sellPlan(sellReq()), '100000'), quotedAt(sellPlan(sellReq()), '100000')]
    const { result } = await runWithRequotes(previewed, ['99500', '99000'])

    expect(executeMock).toHaveBeenCalledTimes(1)
    expect(executeMock.mock.calls[0][1].map((p) => p.id)).toEqual(previewed.map((p) => `fresh-${p.id}`))
    expect(result.current.results.map((r) => r.status)).toEqual(['confirmed', 'confirmed'])
  })

  it('never sends a re-quoted sell more than 1 % worse; it fails with price_moved and can be reviewed again', async () => {
    const worse = quotedAt(sellPlan(sellReq()), '100000')
    const better = quotedAt(sellPlan(sellReq()), '100000')
    const garbled = quotedAt(sellPlan(sellReq()), '100000')
    const { result } = await runWithRequotes([worse, better, garbled], ['98000', '101000', 'not-a-number'])

    expect(executeMock).toHaveBeenCalledTimes(1)
    expect(executeMock.mock.calls[0][1].map((p) => p.id)).toEqual([`fresh-${better.id}`])
    expect(result.current.results).toEqual([
      { planId: `fresh-${worse.id}`, status: 'failed', error: 'price_moved' },
      { planId: `fresh-${better.id}`, status: 'confirmed', signature: `sig-fresh-${better.id}` },
      { planId: `fresh-${garbled.id}`, status: 'failed', error: 'price_moved' },
    ])
    expect(en['sell.err.price_moved']).toMatch(/Price moved more than 1%/)

    quoteMock.mockClear()
    quoteMock.mockResolvedValue([])
    await act(() => result.current.retryFailed())
    expect(quoteMock).toHaveBeenCalledTimes(1)
    expect(quoteMock.mock.calls[0][2].map((r) => r.mint)).toEqual([worse.sell!.mint, garbled.sell!.mint])
    expect(result.current.phase).toBe('preview')
  })

  it('does not compare a sell that was not re-quoted', async () => {
    const plan = quotedAt(sellPlan(sellReq()), '100000')
    quoteMock.mockResolvedValue([plan])
    const { result } = setup()
    await act(() => result.current.planSells([sellReq()], WSOL_MINT))
    await act(() => result.current.run())
    expect(executeMock.mock.calls[0][1]).toEqual([plan])
  })
})

describe('useRun view-only wallets', () => {
  it('sends the plans of wallets that can sign and skips the view-only ones', async () => {
    const VIEW = Keypair.generate().publicKey.toBase58()
    const keyed = rpcPlan([action()])
    const viewOnly = rpcPlan([action(VIEW)])
    const keyedSell = sellPlan(sellReq())
    const viewSell = sellPlan(sellReq(VIEW))
    buildMock.mockImplementation(async (_c, g) => (g.owner === OWNER ? [keyed] : [viewOnly]))
    const { result } = setup()

    await act(() => result.current.plan(new Map([[OWNER, keyed.actions], [VIEW, viewOnly.actions]])))
    expect(result.current.funding.has(VIEW)).toBe(false)
    await act(() => result.current.run())

    expect(executeMock).toHaveBeenCalledTimes(1)
    expect(executeMock.mock.calls[0][1]).toEqual([keyed])
    expect([...executeMock.mock.calls[0][2].keys()]).toEqual([OWNER])
    expect(result.current.results).toEqual([
      { planId: keyed.id, status: 'confirmed', signature: `sig-${keyed.id}` },
      { planId: viewOnly.id, status: 'failed', error: TX_ERROR.noSigner },
    ])

    executeMock.mockClear()
    quoteMock.mockResolvedValue([keyedSell, viewSell])
    await act(() => result.current.planSells([sellReq(), sellReq(VIEW)], WSOL_MINT))
    await act(() => result.current.run())
    expect(refreshMock.mock.calls.at(-1)?.[2]).toEqual([keyedSell])
    expect(executeMock.mock.calls.map((c) => c[1])).toEqual([[keyedSell]])
    expect(result.current.results.find((r) => r.planId === viewSell.id)).toEqual({
      planId: viewSell.id,
      status: 'failed',
      error: TX_ERROR.noSigner,
    })
  })
})

describe('useRun retry', () => {
  it('re-plans only the retryable actions into a new preview', async () => {
    const ok = rpcPlan([action()])
    const expired = rpcPlan([action()])
    const unknown = rpcPlan([action()])
    const replanned = rpcPlan(expired.actions)
    buildMock.mockResolvedValueOnce([ok, expired, unknown]).mockResolvedValueOnce([replanned])
    executeMock.mockImplementation(async (_c, plans, _s, _j, onUpdate) =>
      plans.map((p) => {
        const r: TxResult =
          p === ok
            ? { planId: p.id, status: 'confirmed', signature: 's1' }
            : p === expired
              ? { planId: p.id, status: 'failed', signature: 's2', error: TX_ERROR.expired }
              : { planId: p.id, status: 'failed', signature: 's3', error: TX_ERROR.outcomeUnknown }
        onUpdate(r)
        return r
      }),
    )
    const { result } = setup()
    await act(() => result.current.plan(new Map([[OWNER, [...ok.actions, ...expired.actions, ...unknown.actions]]])))
    await act(() => result.current.run())

    await act(() => result.current.retryFailed())

    expect(buildMock).toHaveBeenCalledTimes(2)
    expect(buildMock.mock.calls[1][1].actions).toEqual(expired.actions)
    expect(result.current.phase).toBe('preview')
    expect(result.current.plans).toEqual([replanned])
    expect(result.current.results).toEqual([])
  })

  it('re-quotes failed sells from their original request', async () => {
    const req = sellReq()
    const failedSell = sellPlan(req)
    const requoted = sellPlan(req)
    quoteMock.mockResolvedValueOnce([failedSell]).mockResolvedValueOnce([requoted])
    executeMock.mockImplementation(async (_c, plans, _s, _j, onUpdate) =>
      plans.map((p) => {
        const r: TxResult = { planId: p.id, status: 'failed', error: TX_ERROR.rejected }
        onUpdate(r)
        return r
      }),
    )
    const { result } = setup()
    await act(() => result.current.planSells([req], WSOL_MINT))
    await act(() => result.current.run())

    await act(() => result.current.retryFailed())

    expect(buildMock).not.toHaveBeenCalled()
    expect(quoteMock).toHaveBeenCalledTimes(2)
    const [, , reqs, output, slippage] = quoteMock.mock.calls[1]
    expect(reqs).toEqual([
      { owner: req.owner, mint: req.mint, tokenAccount: req.tokenAccount, rawAmount: req.rawAmount, label: req.label, usdValue: null },
    ])
    expect(output).toBe(WSOL_MINT)
    expect(slippage).toBe(75)
    expect(result.current.plans).toEqual([requoted])
    expect(result.current.phase).toBe('preview')
  })
})
