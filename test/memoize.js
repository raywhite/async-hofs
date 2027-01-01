import { spawn } from 'node:child_process'
import { once } from 'node:events'
import test from 'ava'
import { memoize } from '../dist/index.js'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

test('memoize - basic functionality tests', async (t) => {
  const fn = memoize((x) => x + 1, { max: 100 })

  t.true(typeof fn.cache === 'object')
  t.true(fn(1) instanceof Promise)

  const a = memoize(() => new Promise((r) => setTimeout(r, 100)), { max: 100 })
  t.true(a() instanceof Promise)

  const p = Promise.all([fn(1), fn(2), fn(3)]).then((res) => {
    t.deepEqual(res, [2, 3, 4])
    t.deepEqual(fn.cache, { 1: 2, 2: 3, 3: 4 })
  })

  // Failures must not append to cache.
  const q = new Promise((resolve) => {
    const m = memoize(() => new Promise((_, reject) => {
      setTimeout(reject, 0)
    }), { max: 100 })
    m().catch(() => {
      t.true(true)
      t.deepEqual(m.cache, {})
      resolve()
    })
  })

  await Promise.all([p, q])
})

test('memoize - allows for a time to live', async (t) => {
  const fn = memoize((x) => x + 1, 128)

  t.true(await fn(1) === 2)
  t.true(await fn(2) === 3)
  t.true(await fn(3) === 4)

  t.deepEqual(fn.cache, { 1: 2, 2: 3, 3: 4 })

  await sleep(64)
  t.deepEqual(fn.cache, { 1: 2, 2: 3, 3: 4 })

  t.true(await fn(4) === 5)
  await sleep(96)
  await sleep(256)
  t.deepEqual(fn.cache, {})

  t.true(await fn(4) === 5)
  await sleep(64)
  t.deepEqual(fn.cache, { 4: 5 })

  t.true(await fn(4) === 5)
  t.deepEqual(fn.cache, { 4: 5 })

  await sleep(32)
  t.deepEqual(fn.cache, { 4: 5 })

  await sleep(32)
  t.deepEqual(fn.cache, {})
})

test('memoize - accepts custom serialization', async (t) => {
  const s = function () {
    const args = Array.prototype.slice.call(arguments)
    return args[0] * args[1]
  }

  const w = function () {
    const args = Array.prototype.slice.call(arguments)
    return args[0] / args[1]
  }

  const fn = memoize(w, s, { max: 100 })

  await fn(1, 2)
  await fn(3, 4)
  await fn(4, 5)

  t.deepEqual(fn.cache, { 2: 0.5, 12: 0.75, 20: 0.8 })

  const v = await fn(2, 10)
  t.deepEqual(fn.cache, { 2: 0.5, 12: 0.75, 20: 0.8 })
  t.true(v === 0.8)
})

test('memoize - requires a ttl or a max', (t) => {
  const fn = (x) => x
  const stringify = (x) => String(x)
  const unbounded = { instanceOf: TypeError, message: /ttl or a max/ }

  t.throws(() => memoize(fn), unbounded)
  t.throws(() => memoize(fn, stringify), unbounded)
  t.throws(() => memoize(fn, stringify, -1), unbounded)
  t.throws(() => memoize(fn, { ttl: -1 }), unbounded)

  t.throws(() => memoize(fn, -5), { instanceOf: TypeError, message: /ttl/ })
  t.throws(() => memoize(fn, Infinity), { instanceOf: TypeError, message: /ttl/ })
  t.throws(() => memoize(fn, { ttl: '128' }), { instanceOf: TypeError, message: /ttl/ })
  t.throws(() => memoize(fn, { max: 0 }), { instanceOf: TypeError, message: /max/ })
  t.throws(() => memoize(fn, { max: 1.5 }), { instanceOf: TypeError, message: /max/ })
  t.throws(() => memoize(fn, stringify, { max: NaN }), { instanceOf: TypeError, message: /max/ })

  // Every accepted spelling of the options.
  t.notThrows(() => memoize(fn, 128))
  t.notThrows(() => memoize(fn, stringify, 128))
  t.notThrows(() => memoize(fn, { max: 1 }))
  t.notThrows(() => memoize(fn, { ttl: -1, max: 1 }))
  t.notThrows(() => memoize(fn, stringify, { ttl: 128, max: 1 }))
  t.notThrows(() => memoize(fn, stringify, { max: 1 }))
})

