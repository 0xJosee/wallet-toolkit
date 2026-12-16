import { describe, expect, it } from 'vitest'
import { runBatch, type Settled } from '@/lib/batch'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('runBatch', () => {
  it('respects concurrency and keeps input order', async () => {
    let active = 0
    let max = 0
    const res = await runBatch(
      [30, 5, 20, 1, 10],
      async (ms, i) => {
        active++
        max = Math.max(max, active)
        await sleep(ms)
        active--
        return i * 10
      },
      { concurrency: 2 },
    )
    expect(max).toBe(2)
    expect(res).toEqual([0, 10, 20, 30, 40].map((value) => ({ ok: true, value })))
  })

  it('captures a failure without stopping the rest', async () => {
    const seen: [number, Settled<number>][] = []
    const res = await runBatch(
      [1, 2, 3],
      async (n) => {
        if (n === 2) throw new Error('bad two')
        return n
      },
      { concurrency: 2, onResult: (i, r) => seen.push([i, r]) },
    )
    expect(res).toEqual([
      { ok: true, value: 1 },
      { ok: false, error: 'bad two' },
      { ok: true, value: 3 },
    ])
    expect(seen).toHaveLength(3)
    expect(seen.find(([i]) => i === 1)![1]).toEqual({ ok: false, error: 'bad two' })
  })

  it('handles empty input', async () => {
    expect(await runBatch([], async () => 1, { concurrency: 4 })).toEqual([])
  })
})
