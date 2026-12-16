# Wallet Toolkit — Этап 1 (Solana) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Публичный сайт `tools.0xjosee.dev`, где можно подключить Solana-кошелёк или загрузить до 20 кошельков (адреса или приватные ключи) и вернуть ренту, сжечь пыль и спам-NFT, продать пыль через Jupiter, развернуть WSOL, отозвать делегирования и вывести SOL из стейка — с превью и симуляцией перед каждой подписью.

**Architecture:** Next.js App Router. Вся логика (скан, сборка транзакций, подпись) — в браузере. Сервер — два прокси-роута (`/api/sol/rpc` → Helius, `/api/jup/*` → Jupiter) со списком разрешённых методов, которые прячут ключи провайдеров. Операции пишутся против единого интерфейса `SolSigner`, поэтому один код работает и для подключённого кошелька, и для импортированных ключей.

**Tech Stack:** Next.js 16 (App Router, TS strict), React 19, Tailwind 4, pnpm, Node 24; `@solana/web3.js` ^1.98, `@solana/spl-token` ^0.4, `@solana/wallet-adapter-react` ^0.15 + `-react-ui` ^0.9 (только Wallet Standard), `@metaplex-foundation/mpl-token-metadata` ^3 + `mpl-core` ^1 + `umi-bundle-defaults` + `umi-web3js-adapters`; zustand ^5, `@tanstack/react-query` ^5, `idb-keyval` ^6, `bs58` ^6, `radix-ui`, `next-themes`, `zod`; Vitest + `fake-indexeddb`, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-16-wallet-toolkit-design.md`

## Global Constraints

- Приватные ключи никогда не покидают браузер: их нет в телах запросов, логах, сообщениях об ошибках, ключах React Query. Никаких аналитических скриптов и трекинга ошибок (Vercel Analytics тоже не подключаем).
- Сид-фразы не принимаются. Строки «seed phrase» и «recovery phrase» не встречаются нигде в UI-тексте.
- Ключи по умолчанию только в памяти; «Remember on this device» — PBKDF2-SHA256 600 000 итераций, соль 16 байт → AES-GCM 256, IV 12 байт, хранение в IndexedDB.
- Мульти-режим на общих ключах сайта — до 20 кошельков. Больше 20: скан и очистка требуют свой RPC, продажа — свой ключ Jupiter.
- Порог пыли по умолчанию — $1, настраивается.
- Параллельность по кошелькам — 4.
- Каждая транзакция симулируется перед отправкой; провалившаяся симуляция блокирует отправку этой транзакции.
- Сжечь токен с ценой ≥ порога или NFT из верифицированной коллекции можно только после ввода `BURN`.
- Закрыть аккаунт с ненулевым балансом без сжигания/продажи нельзя.
- Jupiter: `https://api.jup.ag`, заголовок `x-api-key`; Swap API v2 (`GET /swap/v2/order`, `POST /swap/v2/execute`), `GET /price/v3?ids=` (≤50 mint), `GET /tokens/v2/search?query=` (≤100 mint). Бесплатный ключ — 1 запрос/с на весь сайт.
- Helius: RPC + DAS + `getPriorityFeeEstimate`, URL в серверной переменной `HELIUS_RPC_URL`.
- Интерфейс на английском, все строки в `src/lib/i18n/en.ts`.
- Внешний вид — токены портфолио (`paper/ink/ink-muted/ink-faint/rule/brand`, Newsreader + IBM Plex Mono), светлая/тёмная тема.
- Коммиты локальные после каждой задачи; push и создание удалённого репозитория — только в задаче 15 и только после подтверждения автора.

## Review Focus

1. **Адрес, вставленный в поле приватного ключа** (32 байта base58) должен отклоняться с понятным текстом, а не превращаться в ключ через `Keypair.fromSeed` — иначе пользователь «импортирует» чужой пустой кошелёк. → тест в задаче 4.
2. **Кошелёк с 0 SOL** не может заплатить комиссию даже за возврат ренты. Превью должно показать «needs SOL for fees» и не пускать на подпись, если не выбран спонсор комиссий (в мульти-режиме с ключами). → тест в задаче 6.
3. **pNFT лежат в замороженных токен-аккаунтах с decimals 0** — их нельзя классифицировать как «frozen» или «dust»; они идут только в NFT-путь. Аналогично обычные NFT не должны попадать в сжигание пыли. → тест в задаче 7.
4. **Протухший или упавший ордер Jupiter**: ордер старше 30 с перезапрашивается перед подписью; 429 — повтор с backoff; «Retry failed» никогда не отправляет повторно подтверждённые транзакции. → тесты в задачах 5, 6, 11.
5. **Остаток SOL ниже rent-exempt минимума после транзакции** (`InsufficientFundsForRent`) и прочие ошибки симуляции показываются человеческим текстом, а не сырым логом. → тест в задаче 6.

---

### Task 1: Каркас приложения, тема, заголовки безопасности

**Files:**
- Create: Next.js-проект в корне репо (`package.json`, `next.config.ts`, `src/app/layout.tsx`, `src/app/page.tsx`, `src/app/globals.css`, `tsconfig.json`, `vitest.config.ts`, `playwright.config.ts`, `.gitignore`)
- Create: `src/config/security-headers.ts`, `src/config/constants.ts`, `src/lib/i18n/en.ts`, `src/lib/i18n/index.ts`, `src/components/layout/header.tsx`, `src/components/layout/theme-toggle.tsx`, `src/components/providers/theme-provider.tsx`
- Test: `tests/unit/security-headers.test.ts`, `tests/unit/i18n.test.ts`

**Interfaces:**
- Produces:
  - `CUSTOM_RPC_HOSTS: readonly string[]` в `src/config/constants.ts` = `['*.helius-rpc.com', '*.quiknode.pro', '*.rpcpool.com', 'api.mainnet-beta.solana.com', '*.g.alchemy.com', 'rpc.ankr.com']`
  - константы: `MAX_SHARED_WALLETS = 20`, `BATCH_CONCURRENCY = 4`, `DEFAULT_DUST_USD = 1`, `ORDER_MAX_AGE_MS = 30_000`, `SELL_CHUNK = 5`, `NFT_RECLAIM_EST_LAMPORTS = 10_000_000n`, `CORE_RECLAIM_EST_LAMPORTS = 3_000_000n`, `WSOL_MINT`, `USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'`, `STAKE_PROGRAM_ID = 'Stake11111111111111111111111111111111111111'`, `PORTFOLIO_URL = 'https://0xjosee.dev'`
  - `securityHeaders(env: 'development' | 'production'): { key: string; value: string }[]`
  - `t(key: keyof typeof en): string`, `en` — плоский словарь

- [ ] **Step 1: Скаффолд.** `pnpm create next-app@latest . --ts --tailwind --eslint --app --src-dir --import-alias "@/*" --use-pnpm --yes`. Если откажется из-за `docs/` — временно перенести `docs/` в scratchpad, скаффолдить, вернуть. `git init`. Установить зависимости из Tech Stack и dev: `vitest @vitejs/plugin-react jsdom @testing-library/react fake-indexeddb @playwright/test`. Добавить скрипты `test`, `test:e2e`, `typecheck`.
- [ ] **Step 2: Тесты.**

