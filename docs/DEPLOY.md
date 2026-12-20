# Deploy the connection router

## Prerequisites

- Existing single main OpenCode V2 server (tested against 2.0.32); do not
  launch a second host.
- Exactly one saved connection for each configured connection label on the
  configured integration. Keep the globally active connection unchanged.
- `npm run typecheck`, `npm test`, and credential-boundary review pass.
- The historical API-key gateway service stays stopped.

## Enable

Back up the active global configuration outside Git, preserving its permissions.
Append this entry to its existing `plugins` array without changing other entries:

```json
{
  "package": "/absolute/path/to/opencode-go-balancer",
  "options": { "enabled": true }
}
```

Use the existing configuration watcher; do not restart OpenCode. Query the main
server's authenticated plugin inventory for the affected location and confirm
`opencode-go-balancer` is active. Authentication must stay inside the requesting
process; never print credentials or put them in command-line arguments.

The first activation saves a cutoff. Sessions created at or before that cutoff
are unmanaged, not assigned an account retroactively. New sessions choose once
at their first Go HTTP dispatch. Titles and compaction share the same allocation.
Existing unrelated sessions and non-Go traffic are unaffected.

Append new labels without changing the order of existing labels. A prior
two-connection build cannot read a persisted cursor of 2 or 3. Before rolling
back after expansion, plan a compatible state migration; do not delete pins,
cooldowns or storage merely to make an older build start.

## Verify

The authenticated read-only RPC is `POST /api/rpc/go-router/status`, with body
`{"input":{"sessionID":"<optional existing session ID>"}}` and the normal
location query. It reports the cutoff, round-robin cursor label, pin count,
credential-ID cooldown deadlines in milliseconds, and requested session's
connection ID (or null). It never resolves or returns tokens
and never allocates a new session pin.

For post-deployment read-back, use authenticated `POST /api/rpc/go-router/capabilities`
with body `{"input":{}}` and the normal location query. It returns
`{"availabilityPolicy":"known-cooldown-fail-closed"}` without resolving a
credential or inducing a limit. The existing status response is unchanged.
The separate `POST /api/rpc/go-router/pool` with `{"input":{}}` reports the
configured `poolSize`, also without credential resolution or pin allocation.

The cursor is not an availability prediction: new sessions skip any account whose
cooldown is still active. Do not delete saved pins to bypass a cooldown. Existing
sessions retain their saved caller even when it is limited, and native retry
decisions and backoff are not accelerated by this plugin. When all accounts have
known unexpired cooldowns, a new session fails before pinning or resolving a
credential, with the earliest retry time. Only
managed HTTP 429 responses update cooldowns; generic failures do not switch
accounts. Delayed responses are attributed to their actual request account.

The stored pin cannot establish a previously redirected session's original
caller. Updating the plugin does not restore that identity or repair already
incompatible reasoning; use a fresh session if the existing context fails.

Use supported native agent launches, not manually created or replayed sessions.
Confirm new Go sessions rotate across configured connection IDs, and multiple
calls in either session retain the same identity. Check that the globally active
account and main server PID are unchanged. Report native verification gaps
explicitly; fake-hook tests are not live dispatch evidence.

## Disable

Removing the plugin entry stops future request rewriting, so it can change the
account used by an already managed session. Do not disable while such sessions
are running when cache affinity must be preserved. Stop new Go work, let managed
sessions finish, then remove only this entry through the configuration watcher.
Retain native plugin storage; deleting it loses pins and the cursor. Re-enabling
cannot establish account identity for sessions that ran while routing was off.
