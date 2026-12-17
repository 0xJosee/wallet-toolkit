import { useCallback, useEffect, useRef, useState } from 'react'
import type { Connection } from '@solana/web3.js'
import { BATCH_CONCURRENCY } from '@/config/constants'
import { runBatch } from '@/lib/batch'
import { en } from '@/lib/i18n'
import type { Settings } from '@/lib/settings'
import type { JupiterClient } from '@/solana/jupiter'
import { chunkSells, quoteSells, refreshStale, type SellRequest } from '@/solana/ops/sell'
import type { SolSigner } from '@/solana/signer'
import { buildPlans, checkFeeFunding } from '@/solana/tx/build'
import { TX_ERROR } from '@/solana/tx/errors'
import { executePlans, selectRetryActions } from '@/solana/tx/execute'
import type { Action, PlannedTx, TxResult } from '@/solana/types'

/** An rpc preview older than this is rebuilt (new simulation, fees, blockhash) when Sign & send is pressed. */
export const PREVIEW_MAX_AGE_MS = 60_000

export type RunPhase = 'idle' | 'planning' | 'preview' | 'running' | 'done'
export type Funding = Map<string, 'ok' | 'needs_sol'>
export interface Unquotable {
  req: SellRequest
  /** Sell error code (see `sellErrorText`). */
  error: string
}

export interface RunDeps {
  conn: Connection
  jup: JupiterClient
  settings: Settings
  /** Signer for an address, or null when its wallet is not connected. Must return the same object for the same address. */
  signerFor(address: string): SolSigner | null
  /** Fee payer for the rpc transactions of `owner` (the page passes the owner itself). */
  feePayerFor(owner: string): string
  /** SOL balances from the scan, for the fee check. */
  balances: Map<string, bigint>
  /** Called when a run has finished (the scans are refreshed). */
  onFinished(): void
  now?: () => number
}

export interface RunApi {
  phase: RunPhase
  plans: PlannedTx[]
  /** Results in plan order; a plan has none until it is processed. */
  results: TxResult[]
  /** Fee check per fee payer, over the plans that passed simulation. */
  funding: Funding
  /** Sell requests that got no usable quote. */
  unquotable: Unquotable[]
  /** Wallets whose transactions could not be prepared at all: owner → error code (`humanizeSimError`). */
  planErrors: Map<string, string>
  plan(actionsByOwner: Map<string, Action[]>): Promise<void>
  planSells(reqs: SellRequest[], outputMint: string): Promise<void>
  run(): Promise<void>
  retryFailed(): Promise<void>
  /** Drops the preview or the finished run. Ignored while running. */
  reset(): void
}

interface Snapshot {
  phase: RunPhase
  plans: PlannedTx[]
  results: TxResult[]
  funding: Funding
  unquotable: Unquotable[]
  planErrors: Map<string, string>
  plannedAt: number
}

const IDLE: Snapshot = {
  phase: 'idle',
  plans: [],
  results: [],
  funding: new Map(),
  unquotable: [],
  planErrors: new Map(),
  plannedAt: 0,
}

type SignerFor = RunDeps['signerFor']

/** Every address that must sign the plan (owner and fee payer) has a signer: its wallet is connected. */
export function canSign(plan: PlannedTx, signerFor: SignerFor): boolean {
  return signerFor(plan.owner) !== null && signerFor(plan.feePayer) !== null
}

/**
 * A plan goes out only if it simulated cleanly in the preview, every address in it can sign
 * (plans of a wallet that is not connected are skipped) and its fee payer can pay.
 */
export function isSendable(plan: PlannedTx, funding: Funding, signerFor: SignerFor): boolean {
  return plan.simulation.ok && canSign(plan, signerFor) && funding.get(plan.feePayer) !== 'needs_sol'
}

/** Sell error code of a re-quoted sell whose output fell too far below the previewed one. */
export const PRICE_MOVED = 'price_moved'

/**
 * A re-quoted sell may be sent only if its output is at least 99 % of the output the user saw
 * in the preview. Anything that cannot be compared counts as moved.
 */