```ts
// tests/unit/security-headers.test.ts
const csp = securityHeaders('production').find(h => h.key === 'Content-Security-Policy')!.value
expect(csp).toContain("connect-src 'self' https://api.jup.ag https://*.helius-rpc.com")
expect(csp).toContain("frame-ancestors 'none'")
expect(csp).toContain("object-src 'none'")
expect(csp).not.toContain('unsafe-eval')
expect(securityHeaders('development').find(h => h.key === 'Content-Security-Policy')!.value).toContain("'unsafe-eval'")
expect(securityHeaders('production').map(h => h.key)).toEqual(expect.arrayContaining(['X-Frame-Options', 'Referrer-Policy', 'X-Content-Type-Options', 'Permissions-Policy']))

// tests/unit/i18n.test.ts
for (const v of Object.values(en)) expect(v).not.toMatch(/seed phrase|recovery phrase/i)
expect(t('app.title')).toBe('Wallet Toolkit')
```
- [ ] **Step 3:** `pnpm vitest run tests/unit` → FAIL (модули не существуют).
- [ ] **Step 4: Реализация.** CSP: `default-src 'self'; script-src 'self' 'unsafe-inline'` (+ `'unsafe-eval'` только в development); `style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self'; connect-src 'self' https://api.jup.ag` + каждый хост из `CUSTOM_RPC_HOSTS` с префиксом `https://`; `frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'`. Плюс `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`. Подключить в `next.config.ts` → `headers()`. В `globals.css` скопировать из `F:\code\portfolio\src\app\globals.css` блоки `@theme inline` (только editorial-палитра, шрифты, радиусы) и переменные `:root` / `.dark` для `paper, ink, ink-muted, ink-faint, rule, brand, brand-soft`. Шрифты как в портфолио: Newsreader (`--font-newsreader`) и IBM Plex Mono (`--font-plex-mono`) через `next/font/google`. Header: слева `0xJosee_` (ссылка на `PORTFOLIO_URL`) + ` / tools`, справа ссылка на репозиторий (из `NEXT_PUBLIC_REPO_URL`, скрыта если не задана), кнопка настроек (пока заглушка), переключатель темы. Ширина контента `max-w-[1080px]`.
- [ ] **Step 5:** `pnpm vitest run tests/unit && pnpm build` → PASS, сборка без ошибок.
- [ ] **Step 6: Commit** `feat: scaffold app with portfolio theme and security headers`.

### Task 2: Форматирование и настройки

**Files:**
- Create: `src/lib/format.ts`, `src/lib/settings.ts`
- Test: `tests/unit/format.test.ts`, `tests/unit/settings.test.ts`

**Interfaces:**
- Consumes: `CUSTOM_RPC_HOSTS`, `MAX_SHARED_WALLETS`, `DEFAULT_DUST_USD` (Task 1)
- Produces:
  - `lamportsToSol(l: bigint): string`, `rawToUi(raw: bigint, decimals: number): string`, `uiToRaw(ui: string, decimals: number): bigint`, `formatUsd(v: number | null): string`, `shortAddr(a: string): string` — перенести логику из `F:\code\sol-wallets\src\keys.ts` (без зависимостей от `fs`)
  - `interface Settings { customSolRpc: string | null; jupiterApiKey: string | null; jupiterRps: number; dustUsd: number; slippageBps: number | null; priorityLevel: 'Low' | 'Medium' | 'High'; maxPriorityMicroLamports: number }`
  - `DEFAULT_SETTINGS: Settings` = `{ customSolRpc: null, jupiterApiKey: null, jupiterRps: 1, dustUsd: 1, slippageBps: null, priorityLevel: 'Medium', maxPriorityMicroLamports: 1_000_000 }`
  - `isAllowedCustomRpc(url: string): boolean`
  - `requiresOwnKeys(walletCount: number, s: Settings): { rpc: boolean; jupiter: boolean }`

- [ ] **Step 1: Тесты.**

```ts
expect(lamportsToSol(2_039_280n)).toBe('0.00203928')
expect(rawToUi(1_500_000n, 6)).toBe('1.5')
expect(uiToRaw('0.000001', 6)).toBe(1n)
expect(shortAddr('So11111111111111111111111111111111111111112')).toBe('So11…1112')
expect(isAllowedCustomRpc('https://mainnet.helius-rpc.com/?api-key=x')).toBe(true)
expect(isAllowedCustomRpc('http://mainnet.helius-rpc.com')).toBe(false)        // только https
expect(isAllowedCustomRpc('https://evil.com/helius-rpc.com')).toBe(false)
expect(isAllowedCustomRpc('https://helius-rpc.com.evil.com')).toBe(false)
expect(requiresOwnKeys(20, DEFAULT_SETTINGS)).toEqual({ rpc: false, jupiter: false })
expect(requiresOwnKeys(21, DEFAULT_SETTINGS)).toEqual({ rpc: true, jupiter: true })
expect(requiresOwnKeys(21, { ...DEFAULT_SETTINGS, customSolRpc: 'https://x.helius-rpc.com' })).toEqual({ rpc: false, jupiter: true })
```
- [ ] **Step 2:** запустить → FAIL. **Step 3:** реализовать (wildcard `*.host` совпадает только с поддоменами `host`). **Step 4:** запустить → PASS.
- [ ] **Step 5: Commit** `feat: formatting helpers and settings rules`.

### Task 3: Серверные прокси

**Files:**
- Create: `src/server/env.ts`, `src/server/allowlist.ts`, `src/app/api/sol/rpc/route.ts`, `src/app/api/jup/[...path]/route.ts`
- Test: `tests/unit/allowlist.test.ts`, `tests/unit/proxy-routes.test.ts`

**Interfaces:**
- Consumes: `STAKE_PROGRAM_ID`
- Produces:
  - `getServerEnv(): { HELIUS_RPC_URL: string; JUPITER_API_KEY: string } | null` (zod; `null` если не задано → роуты отвечают 503 `{ error: 'not_configured' }`)
  - `SOL_RPC_METHODS: ReadonlySet<string>` = `getBalance, getAccountInfo, getMultipleAccounts, getTokenAccountsByOwner, getProgramAccounts, getLatestBlockhash, getBlockHeight, getEpochInfo, getSignatureStatuses, sendTransaction, simulateTransaction, getMinimumBalanceForRentExemption, getFeeForMessage, getRecentPrioritizationFees, getPriorityFeeEstimate, getAssetsByOwner, getAsset, getAssetBatch`
  - `validateRpcPayload(body: unknown): { ok: true } | { ok: false; reason: string }`
  - `matchJupRoute(method: string, path: string[]): { upstreamPath: string; cacheSeconds: number } | null`

- [ ] **Step 1: Тесты.**

