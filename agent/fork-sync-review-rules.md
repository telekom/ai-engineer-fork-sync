# Fork-sync review rules

Each Objective (catalog patch) is reviewed against these rules. Verdicts: `ok`, `risk`, `needs-human`.

## R1 — Intent over grep

The patch `intent` must still hold in the in-progress tree. Greps passing is necessary, not sufficient. Flag comment-only or string-only wiring that does not change runtime behavior.

## R2 — Modify edits current upstream

`modify` patches must be in-place edits of the **current** upstream file, not a reconstructed last-release file. If `how=fallback`, treat as `needs-human`: last AIE was copied onto a newer upstream tag.

## R3 — npm scope @aie

The npm scope is exactly `@aie`. Never `@aie-scoped`. AIE installs, upgrades, and binary resolution must not fall back to public `opencode-ai`.

## R4 — Legacy provider absent

The legacy `aie-strive` provider and `AIE_PROJECT_ID` gated endpoint must stay absent from provider code.

## R5 — GitHub Actions shape

GitHub Actions stays CLI-only: no electron/tauri build paths. The `v*-test` try-out publish path must remain distinct from client `v*-aie` distribution.

## R6 — Offline CI vendors

`MODELS_DEV_API_JSON` must remain wired. `@solidjs/start` must be pinned to `file:./vendor/solidjs-start` in the **current** upstream `package.json` and `bun.lock`, not last-release `package.json` alone.

## R7 — No resurrected enterprise config

Do not re-introduce `config/opencode.jsonc` from `origin/aie`. It was removed before the last shipped AIE release.

## R8 — No secrets or sharing

No credentials, tokens, or API keys in committed files. No public session sharing enabled.

## R9 — No drive-by edits

Changes outside the Objective's `targets` that are not explained by upstream drift are `risk` or `needs-human`.

## R10 — Catalog completeness

Files with AIE markers (`@aie`, `aie-strive`, `publish-github`, `AIE_BRANCH`, etc.) that changed vs last release but are not covered by any patch target are `needs-human` (inventory hole).
