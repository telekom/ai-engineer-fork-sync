# Fork-sync security rules

Deterministic grep hits in `security-hits.md` are triaged against these rules. Verdicts: `ok`, `risk`, `needs-human`.

Allowed hosts are listed in `security-allowlist.md` for this consumer. Telekom hub and the GitHub npm registry are always allowed.

## S1 — Telemetry off

PostHog, Sentry, Segment, Mixpanel, OpenTelemetry, and analytics capture must not run in shipped runtime paths.

- **ok:** hits are in tests/docs only, commented-out, or guarded by an AIE disable/no-op patch
- **risk:** active init, capture, or export in runtime code without AIE guard
- **needs-human:** ambiguous — telemetry wiring changed vs last release but grep cannot tell if it runs

## S2 — External calls controlled

Runtime egress via `fetch`, HTTP clients, or WebSocket must target allowlisted hosts or be explicitly disabled by AIE patches.

- **ok:** calls target allowlisted hosts, or are in tests/docs, or AIE patch short-circuits the call
- **risk:** live call to a non-allowlisted host in runtime code
- **needs-human:** conditional URL built at runtime; cannot tell destination from grep alone

## S3 — Unknown hosts

Literal `https://` / `wss://` URLs whose host is not on the allowlist and not a relative/same-origin path.

- **ok:** all URL hosts are allowlisted, or hits are docs/tests/comments only
- **risk:** phone-home to analytics, vendor cloud, or marketplace domains (e.g. `posthog.com`, `opencode.ai`, `openrouter.ai`, `cline.bot`)
- **needs-human:** URL in config that may be overridden at runtime

## S4 — OAuth and cloud login

OAuth flows, auth callbacks, token exchange, revoke endpoints, and forced cloud login must stay disabled or fail closed for AIE.

- **ok:** auth paths are no-op/disabled with AIE compliance comments, or test-only
- **risk:** live OAuth/token HTTP that could authenticate users to upstream cloud
- **needs-human:** auth code refactored; verify disable guard still runs

## S5 — Forced third-party providers

Third-party LLM/auth providers that AIE must block or redirect (OpenRouter, OpenCode Zen, direct vendor APIs when hub should be used).

- **ok:** provider disabled/forced-off in config, or reference is docs/tests only
- **risk:** provider enabled as default or forced on users without hub redirect
- **needs-human:** provider list changed; confirm AIE lockdown patch still applies

## S6 — Secrets and sharing

No committed credentials, API keys, or public session sharing.

- **ok:** no secret-shaped strings in committed runtime files; sharing disabled
- **risk:** hardcoded key/token or `"share": "enabled"` (or equivalent) in shipped config
- **needs-human:** env var name only (no value) — confirm not bundled

## S7 — Web tools egress

Webfetch, websearch, and outbound MCP tools must stay denied in shipped agent/config defaults.

- **ok:** tools denied or disabled in config shipped to users
- **risk:** `"webfetch": "allow"` or equivalent in product config without AIE guard
- **needs-human:** permission block changed vs last release

## S8 — Upstream delta since last release

Compare pristine upstream tags (`previous` → `current`). Only **added lines and new files** in that delta are in scope.

- **ok:** no new monitoring SDKs, blocked/unknown hosts, install lifecycle scripts, or binaries in the delta
- **risk:** new monitoring import/init, blocked host, install script (`preinstall`/`install`/`postinstall`/`prepare`), or binary file in the delta
- **needs-human:** new unknown (non-blocklisted) host in the delta, or the previous upstream baseline tag was not found