```ts
expect(validateRpcPayload({ jsonrpc: '2.0', id: 1, method: 'getBalance', params: ['x'] })).toEqual({ ok: true })
expect(validateRpcPayload({ jsonrpc: '2.0', id: 1, method: 'requestAirdrop', params: [] }).ok).toBe(false)
expect(validateRpcPayload(Array(21).fill({ jsonrpc: '2.0', id: 1, method: 'getBalance', params: [] })).ok).toBe(false)
// getProgramAccounts разрешён только для Stake-программы и только с memcmp-фильтром
expect(validateRpcPayload({ jsonrpc: '2.0', id: 1, method: 'getProgramAccounts', params: [STAKE_PROGRAM_ID, { filters: [{ memcmp: { offset: 44, bytes: 'x' } }] }] }).ok).toBe(true)
expect(validateRpcPayload({ jsonrpc: '2.0', id: 1, method: 'getProgramAccounts', params: ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', {}] }).ok).toBe(false)
expect(validateRpcPayload({ jsonrpc: '2.0', id: 1, method: 'getProgramAccounts', params: [STAKE_PROGRAM_ID, {}] }).ok).toBe(false)
expect(matchJupRoute('GET', ['swap', 'v2', 'order'])).toEqual({ upstreamPath: 'swap/v2/order', cacheSeconds: 0 })
expect(matchJupRoute('POST', ['swap', 'v2', 'execute'])).toEqual({ upstreamPath: 'swap/v2/execute', cacheSeconds: 0 })
expect(matchJupRoute('GET', ['price', 'v3'])).toEqual({ upstreamPath: 'price/v3', cacheSeconds: 30 })
expect(matchJupRoute('GET', ['tokens', 'v2', 'search'])).toEqual({ upstreamPath: 'tokens/v2/search', cacheSeconds: 3600 })
expect(matchJupRoute('GET', ['swap', 'v1', 'quote'])).toBeNull()
expect(matchJupRoute('POST', ['price', 'v3'])).toBeNull()
```
`proxy-routes.test.ts` (мок `fetch` и env): POST `/api/sol/rpc` с `getBalance` → вызывает `HELIUS_RPC_URL`, возвращает тело апстрима; тело >64 КБ → 413; запрещённый метод → 400; без env → 503. GET `/api/jup/price/v3?ids=a,b` → апстрим `https://api.jup.ag/price/v3?ids=a,b` с заголовком `x-api-key`, ответ содержит `Cache-Control: public, s-maxage=30`. Входящий заголовок `x-api-key` от клиента в апстрим не передаётся (используется только серверный). Статус апстрима (в т.ч. 429) и заголовок `Retry-After` пробрасываются.
- [ ] **Step 2:** запустить → FAIL. **Step 3:** реализовать роуты на Node runtime (без `runtime = 'edge'`). **Step 4:** → PASS.
- [ ] **Step 5: Commit** `feat: allowlisted RPC and Jupiter proxies`.

### Task 4: Разбор ключей и хранилище

**Files:**
- Create: `src/lib/keys/parse.ts`, `src/lib/keys/vault.ts`
- Test: `tests/unit/keys-parse.test.ts`, `tests/unit/vault.test.ts`

**Interfaces:**
- Produces:
  - `parseSolanaSecret(input: string): { ok: true; keypair: Keypair } | { ok: false; error: 'looks_like_address' | 'word_list' | 'bad_format' }` — принимает base58 (64 байта) и JSON-массив из 64 чисел; 32 байта → `looks_like_address`; ≥12 слов из латиницы через пробел → `word_list`
  - `parseSecretList(text: string): { keypairs: Keypair[]; errors: { line: number; error: string }[] }` — по одному секрету на строку; также принимает содержимое `.json` с массивом массивов
  - `parseAddressList(text: string): { solana: string[]; evm: string[]; invalid: string[] }` — разделители: пробелы, запятые, переводы строк; дубли убираются
  - `encryptVault(entries: VaultEntry[], password: string): Promise<VaultBlob>`, `decryptVault(blob: VaultBlob, password: string): Promise<VaultEntry[]>` (неверный пароль → `Error('wrong_password')`)
  - `saveVault(blob)`, `loadVault(): Promise<VaultBlob | null>`, `clearVault()` — `idb-keyval`, ключ `wt-vault-v1`
  - `type VaultEntry = { label: string; secret: string /* base58 */ }`, `type VaultBlob = { v: 1; salt: string; iv: string; data: string /* base64 */ }`

- [ ] **Step 1: Тесты.**

```ts
const kp = Keypair.generate()
expect(parseSolanaSecret(bs58.encode(kp.secretKey))).toMatchObject({ ok: true })
expect(parseSolanaSecret(JSON.stringify(Array.from(kp.secretKey)))).toMatchObject({ ok: true })
expect(parseSolanaSecret(kp.publicKey.toBase58())).toEqual({ ok: false, error: 'looks_like_address' })
expect(parseSolanaSecret('abandon '.repeat(11) + 'about')).toEqual({ ok: false, error: 'word_list' })
// сообщения об ошибках не содержат исходного ввода
const r = parseSecretList('garbage-secret-123\n' + bs58.encode(kp.secretKey))
expect(r.keypairs).toHaveLength(1)
expect(JSON.stringify(r.errors)).not.toContain('garbage-secret-123')
expect(parseAddressList('So11111111111111111111111111111111111111112, 0x52908400098527886E0F7030069857D2E4169EE7\nnope')).toEqual({
  solana: ['So11111111111111111111111111111111111111112'], evm: ['0x52908400098527886E0F7030069857D2E4169EE7'], invalid: ['nope'] })
// vault (fake-indexeddb)
const blob = await encryptVault([{ label: 'w1', secret: bs58.encode(kp.secretKey) }], 'pw')
expect(blob.data).not.toContain(bs58.encode(kp.secretKey))
expect(await decryptVault(blob, 'pw')).toEqual([{ label: 'w1', secret: bs58.encode(kp.secretKey) }])
await expect(decryptVault(blob, 'wrong')).rejects.toThrow('wrong_password')
```
- [ ] **Step 2:** → FAIL. **Step 3:** реализовать (WebCrypto `crypto.subtle`, параметры из Global Constraints; EVM-адрес — `/^0x[0-9a-fA-F]{40}$/`). **Step 4:** → PASS.
- [ ] **Step 5: Commit** `feat: key parsing and encrypted vault`.

### Task 5: Клиентская инфраструктура: очередь, батчи, RPC, Jupiter

**Files:**
- Create: `src/lib/rate-limit.ts`, `src/lib/batch.ts`, `src/solana/connection.ts`, `src/solana/jupiter.ts`
- Test: `tests/unit/rate-limit.test.ts`, `tests/unit/batch.test.ts`, `tests/unit/jupiter.test.ts`

**Interfaces:**
- Consumes: `Settings` (Task 2)
- Produces:
  - `createRateLimiter(opts: { rps: number; concurrency: number }): <T>(fn: () => Promise<T>) => Promise<T>`
  - `fetchWithRetry(limiter, input: RequestInfo, init?: RequestInit, opts?: { maxRetries?: number }): Promise<Response>` — на 429 ждёт `Retry-After` или `500ms·2^n`, до 5 повторов
  - `type Settled<R> = { ok: true; value: R } | { ok: false; error: string }`
  - `runBatch<T, R>(items: T[], worker: (item: T, i: number) => Promise<R>, opts: { concurrency: number; onResult?: (i: number, r: Settled<R>) => void }): Promise<Settled<R>[]>`
  - `makeConnection(s: Settings, origin: string): Connection` — свой RPC если задан, иначе `${origin}/api/sol/rpc`; `fetch` через лимитер (8 rps, 4 параллельно)
  - `rpcCall<T>(conn: Connection, method: string, params: unknown): Promise<T>` — для DAS и `getPriorityFeeEstimate`
  - `interface JupOrder { transaction: string; requestId: string; lastValidBlockHeight: number; inAmount: string; outAmount: string; priceImpactPct: number | null; gasless: boolean }`
  - `interface JupiterClient { getOrder(p: { inputMint: string; outputMint: string; amount: bigint; taker: string; slippageBps: number | null }): Promise<JupOrder>; execute(signedTx: string, requestId: string): Promise<{ status: 'Success' | 'Failed'; signature?: string; error?: string }>; getPrices(mints: string[]): Promise<Map<string, number>>; getTokenMeta(mints: string[]): Promise<Map<string, TokenMeta>> }`
  - `interface TokenMeta { mint: string; symbol: string; name: string; icon: string | null; isSus: boolean; isVerified: boolean }`
  - `createJupiterClient(s: Settings, origin: string, fetchImpl?: typeof fetch): JupiterClient` — свой ключ → прямо на `https://api.jup.ag` с `x-api-key`; иначе `${origin}/api/jup`. Лимитер `s.jupiterRps`.

