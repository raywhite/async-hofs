import { isPromise } from './utilities.js'

type AnyFn = (...args: any[]) => unknown
type Stringify = (...args: any[]) => string
type Result<F extends AnyFn> = Awaited<ReturnType<F>>

const defaultStringify: Stringify = (...args) => String(args[0])

/**
 * What bounds the cache. At least one of the two is required.
 */
export interface MemoizeOptions {
  /**
   * Time to live in milliseconds: an entry is dropped this long after it is stored.
   * `-1`, the default, keeps entries until `max` evicts them.
   */
  ttl?: number
  /**
   * Maximum number of entries. When the cache is full, the least recently used entry
   * is evicted to make room.
   */
  max?: number
}

export interface MemoizedFn<F extends AnyFn> {
  (...args: Parameters<F>): Promise<Result<F>>
  readonly cache: Record<string, Result<F>>
}

const isOptions = (value: number | MemoizeOptions): value is MemoizeOptions => typeof value !== 'number'

export function memoize<F extends AnyFn>(
  fn: F,
  s: Stringify | number | MemoizeOptions = defaultStringify,
  ms: number | MemoizeOptions = -1,
): MemoizedFn<F> {
  let stringify: Stringify = defaultStringify
  let options: MemoizeOptions

  if (typeof s === 'function') {
    stringify = s
    options = isOptions(ms) ? ms : { ttl: ms }
  } else {
    // A number in place of `stringify` is the ttl; a third argument is then ignored.
    options = isOptions(s) ? s : { ttl: s }
  }

  const ttl = options.ttl ?? -1
  const max = options.max
  if (ttl === -1 && max === undefined) {
    throw new TypeError('memoize: the cache must be bounded, pass a ttl or a max')
  }
  if (ttl !== -1 && !(Number.isFinite(ttl) && ttl >= 0)) {
    throw new TypeError(`memoize: ttl must be -1 or a non-negative number of milliseconds, got ${ttl}`)
  }
  if (max !== undefined && !(Number.isInteger(max) && max >= 1)) {
    throw new TypeError(`memoize: max must be a positive integer, got ${max}`)
  }

  // Insertion order is recency order: a hit or a refresh moves a key to the end.
  const cache = new Map<string, Result<F>>()
  const timeouts = new Map<string, ReturnType<typeof setTimeout>>()
  const pending = new Map<string, Promise<Result<F>>>()

  const drop = (key: string): void => {
    const timer = timeouts.get(key)
    if (timer !== undefined) {
      clearTimeout(timer)
      timeouts.delete(key)
    }
    cache.delete(key)
  }

  const append = (key: string, value: Result<F>): Result<F> => {
    if (cache.has(key)) {
      cache.delete(key)
    } else if (max !== undefined) {
      while (cache.size >= max) {
        const oldest = cache.keys().next().value
        if (oldest === undefined) break
        drop(oldest)
      }
    }
    // Always re-arm: a stale timer left behind would evict the fresh entry early.
    const previous = timeouts.get(key)
    if (previous !== undefined) clearTimeout(previous)
    if (ttl !== -1) {
      const timer = setTimeout(() => drop(key), ttl)
      // Expiring a cache entry alone must not keep the event loop alive.
      if (typeof timer === 'object') timer.unref()
      timeouts.set(key, timer)
    }
    cache.set(key, value)
    return value
  }

  const m = ((...args: Parameters<F>): Promise<Result<F>> => {
    const key = stringify(...args)
    if (cache.has(key)) {
      const cached = cache.get(key) as Result<F>
      if (max !== undefined) {
        cache.delete(key)
        cache.set(key, cached)
      }
      return Promise.resolve(cached)
    }

    // One invocation per key at a time: concurrent callers share it instead of all running `fn`.
    const inFlight = pending.get(key)
    if (inFlight !== undefined) return inFlight

    let resolve!: (value: Result<F>) => void
    let reject!: (reason: unknown) => void
    const promise = new Promise<Result<F>>((res, rej) => {
      resolve = res
      reject = rej
    })
    // Registered before `fn` runs, so a call back into `m` for this key finds it.
    pending.set(key, promise)

    // Failures are not cached, and leave nothing pending behind.
    const fail = (err: unknown): void => {
      pending.delete(key)
      reject(err)
    }

    try {
      const raw = fn(...args)
      const value = isPromise(raw) ? raw : Promise.resolve(raw)
      value.then(
        (result) => {
          pending.delete(key)
          resolve(append(key, result as Result<F>))
        },
        fail,
      )
    } catch (err) {
      fail(err)
    }
    return promise
  }) as MemoizedFn<F>

  Object.defineProperty(m, 'cache', {
    get(): Record<string, Result<F>> {
      const out: Record<string, Result<F>> = {}
      for (const [k, v] of cache.entries()) out[k] = v
      return out
    },
  })

  return m
}
