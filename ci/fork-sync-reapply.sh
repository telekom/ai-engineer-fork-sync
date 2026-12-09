#!/usr/bin/env bash
# Manual re-apply + conformity gate. Run from a consumer checkout.
# Requires PROJECT_ACCESS_TOKEN, GITHUB_REPOSITORY, UPSTREAM_TAG, and AIE_REF.
# Does not create a vX.Y.Z-aie tag.
set -euo pipefail

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck disable=SC1091
source "${SCRIPT_DIR}/github-env.sh"
fork_sync_enter_ci_image
require_pinned_engine_sha

test -n "${GITHUB_WORKSPACE:-}" || { echo "GITHUB_WORKSPACE is required"; exit 1; }
cd "${GITHUB_WORKSPACE}"

test -n "${UPSTREAM_TAG}" || { echo "Set UPSTREAM_TAG (e.g. v1.18.18)"; exit 1; }
test -n "${AIE_REF}" || { echo "Set AIE_REF to the last shipped *-aie tag"; exit 1; }
test -n "${PROJECT_ACCESS_TOKEN:-}" || { echo "Set PROJECT_ACCESS_TOKEN (a PAT or GitHub App token that can push and open pull requests)"; exit 1; }
test -n "${GITHUB_REPOSITORY:-}" || { echo "GITHUB_REPOSITORY is required (owner/repo)"; exit 1; }
case "${UPSTREAM_TAG}" in
  *-aie|*-aie.*)
    echo "Refusing UPSTREAM_TAG='${UPSTREAM_TAG}' - looks like a distribution tag."
    echo "Use a pristine upstream tag like v1.18.18 (no -aie suffix)."
    exit 1
    ;;
esac

# Origin = consumer fork (push target). Pristine UPSTREAM_TAG comes from FORK_SYNC_UPSTREAM_REPO.
git remote set-url origin "$(git_auth_url "${GITHUB_REPOSITORY}" "${PROJECT_ACCESS_TOKEN}")"
echo "Consumer repository: ${GITHUB_REPOSITORY}"
echo "Origin: $(git remote get-url origin | sed -E 's#://[^/@]+@#://#')"
git fetch --tags --force origin
git fetch origin "${AIE_REF}" --prune || true
git fetch origin "${FORK_SYNC_TOOLING_REF}" --depth=1 || true
command -v opencode >/dev/null || { echo "opencode CLI missing - install opencode-ai before this job"; exit 1; }
git rev-parse --verify "${AIE_REF}^{commit}" >/dev/null || { echo "AIE_REF='${AIE_REF}' is not a known commit/tag on ${GITHUB_REPOSITORY}"; exit 1; }

TAG_NO_V="${UPSTREAM_TAG#v}"
REVIEW_BRANCH="sync/${TAG_NO_V}-aie"
BASE_REF=""
if [ -n "${FORK_SYNC_UPSTREAM_REPO:-}" ]; then
  fetch_pristine_upstream_ref "${UPSTREAM_TAG}" || exit 1
  if git rev-parse --verify "refs/tags/${UPSTREAM_TAG}^{commit}" >/dev/null 2>&1; then
    BASE_REF="refs/tags/${UPSTREAM_TAG}"
  else
    BASE_REF="FETCH_HEAD"
  fi
elif git rev-parse --verify "refs/tags/${UPSTREAM_TAG}^{commit}" >/dev/null 2>&1; then
  BASE_REF="refs/tags/${UPSTREAM_TAG}"
elif git rev-parse --verify "${UPSTREAM_TAG}^{commit}" >/dev/null 2>&1; then
  BASE_REF="${UPSTREAM_TAG}"
else
  echo "UPSTREAM_TAG='${UPSTREAM_TAG}' is not on ${GITHUB_REPOSITORY}."
  echo "Set FORK_SYNC_UPSTREAM_REPO to the original project (owner/repo) to fetch the pristine tag."
  exit 1
fi
if [ -n "${FORK_SYNC_UPSTREAM_REPO:-}" ]; then
  PREV_UPSTREAM="$(guess_previous_upstream_tag)"
  if [ -n "${PREV_UPSTREAM}" ] && [ "${PREV_UPSTREAM}" != "${UPSTREAM_TAG}" ]; then
    echo "Previous pristine tag (for upstream-delta): ${PREV_UPSTREAM}"
    fetch_pristine_upstream_ref "${PREV_UPSTREAM}" || echo "Optional previous tag '${PREV_UPSTREAM}' not on upstream; upstream-delta may be limited."
  fi