- [ ] **Step 1: Сверить формат `/swap/v2/order`.** `curl "https://api.jup.ag/swap/v2/order?inputMint=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&outputMint=So11111111111111111111111111111111111111112&amount=1000000&taker=<любой адрес с USDC>"` — записать в `tests/fixtures/jup-order.json` реальный ответ (транзакцию заменить на фиктивную строку). Если имена полей отличаются от `JupOrder`, маппинг делать в `getOrder`, интерфейс `JupOrder` не менять. Так же сохранить `tests/fixtures/jup-tokens.json` из `/tokens/v2/search?query=<2 mint>`.
- [ ] **Step 2: Тесты.**

```ts
// rate-limit: 5 вызовов при rps=2 занимают ≥ 2 с (fake timers)
// fetchWithRetry: 429, 429, 200 → итог 200, 3 вызова; 6×429 → бросает 'rate_limited'
// runBatch: concurrency 2 — одновременно не больше 2 воркеров; ошибка одного → { ok:false, error } без остановки остальных; порядок результатов = порядок входа
// jupiter:
expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/api/jup/price/v3?ids='), expect.anything())  // общий ключ
// 120 mint → getPrices делает 3 запроса (по 50); getTokenMeta на 120 mint → 2 запроса (по 100)
// свой ключ → URL https://api.jup.ag/..., заголовок x-api-key
// getTokenMeta: audit.isSus присутствует → isSus true; отсутствует → false; isVerified null → false
// getOrder: errorCode в ответе или transaction '' → бросает Error с errorMessage
```
- [ ] **Step 3:** → FAIL. **Step 4:** реализовать. **Step 5:** → PASS.
- [ ] **Step 6: Commit** `feat: rate limiter, batch runner, RPC and Jupiter clients`.

### Task 6: Подписанты и конвейер транзакций

**Files:**
- Create: `src/solana/types.ts`, `src/solana/signer.ts`, `src/solana/tx/pack.ts`, `src/solana/tx/priority.ts`, `src/solana/tx/build.ts`, `src/solana/tx/execute.ts`, `src/solana/tx/errors.ts`
- Test: `tests/unit/pack.test.ts`, `tests/unit/build.test.ts`, `tests/unit/execute.test.ts`, `tests/unit/tx-errors.test.ts`

**Interfaces:**
- Consumes: `rpcCall`, `runBatch`, `JupiterClient`, `BATCH_CONCURRENCY`
- Produces (`src/solana/types.ts`):

```ts
export type ActionKind = 'close-empty' | 'burn-close' | 'unwrap-wsol' | 'revoke-delegate' | 'burn-nft' | 'stake-withdraw' | 'stake-deactivate' | 'sell'
export interface Action {
  id: string                       // `${kind}:${owner}:${target}`
  kind: ActionKind
  owner: string
  target: string                   // токен-аккаунт / mint / стейк-аккаунт
  label: string
  instructions: TransactionInstruction[]   // пусто для 'sell'
  reclaimLamports: bigint
  reclaimIsEstimate: boolean
  burn?: { mint: string; uiAmount: string; usdValue: number | null; requiresTypedConfirm: boolean }
}
export type SimResult = { ok: true; unitsConsumed: number } | { ok: false; error: string; logs: string[] }
export interface PlannedTx {
  id: string; owner: string; feePayer: string; actions: Action[]
  tx: VersionedTransaction; lastValidBlockHeight: number
  via: 'rpc' | 'jupiter'; jupiterRequestId?: string; orderFetchedAt?: number
  simulation: SimResult; estFeeLamports: bigint
}
export type TxStatus = 'pending' | 'signing' | 'sent' | 'confirmed' | 'failed'
export interface TxResult { planId: string; status: TxStatus; signature?: string; error?: string }
```
  - `interface SolSigner { address: string; kind: 'wallet' | 'keypair'; signAll(txs: VersionedTransaction[]): Promise<VersionedTransaction[]> }`
  - `keypairSigner(kp: Keypair): SolSigner` (частичная подпись — подписи других ключей сохраняются)
  - `walletSigner(w: { publicKey: PublicKey; signAllTransactions?: …; signTransaction?: … }): SolSigner` (нет `signAllTransactions` → по одной)
  - `packActions(actions: Action[], feePayer: PublicKey): Action[][]` — жадно, пока сериализованная v0-транзакция с 2 ComputeBudget-инструкциями и заглушкой blockhash ≤ 1232 байт
  - `getPriorityMicroLamports(conn, tx: VersionedTransaction, s: Settings): Promise<number>` — Helius `getPriorityFeeEstimate` (`priorityLevel` из настроек), при ошибке 10 000; не больше `s.maxPriorityMicroLamports`
  - `buildPlans(conn, p: { owner: string; feePayer: string; actions: Action[]; settings: Settings }): Promise<PlannedTx[]>` — для каждой группы: сборка с лимитом 1 400 000 CU → `simulateTransaction` (`sigVerify: false, replaceRecentBlockhash: true`) → пересборка с лимитом `ceil(units·1.15)+1000` и ценой CU → повторная симуляция → `PlannedTx`
  - `checkFeeFunding(plans: PlannedTx[], balances: Map<string, bigint>): Map<string, 'ok' | 'needs_sol'>` — по `feePayer`: баланс < сумма `estFeeLamports` → `needs_sol`
  - `humanizeSimError(error: string, logs: string[]): string`
  - `executePlans(conn, plans: PlannedTx[], signers: Map<string, SolSigner>, jup: JupiterClient, onUpdate: (r: TxResult) => void): Promise<TxResult[]>` — пропускает планы с `simulation.ok === false` (статус `failed` с человеческой ошибкой); группирует по `owner`, подписывает owner'ом, затем `feePayer`'ом если он другой; `via: 'rpc'` → `sendRawTransaction(skipPreflight: true, maxRetries: 0)`, повторная отправка каждые 2 с до подтверждения или пока высота блока ≤ `lastValidBlockHeight`; `via: 'jupiter'` → `jup.execute`; подтверждение опросом `getSignatureStatuses` каждые 2 с; параллельно до `BATCH_CONCURRENCY` владельцев
  - `selectRetryActions(plans: PlannedTx[], results: TxResult[]): Action[]` — действия только из планов со статусом `failed`

