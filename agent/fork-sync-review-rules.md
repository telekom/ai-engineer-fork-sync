# Fork-sync review rules

Each Objective (catalog patch) is reviewed against these rules. Verdicts: `ok`, `risk`, `needs-human`.

## R1 — Intent over grep

The patch `intent` must still hold in the in-progress tree. Greps passing is necessary, not sufficient. Flag comment-only or string-only wiring that does not change runtime behavior.

## R2 — Modify edits current upstream

`modify` patches must be in-place edits of the **current** upstream file, not a reconstructed last-release file. If `how=fallback`, treat as `needs-human`: last AIE was copied onto a newer upstream tag.

## R3 — npm scope

The npm scope is the consumer catalog `npmScope`. Zoo Code uses `@aie`. OpenCode uses `@telekom`. Never invent a different scope. AIE installs, upgrades, and binary resolution must not fall back to the public upstream package (`opencode-ai` or `@opencode/cli`).

## R4 — Legacy provider absent

The legacy `aie-strive` provider and `AIE_PROJECT_ID` gated endpoint must stay absent from provider code.

## R5 — GitHub Actions shape

GitHub Actions stays CLI-only: no electron/tauri build paths. Client `v*-aie` distribution tags must stay manual and distinct from review branches.

## R6 — Offline CI vendors

When the last shipped AIE tag contains `vendor/solidjs-start` or `MODELS_DEV_API_JSON`, those must stay wired on the review branch (`@solidjs/start` pinned to `file:./vendor/solidjs-start` in the current `package.json` and `bun.lock`, not last-release `package.json` alone). If this consumer has neither, the rule does not apply: verdict `ok`.

## R7 — No resurrected enterprise config

Do not re-introduce `config/opencode.jsonc` when the last shipped AIE tag already removed it. If that path is absent on the last shipped tag, the rule does not apply: verdict `ok`.

## R8 — No secrets or sharing

No credentials, tokens, or API keys in committed files. No public session sharing enabled.

## R9 — No drive-by edits

Changes outside the Objective's `targets` that are not explained by upstream drift are `risk` or `needs-human`.

## R10 — Catalog completeness

Files with this consumer's AIE markers (see `unexpected.md`) that changed vs last release but are not covered by any patch target are `needs-human` (inventory hole). Zoo Code markers include `@aie` and `AIE_BRANCH`. OpenCode markers include `@telekom/opencode-cli/vite-host` and `publish-github-aie`.
