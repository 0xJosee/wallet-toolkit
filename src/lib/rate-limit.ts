export type Limiter = <T>(fn: () => Promise<T>) => Promise<T>

/** At most `rps` starts per second (fixed spacing) and at most `concurrency` in flight. */
export function createRateLimiter(opts: { rps: number; concurrency: number }): Limiter {
  const spacing = 1000 / opts.rps
  const queue: Array<() => void> = []
  let inFlight = 0
  let nextStart = 0
  let timer: ReturnType<typeof setTimeout> | null = null

  const pump = () => {
    if (timer !== null) return
    while (queue.length > 0 && inFlight < opts.concurrency) {
      const now = Date.now()
      if (now < nextStart) {
        timer = setTimeout(() => {
          timer = null
          pump()
        }, nextStart - now)
        return
      }
      nextStart = now + spacing
      inFlight++
      queue.shift()!()
    }
  }

  return <T>(fn: () => Promise<T>) =>
    new Promise<T>((resolve, reject) => {
      queue.push(() => {
        fn()
          .then(resolve, reject)
          .finally(() => {
            inFlight--
            pump()
          })
      })
      pump()
    })
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export async function fetchWithRetry(
  limiter: Limiter,
  input: RequestInfo | URL,
  init?: RequestInit,
  opts?: { maxRetries?: number; fetchImpl?: typeof fetch },
): Promise<Response> {
  const maxRetries = opts?.maxRetries ?? 5
  const doFetch = opts?.fetchImpl ?? ((i: RequestInfo | URL, n?: RequestInit) => fetch(i, n))
  for (let attempt = 0; ; attempt++) {
    const res = await limiter(() => doFetch(input, init))
    if (res.status !== 429) return res
    if (attempt >= maxRetries) throw new Error('rate_limited')
    const ra = Number(res.headers.get('retry-after'))
    const waitMs = res.headers.get('retry-after') && Number.isFinite(ra) && ra >= 0 ? ra * 1000 : 500 * 2 ** attempt
    await sleep(waitMs)
  }
}