- [ ] **Step 1: Тесты.**

```ts
// pack: 40 closeAccount-действий → несколько групп, каждая сериализуется ≤ 1232 байт, суммарно 40 действий, порядок сохранён
// pack: одно действие, которое само не влезает → своя группа и ошибка симуляции позже (не бесконечный цикл)
// build (мок Connection): simulate вернул unitsConsumed 10_000 → итоговая транзакция содержит setComputeUnitLimit(12_500)
// build: simulate вернул err → plan.simulation.ok === false, logs сохранены
// fee funding:
expect(checkFeeFunding([plan({ feePayer: 'A', estFeeLamports: 10_000n })], new Map([['A', 0n]])).get('A')).toBe('needs_sol')
// execute: план с simulation.ok=false не подписывается и получает status 'failed'
// execute: feePayer ≠ owner → signAll вызывается у обоих, сначала owner
// execute: подтверждённый план не попадает в selectRetryActions; упавший — попадает
expect(humanizeSimError('InsufficientFundsForRent', [])).toMatch(/would be left with less SOL than the minimum/i)
expect(humanizeSimError('{"InstructionError":[0,{"Custom":1}]}', [])).toMatch(/insufficient/i)
expect(humanizeSimError('AccountNotFound', [])).toMatch(/needs SOL for fees/i)
```
- [ ] **Step 2:** → FAIL. **Step 3:** реализовать; `packActions` по логике `packOps` из `F:\code\sol-wallets\src\tx.ts`, но для v0-сообщений. Тексты ошибок — в `en.ts`. **Step 4:** → PASS.
- [ ] **Step 5: Commit** `feat: signer abstraction and simulate-first transaction pipeline`.

### Task 7: Скан кошелька и классификация

**Files:**
- Create: `src/solana/scan/types.ts`, `src/solana/scan/fetch.ts`, `src/solana/scan/enrich.ts`, `src/solana/scan/classify.ts`
- Test: `tests/unit/classify.test.ts`, `tests/unit/scan-fetch.test.ts` (фикстуры `tests/fixtures/rpc/*.json`)

**Interfaces:**
- Consumes: `rpcCall`, `JupiterClient.getPrices/getTokenMeta`, `TokenMeta`
- Produces:

```ts
export interface TokenAccountRow {
  address: string; owner: string; mint: string; program: 'spl' | 'token2022'
  rawAmount: bigint; decimals: number; uiAmount: string
  state: 'initialized' | 'frozen'; delegate: string | null
  withheldAmount: bigint; rentLamports: bigint; isNative: boolean
}
export interface NftRow {
  id: string; owner: string; name: string; image: string | null
  standard: 'nft' | 'pnft' | 'edition' | 'core' | 'cnft'
  collection: string | null; collectionVerified: boolean | null
  tokenAccount: string | null; burnable: boolean; reclaimEstLamports: bigint
}
export interface StakeRow {
  address: string; lamports: bigint; status: 'active' | 'activating' | 'deactivating' | 'inactive'
  staker: string; withdrawer: string; locked: boolean; canWithdraw: boolean; canDeactivate: boolean
}
export interface WalletScan { owner: string; solLamports: bigint; tokens: TokenAccountRow[]; nfts: NftRow[]; stakes: StakeRow[]; dasAvailable: boolean; scannedAt: number }
export type TokenCategory = 'wsol' | 'nft' | 'frozen' | 'empty' | 'sus' | 'unpriced' | 'dust' | 'valuable'
export interface ClassifiedToken extends TokenAccountRow { category: TokenCategory; usdPrice: number | null; usdValue: number | null; meta: TokenMeta | null }
```
  - `scanWallet(conn, owner: string): Promise<WalletScan>` — `getBalance`; `getTokenAccountsByOwner` (jsonParsed) для Token и Token-2022 (`withheldAmount` из расширения `transferFeeAmount`); DAS `getAssetsByOwner` (страницы по 1000) для NFT — если метод недоступен (свой RPC не Helius), `nfts: []` и `dasAvailable: false`; `getProgramAccounts` Stake-программы (jsonParsed, `memcmp` offset 44 = owner) + `getEpochInfo`
  - `nftStandard(asset): NftRow['standard']`: `compression.compressed` → `cnft`; `interface === 'MplCoreAsset'` → `core`; `'ProgrammableNFT'` → `pnft`; есть `supply.edition_number` → `edition`; иначе `nft`. `burnable = standard ∈ {nft, pnft, core}`
  - `isNftCandidate(n: NftRow): boolean` — `burnable && (collection === null || collectionVerified === false)`; `collectionVerified === null` (неизвестно) → не кандидат
  - `classifyToken(row, price: number | null, meta: TokenMeta | null, nftMints: Set<string>, dustUsd: number): TokenCategory` — порядок правил: `isNative` → `wsol`; `nftMints.has(mint)` → `nft`; `frozen` → `frozen`; `rawAmount === 0n` → `empty`; `meta?.isSus` → `sus`; нет цены → `unpriced`; стоимость < `dustUsd` → `dust`; иначе `valuable`
  - `enrichScans(scans: WalletScan[], jup: JupiterClient, dustUsd: number): Promise<Map<string, ClassifiedToken[]>>` — mint'ы всех кошельков собираются, дедуплицируются и запрашиваются одним набором батчей
  - `stakeStatus(parsed, currentEpoch: number, nowSec: number, owner: string): Pick<StakeRow, 'status' | 'locked' | 'canWithdraw' | 'canDeactivate'>` — `canWithdraw = status === 'inactive' && !locked`; `canDeactivate = status ∈ {active, activating} && staker === owner`

- [ ] **Step 1: Тесты.**

```ts
const base = { rawAmount: 0n, decimals: 6, state: 'initialized', isNative: false, mint: 'M', delegate: null, withheldAmount: 0n }
expect(classifyToken({ ...base, isNative: true }, null, null, new Set(), 1)).toBe('wsol')
expect(classifyToken({ ...base, decimals: 0, rawAmount: 1n, state: 'frozen' }, null, null, new Set(['M']), 1)).toBe('nft')   // pNFT
expect(classifyToken({ ...base, rawAmount: 1n }, null, null, new Set(['M']), 1)).toBe('nft')
expect(classifyToken({ ...base, state: 'frozen' }, null, null, new Set(), 1)).toBe('frozen')
expect(classifyToken(base, null, null, new Set(), 1)).toBe('empty')
expect(classifyToken({ ...base, rawAmount: 5_000_000n }, 100, { ...meta, isSus: true }, new Set(), 1)).toBe('sus')
expect(classifyToken({ ...base, rawAmount: 5_000_000n }, null, null, new Set(), 1)).toBe('unpriced')
expect(classifyToken({ ...base, rawAmount: 500_000n }, 1, null, new Set(), 1)).toBe('dust')     // $0.50
expect(classifyToken({ ...base, rawAmount: 2_000_000n }, 1, null, new Set(), 1)).toBe('valuable')
expect(isNftCandidate({ ...nft, collection: null, collectionVerified: null })).toBe(true)
expect(isNftCandidate({ ...nft, collection: 'C', collectionVerified: null })).toBe(false)
expect(isNftCandidate({ ...nft, standard: 'cnft', collection: null })).toBe(false)
expect(stakeStatus(delegated({ deactivationEpoch: '100' }), 101, now, owner)).toMatchObject({ status: 'inactive', canWithdraw: true })
expect(stakeStatus(delegated({ deactivationEpoch: '101' }), 101, now, owner)).toMatchObject({ status: 'deactivating', canWithdraw: false })
expect(stakeStatus(delegated({ lockupUnix: now + 1000, custodian: 'X' }), 200, now, owner)).toMatchObject({ locked: true, canWithdraw: false })
```
`scan-fetch.test.ts`: на фикстурах (Token + Token-2022 с `transferFeeAmount.withheldAmount: 5`) `scanWallet` возвращает правильные `program`, `withheldAmount: 5n`, `rentLamports`; при ответе DAS `Method not found` → `dasAvailable: false`, `nfts: []`, без исключения.
- [ ] **Step 2:** → FAIL. **Step 3:** реализовать. **Step 4:** → PASS.
- [ ] **Step 5: Commit** `feat: wallet scan and token classification`.

