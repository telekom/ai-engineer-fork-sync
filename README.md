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

Consumers call the reusable workflow. It fetches the pristine `UPSTREAM_TAG`
from `fork_sync_upstream_repo` (the original project), force-pushes
`sync/<version>-aie` on the **consumer fork**, and opens a draft pull request.
It does **not** create tags. Set `installKind: "vsix"` / `genericPackage` or
`installKind: "source"` so the PR tells testers how to try the review branch.

```yaml
jobs:
  fork-sync:
    uses: <org>/aie-fork-sync/.github/workflows/fork-sync.yml@<pinned-sha>
    with:
      upstream_tag: v1.18.18
      aie_ref: v1.18.10-aie
      fork_sync_upstream_repo: <original-org>/<original-repo>
      fork_sync_engine_repo: <org>/aie-fork-sync
      fork_sync_engine_ref: <pinned-sha>
    secrets:
      PROJECT_ACCESS_TOKEN: ${{ secrets.PROJECT_ACCESS_TOKEN }}
      AIE_API_KEY: ${{ secrets.AIE_API_KEY }}
      LANGFUSE_SECRET_KEY: ${{ secrets.LANGFUSE_SECRET_KEY }}
      LANGFUSE_PUBLIC_KEY: ${{ secrets.LANGFUSE_PUBLIC_KEY }}
```

`PROJECT_ACCESS_TOKEN` is a PAT or GitHub App token that can push the review
branch and open a draft pull request on the consumer fork. Public upstreams
need no token; private upstreams can pass optional `FORK_SYNC_UPSTREAM_TOKEN`.

Manual run: Actions → Fork sync → Run workflow. Set `upstream_tag`, `aie_ref`,
and `job` (`reapply` or `review`).

Until this folder is its own GitHub repository, leave `fork_sync_engine_repo`
empty and keep an in-tree `script/fork-sync` copy (current `aie-opencode` job).

## Safety

- Never tag `vX.Y.Z-aie` from a dry-run.
- Review branch `sync/X.Y.Z-aie` is not a distribution tag.
- This job does not create tags.
- Push target is the consumer fork only; pristine tags are read from the upstream repo.

## Licensing

Copyright (c) 2026 Deutsche Telekom AG

All content in this repository is licensed under at least one of the licenses found in [./LICENSES](./LICENSES); you may not use this file, or any other file in this repository, except in compliance with the Licenses.
You may obtain a copy of the Licenses by reviewing the files found in the [./LICENSES](./LICENSES) folder.

Unless required by applicable law or agreed to in writing, software distributed under the Licenses is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See in the [./LICENSES](./LICENSES) folder for the specific language governing permissions and limitations under the Licenses.

This project follows the [REUSE standard for software licensing](https://reuse.software/).
Each file contains copyright and license information, and license texts can be found in the [./LICENSES](./LICENSES) folder. For more information visit https://reuse.software/.
You can find a guide for developers at https://telekom.github.io/reuse-template/.