fi
echo "Review branch will be: ${REVIEW_BRANCH}"
echo "Base ref: ${BASE_REF}"
echo "AIE file source (AIE_REF): ${AIE_REF}"
echo "Model: ${FORK_SYNC_CHEAP_MODEL}"
echo "Actor: ${GITHUB_ACTOR:-unknown} run=${GITHUB_RUN_ID:-local} job=${GITHUB_JOB:-local}"
echo "AIE_API_KEY: ${AIE_API_KEY:+set}${AIE_API_KEY:-MISSING (CloudWAF 418 likely)}"

HUB_URL="https://llm-server.llmhub.t-systems.net/v1/models"
HUB_CODE=$(curl -sS -o /tmp/hub-preflight.txt -w '%{http_code}' --max-time 20 \
  -H "Authorization: Bearer ${AIE_API_KEY:-}" "${HUB_URL}" || echo "000")
echo "LLM Hub preflight: ${HUB_URL} -> HTTP ${HUB_CODE}"
if grep -qiE 'CloudWAF|access is blocked|appears to be an attack' /tmp/hub-preflight.txt 2>/dev/null; then
  echo "  => CloudWAF WAF block: runner egress not allowlisted. modify agents will fall back to AIE_REF copies."
elif [ "${HUB_CODE}" = "000" ]; then
  echo "  => Hub unreachable (network egress blocked or DNS failure)."
elif [ "${HUB_CODE}" = "401" ] || [ "${HUB_CODE}" = "403" ]; then
  echo "  => Hub reachable but rejected the credential (AIE_API_KEY missing or wrong)."
elif [ "${HUB_CODE}" = "200" ]; then
  echo "  => Hub reachable and credential accepted."
else
  echo "  => Unexpected status; first bytes of response below."
fi
head -c 400 /tmp/hub-preflight.txt 2>/dev/null || true
echo

HUB_BASE="https://llm-server.llmhub.t-systems.net/v1"
HUB_MODEL="${FORK_SYNC_CHEAP_MODEL#*/}"
POST_CODE=$(curl -sS -o /tmp/hub-chat.txt -w '%{http_code}' --max-time 30 \
  -H "Authorization: Bearer ${AIE_API_KEY:-}" -H "Content-Type: application/json" \
  -X POST "${HUB_BASE}/chat/completions" \
  -d "{\"model\":\"${HUB_MODEL}\",\"max_tokens\":8,\"messages\":[{\"role\":\"user\",\"content\":\"ping\"}]}" \
  || echo "000")
echo "LLM Hub chat preflight: POST ${HUB_BASE}/chat/completions model=${HUB_MODEL} -> HTTP ${POST_CODE}"
if grep -qiE 'CloudWAF|access is blocked|appears to be an attack' /tmp/hub-chat.txt 2>/dev/null; then
  echo "  => CloudWAF WAF block on POST: a body/fingerprint rule blocks the agent even though GET /models passes. This is the fallback cause."
elif [ "${POST_CODE}" = "000" ]; then
  echo "  => POST unreachable/timed out."
elif [ "${POST_CODE}" = "404" ] || grep -qiE 'model.*not.*found|not.*found.*model' /tmp/hub-chat.txt 2>/dev/null; then
  echo "  => Model '${HUB_MODEL}' is not served by the hub. Set FORK_SYNC_CHEAP_MODEL to a served id."
elif [ "${POST_CODE}" = "200" ]; then
  echo "  => Chat completion works end-to-end; agent failure is elsewhere (check the agent output / opencode.log)."
else
  echo "  => Unexpected status; first bytes of response below."
fi
head -c 400 /tmp/hub-chat.txt 2>/dev/null || true
echo
if [ -n "${LANGFUSE_SECRET_KEY:-}" ] && [ -n "${LANGFUSE_PUBLIC_KEY:-}" ]; then
  echo "Langfuse: OTLP/HTTP on via ${LANGFUSE_BASE_URL}/api/public/otel (keys not printed)"
  echo "Langfuse UI: ${LANGFUSE_BASE_URL}"