### Task 8: Операции очистки

**Files:**
- Create: `src/solana/ops/cleanup.ts`
- Test: `tests/unit/ops-cleanup.test.ts`

**Interfaces:**
- Consumes: `ClassifiedToken`, `Action`
- Produces:
  - `closeEmptyAction(t: ClassifiedToken): Action` — только `category === 'empty'`, иначе бросает; Token-2022 с `withheldAmount > 0n` → сначала `harvestWithheldTokensToMint(mint, [account])`, затем `closeAccount(account → owner)`; `reclaimLamports = rentLamports`
  - `burnCloseAction(t: ClassifiedToken, dustUsd: number): Action` — `burnChecked(полный баланс)` + `closeAccount`; запрещено для `wsol | nft | frozen | empty`; `burn.requiresTypedConfirm = usdValue !== null && usdValue >= dustUsd`
  - `unwrapWsolAction(t: ClassifiedToken): Action` — `closeAccount`, `reclaimLamports = rentLamports` (включает обёрнутый SOL)
  - `revokeDelegateAction(t: ClassifiedToken): Action` — `revoke`; только при `delegate !== null` и `category !== 'nft'`
  - Все инструкции — с правильным `programId` (Token или Token-2022 по `t.program`).

- [ ] **Step 1: Тесты** (декодеры `@solana/spl-token`: `decodeCloseAccountInstruction`, `decodeBurnCheckedInstruction`, `decodeRevokeInstruction`).

```ts
const a = closeEmptyAction(tok({ category: 'empty', program: 'token2022', withheldAmount: 5n }))
expect(a.instructions).toHaveLength(2)                       // harvest + close
expect(a.instructions[1].programId.equals(TOKEN_2022_PROGRAM_ID)).toBe(true)
expect(decodeCloseAccountInstruction(a.instructions[1], TOKEN_2022_PROGRAM_ID).keys.destination.pubkey.toBase58()).toBe(OWNER)
expect(() => closeEmptyAction(tok({ category: 'dust', rawAmount: 10n }))).toThrow()
const b = burnCloseAction(tok({ category: 'unpriced', rawAmount: 123n, decimals: 2 }), 1)
expect(decodeBurnCheckedInstruction(b.instructions[0]).data).toMatchObject({ amount: 123n, decimals: 2 })
expect(b.burn!.requiresTypedConfirm).toBe(false)
expect(burnCloseAction(tok({ category: 'valuable', usdValue: 5 }), 1).burn!.requiresTypedConfirm).toBe(true)
expect(() => burnCloseAction(tok({ category: 'frozen' }), 1)).toThrow()
expect(() => burnCloseAction(tok({ category: 'nft' }), 1)).toThrow()
expect(() => revokeDelegateAction(tok({ category: 'nft', delegate: 'D' }))).toThrow()
```
- [ ] **Step 2:** → FAIL. **Step 3:** реализовать. **Step 4:** → PASS.
- [ ] **Step 5: Commit** `feat: close, burn, unwrap and revoke actions`.

### Task 9: Сжигание NFT

**Files:**
- Create: `src/solana/ops/nft.ts`
- Test: `tests/unit/ops-nft.test.ts`

**Interfaces:**
- Consumes: `NftRow`, `Action`, `isNftCandidate`
- Produces:
  - `burnNftAction(n: NftRow): Action` — `nft`/`pnft` → Token Metadata `burnV1` через Umi (`createNoopSigner(owner)` как authority, `tokenStandard` NonFungible/ProgrammableNonFungible, `collectionMetadata` = metadata PDA коллекции, если `collectionVerified === true`); `core` → mpl-core `burnV1` (с `collection`, если есть); конвертация `toWeb3JsInstruction`. `edition`/`cnft` → бросает. `reclaimLamports = reclaimEstLamports`, `reclaimIsEstimate: true`, `burn.requiresTypedConfirm = !isNftCandidate(n)`.

- [ ] **Step 1: Тесты.**

```ts
const a = burnNftAction(nftRow({ standard: 'pnft', collection: 'C', collectionVerified: true }))
expect(a.instructions[0].programId.toBase58()).toBe('metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s')
expect(a.instructions[0].keys.map(k => k.pubkey.toBase58())).toContain(metadataPda('C'))
expect(a.burn!.requiresTypedConfirm).toBe(true)
const c = burnNftAction(nftRow({ standard: 'core', collection: null, collectionVerified: null }))
expect(c.instructions[0].programId.toBase58()).toBe('CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d')
expect(c.burn!.requiresTypedConfirm).toBe(false)
expect(() => burnNftAction(nftRow({ standard: 'cnft' }))).toThrow()
expect(() => burnNftAction(nftRow({ standard: 'edition' }))).toThrow()
```
- [ ] **Step 2:** → FAIL. **Step 3:** реализовать. **Step 4:** → PASS. Дополнительно: собрать через `packActions` 5 pNFT-действий и убедиться, что каждая группа ≤ 1232 байт (pNFT занимает много аккаунтов; ожидаем 1–2 на транзакцию).
- [ ] **Step 5: Commit** `feat: NFT and Core asset burn actions`.

### Task 10: Стейк

**Files:**
- Create: `src/solana/ops/stake.ts`
- Test: `tests/unit/ops-stake.test.ts`

**Interfaces:**
- Consumes: `StakeRow`, `Action`
- Produces:
  - `withdrawStakeAction(owner: string, s: StakeRow): Action` — только `canWithdraw`; `StakeProgram.withdraw` всей суммы на owner; `reclaimLamports = lamports`
  - `deactivateStakeAction(owner: string, s: StakeRow): Action` — только `canDeactivate`; `reclaimLamports = 0n`

- [ ] **Step 1: Тесты:** withdraw — инструкция Stake-программы, `lamports` в данных = `s.lamports`, получатель — owner; `canWithdraw: false` → бросает; deactivate при `canDeactivate: false` → бросает.
- [ ] **Step 2:** → FAIL. **Step 3:** реализовать. **Step 4:** → PASS.
- [ ] **Step 5: Commit** `feat: stake withdraw and deactivate actions`.

### Task 11: Продажа через Jupiter

**Files:**
- Create: `src/solana/ops/sell.ts`
- Test: `tests/unit/ops-sell.test.ts`

