# Connection router roadmap

## Current state

- The plugin runs on an existing OpenCode V2 host (tested against 2.0.32),
  in-process through native scoped HTTP hooks and native
  credential resolution: no gateway, second listener, or copied token store.
- Two to four saved OpenCode Go connections can be configured through `connectionLabels`
  on the configured integration. The globally active connection is never
  changed.
- Session pins, the round-robin cursor, the activation cutoff, and rate-limit
  cooldowns persist in native plugin storage.

## Implemented behavior

- New eligible sessions rotate among the configured saved connections. Each
  session keeps its assigned connection across tool continuations, later
  prompts, compaction, and plugin reloads.
- An explicit HTTP 429 records a cooldown for the connection that served the
  request; existing sessions retain their pins and native retry behavior.
- If all connections have unexpired known cooldowns, a new session fails
  before allocation or credential resolution, reporting the earliest retry time.
- Sessions created at or before the activation cutoff remain unmanaged because
  no historical account identity is inferred. Non-Go traffic is unaffected.

## Verification

- Repository checks: `npm run typecheck`, `npm test`, and `git diff --check`.
  A focused credential-boundary review covered credential handling.
- Live checks covered alternating pins across new sessions, tool
  continuations, and native status reads from different project directories,
  which returned the same cutoff, cursor, and pin count.
- No upstream 429 has been deliberately induced. `Retry-After`,
  all-limited rejection, and reload behavior are covered by focused tests;
  native retry limits and backoff remain authoritative.

## Delivery

- The account-based router superseded the historical API-key gateway, which
  stays inactive. `README.md` and `SPEC.md` describe the current contract.
- Delivery history is in the repository's pull requests:
  https://github.com/hffmnnj/opencode-go-balancer/pulls

## Follow-ups

- Only an explicit HTTP 429 is handled, not errors inside an HTTP 200 stream.
  A reload between dispatch and response can lose that request's cooldown
  evidence; it cannot attribute the cooldown to another connection.