else
  echo "Langfuse: keys missing — set LANGFUSE_SECRET_KEY and LANGFUSE_PUBLIC_KEY"
fi
echo "WARNING: Do NOT create v${TAG_NO_V}-aie from this job - that auto-distributes to clients."
echo "On success this job force-pushes ${REVIEW_BRANCH} and opens a draft pull request."
echo "This job does not create or push any tags."

# Skip LFS blobs (demo assets etc.); patches only need the git tree.
GIT_LFS_SKIP_SMUDGE=1 git checkout -B "${REVIEW_BRANCH}" "${BASE_REF}"

if [ -n "${FORK_SYNC_ENGINE_REPO}" ]; then
  require_pinned_engine_sha
  ENGINE_DIR="/tmp/aie-fork-sync"
  rm -rf "${ENGINE_DIR}"
  git clone --depth=1 "$(git_auth_url "${FORK_SYNC_ENGINE_REPO}" "${PROJECT_ACCESS_TOKEN}")" "${ENGINE_DIR}"
  git -C "${ENGINE_DIR}" fetch --depth=1 origin "${FORK_SYNC_ENGINE_REF}"
  git -C "${ENGINE_DIR}" checkout --force FETCH_HEAD
  echo "Engine ${FORK_SYNC_ENGINE_REPO} @ ${FORK_SYNC_ENGINE_REF}"
  git checkout "${FORK_SYNC_TOOLING_REF}" -- script/fork-sync/config.ts script/fork-sync/src/patches.ts
  mkdir -p .opencode/agent
  cp "${ENGINE_DIR}/agent/fork-sync-reapply.md" .opencode/agent/fork-sync-reapply.md
else
  ENGINE_DIR="${GITHUB_WORKSPACE}/script/fork-sync"
  git checkout "${FORK_SYNC_TOOLING_REF}" -- script/fork-sync .opencode/agent/fork-sync-reapply.md
fi

export FORK_SYNC_TREE="${GITHUB_WORKSPACE}"
export FORK_SYNC_OUT_DIR="${GITHUB_WORKSPACE}/script/fork-sync/out"
mkdir -p "${FORK_SYNC_OUT_DIR}"
if [ -f "${ENGINE_DIR}/agent-opencode.jsonc" ]; then
  cp "${ENGINE_DIR}/agent-opencode.jsonc" "${FORK_SYNC_OUT_DIR}/agent-opencode.jsonc"
  export OPENCODE_CONFIG="${FORK_SYNC_OUT_DIR}/agent-opencode.jsonc"
  mkdir -p "${FORK_SYNC_OUT_DIR}/agent-config"
  cp "${ENGINE_DIR}/agent-opencode.jsonc" "${FORK_SYNC_OUT_DIR}/agent-config/opencode.jsonc"
  mkdir -p "${FORK_SYNC_OUT_DIR}/agent-config/agent"
  cp "${ENGINE_DIR}/agent/fork-sync-reapply.md" "${FORK_SYNC_OUT_DIR}/agent-config/agent/fork-sync-reapply.md" 2>/dev/null || true
  cp "${ENGINE_DIR}/agent/fork-sync-review.md" "${FORK_SYNC_OUT_DIR}/agent-config/agent/fork-sync-review.md" 2>/dev/null || true
  cp "${ENGINE_DIR}/agent/fork-sync-security-triage.md" "${FORK_SYNC_OUT_DIR}/agent-config/agent/fork-sync-security-triage.md" 2>/dev/null || true
  cp "${ENGINE_DIR}/agent/fork-sync-security-fix.md" "${FORK_SYNC_OUT_DIR}/agent-config/agent/fork-sync-security-fix.md" 2>/dev/null || true
  export OPENCODE_CONFIG_DIR="${FORK_SYNC_OUT_DIR}/agent-config"
  export OPENCODE_DISABLE_PROJECT_CONFIG=1
  echo "Agent config (not committed): ${OPENCODE_CONFIG}"
fi
if [ -f "${GITHUB_WORKSPACE}/script/fork-sync/config.ts" ]; then
  export FORK_SYNC_CONFIG="${GITHUB_WORKSPACE}/script/fork-sync/config.ts"
