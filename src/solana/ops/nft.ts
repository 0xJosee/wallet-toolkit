import type { TransactionInstruction } from '@solana/web3.js'
import { burnV1 as burnCoreV1, mplCore } from '@metaplex-foundation/mpl-core'
import {
  TokenStandard,
  burnV1 as burnTokenMetadataV1,
  findMetadataPda,
  mplTokenMetadata,
} from '@metaplex-foundation/mpl-token-metadata'
import { createNoopSigner, publicKey, type Umi } from '@metaplex-foundation/umi'
import { createUmi } from '@metaplex-foundation/umi-bundle-defaults'
import { toWeb3JsInstruction } from '@metaplex-foundation/umi-web3js-adapters'
import type { Action } from '@/solana/types'
import type { NftRow } from '@/solana/scan/types'
import { isNftCandidate } from '@/solana/scan/classify'
import { shortAddr } from '@/lib/format'

let umiInstance: Umi | undefined

/** Instruction builders only; this endpoint is never contacted. */
function getUmi(): Umi {
  umiInstance ??= createUmi('https://api.mainnet-beta.solana.com').use(mplTokenMetadata()).use(mplCore())
  return umiInstance
}

function buildInstructions(n: NftRow): TransactionInstruction[] {
  const umi = getUmi()
  const signer = createNoopSigner(publicKey(n.owner))
  if (n.standard === 'core') {
    const builder = burnCoreV1(umi, {
      asset: publicKey(n.id),
      collection: n.collection ? publicKey(n.collection) : undefined,
      authority: signer,
      payer: signer,
    })
    return builder.getInstructions().map(toWeb3JsInstruction)
  }
  if (n.standard === 'nft' || n.standard === 'pnft') {
    if (!n.tokenAccount) throw new Error('no_token_account')
    const builder = burnTokenMetadataV1(umi, {
      mint: publicKey(n.id),
      authority: signer,
      tokenOwner: publicKey(n.owner),
      token: publicKey(n.tokenAccount),
      tokenStandard: n.standard === 'pnft' ? TokenStandard.ProgrammableNonFungible : TokenStandard.NonFungible,
      collectionMetadata:
        n.collection && n.collectionVerified === true
          ? findMetadataPda(umi, { mint: publicKey(n.collection) })
          : undefined,
    })
    return builder.getInstructions().map(toWeb3JsInstruction)
  }
  throw new Error('not_burnable')
}

export function burnNftAction(n: NftRow): Action {
  const instructions = buildInstructions(n)
  return {
    id: `burn-nft:${n.owner}:${n.id}`,
    kind: 'burn-nft',
    owner: n.owner,
    target: n.id,
    label: n.name || shortAddr(n.id),
    instructions,
    reclaimLamports: n.reclaimEstLamports,
    reclaimIsEstimate: true,
    burn: { mint: n.id, uiAmount: '1', usdValue: null, requiresTypedConfirm: !isNftCandidate(n) },
  }
}