**Interfaces:**
- Consumes: `JupiterClient`, `JupOrder`, `PlannedTx`, `SimResult`, `ORDER_MAX_AGE_MS`, `SELL_CHUNK`
- Produces:
  - `interface SellRequest { owner: string; mint: string; rawAmount: bigint; label: string; usdValue: number | null }`
  - `quoteSells(jup, conn, reqs: SellRequest[], outputMint: string, slippageBps: number | null): Promise<(PlannedTx | { req: SellRequest; error: string })[]>` — по одному ордеру на токен; транзакция из ордера десериализуется в `VersionedTransaction`, симулируется (`sigVerify: false`, без замены blockhash); `via: 'jupiter'`, `jupiterRequestId`, `orderFetchedAt`; один `Action` с `kind: 'sell'`
  - `refreshStale(jup, conn, plans: PlannedTx[], now: number): Promise<PlannedTx[]>` — перезапрашивает ордера старше `ORDER_MAX_AGE_MS`
  - `chunkSells<T>(items: T[]): T[][]` — по `SELL_CHUNK`

- [ ] **Step 1: Тесты** (мок `JupiterClient` на фикстуре `tests/fixtures/jup-order.json`).

```ts
// ордер с ошибкой (нет маршрута) → элемент { req, error } и остальные продолжаются
// refreshStale: план с orderFetchedAt = now - 31_000 → getOrder вызван повторно, новый requestId; план с now - 5_000 → не трогается
expect(chunkSells([1,2,3,4,5,6,7])).toEqual([[1,2,3,4,5],[6,7]])
// выход на USDC → outputMint = USDC_MINT в запросе
```
- [ ] **Step 2:** → FAIL. **Step 3:** реализовать. **Step 4:** → PASS.
- [ ] **Step 5: Commit** `feat: Jupiter batch sell with stale-order refresh`.

### Task 12: Состояние: кошельки и настройки

**Files:**
- Create: `src/state/wallets.ts`, `src/state/settings.ts`
- Test: `tests/unit/wallets-store.test.ts`

**Interfaces:**
- Consumes: `parseAddressList`, `parseSecretList`, vault-функции, `Settings`, `DEFAULT_SETTINGS`, `keypairSigner`
- Produces:
  - `type WalletEntry = { address: string; chain: 'solana' | 'evm'; label: string; keypair: Keypair | null }`
  - `useWallets` (zustand, **без** persist): `entries`, `addAddresses(text): { added: number; invalid: string[] }`, `importSecrets(text): { added: number; errors: { line: number; error: string }[] }` (ключ для уже добавленного адреса превращает запись из просмотра в подписывающую), `remove(address)`, `clear()`, `feeSponsor: string | null`, `setFeeSponsor(address | null)` (только адрес с ключом), `saveToDevice(password)`, `unlockFromDevice(password)`, `forgetDevice()`, `signerFor(address): SolSigner | null`
  - `useSettings` (zustand + persist в `localStorage`, ключ `wt-settings-v1`): `settings`, `update(patch: Partial<Settings>)` — `customSolRpc` сохраняется только если `isAllowedCustomRpc`

- [ ] **Step 1: Тесты.**

```ts
useWallets.getState().addAddresses(kp.publicKey.toBase58())
expect(useWallets.getState().entries[0].keypair).toBeNull()
useWallets.getState().importSecrets(bs58.encode(kp.secretKey))
expect(useWallets.getState().entries).toHaveLength(1)            // та же запись, теперь с ключом
expect(useWallets.getState().signerFor(kp.publicKey.toBase58())?.kind).toBe('keypair')
expect(() => useWallets.getState().setFeeSponsor(watchOnlyAddress)).toThrow()
// после saveToDevice + clear + unlockFromDevice записи с ключами восстановлены; неверный пароль → 'wrong_password'
// localStorage после действий со store не содержит base58 секрета
expect(JSON.stringify(localStorage)).not.toContain(bs58.encode(kp.secretKey))
useSettings.getState().update({ customSolRpc: 'https://evil.com' })
expect(useSettings.getState().settings.customSolRpc).toBeNull()
```
- [ ] **Step 2:** → FAIL. **Step 3:** реализовать. **Step 4:** → PASS.
- [ ] **Step 5: Commit** `feat: wallet and settings stores`.

### Task 13: Интерфейс: подключение, мульти-режим, сводка

**Files:**
- Create: `src/components/providers/app-providers.tsx` (QueryClient, ConnectionProvider, WalletProvider с `wallets={[]}` — только Wallet Standard, WalletModalProvider, ThemeProvider), `src/components/ui/{button,badge,checkbox,tabs,dialog,input,textarea}.tsx`, `src/components/wallets/mode-switch.tsx`, `src/components/wallets/connected-panel.tsx`, `src/components/wallets/multi-panel.tsx`, `src/components/wallets/vault-controls.tsx`, `src/components/settings/settings-dialog.tsx`, `src/components/summary/summary.tsx`, `src/hooks/use-scans.ts`
- Modify: `src/app/page.tsx`, `src/app/layout.tsx`, `src/lib/i18n/en.ts`
- Test: `e2e/fixtures/rpc-mock.ts`, `e2e/wallets.spec.ts`

**Interfaces:**
- Consumes: всё из задач 2–12
- Produces:
  - `useScans(addresses: string[]): { scans: Map<string, WalletScan>; classified: Map<string, ClassifiedToken[]>; isLoading: boolean; errors: Map<string, string>; refetch(): void }` — React Query, ключ запроса — только адреса; скан через `runBatch` с `BATCH_CONCURRENCY`; блокируется, если `requiresOwnKeys(...).rpc`
  - `computeSummary(classified, scans, settings): { reclaimableLamports: bigint; dustUsd: number; dustCount: number; burnableNfts: number; delegations: number; withdrawableStakeLamports: bigint }` (в `src/components/summary/summary.tsx`, экспортируется для тестов)

Состав экрана: переключатель «Connected wallet / Many wallets» и «Solana / EVM» (EVM неактивен с подписью «Phase 2»). Connected — кнопка подключения wallet-adapter. Many — два поля: «Addresses (view only)» и «Private keys (stay in this browser)» + загрузка файла `.txt/.json`; под полем ключей строка «Keys never leave this browser. Code is open source» со ссылкой на репо; таблица кошельков (адрес, тип: view/sign, удалить), выбор спонсора комиссий, блок «Remember on this device» с паролем. Больше 20 кошельков без своих ключей → баннер со ссылкой в настройки. Settings: свой RPC, ключ Jupiter, rps Jupiter, порог пыли, проскальзывание (auto/ручное), уровень приоритета. Сводка: карточки из `computeSummary`.

- [ ] **Step 1: e2e-тесты** (`page.route` на `/api/sol/rpc` и `/api/jup/**` с фикстурами: кошелёк с 2 пустыми аккаунтами по 2 039 280 lamports, 1 unpriced токен, 1 dust токен $0.40, 1 NFT без коллекции).

