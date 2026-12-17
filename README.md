# Wallet Toolkit

Clean-up tools for crypto wallets. Phase 1 is Solana. EVM is planned.

## What it does

- Close empty token accounts and reclaim the rent.
- Burn and close dust and spam tokens.
- Unwrap wSOL.
- Revoke token delegations.
- Burn spam NFTs (NFT, pNFT and Core assets).
- Withdraw and deactivate stake accounts.
- Sell dust in batches through Jupiter.

It works with one connected wallet, or with many wallets at once. Wallets can be view-only addresses or imported private keys.

## Security model

This tool handles private keys. The claims below describe what the code in `src/` does.

- **Keys stay in the browser.** Imported private keys live in memory only. Optionally, "Remember on this device" stores them in IndexedDB, encrypted with a password you choose (PBKDF2-SHA256, 600,000 iterations, 16-byte salt, then AES-GCM with a 256-bit key and a 12-byte IV). Signing happens in the browser.
- **Mnemonic word lists are refused.** The import field only accepts private keys. Input that looks like a list of 12 or more words is rejected.
- **The server runs two allowlisted proxies and nothing else.**
  - `src/app/api/sol/rpc` accepts only these JSON-RPC methods: `getBalance`, `getAccountInfo`, `getMultipleAccounts`, `getTokenAccountsByOwner`, `getProgramAccounts`, `getLatestBlockhash`, `getBlockHeight`, `getEpochInfo`, `getSignatureStatuses`, `sendTransaction`, `simulateTransaction`, `getMinimumBalanceForRentExemption`, `getFeeForMessage`, `getRecentPrioritizationFees`, `getPriorityFeeEstimate`, `getAssetsByOwner`, `getAsset`, `getAssetBatch`. `getProgramAccounts` is allowed only for the stake program and only with a memcmp filter on a stake authority. One call per request: JSON-RPC batches are refused (400). The body is limited to 64 KiB (65,536 bytes). Only `jsonrpc`, `id`, `method` and `params` are forwarded, to the server-side `HELIUS_RPC_URL`.
  - `src/app/api/jup/[...path]` accepts only `GET swap/v2/order`, `POST swap/v2/execute`, `GET price/v3` and `GET tokens/v2/search`, and forwards them to `https://api.jup.ag/` with the server-side `x-api-key`. POST bodies are limited to 16 KiB (16,384 bytes). Responses are cached for 30 s (`price/v3`) or 1 h (`tokens/v2/search`) on success, and not at all otherwise.
  - Both proxies refuse a request whose `Sec-Fetch-Site` header is present and not `same-origin` (403), so another site cannot make its visitors' browsers spend the site's keys. A request without the header (curl, server-side tools) is allowed and left to the firewall. A POST must have `Content-Type: application/json` (else 415).
  - Upstream calls do not follow redirects (a 3xx answers 502) and time out after 20 s (504). Upstream bodies are streamed through, not buffered, and every answer is labelled `application/json`.
- **Content Security Policy** (`src/config/security-headers.ts`). It mainly limits where the page can connect; it does not block inline scripts.
  - `connect-src` is an allowlist: `'self'`, `https://api.jup.ag`, the custom RPC hosts listed under Limits, and `ws://localhost:*` (the Mobile Wallet Adapter's local connection to the wallet app on Android). `fetch`, XHR and WebSocket calls to any other host are blocked.
  - `script-src` is `'self' 'unsafe-inline'`: inline scripts are allowed (Next.js renders them without nonces). `'unsafe-eval'` is not allowed in production; it is added in development only.
  - `img-src` is `'self' data: blob: https:`, so an image can load from any https host (NFT images, which are off by default).
  - `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`; the page cannot be framed (`frame-ancestors 'none'`, `X-Frame-Options: DENY`), and `Referrer-Policy` is `no-referrer`.
- **No analytics and no error tracking.** No such dependency or script is present.
- **Every transaction is simulated before signing.** A transaction whose simulation fails is not sent. Before sending, each signature the app is responsible for is checked against the final signed message. If a wallet changed the message, the exact signed bytes are simulated again with signature verification, and the transaction is sent only if that passes.
- **Jupiter orders are treated as untrusted.** The order transaction is decoded, the owner must be one of its signers, and the quoted input amount must equal the requested amount. The transaction is then simulated and its post-state is compared with the pre-state (`stateSafe` in `src/solana/ops/sell.ts`):
  - owner account: same program owner and data length, and SOL did not fall by more than the fee plus the rent for a new output token account;
  - sold token account: exactly the requested amount left it, and nothing else changed (mint, owner, delegate, state, close authority, extensions);
  - every other writable token account of the user: amount and lamports did not decrease, identity fields unchanged;
  - every other existing writable account that contains the user's public key (stake, nonce, vote, ...): same owner, identical data, lamports not lower;
  - accounts that become user token accounts in the transaction have no delegate and no close authority.
  - the proceeds (what you receive) are verified in the simulation, to within 3 % of the quote: for USDC, what your USDC account gained; for SOL, what your SOL balance gained plus the fee and any rent you paid for a new output account, plus what your wSOL account gained. An order that pays less, or whose proceeds cannot be read, is discarded.
- **Known limitation.** The proceeds check uses the simulation at quote time; what lands on chain can still differ within the order's slippage. A Jupiter order older than 30 s is re-quoted right before signing, simulated and checked again, and the sale is dropped if the new output is more than 1 % below the previewed one. The extensions of newly created token accounts and writable accounts that neither hold your public key nor become your token accounts are not checked.
- **NFT images are off by default.** An image URL points at a server chosen by the NFT creator, so images load only after you switch them on, for that page visit only.
- **Burn confirmation.** Typing `BURN` is required to burn a token priced at or above the dust threshold, and to burn an NFT whose collection is verified or whose collection's verification is unknown. NFTs without a collection or with an unverified one are treated as spam and need no typed confirmation.

Custom RPC URLs and a custom Jupiter API key set in Settings are stored in the browser's localStorage. With them, the browser calls those hosts directly instead of using the proxies.

## Limits

With the shared site keys, multi-wallet mode supports up to 20 wallets. Above that:

- Scan and cleanup need your own RPC URL.
- Selling needs your own Jupiter API key.

Both are set in Settings. A custom RPC URL must be on one of these hosts (the CSP only allows them): `*.helius-rpc.com`, `*.quiknode.pro`, `*.rpcpool.com`, `api.mainnet-beta.solana.com`, `*.g.alchemy.com`, `rpc.ankr.com`.

## Run locally

Requires Node.js and pnpm 10 (`packageManager` is `pnpm@10.33.0`). The repository does not pin a Node version.

```bash
pnpm install
pnpm dev             # development server
pnpm test            # unit tests (vitest)
pnpm test:e2e        # end-to-end tests (Playwright) against the dev server
pnpm test:e2e:prod   # the same tests against a production build (production CSP)
pnpm build           # production build
```

## Environment variables

Copy `.env.example` to `.env.local` and fill in your own values.

| Variable | Scope | Purpose |
| --- | --- | --- |
| `HELIUS_RPC_URL` | server | Helius RPC URL (including its API key) used by `/api/sol/rpc`. |
| `JUPITER_API_KEY` | server | Jupiter API key used by `/api/jup/*`. |
| `NEXT_PUBLIC_REPO_URL` | public | Source repository linked in the header and next to the private-key field. Only an `https://github.com/...` URL is used; when it is unset or anything else, no source link is shown. Inlined at build time. |

If `HELIUS_RPC_URL` or `JUPITER_API_KEY` is missing or invalid, both proxies answer 503.

## License

MIT — see [LICENSE](LICENSE).
