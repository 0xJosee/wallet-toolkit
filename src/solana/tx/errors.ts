import { en } from '@/lib/i18n'

/** Error codes the pipeline itself puts into `TxResult.error` / `SimResult.error`. */
export const TX_ERROR = {
  noSigner: 'no_signer',
  rejected: 'rejected',
  expired: 'expired',
  /** Jupiter execute failed ambiguously and the tx was not seen on chain: it may have landed. Never retried. */
  outcomeUnknown: 'outcome_unknown',
  network: 'network',
  tooLarge: 'tx_too_large',
  /** The wallet changed the message and the changed version failed re-simulation. Not sent. */
  modifiedByWallet: 'modified_by_wallet',
  /** A signature we expected does not verify over the final message. Not sent. */
  badSignature: 'bad_signature',
} as const

type TxErrKey = Extract<keyof typeof en, `tx.err.${string}`>

const CODE_TEXT: ReadonlyMap<string, TxErrKey> = new Map<string, TxErrKey>([
  [TX_ERROR.noSigner, 'tx.err.noSigner'],
  [TX_ERROR.rejected, 'tx.err.rejected'],
  [TX_ERROR.expired, 'tx.err.expired'],
  [TX_ERROR.outcomeUnknown, 'tx.err.outcomeUnknown'],
  [TX_ERROR.network, 'tx.err.network'],
  [TX_ERROR.tooLarge, 'tx.err.tooLarge'],
  [TX_ERROR.modifiedByWallet, 'tx.err.modifiedByWallet'],
  [TX_ERROR.badSignature, 'tx.err.badSignature'],
])

const OWN_TEXTS: ReadonlySet<string> = new Set(
  Object.entries(en)
    .filter(([k]) => k.startsWith('tx.err.'))
    .map(([, v]) => v),
)

/** Programs whose custom error 1 means "insufficient funds" (SPL Token, Token-2022, System). */
const FUNDS_PROGRAMS = [
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
  '11111111111111111111111111111111',
]

function isInsufficientFunds(error: string, logs: string[]): boolean {
  if (/"InstructionError":\[\d+,"InsufficientFunds"\]/.test(error)) return true
  if (!/"InstructionError":\[\d+,\{"Custom":1\}\]/.test(error)) return false
  // Custom 1 means something else in other programs (e.g. stake LockupInForce), so trust it only
  // when the logs are unavailable or point at a token / system program failure.
  if (logs.length === 0) return true
  return logs.some(
    (l) =>
      /insufficient (funds|lamports)/i.test(l) ||
      FUNDS_PROGRAMS.some((p) => l.startsWith(`Program ${p} failed`)),
  )
}

/**
 * Turns a simulation / on-chain error (or a pipeline error code) into one of the fixed English
 * messages from en.ts. Never echoes the raw error or the logs.
 */
export function humanizeSimError(error: string, logs: string[]): string {
  const code = CODE_TEXT.get(error)
  if (code) return en[code]
  if (OWN_TEXTS.has(error)) return error
  if (/InsufficientFundsForRent/.test(error)) return en['tx.err.rent']
  if (/BlockhashNotFound/.test(error)) return en['tx.err.expired']
  if (/AccountNotFound|InsufficientFundsForFee/.test(error)) return en['tx.err.noFeeSol']
  if (isInsufficientFunds(error, logs)) return en['tx.err.insufficient']
  return en['tx.err.generic']
}