export function keepsPreviewedPrice(previewed: PlannedTx, fresh: PlannedTx): boolean {
  const before = previewed.sell?.outAmount
  const after = fresh.sell?.outAmount
  if (!before || !after || !/^\d+$/.test(before) || !/^\d+$/.test(after)) return false
  return BigInt(after) * 100n >= BigInt(before) * 99n
}

const isFinal = (r: TxResult | undefined) => r?.status === 'confirmed' || r?.status === 'failed'

/** Fee check over the plans that can go out: simulated cleanly and signable by a connected wallet. */
function fundingOf(plans: PlannedTx[], d: RunDeps): Funding {
  return checkFeeFunding(
    plans.filter((p) => p.simulation.ok && canSign(p, d.signerFor)),
    d.balances,
  )
}

interface Group {
  owner: string
  feePayer: string
  actions: Action[]
}

/** buildPlans per group; a group that throws (network) is reported per owner instead. */
async function buildGroups(d: RunDeps, groups: Group[]): Promise<{ plans: PlannedTx[]; errors: Map<string, string> }> {
  const settled = await runBatch(groups, (g) => buildPlans(d.conn, { ...g, settings: d.settings }), {
    concurrency: BATCH_CONCURRENCY,
  })
  const plans: PlannedTx[] = []
  const errors = new Map<string, string>()
  settled.forEach((r, i) => {
    if (r.ok) plans.push(...r.value)
    else errors.set(groups[i].owner, TX_ERROR.network)
  })
  return { plans, errors }
}

async function quote(
  d: RunDeps,
  reqs: SellRequest[],
  outputMint: string,
): Promise<{ plans: PlannedTx[]; unquotable: Unquotable[] }> {
  const plans: PlannedTx[] = []
  const unquotable: Unquotable[] = []
  if (reqs.length === 0) return { plans, unquotable }
  try {
    for (const q of await quoteSells(d.jup, d.conn, reqs, outputMint, d.settings.slippageBps)) {
      if ('error' in q) unquotable.push(q)
      else plans.push(q)
    }
  } catch {
    for (const req of reqs) unquotable.push({ req, error: 'order_failed' })
  }
  return { plans, unquotable }
}

/**
 * Rebuilds the rpc plans that would be sent, per owner and fee payer, keeping the action order.
 * Plans that failed simulation in the preview are kept as they are, so they are never sent. A
 * group that cannot be rebuilt is kept with a network error, so it is not sent either.
 */
async function rebuildRpc(d: RunDeps, plans: PlannedTx[]): Promise<PlannedTx[]> {
  const groups = new Map<string, { group: Group; old: PlannedTx[] }>()
  for (const p of plans) {
    if (p.via !== 'rpc' || !p.simulation.ok) continue
    const key = `${p.owner}|${p.feePayer}`
    const entry = groups.get(key) ?? { group: { owner: p.owner, feePayer: p.feePayer, actions: [] }, old: [] }
    entry.group.actions.push(...p.actions)
    entry.old.push(p)
    groups.set(key, entry)
  }
  const entries = [...groups.values()]
  const settled = await runBatch(entries, (e) => buildPlans(d.conn, { ...e.group, settings: d.settings }), {
    concurrency: BATCH_CONCURRENCY,
  })
  const rebuilt = settled.flatMap((r, i) =>
    r.ok
      ? r.value
      : entries[i].old.map((p) => ({ ...p, simulation: { ok: false as const, error: TX_ERROR.network, logs: [] } })),
  )
  return [...plans.filter((p) => p.via === 'rpc' && !p.simulation.ok), ...rebuilt, ...plans.filter((p) => p.via !== 'rpc')]
}

function signerMap(plans: PlannedTx[], signerFor: RunDeps['signerFor']): Map<string, SolSigner> {
  const out = new Map<string, SolSigner>()
  for (const p of plans) {
    for (const address of [p.owner, p.feePayer]) {
      const s = out.has(address) ? null : signerFor(address)
      if (s) out.set(address, s)
    }
  }
  return out
}

interface Machine {
  snap: Snapshot
  deps: RunDeps
  /** Bumped by every new planning and by reset, so a superseded planning result is dropped. */
  generation: number
  /** Set synchronously when a run starts, so a second click cannot start another. */
  busy: boolean
}

