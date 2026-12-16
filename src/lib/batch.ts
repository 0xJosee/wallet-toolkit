export type Settled<R> = { ok: true; value: R } | { ok: false; error: string }

export async function runBatch<T, R>(
  items: T[],
  worker: (item: T, i: number) => Promise<R>,
  opts: { concurrency: number; onResult?: (i: number, r: Settled<R>) => void },
): Promise<Settled<R>[]> {
  const results = new Array<Settled<R>>(items.length)
  let next = 0
  const run = async () => {
    while (next < items.length) {
      const i = next++
      let r: Settled<R>
      try {
        r = { ok: true, value: await worker(items[i], i) }
      } catch (e) {
        r = { ok: false, error: e instanceof Error ? e.message : String(e) }
      }
      results[i] = r
      opts.onResult?.(i, r)
    }
  }
  const n = Math.max(1, Math.min(opts.concurrency, items.length))
  await Promise.all(Array.from({ length: n }, run))
  return results
}
