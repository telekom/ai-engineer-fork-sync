# aie-fork-sync

Shared engine for re-applying AIE customizations onto a pristine upstream tag.

Each consumer fork owns the **catalog** (`patches` + package name + last `*-aie` tag).
This package owns the runner, verifier, agent prompt, and the GitHub Actions workflow.

Sibling of `aie-opencode`. GitHub repository (create this project if it does not exist):

`<org>/aie-fork-sync`

Pin `FORK_SYNC_ENGINE_REF` to a 40-character commit SHA in each consumer. A branch name is rejected. Do not float an unreviewed branch in production syncs.

The GitHub job builds `ci/Dockerfile` (bun, git, and the `opencode` CLI on `PATH`) and runs the sync inside that image with the runner network, so egress to the LLM Hub (`https://llm-server.llmhub.t-systems.net`) and Langfuse (`https://llmops.telekom.de`) is the runner's egress. `FORK_SYNC_CHEAP_MODEL` defaults to `ai-engineer/GLM-5.3-Flash`, which the hub serves.

## Consumer layout

```text
script/fork-sync/config.ts      # packageName, installKind, defaultAieRef, patches
script/fork-sync/src/patches.ts # optional; config.ts can inline patches
```

See [`examples/config.ts`](./examples/config.ts). `aie-opencode` already has
`script/fork-sync/src/patches.ts`; add `script/fork-sync/config.ts` that points at it.

## Local run

```bash
cd /path/to/aie-fork-sync && bun install && bun test
cp .env.example .env   # AIE_API_KEY, UPSTREAM_TAG, AIE_REF, FORK_SYNC_TREE

FORK_SYNC_TREE=/absolute/path/to/consumer-worktree \
FORK_SYNC_CONFIG=/absolute/path/to/consumer/script/fork-sync/config.ts \
  bun run run.ts

FORK_SYNC_TREE=/absolute/path/to/consumer-worktree \
  bun run check-conformity.ts

FORK_SYNC_TREE=/absolute/path/to/sync-branch \
UPSTREAM_TAG=v1.18.21 AIE_REF=v1.18.10-aie REVIEW_BRANCH=sync/1.18.21-aie \
  bun run review.ts
```

`FORK_SYNC_TREE` must be a worktree of the upstream tag, not this engine checkout.

## GitHub Actions

Consumers call the reusable workflow. Try-out publish workflows in the consumer
should run on `v*-test` tags (`build_test_package` / `publish_test` for npm;
`build_package` / `publish_test` for a VSIX). Set `installKind: "vsix"` and
`genericPackage` when the try-out is a GitHub Release VSIX. Set
`installKind: "source"` (optional `installNotes` / `installCommands`) when
testers must check out the tag and run from source — not npm.

```yaml
jobs:
  fork-sync:
    uses: <org>/aie-fork-sync/.github/workflows/fork-sync.yml@<pinned-sha>
    with:
      upstream_tag: v1.18.18
      aie_ref: v1.18.10-aie
      fork_sync_engine_repo: <org>/aie-fork-sync
      fork_sync_engine_ref: <pinned-sha>
    secrets:
      PROJECT_ACCESS_TOKEN: ${{ secrets.PROJECT_ACCESS_TOKEN }}
      AIE_API_KEY: ${{ secrets.AIE_API_KEY }}
      LANGFUSE_SECRET_KEY: ${{ secrets.LANGFUSE_SECRET_KEY }}
      LANGFUSE_PUBLIC_KEY: ${{ secrets.LANGFUSE_PUBLIC_KEY }}
```

`PROJECT_ACCESS_TOKEN` is a PAT or GitHub App token that can push the review
branch, push the `v*-test` tag, and open a draft pull request. Pushing that tag
with the workflow's default `GITHUB_TOKEN` does not start the consumer's publish
workflow.

Manual run: Actions → Fork sync → Run workflow. Set `upstream_tag`, `aie_ref`,
and `job` (`reapply` or `review`).

Until this folder is its own GitHub repository, leave `fork_sync_engine_repo`
empty and keep an in-tree `script/fork-sync` copy (current `aie-opencode` job).

## npm package (private)

The engine is also published on npmjs.com as `@telekom/fork-sync`,
**restricted to the telekom org** (never public). `.github/workflows/npm-publish.yml`

- Push tag `vX.Y.Z-aie` -> npmjs.com stable release `X.Y.Z-aie` (dist-tag `latest`)
- Push tag `vX.Y.Z-test` -> npmjs.com test release `X.Y.Z-test` (dist-tag `test`)
- Manual workflow run -> try-out release `<base>-test` of the current `package.json` version

Publishing needs the repository secret `NPM_TOKEN_AN` (npm token with publish
rights on the `@telekom` scope). Access stays `restricted` via `publishConfig`
in `package.json`; do not publish with `--access public`.

Install from a machine with a telekom org npm account (or a read token):

```bash
npm config set @telekom:registry https://registry.npmjs.org/
npm install @telekom/fork-sync          # dist-tag "latest"
npm install @telekom/fork-sync@test     # try-out releases

bunx @telekom/fork-sync                 # runs the re-apply engine (run.ts)
bunx @telekom/fork-sync@0.1.0-aie       # pinned version
```

`bun install && bun run reapply` from a git clone still works unchanged;
consumers that pin the engine by commit SHA (`FORK_SYNC_ENGINE_REF`) do not
need the npm package.

## Safety

- Never tag `vX.Y.Z-aie` from a dry-run.
- Review branch `sync/X.Y.Z-aie` is not a distribution tag.
- Try-out tag is `vX.Y.Z-test` only.
