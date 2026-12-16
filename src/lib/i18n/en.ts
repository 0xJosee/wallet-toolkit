export const en = {
  'app.title': 'Wallet Toolkit',
  'app.tagline':
    'Clean up Solana wallets: reclaim rent, burn dust, sell leftovers. Keys never leave your browser.',
  'header.tools': ' / tools',
  'header.repo': 'source',
  'header.settings': 'settings',
  'theme.toLight': 'Switch to light theme',
  'theme.toDark': 'Switch to dark theme',
  'theme.light': '[light]',
  'theme.dark': '[dark]',
  'tx.err.rent':
    'An account would be left with less SOL than the minimum it must keep for rent. Add a little SOL to the wallet and try again.',
  'tx.err.insufficient':
    'Insufficient funds: the wallet no longer holds enough of this token or SOL. Rescan and try again.',
  'tx.err.noFeeSol': 'The fee payer needs SOL for fees. Add a little SOL or choose a fee sponsor.',
  'tx.err.expired': 'The transaction expired before it landed. Try again.',
  'tx.err.tooLarge': 'This action is too large to fit in a single transaction.',
  'tx.err.noSigner': 'No imported key or connected wallet can sign for this address.',
  'tx.err.rejected': 'Signing was cancelled or rejected in the wallet.',
  'tx.err.outcomeUnknown':
    'The result is unknown: the transaction may have landed. Check the explorer and rescan before trying again.',
  'tx.err.network': 'Could not reach the Solana network. Try again.',
  'tx.err.modifiedByWallet':
    'The wallet changed this transaction and the changed version would fail, so it was not sent.',
  'tx.err.badSignature': 'A signature on this transaction is not valid, so it was not sent. Try again.',
  'tx.err.generic': 'This transaction failed. Rescan the wallet and try again.',
  'sell.err.invalid_request': 'This sale request is not valid.',
  'sell.err.order_failed': 'Could not get a swap order for this token. It may have no route. Try again later.',
  'sell.err.order_unavailable': 'No swap could be prepared for this token, for example because the balance is too low.',
  'sell.err.order_invalid': 'The swap order did not match this sale, so it was discarded.',
  'sell.err.order_unsafe': 'The swap order would change more than the intended sale, so it was discarded.',
} as const
