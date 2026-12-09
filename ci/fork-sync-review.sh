#!/usr/bin/env bash
# Advisory AI review on an existing sync branch. Re-run after manual fixes.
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
test -n "${PROJECT_ACCESS_TOKEN:-}" || { echo "Set PROJECT_ACCESS_TOKEN"; exit 1; }
test -n "${GITHUB_REPOSITORY:-}" || { echo "GITHUB_REPOSITORY is required (owner/repo)"; exit 1; }

git remote set-url origin "$(git_auth_url "${GITHUB_REPOSITORY}" "${PROJECT_ACCESS_TOKEN}")"
echo "Consumer repository: ${GITHUB_REPOSITORY}"
git fetch --tags --force origin
git fetch origin "${AIE_REF}" --prune || true
git fetch origin "${FORK_SYNC_TOOLING_REF}" --depth=1 || true
command -v opencode >/dev/null || { echo "opencode CLI missing"; exit 1; }

TAG_NO_V="${UPSTREAM_TAG#v}"
REVIEW_BRANCH="sync/${TAG_NO_V}-aie"
git checkout "${REVIEW_BRANCH}"
echo "Review branch: ${REVIEW_BRANCH}"

# Local pristine tags for upstream-delta (workspace only; not pushed).
if [ -n "${FORK_SYNC_UPSTREAM_REPO:-}" ]; then
  fetch_pristine_upstream_ref "${UPSTREAM_TAG}" || true
  PREV_UPSTREAM="$(guess_previous_upstream_tag)"
  if [ -n "${PREV_UPSTREAM}" ] && [ "${PREV_UPSTREAM}" != "${UPSTREAM_TAG}" ]; then
    echo "Previous pristine tag (for upstream-delta): ${PREV_UPSTREAM}"
    fetch_pristine_upstream_ref "${PREV_UPSTREAM}" || echo "Optional previous tag '${PREV_UPSTREAM}' not on upstream; upstream-delta may be limited."
  fi
fi

if [ -n "${FORK_SYNC_ENGINE_REPO}" ]; then
  require_pinned_engine_sha
  ENGINE_DIR="/tmp/aie-fork-sync"
  rm -rf "${ENGINE_DIR}"
  git clone --depth=1 "$(git_auth_url "${FORK_SYNC_ENGINE_REPO}" "${PROJECT_ACCESS_TOKEN}")" "${ENGINE_DIR}"
  git -C "${ENGINE_DIR}" fetch --depth=1 origin "${FORK_SYNC_ENGINE_REF}"
  git -C "${ENGINE_DIR}" checkout --force FETCH_HEAD
  git checkout "${FORK_SYNC_TOOLING_REF}" -- script/fork-sync/config.ts script/fork-sync/src/patches.ts
else
  ENGINE_DIR="${GITHUB_WORKSPACE}/script/fork-sync"
  git checkout "${FORK_SYNC_TOOLING_REF}" -- script/fork-sync
fi

export FORK_SYNC_TREE="${GITHUB_WORKSPACE}"
export FORK_SYNC_OUT_DIR="${GITHUB_WORKSPACE}/script/fork-sync/out"
mkdir -p "${FORK_SYNC_OUT_DIR}"
if [ -f "${ENGINE_DIR}/agent-opencode.jsonc" ]; then
  cp "${ENGINE_DIR}/agent-opencode.jsonc" "${FORK_SYNC_OUT_DIR}/agent-opencode.jsonc"
  export OPENCODE_CONFIG="${FORK_SYNC_OUT_DIR}/agent-opencode.jsonc"
  mkdir -p "${FORK_SYNC_OUT_DIR}/agent-config/agent"
  cp "${ENGINE_DIR}/agent-opencode.jsonc" "${FORK_SYNC_OUT_DIR}/agent-config/opencode.jsonc"
  cp "${ENGINE_DIR}/agent/fork-sync-reapply.md" "${FORK_SYNC_OUT_DIR}/agent-config/agent/" 2>/dev/null || true
  cp "${ENGINE_DIR}/agent/fork-sync-review.md" "${FORK_SYNC_OUT_DIR}/agent-config/agent/" 2>/dev/null || true
  cp "${ENGINE_DIR}/agent/fork-sync-security-triage.md" "${FORK_SYNC_OUT_DIR}/agent-config/agent/" 2>/dev/null || true
  cp "${ENGINE_DIR}/agent/fork-sync-security-fix.md" "${FORK_SYNC_OUT_DIR}/agent-config/agent/" 2>/dev/null || true
  export OPENCODE_CONFIG_DIR="${FORK_SYNC_OUT_DIR}/agent-config"
  export OPENCODE_DISABLE_PROJECT_CONFIG=1
fi
export FORK_SYNC_CONFIG="${GITHUB_WORKSPACE}/script/fork-sync/config.ts"
(cd "${ENGINE_DIR}" && bun install --frozen-lockfile)

OC_CACHE="${XDG_CACHE_HOME:-${HOME}/.cache}/opencode"
OC_DATA="${XDG_DATA_HOME:-${HOME}/.local/share}/opencode"
mkdir -p "${OC_CACHE}" "${OC_DATA}"
if [ ! -f "${OC_CACHE}/models.json" ]; then echo '{}' > "${OC_CACHE}/models.json"; fi
if [ ! -f "${OC_DATA}/auth.json" ]; then echo '{}' > "${OC_DATA}/auth.json"; fi
export OPENCODE_DISABLE_MODELS_FETCH=1
if [ -z "${OPENCODE_AUTH_CONTENT:-}" ]; then export OPENCODE_AUTH_CONTENT='{}'; fi

REVIEW_BRANCH="${REVIEW_BRANCH}" UPSTREAM_TAG="${UPSTREAM_TAG}" AIE_REF="${AIE_REF}" \
  bun run "${ENGINE_DIR}/review.ts"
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
