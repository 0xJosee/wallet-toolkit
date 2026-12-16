import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRateLimiter, fetchWithRetry } from '@/lib/rate-limit'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('createRateLimiter', () => {
  it('spaces starts: 5 calls at rps=2 take at least 2s', async () => {
    const limit = createRateLimiter({ rps: 2, concurrency: 10 })
    const t0 = Date.now()
    const starts: number[] = []
    const p = Promise.all(
      Array.from({ length: 5 }, () =>
        limit(async () => {
          starts.push(Date.now() - t0)
        }),
      ),
    )
    await vi.advanceTimersByTimeAsync(5000)
    await p
    expect(starts).toHaveLength(5)
    expect(starts[4]).toBeGreaterThanOrEqual(2000)
    for (let i = 1; i < starts.length; i++) {
      expect(starts[i] - starts[i - 1]).toBeGreaterThanOrEqual(500)
    }
  })

  it('never exceeds the concurrency cap', async () => {
    const limit = createRateLimiter({ rps: 1000, concurrency: 2 })
    let active = 0
    let max = 0
    const p = Promise.all(
      Array.from({ length: 6 }, () =>
        limit(async () => {
          active++
          max = Math.max(max, active)
          await new Promise((r) => setTimeout(r, 100))
          active--
        }),
      ),
    )
    await vi.advanceTimersByTimeAsync(2000)
    await p
    expect(max).toBe(2)
  })

  it('propagates errors and keeps working', async () => {
    const limit = createRateLimiter({ rps: 100, concurrency: 1 })
    const bad = limit(async () => {
      throw new Error('boom')
    })
    const bad2 = expect(bad).rejects.toThrow('boom')
    const good = limit(async () => 7)
    await vi.advanceTimersByTimeAsync(100)
    await bad2
    await expect(good).resolves.toBe(7)
  })
})

describe('fetchWithRetry', () => {
  const passthrough = <T,>(fn: () => Promise<T>) => fn()

  it('retries 429 twice then returns 200', async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(new Response('', { status: 429 }))
      .mockResolvedValueOnce(new Response('', { status: 429 }))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }))
    vi.stubGlobal('fetch', f)
    const p = fetchWithRetry(passthrough, 'http://x')
    await vi.advanceTimersByTimeAsync(10_000)
    const res = await p
    expect(res.status).toBe(200)
    expect(f).toHaveBeenCalledTimes(3)
    vi.unstubAllGlobals()
  })

  it('throws rate_limited after 5 retries (6 calls)', async () => {
    const f = vi.fn().mockImplementation(async () => new Response('', { status: 429 }))
    vi.stubGlobal('fetch', f)
    const p = fetchWithRetry(passthrough, 'http://x')
    const assertion = expect(p).rejects.toThrow('rate_limited')
    await vi.advanceTimersByTimeAsync(60_000)
    await assertion
    expect(f).toHaveBeenCalledTimes(6)
    vi.unstubAllGlobals()
  })

  it('honours Retry-After seconds', async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(new Response('', { status: 429, headers: { 'retry-after': '3' } }))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }))
    vi.stubGlobal('fetch', f)
    const p = fetchWithRetry(passthrough, 'http://x')
    await vi.advanceTimersByTimeAsync(2900)
    expect(f).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(200)
    expect((await p).status).toBe(200)
    expect(f).toHaveBeenCalledTimes(2)
    vi.unstubAllGlobals()
  })

  it('returns other statuses as-is', async () => {
    const f = vi.fn().mockResolvedValue(new Response('', { status: 500 }))
    vi.stubGlobal('fetch', f)
    const res = await fetchWithRetry(passthrough, 'http://x')
    expect(res.status).toBe(500)
    expect(f).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  })
})
