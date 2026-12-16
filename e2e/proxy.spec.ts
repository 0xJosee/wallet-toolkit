import { expect, test } from '@playwright/test'

// These hit the real route handlers (nothing is mocked). Without server keys (.env.local) the
// proxies answer 503 once a request passes the hygiene checks, so no upstream is called here.

const RPC_BODY = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getBlockHeight', params: [] })

test('the app’s own same-origin requests pass the proxy checks', async ({ page }) => {
  await page.goto('/')
  const statuses = await page.evaluate(async (body) => {
    const rpc = await fetch('/api/sol/rpc', { method: 'POST', headers: { 'content-type': 'application/json' }, body })
    const jup = await fetch('/api/jup/price/v3?ids=x')
    return [rpc.status, jup.status]
  }, RPC_BODY)
  for (const status of statuses) expect([403, 415]).not.toContain(status)
})

test('cross-site and non-JSON requests are refused before anything else', async ({ request }) => {
  const crossSite = await request.post('/api/sol/rpc', {
    headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' },
    data: RPC_BODY,
  })
  expect(crossSite.status()).toBe(403)
  expect(crossSite.headers()['content-type']).toContain('application/json')

  const image = await request.get('/api/jup/price/v3?ids=x', { headers: { 'sec-fetch-site': 'cross-site' } })
  expect(image.status()).toBe(403)

  const textPlain = await request.post('/api/sol/rpc', { headers: { 'content-type': 'text/plain' }, data: RPC_BODY })
  expect(textPlain.status()).toBe(415)
})
