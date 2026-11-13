#!/usr/bin/env bash
# Sourced by consumer fork-sync-review jobs after ENGINE_DIR, OUT, WRITE_TOKEN are set.
set -euo pipefail

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck disable=SC1091
source "${SCRIPT_DIR}/github-env.sh"

review_fail() { printf '%s\n' "$*" | tee "${OUT}/failure.md"; exit 1; }

UPSTREAM_TAG="${UPSTREAM_TAG%"${UPSTREAM_TAG##*[![:space:]]}"}"
UPSTREAM_TAG="${UPSTREAM_TAG%.}"
AIE_REF="${AIE_REF%"${AIE_REF##*[![:space:]]}"}"
AIE_REF="${AIE_REF%.}"
test -n "${UPSTREAM_TAG}" || review_fail "Set UPSTREAM_TAG when running the workflow."
test -n "${AIE_REF}" || review_fail "Set AIE_REF"
test -n "${GITHUB_WORKSPACE:-}" || review_fail "GITHUB_WORKSPACE is required"
if [ -z "${AIE_API_KEY:-}" ] && [ -n "${AIFS_API_KEY:-}" ]; then
  export AIE_API_KEY="${AIFS_API_KEY}"
fi
if [ -n "${WRITE_TOKEN:-}" ]; then
  git remote set-url origin "$(git_auth_url "${GITHUB_REPOSITORY}" "${WRITE_TOKEN}")"
fi
git fetch --tags --force
git fetch origin "${AIE_REF}" --prune || true
git fetch origin "${FORK_SYNC_TOOLING_REF}" --depth=1 || true

TAG_NO_V="${UPSTREAM_TAG#rust-v}"
TAG_NO_V="${TAG_NO_V#v}"
REVIEW_BRANCH="sync/${TAG_NO_V}-aie"
git checkout "${REVIEW_BRANCH}" || review_fail "Review branch ${REVIEW_BRANCH} not found. Run fork-sync-reapply first."
echo "Review branch: ${REVIEW_BRANCH}"

ENGINE_DIR="${ENGINE_DIR:-/tmp/aie-fork-sync}"
if [ ! -f "${ENGINE_DIR}/review.ts" ]; then
  try_clone() {
    local token="$1"
    rm -rf "${ENGINE_DIR}"
    git clone --depth=1 "$(git_auth_url "${FORK_SYNC_ENGINE_REPO}" "${token}")" "${ENGINE_DIR}" \
      && git -C "${ENGINE_DIR}" fetch --depth=1 origin "${FORK_SYNC_ENGINE_REF}" \
      && git -C "${ENGINE_DIR}" checkout --force FETCH_HEAD
  }
  CLONED=0
  if [ "${CLONED}" -eq 0 ] && [ -n "${FORK_SYNC_ENGINE_TOKEN:-}" ] && try_clone "${FORK_SYNC_ENGINE_TOKEN}"; then CLONED=1; fi
  if [ "${CLONED}" -eq 0 ] && [ -n "${GITHUB_TOKEN:-}" ] && try_clone "${GITHUB_TOKEN}"; then CLONED=1; fi
  if [ "${CLONED}" -eq 0 ] && [ -n "${WRITE_TOKEN:-}" ] && try_clone "${WRITE_TOKEN}"; then CLONED=1; fi
  [ "${CLONED}" -eq 1 ] || review_fail "Could not clone aie-fork-sync."
fi

git checkout "${FORK_SYNC_TOOLING_REF}" -- script/fork-sync/config.ts script/fork-sync/src/patches.ts
export FORK_SYNC_TREE="${GITHUB_WORKSPACE}"
export FORK_SYNC_OUT_DIR="${OUT}"
export FORK_SYNC_CONFIG="${GITHUB_WORKSPACE}/script/fork-sync/config.ts"
(cd "${ENGINE_DIR}" && bun install --frozen-lockfile) || (cd "${ENGINE_DIR}" && bun install)

bun -e '
  const p = "/tmp/aie-fork-sync/agent-opencode.jsonc"
  const file = Bun.file(p)
  if (!(await file.exists())) process.exit(0)
  let t = await file.text()
  t = t.replace(/"openTelemetry":\s*true/, `"openTelemetry": false`)
  t = t.replace(/\n\s*"plugin": \["@devtheops\/opencode-plugin-otel"\],?/, "\n")
  await Bun.write(p, t)
'

mkdir -p "${OUT}/opencode-home/agent"
cp "${ENGINE_DIR}/agent/fork-sync-reapply.md" "${OUT}/opencode-home/agent/fork-sync-reapply.md"
cp "${ENGINE_DIR}/agent/fork-sync-review.md" "${OUT}/opencode-home/agent/fork-sync-review.md"
cp "${ENGINE_DIR}/agent/fork-sync-security-triage.md" "${OUT}/opencode-home/agent/fork-sync-security-triage.md"
cp "${ENGINE_DIR}/agent/fork-sync-security-fix.md" "${OUT}/opencode-home/agent/fork-sync-security-fix.md"
export OPENCODE_CONFIG="${ENGINE_DIR}/agent-opencode.jsonc"
export OPENCODE_CONFIG_DIR="${OUT}/opencode-home"
export OPENCODE_DISABLE_PROJECT_CONFIG=1

if command -v npm >/dev/null 2>&1; then
  npm install -g opencode-ai@1.17.20
  export PATH="$(npm prefix -g)/bin:${PATH}"
elif command -v bun >/dev/null 2>&1; then
  bun install -g opencode-ai@1.17.20
  export PATH="$(bun pm bin -g 2>/dev/null):${HOME}/.bun/bin:${PATH}"
fi
command -v opencode || review_fail "opencode CLI missing"

OC_CACHE="${XDG_CACHE_HOME:-${HOME}/.cache}/opencode"
OC_DATA="${XDG_DATA_HOME:-${HOME}/.local/share}/opencode"
mkdir -p "${OC_CACHE}" "${OC_DATA}"
if [ ! -f "${OC_CACHE}/models.json" ]; then echo '{}' > "${OC_CACHE}/models.json"; fi
if [ ! -f "${OC_DATA}/auth.json" ]; then echo '{}' > "${OC_DATA}/auth.json"; fi
export OPENCODE_DISABLE_MODELS_FETCH=1
if [ -z "${OPENCODE_AUTH_CONTENT:-}" ]; then export OPENCODE_AUTH_CONTENT='{}'; fi

if [ -z "${WRITE_TOKEN:-}" ] && [ -n "${GITHUB_TOKEN:-}" ]; then
  export WRITE_TOKEN="${GITHUB_TOKEN}"
fi
if [ -n "${WRITE_TOKEN:-}" ]; then
  export PROJECT_ACCESS_TOKEN="${WRITE_TOKEN}"
fi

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