const canPlan = (m: Machine) => !m.busy && m.snap.phase !== 'planning' && m.snap.phase !== 'running'
const clock = (d: RunDeps) => (d.now ?? Date.now)()

/**
 * Preview → sign → progress for one batch of actions. rpc plans are sent first, then sells in
 * chunks of SELL_CHUNK, each refreshed (re-quoted if stale) right before it is signed. Once an
 * owner's plans fail 'rejected', its later sell chunks fail 'rejected' too, without a new prompt.
 */
export function useRun(deps: RunDeps): RunApi {
  const [state, setState] = useState<Snapshot>(IDLE)
  const machine = useRef<Machine>({ snap: IDLE, deps, generation: 0, busy: false })

  useEffect(() => {
    machine.current.deps = deps
  })

  const set = useCallback((patch: Partial<Snapshot>) => {
    const m = machine.current
    m.snap = { ...m.snap, ...patch }
    setState(m.snap)
  }, [])

  const plan = useCallback(
    async (actionsByOwner: Map<string, Action[]>) => {
      const m = machine.current
      if (!canPlan(m)) return
      const gen = ++m.generation
      const d = m.deps
      set({ ...IDLE, phase: 'planning' })
      const groups = [...actionsByOwner]
        .filter(([, actions]) => actions.length > 0)
        .map(([owner, actions]) => ({ owner, feePayer: d.feePayerFor(owner), actions }))
      const { plans, errors } = await buildGroups(d, groups)
      if (gen !== m.generation) return
      set({ phase: 'preview', plans, planErrors: errors, funding: fundingOf(plans, d), plannedAt: clock(d) })
    },
    [set],
  )

  const planSells = useCallback(
    async (reqs: SellRequest[], outputMint: string) => {
      const m = machine.current
      if (!canPlan(m)) return
      const gen = ++m.generation
      const d = m.deps
      set({ ...IDLE, phase: 'planning' })
      const { plans, unquotable } = await quote(d, reqs, outputMint)
      if (gen !== m.generation) return
      set({ phase: 'preview', plans, unquotable, funding: fundingOf(plans, d), plannedAt: clock(d) })
    },
    [set],
  )

  const run = useCallback(async () => {
    const m = machine.current
    const start = m.snap
    if (start.phase !== 'preview' || m.busy) return
    m.busy = true
    m.generation++
    const d = m.deps
    const results = new Map<string, TxResult>()
    let plans = start.plans
    const publish = () => set({ results: plans.flatMap((p) => results.get(p.id) ?? []) })
    const record = (r: TxResult) => {
      results.set(r.planId, r)
      publish()
    }
    // Owners who declined a prompt (or let it time out): not asked again in this run.
    const declined = new Set<string>()
    const execute = async (batch: PlannedTx[], signers: Map<string, SolSigner>) => {
      const out = await executePlans(d.conn, batch, signers, d.jup, record)
      for (const r of out ?? []) if (r) record(r)
      for (const p of batch) if (results.get(p.id)?.error === TX_ERROR.rejected) declined.add(p.owner)
    }
    set({ phase: 'running', results: [] })

    try {
      if (plans.some((p) => p.via === 'rpc' && p.simulation.ok) && clock(d) - start.plannedAt > PREVIEW_MAX_AGE_MS) {
        plans = await rebuildRpc(d, plans)
        set({ plans })
      }
      const funding = fundingOf(plans, d)
      set({ funding })
      const sendable = (p: PlannedTx) => isSendable(p, funding, d.signerFor)
      for (const p of plans) {
        if (!p.simulation.ok) record({ planId: p.id, status: 'failed', error: p.simulation.error })
        else if (!canSign(p, d.signerFor)) record({ planId: p.id, status: 'failed', error: TX_ERROR.noSigner })
        else if (!sendable(p)) record({ planId: p.id, status: 'failed', error: en['tx.err.noFeeSol'] })
      }
      const signers = signerMap(plans.filter(sendable), d.signerFor)

      const rpc = plans.filter((p) => p.via === 'rpc' && sendable(p))
      if (rpc.length > 0) await execute(rpc, signers)

      for (const planned of chunkSells(plans.filter((p) => p.via === 'jupiter' && sendable(p)))) {
        for (const p of planned) {
          if (declined.has(p.owner)) record({ planId: p.id, status: 'failed', error: TX_ERROR.rejected })
        }
        const chunk = planned.filter((p) => !declined.has(p.owner))
        if (chunk.length === 0) continue
        let fresh: PlannedTx[] | null = null
        try {
          fresh = await refreshStale(d.jup, d.conn, chunk, clock(d))
        } catch {
          fresh = null
        }
        if (!fresh || fresh.length !== chunk.length) {
          // Nothing of this chunk was signed or sent.
          for (const p of chunk) record({ planId: p.id, status: 'failed', error: TX_ERROR.network })
          continue
        }
        const refreshed = fresh
        const replaced = new Map(chunk.map((p, i) => [p.id, refreshed[i]]))
        plans = plans.map((p) => replaced.get(p.id) ?? p)
        // A re-quoted order is signed only if its price is still what the user reviewed.
        const toSend = chunk.flatMap((previewed, i) => {
          const next = refreshed[i]
          if (next === previewed || !next.simulation.ok || keepsPreviewedPrice(previewed, next)) return [next]
          record({ planId: next.id, status: 'failed', error: PRICE_MOVED })
          return []
        })
        set({ plans })
        publish()
        if (toSend.length > 0) await execute(toSend, signers)
      }
    } catch {
      // Unexpected: whatever has no final result may have been sent, so it is never retried (below).
    } finally {
      for (const p of plans) {
        const r = results.get(p.id)
        if (!isFinal(r)) {
          results.set(p.id, {
            planId: p.id,
            status: 'failed',
            ...(r?.signature !== undefined ? { signature: r.signature } : {}),
            error: TX_ERROR.outcomeUnknown,
          })
        }
      }
      set({ phase: 'done', plans, results: plans.flatMap((p) => results.get(p.id) ?? []) })
      m.busy = false
    }
    d.onFinished()
  }, [set])

  const retryFailed = useCallback(async () => {
    const m = machine.current
    const done = m.snap
    if (done.phase !== 'done' || m.busy) return
    const retry = new Set(selectRetryActions(done.plans, done.results))
    if (retry.size === 0) return
    const gen = ++m.generation
    const d = m.deps
    set({ ...IDLE, phase: 'planning' })

    const byOwner = new Map<string, Action[]>()
    for (const a of retry) if (a.kind !== 'sell') byOwner.set(a.owner, [...(byOwner.get(a.owner) ?? []), a])
    const groups = [...byOwner].map(([owner, actions]) => ({ owner, feePayer: d.feePayerFor(owner), actions }))

    // A sell is re-quoted from its original request: its old order cannot be reused.
    const sellsByOutput = new Map<string, SellRequest[]>()
    for (const p of done.plans) {
      const s = p.sell
      if (p.via !== 'jupiter' || !s || !p.actions.some((a) => retry.has(a))) continue
      const req: SellRequest = {
        owner: p.owner,
        mint: s.mint,
        tokenAccount: s.tokenAccount,
        rawAmount: s.rawAmount,
        label: p.actions[0]?.label ?? s.mint,
        usdValue: null,
      }
      sellsByOutput.set(s.outputMint, [...(sellsByOutput.get(s.outputMint) ?? []), req])
    }

    const [built, ...quoted] = await Promise.all([
      buildGroups(d, groups),
      ...[...sellsByOutput].map(([outputMint, reqs]) => quote(d, reqs, outputMint)),
    ])
    if (gen !== m.generation) return
    const plans = [...built.plans, ...quoted.flatMap((q) => q.plans)]
    set({
      phase: 'preview',
      plans,
      planErrors: built.errors,
      unquotable: quoted.flatMap((q) => q.unquotable),
      funding: fundingOf(plans, d),
      plannedAt: clock(d),
    })
  }, [set])

  const reset = useCallback(() => {
    const m = machine.current
    if (m.busy || m.snap.phase === 'idle') return
    m.generation++
    set(IDLE)
  }, [set])

  return {
    phase: state.phase,
    plans: state.plans,
    results: state.results,
    funding: state.funding,
    unquotable: state.unquotable,
    planErrors: state.planErrors,
    plan,
    planSells,
    run,
    retryFailed,
    reset,
  }
}
