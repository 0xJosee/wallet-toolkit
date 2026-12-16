import {
  PACKET_DATA_SIZE,
  PublicKey,
  type Connection,
  type TransactionInstruction,
  type VersionedTransaction,
} from '@solana/web3.js'
import type { Settings } from '@/lib/settings'
import type { Action, PlannedTx, SimResult } from '@/solana/types'
import { TX_ERROR } from './errors'
import { MAX_CU, compileTx, packActions, wireSize } from './pack'
import { getPriorityMicroLamports } from './priority'

const FIRST_PASS_MICRO_LAMPORTS = 1
const LAMPORTS_PER_SIGNATURE = 5000n

function errorText(err: unknown): string {
  if (typeof err === 'string') return err
  try {
    return JSON.stringify(err) ?? String(err)
  } catch {
    return String(err)
  }
}

export async function simulateTx(
  conn: Connection,
  tx: VersionedTransaction,
  opts: { replaceRecentBlockhash: boolean },
): Promise<SimResult> {
  try {
    const { value } = await conn.simulateTransaction(tx, {
      sigVerify: false,
      replaceRecentBlockhash: opts.replaceRecentBlockhash,
      commitment: 'confirmed',
    })
    if (value.err) return { ok: false, error: errorText(value.err), logs: value.logs ?? [] }
    // Without a reported figure, keep the full budget rather than risk running out of CU.
    return { ok: true, unitsConsumed: value.unitsConsumed ?? MAX_CU }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e), logs: [] }
  }
}

/** compileToV0Message throws for absurd inputs (e.g. > 256 account keys). */
function tryCompile(
  payer: PublicKey,
  blockhash: string,
  instructions: TransactionInstruction[],
): VersionedTransaction | null {
  try {
    return compileTx(payer, blockhash, instructions, MAX_CU, FIRST_PASS_MICRO_LAMPORTS)
  } catch {
    return null
  }
}

function estimateFee(tx: VersionedTransaction, microLamports: number, cuLimit: number): bigint {
  const priority = (BigInt(microLamports) * BigInt(cuLimit) + 999_999n) / 1_000_000n
  return LAMPORTS_PER_SIGNATURE * BigInt(tx.message.header.numRequiredSignatures) + priority
}

/**
 * Per packed group: build with a 1.4M CU limit → simulate → rebuild with
 * ceil(units·1.15)+1000 CU and the priority price → simulate again. A failed simulation is kept
 * in the plan (never thrown) so the preview can show it and execution can skip it.
 */
export async function buildPlans(
  conn: Connection,
  p: { owner: string; feePayer: string; actions: Action[]; settings: Settings },
): Promise<PlannedTx[]> {
  if (p.actions.length === 0) return []
  const payer = new PublicKey(p.feePayer)
  const groups = packActions(p.actions, payer)
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed')

  const plans: PlannedTx[] = []
  for (const actions of groups) {
    const instructions = actions.flatMap((a) => a.instructions)
    const plan = (tx: VersionedTransaction, simulation: SimResult, fee: bigint): PlannedTx => ({
      id: crypto.randomUUID(),
      owner: p.owner,
      feePayer: p.feePayer,
      actions,
      tx,
      lastValidBlockHeight,
      via: 'rpc',
      simulation,
      estFeeLamports: fee,
    })

    const first = tryCompile(payer, blockhash, instructions)
    if (!first || wireSize(() => first) > PACKET_DATA_SIZE) {
      // Too big to ever send: report it without simulating. If the group cannot even be compiled,
      // an instruction-less placeholder stands in; simulation.ok=false keeps it from being signed.
      const tx = first ?? compileTx(payer, blockhash, [], MAX_CU, FIRST_PASS_MICRO_LAMPORTS)
      const tooLarge: SimResult = { ok: false, error: TX_ERROR.tooLarge, logs: [] }
      plans.push(plan(tx, tooLarge, estimateFee(tx, FIRST_PASS_MICRO_LAMPORTS, MAX_CU)))
      continue
    }

    const sim1 = await simulateTx(conn, first, { replaceRecentBlockhash: true })
    if (!sim1.ok) {
      plans.push(plan(first, sim1, estimateFee(first, FIRST_PASS_MICRO_LAMPORTS, MAX_CU)))
      continue
    }

    const cuLimit = Math.min(MAX_CU, Math.ceil(sim1.unitsConsumed * 1.15) + 1000)
    const microLamports = await getPriorityMicroLamports(conn, first, p.settings)
    const tx = compileTx(payer, blockhash, instructions, cuLimit, microLamports)
    const sim2 = await simulateTx(conn, tx, { replaceRecentBlockhash: true })
    plans.push(plan(tx, sim2, estimateFee(tx, microLamports, cuLimit)))
  }
  return plans
}

/** Per fee payer: 'needs_sol' when its balance (unknown = 0) is below the sum of its plans' fees. */
export function checkFeeFunding(
  plans: PlannedTx[],
  balances: Map<string, bigint>,
): Map<string, 'ok' | 'needs_sol'> {
  const totals = new Map<string, bigint>()
  for (const p of plans) totals.set(p.feePayer, (totals.get(p.feePayer) ?? 0n) + p.estFeeLamports)
  const out = new Map<string, 'ok' | 'needs_sol'>()
  for (const [payer, total] of totals) {
    out.set(payer, (balances.get(payer) ?? 0n) < total ? 'needs_sol' : 'ok')
  }
  return out
}