```ts
test('view-only address shows summary', async ({ page }) => {
  // Many wallets → вставить адрес → Scan
  await expect(page.getByTestId('summary-reclaim')).toHaveText(/0\.00407856 SOL/)
  await expect(page.getByTestId('summary-dust')).toHaveText(/\$0\.40/)
  await expect(page.getByTestId('summary-nfts')).toHaveText('1')
})
test('address in key field is rejected', async ({ page }) => {
  // вставить адрес в поле ключей → Import
  await expect(page.getByRole('alert')).toHaveText(/looks like an address/i)
})
test('more than 20 wallets requires own RPC', async ({ page }) => {
  // вставить 21 адрес → кнопка Scan неактивна, виден баннер со ссылкой на Settings
})
test('page has no seed/recovery phrase wording', async ({ page }) => {
  await expect(page.locator('body')).not.toContainText(/seed phrase|recovery phrase/i)
})
```
- [ ] **Step 2:** `pnpm test:e2e e2e/wallets.spec.ts` → FAIL. **Step 3:** реализовать. **Step 4:** → PASS; `pnpm build` → без ошибок.
- [ ] **Step 5: Commit** `feat: wallet connection, multi-wallet panel and summary`.

### Task 14: Интерфейс: инструменты, превью, выполнение

**Files:**
- Create: `src/components/tools/{cleanup-tool,sell-tool,nft-tool,stake-tool}.tsx`, `src/components/run/{preview-dialog,progress-list,typed-confirm}.tsx`, `src/hooks/use-run.ts`
- Modify: `src/app/page.tsx`, `src/lib/i18n/en.ts`
- Test: `e2e/tools.spec.ts`, `tests/unit/selection.test.ts`

**Interfaces:**
- Consumes: действия из задач 8–11, `buildPlans`, `checkFeeFunding`, `executePlans`, `selectRetryActions`, `quoteSells`, `refreshStale`, `chunkSells`, `useScans`, `useWallets`
- Produces:
  - `defaultSelection(classified: ClassifiedToken[]): { close: string[]; burn: string[]; unwrap: string[]; revoke: string[] }` (в `src/components/tools/cleanup-tool.tsx`, экспорт для тестов): предвыбраны `empty` → close, `wsol` → unwrap, `unpriced | sus` → burn, все с `delegate` → revoke. `dust` и `valuable` не предвыбраны для сжигания
  - `defaultSellSelection(classified): string[]` — `dust` (стоимость > 0)
  - `useRun(): { phase: 'idle' | 'planning' | 'preview' | 'running' | 'done'; plans: PlannedTx[]; results: TxResult[]; plan(actionsByOwner: Map<string, Action[]>): Promise<void>; planSells(reqs: SellRequest[], outputMint: string): Promise<void>; run(): Promise<void>; retryFailed(): Promise<void> }`

Вкладки: Cleanup (таблица токен-аккаунтов по кошелькам с категорией и действием), Sell (приоритетные токены со стоимостью, выбор выхода SOL/USDC, итог ожидаемого выхода), NFTs (сетка с картинкой, коллекция, отметка verified; `edition`/`cnft` показаны неактивными), Stake. Превью: по кошелькам — число транзакций, список действий, сожжения красным с суммой в USD, «≈» для оценок, вернётся SOL, комиссия, статус симуляции (ошибка — человеческим текстом из `humanizeSimError`), `needs_sol` у кошелька → его транзакции заблокированы с подсказкой выбрать спонсора. Если есть хоть одно действие с `requiresTypedConfirm` — поле «Type BURN to confirm», кнопка «Sign & send» неактивна до ввода. Для адресов только на просмотр кнопка подписи неактивна с текстом «View-only — import the key or connect the wallet». Выполнение: список транзакций со статусами и ссылками `https://solscan.io/tx/<sig>`, «Retry failed». Продажи идут порциями `SELL_CHUNK`, перед подписью каждой порции — `refreshStale`. Если `requiresOwnKeys(...).jupiter` — вкладка Sell показывает баннер со ссылкой в настройки, кнопка Review неактивна. После завершения — повторный скан.

- [ ] **Step 1: Тесты.**

```ts
// selection.test.ts
expect(defaultSelection([tok('empty'), tok('wsol'), tok('unpriced'), tok('sus'), tok('dust'), tok('valuable')]))
  .toEqual({ close: ['empty'], unwrap: ['wsol'], burn: ['unpriced', 'sus'], revoke: [] })
// e2e/tools.spec.ts (мок RPC: simulateTransaction → ok, unitsConsumed 20000; кошелёк с ключом из фикстуры)
// 1) Cleanup → Review: видно «Burn» красным для unpriced токена, «0.00407856 SOL» к возврату, кнопка Sign & send активна
// 2) отметить valuable токен на сжигание → появляется поле Type BURN; кнопка неактивна; после ввода BURN — активна
// 3) только адрес на просмотр → кнопка неактивна с текстом View-only
// 4) мок simulateTransaction → err InsufficientFundsForRent → в превью человеческий текст, транзакция помечена и не отправляется
// 5) мок getBalance → 0 у владельца → превью показывает needs SOL for fees
// 6) 21 кошелёк, свой RPC задан, ключа Jupiter нет → вкладка Sell: баннер, Review неактивна
```
- [ ] **Step 2:** → FAIL. **Step 3:** реализовать. **Step 4:** → PASS; `pnpm vitest run && pnpm test:e2e && pnpm build` → всё зелёное.
- [ ] **Step 5: Commit** `feat: cleanup, sell, NFT and stake tools with preview and execution`.

### Task 15: Деплой, вкладка в портфолио, проверка на mainnet

Каждый внешний шаг — только после подтверждения автора.

**Files:**
- Create: `README.md` (что делает сайт, модель безопасности, как запустить локально, переменные окружения)
- Modify (другой репо, после подтверждения): `F:\code\portfolio\src\config\navigation.ts` — добавить `{ title: 'tools', href: 'https://tools.0xjosee.dev' }` последним пунктом

- [ ] **Step 1:** Автор получает ключи Helius и Jupiter (portal) — сам, ключи в чат не вставляются.
- [ ] **Step 2 (подтверждение):** создать публичный GitHub-репозиторий, push. Записать URL в `NEXT_PUBLIC_REPO_URL`.
- [ ] **Step 3 (подтверждение):** Vercel-проект `wallet-toolkit`, переменные `HELIUS_RPC_URL`, `JUPITER_API_KEY` (автор вводит сам через `vercel env add`), `NEXT_PUBLIC_REPO_URL`; preview-деплой.
- [ ] **Step 4: Проверка preview.** `curl -sI <preview>/` → есть `Content-Security-Policy` без `unsafe-eval`; `curl -s -X POST <preview>/api/sol/rpc -d '{"jsonrpc":"2.0","id":1,"method":"getEpochInfo"}'` → результат; `requestAirdrop` → 400.
- [ ] **Step 5: Mainnet smoke (автор, свой кошелёк).** Подключить кошелёк с пустыми токен-аккаунтами → закрыть 1–2 → SOL вернулся; продать одну пыль на ≤ $1 → транзакция подтверждена; импортировать тестовый ключ с 0 SOL и спонсором комиссий → закрытие проходит.
- [ ] **Step 6 (подтверждение):** домен `tools.0xjosee.dev` на проект, production-деплой. Правило Vercel Firewall: `/api/*` — 120 запросов за 60 с на IP, иначе 429.
- [ ] **Step 7 (подтверждение):** правка `navigation.ts` в портфолио, его проверки (`pnpm lint && pnpm typecheck && pnpm test`), коммит и деплой портфолио.
- [ ] **Step 8: Commit** `docs: README with security model and setup`.
