import type { Keypair, PublicKey, VersionedTransaction } from '@solana/web3.js'

/** One interface for imported keys and connected wallets; the operations never see a key. */
export interface SolSigner {
  address: string
  kind: 'wallet' | 'keypair'
  /** Returns the signed transactions in input order. */
  signAll(txs: VersionedTransaction[]): Promise<VersionedTransaction[]>
}

/** Partial signing: other signers' signatures already on the transaction are kept. */
export function keypairSigner(kp: Keypair): SolSigner {
  return {
    address: kp.publicKey.toBase58(),
    kind: 'keypair',
    async signAll(txs) {
      for (const tx of txs) tx.sign([kp])
      return txs
    },
  }
}

export interface WalletLike {
  publicKey: PublicKey
  signAllTransactions?: (txs: VersionedTransaction[]) => Promise<VersionedTransaction[]>
  signTransaction?: (tx: VersionedTransaction) => Promise<VersionedTransaction>
}

/** One wallet prompt via signAllTransactions when available, otherwise one prompt per transaction. */
export function walletSigner(w: WalletLike): SolSigner {
  return {
    address: w.publicKey.toBase58(),
    kind: 'wallet',
    async signAll(txs) {
      if (txs.length === 0) return []
      if (w.signAllTransactions) {
        const signed = await w.signAllTransactions(txs)
        if (!Array.isArray(signed) || signed.length !== txs.length) {
          throw new Error('Wallet returned an unexpected number of transactions')
        }
        return signed
      }
      if (w.signTransaction) {
        const out: VersionedTransaction[] = []
        for (const tx of txs) out.push(await w.signTransaction(tx))
        return out
      }
      throw new Error('Wallet cannot sign transactions')
    },
  }
}
