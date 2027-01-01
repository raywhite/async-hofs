---
'@raywhite/async-hofs': major
---

`memoize`:

- Breaking: the cache must be bounded. Pass a `ttl`, a `max`, or both, otherwise a `TypeError` is thrown. An unbounded memoize grew without limit in a long-lived process, one entry per distinct request-derived key.
- Added: `max`, the most entries to keep, evicting the least recently used one. Options can be given as an object in place of the `ttl`, e.g. `memoize(fn, { ttl: 128, max: 1000 })`.
- Fix: concurrent calls for the same key share one invocation of `fn`. Each ran `fn`, and the second stored result replaced the first's expiry timer without clearing it, so the stale timer evicted the newer entry early.
- Fix: expiry timers are `unref`'d, so a cached entry no longer keeps the process alive.
