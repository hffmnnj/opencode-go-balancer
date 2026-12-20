# OpenCode Go connection router

## Goal

Alternate new Go agent sessions between the two configured saved OAuth or key connections. Keep the selected account sticky across tool continuations, later prompts, plugin reloads and rate limits.

When a managed request returns HTTP 429, record the cooldown against the account actually used by that request. Existing sessions keep their pins and native retry behavior. Respect valid `Retry-After` seconds or dates; use 60 seconds when absent or invalid. Keep the later deadline when multiple rejections arrive. If both accounts have known unexpired cooldowns, reject new sessions before allocation or credential resolution, reporting the earliest retry time.

## Not doing

- No API-key gateway, additional listener, or copied credential store.
- No global account activation or provider changes to running agents.
- No custom fetch/replay loop or fallback on ambiguous network/auth/server errors. Native retry remains responsible for retrying failed model requests.
- No changes to non-Go providers or model choices.
- No extra OpenCode host, service restart, or database edits.

## Acceptance checks

1. Verify both configured saved connections exist using the running main server, without displaying secrets.
2. New eligible sessions alternate between the two connections, including concurrent launches.
3. Each session retains its connection across normal requests, reloads and HTTP 429 responses.
4. Sessions already using Go at activation are not reassigned. Missing or unusable pinned connections fail closed without account switching.
5. Use OpenCode's credential resolution and refresh lifecycle; never change the globally active account or log credentials.
6. Typecheck, focused router tests, and one supported live integration check pass. Clearly report any unavailable native verification.
7. HTTP 429 cooldowns survive router reloads, skip limited accounts for new sessions, honor Retry-After without shortening a later deadline, and reject new allocation when both accounts are cooling. Delayed responses cool the actual request account. Responses remain unconsumed and unchanged. Native retries are not accelerated.

Cooldowns reflect managed HTTP 429s only; streamed or WebSocket usage-limit errors are not attributed by this router, and unknown health is not proof of availability.

## Implementation boundary

Use native scoped HTTP hooks and existing account connection identities. Matching published 2.0.32 core source establishes native refresh and account-header semantics. Historical API-key gateway code remains inactive and is not part of the live routing path. Sessions created at or before the first activation cutoff remain unmanaged because V2 does not expose their historical account identity.