test('memoize - options object in place of the timeout', async (t) => {
  let calls = 0
  const fn = memoize((x) => { calls++; return x * 2 }, (x) => String(x), { ttl: 128, max: 2 })

  t.is(await fn(1), 2)
  t.is(await fn(1), 2)
  t.is(calls, 1)

  await fn(2)
  await fn(3)
  t.deepEqual(fn.cache, { 2: 4, 3: 6 })

  await sleep(192)
  t.deepEqual(fn.cache, {})
})

test('memoize - evicts the least recently used entry once max is reached', async (t) => {
  let calls = 0
  const fn = memoize((x) => { calls++; return x * 10 }, { max: 2 })

  await fn(1)
  await fn(2)
  t.is(await fn(1), 10) // A hit makes 1 the most recently used entry.
  await fn(3) // So 2 is the one evicted.
  t.deepEqual(fn.cache, { 1: 10, 3: 30 })
  t.is(calls, 3)

  await fn(2) // Evicted, so it runs again, and 1 is evicted in turn.
  t.deepEqual(fn.cache, { 3: 30, 2: 20 })
  t.is(calls, 4)

  const single = memoize((x) => x, { max: 1 })
  await single(1)
  await single(2)
  t.deepEqual(single.cache, { 2: 2 })
})

test('memoize - evicting an entry clears its expiry timer', async (t) => {
  const ttl = 1000
  const fn = memoize((x) => x, { ttl, max: 1 })

  await fn(1) // Timer for 1 set to fire at ttl.
  await sleep(300)
  await fn(2) // Evicts 1; its timer must go with it.
  await fn(1) // Stored again, with a fresh timer due at 300 + ttl.

  await sleep(800) // 1100: past the first timer, before the second.
  t.deepEqual(fn.cache, { 1: 1 })

  await sleep(300) // 1400: past the second.
  t.deepEqual(fn.cache, {})
})

test('memoize - concurrent calls for a key share one invocation', async (t) => {
  let calls = 0
  const fn = memoize(async (x) => {
    calls++
    await sleep(50)
    return x * 2
  }, { max: 10 })

  const first = fn(1)
  const second = fn(1)
  t.is(first, second)
  t.deepEqual(await Promise.all([first, second, fn(1)]), [2, 2, 2])
  t.is(calls, 1)

  let attempts = 0
  const failing = memoize(async () => {
    attempts++
    throw new Error(`boom ${attempts}`)
  }, { max: 10 })

  const results = await Promise.allSettled([failing('k'), failing('k')])
  t.deepEqual(results.map((r) => r.status), ['rejected', 'rejected'])
  t.is(attempts, 1)
  t.deepEqual(failing.cache, {})

  // A later call runs again rather than waiting on the failed attempt forever.
  await t.throwsAsync(failing('k'), { message: 'boom 2' })
  t.is(attempts, 2)
})

test('memoize - expiry timers do not keep the process alive', async (t) => {
  const entry = new URL('../dist/index.js', import.meta.url).href
  const script = `
    import { memoize } from ${JSON.stringify(entry)}
    const fn = memoize((x) => x + 1, { ttl: 1e9 })
    await fn(1)
  `
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: 'ignore' })
  // Without unref the child would sit on the timer for eleven days.
  const killer = setTimeout(() => child.kill(), 10_000)

  const [code] = await once(child, 'exit')
  clearTimeout(killer)
  t.is(code, 0)
})
