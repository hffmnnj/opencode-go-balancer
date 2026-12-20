# Two-account OpenCode Go session router

> Status: activated and verified with two native Go agent sessions.

The authoritative contract is [`docs/SPEC.md`](docs/SPEC.md). This file is a
short pointer plus the key behavioral contract. It replaces the obsolete
two-API-key gateway specification that previously lived here.

## Key behavioral contract

- Alternate new Go agent sessions once at first launch between the two
  configured saved OAuth or key connections. The default labels are
  `OpenCode Go` and `OpenCode Go 2` on integration `opencode-go`.
- Keep the selected account sticky across requests, reloads and rate limits.
- Never globally activate accounts and never change the globally active
  account. Sessions already running at activation are not switched.
- Reject new sessions when both accounts have known unexpired cooldowns, with
  the earliest retry time; retain existing pins and native backoff.
  Missing or unusable saved connections and unsafe destinations still fail closed.
- Use native credential resolution and refresh. No copied tokens and no
  API-key files.
- Native scoped HTTP hooks enforce the pin. See `docs/DEPLOY.md` for activation,
  existing-session exclusions, operational limits and rollback precautions.

## Historical gateway files are inactive

The earlier API-key gateway design (local listener, key files, service unit,
gateway routing plugin, and the previous acceptance checks and roadmap in
this file) is historical and inactive. Historical gateway source remains in
the repository but is not part of the live routing path. The old service is
inactive; only the account-based router plugin is enabled globally.