fi
(cd "${ENGINE_DIR}" && bun install --frozen-lockfile)

# Silence two benign NotFound telemetry spans (models.json / auth.json)
# the spawned opencode CLI ships to Langfuse on a fresh runner.
OC_CACHE="${XDG_CACHE_HOME:-${HOME}/.cache}/opencode"
OC_DATA="${XDG_DATA_HOME:-${HOME}/.local/share}/opencode"
mkdir -p "${OC_CACHE}" "${OC_DATA}"
if [ ! -f "${OC_CACHE}/models.json" ]; then echo '{}' > "${OC_CACHE}/models.json"; fi
if [ ! -f "${OC_DATA}/auth.json" ]; then echo '{}' > "${OC_DATA}/auth.json"; fi
export OPENCODE_DISABLE_MODELS_FETCH=1
if [ -z "${OPENCODE_AUTH_CONTENT:-}" ]; then export OPENCODE_AUTH_CONTENT='{}'; fi

set +e
FORK_SYNC_TREE="${GITHUB_WORKSPACE}" AIE_REF="${AIE_REF}" UPSTREAM_TAG="${UPSTREAM_TAG}" \
  bun run "${ENGINE_DIR}/run.ts"
REAPPLY_RC=$?
FORK_SYNC_TREE="${GITHUB_WORKSPACE}" AIE_REF="${AIE_REF}" bun run "${ENGINE_DIR}/check-conformity.ts"
CONFORM_RC=$?
set -e

# Do not `bun install` in the consumer tree. Consumers may use pnpm/npm; a root
# bun install migrates their lockfile and trips packageManager bootstrap scripts.
# Optional test installs stay behind whole-tree-gate.sh (FORK_SYNC_RUN_TESTS=1).

mkdir -p .git/info
{
  echo ".bun-cache/"
  echo "bun.lock"
  echo "node_modules/"
  echo "script/fork-sync/"
  echo ".opencode/agent/fork-sync-reapply.md"
} >> .git/info/exclude

git add -A
git reset -- .bun-cache bun.lock node_modules script/fork-sync .opencode/agent/fork-sync-reapply.md 2>/dev/null || true
if git diff --cached --quiet -- .; then
  echo "No re-apply changes to commit"
else
  git_ci_commit "chore(fork-sync): re-apply AIE patches onto ${UPSTREAM_TAG}"
fi
git push --no-verify --force -u origin "${REVIEW_BRANCH}"
echo "Force-pushed review branch ${REVIEW_BRANCH} (overwrites a previous attempt)."

if [ -x "${ENGINE_DIR}/whole-tree-gate.sh" ]; then
  "${ENGINE_DIR}/whole-tree-gate.sh"
elif [ -x ./script/fork-sync/whole-tree-gate.sh ]; then
  ./script/fork-sync/whole-tree-gate.sh
fi

if [ "${CONFORM_RC}" -ne 0 ]; then
  echo "Conformity failed — not opening a pull request"
  exit "${CONFORM_RC}"
fi

echo "Do NOT create tag v${TAG_NO_V}-aie until testers are happy."

REVIEW_BRANCH="${REVIEW_BRANCH}" CONFORMITY="PASS" \
  UPSTREAM_TAG="${UPSTREAM_TAG}" AIE_REF="${AIE_REF}" \
  bun run "${ENGINE_DIR}/write-pr.ts"

if REVIEW_BRANCH="${REVIEW_BRANCH}" UPSTREAM_TAG="${UPSTREAM_TAG}" AIE_REF="${AIE_REF}" \
  bun run "${ENGINE_DIR}/review.ts"; then
  git add -A
  for path in script/fork-sync .opencode vendor/models-dev-api.json; do
    git reset -- "$path" 2>/dev/null || true
  done
  if git diff --cached --quiet -- .; then
    echo "No security-fix changes to commit"
  else
    git_ci_commit "fix(fork-sync): apply approved security fixes"
    git push --no-verify origin "${REVIEW_BRANCH}"
    echo "Pushed security fixes to ${REVIEW_BRANCH}"
  fi
else
  echo "Review step failed (advisory only; job continues)."
fi

exit "${REAPPLY_RC}"
