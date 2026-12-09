#!/usr/bin/env bash
# Shared GitHub host, API, and authenticated clone helpers.

github_host() {
  local url="${GITHUB_SERVER_URL:-https://github.com}"
  url="${url#https://}"
  url="${url#http://}"
  printf '%s' "${url%/}"
}

github_api() {
  local url="${GITHUB_API_URL:-https://api.github.com}"
  printf '%s' "${url%/}"
}

# owner/repo, https://host/owner/repo, or git@host:owner/repo -> host/owner/repo.git
github_repo_path() {
  local repo="$1"
  local host
  host="$(github_host)"
  repo="${repo%.git}"
  case "${repo}" in
    https://*)
      repo="${repo#https://}"
      ;;
    http://*)
      repo="${repo#http://}"
      ;;
    git@*:*)
      local gh_host="${repo#git@}"
      local gh_path="${gh_host#*:}"
      gh_host="${gh_host%%:*}"
      repo="${gh_host}/${gh_path}"
      ;;
    */*/*)
      ;;
    */*)
      repo="${host}/${repo}"
      ;;
    *)
      printf 'repository must be owner/repo, got %s\n' "${repo}" >&2
      return 1
      ;;
  esac
  printf '%s.git' "${repo}"
}

git_auth_url() {
  local repo_path
  repo_path="$(github_repo_path "$1")"
  printf 'https://x-access-token:%s@%s' "$2" "${repo_path}"
}

# Public HTTPS URL for owner/repo (no credentials). Use FORK_SYNC_UPSTREAM_TOKEN for private upstreams.
git_public_url() {
  local repo_path
  repo_path="$(github_repo_path "$1")"
  printf 'https://%s' "${repo_path}"
}

# Read-only remote for the original upstream project. Origin stays the consumer fork.
ensure_fork_sync_upstream_remote() {
  local repo="${FORK_SYNC_UPSTREAM_REPO:-}"
  local url
  if [ -z "${repo}" ]; then
    return 1
  fi
  if [ -n "${FORK_SYNC_UPSTREAM_TOKEN:-}" ]; then
    url="$(git_auth_url "${repo}" "${FORK_SYNC_UPSTREAM_TOKEN}")"
  else
    url="$(git_public_url "${repo}")"
  fi
  if git remote get-url fork-sync-upstream >/dev/null 2>&1; then
    git remote set-url fork-sync-upstream "${url}"
  else
    git remote add fork-sync-upstream "${url}"
  fi
  echo "Pristine upstream repository: ${repo}"
  echo "Upstream remote: $(git remote get-url fork-sync-upstream | sed -E 's#://[^/@]+@#://#')"
}

# Fetch a pristine tag/commit into the local workspace only (never pushed to origin).
fetch_pristine_upstream_ref() {
  local ref="$1"
  if [ -z "${ref}" ]; then
    echo "fetch_pristine_upstream_ref: ref required" >&2
    return 1
  fi
  if ! ensure_fork_sync_upstream_remote; then
    echo "Set FORK_SYNC_UPSTREAM_REPO (owner/repo) to fetch pristine refs from the original project." >&2
    return 1
  fi
  if GIT_LFS_SKIP_SMUDGE=1 git fetch --no-tags fork-sync-upstream "refs/tags/${ref}:refs/tags/${ref}" --force; then
    return 0
  fi
  if GIT_LFS_SKIP_SMUDGE=1 git fetch --depth=1 --no-tags fork-sync-upstream "${ref}"; then
    return 0
  fi
  echo "Could not fetch '${ref}' from ${FORK_SYNC_UPSTREAM_REPO}." >&2
  return 1
}

# v1.18.10-aie -> v1.18.10; v3.72.0-3-aie -> v3.72.0 (drop AIE build suffix too).
guess_previous_upstream_tag() {
  if [ -n "${FORK_SYNC_PREVIOUS_UPSTREAM_TAG:-}" ]; then
    printf '%s' "${FORK_SYNC_PREVIOUS_UPSTREAM_TAG}"
    return 0
  fi
  local ref="${AIE_REF:-}"
  ref="${ref%-aie}"
  if [[ "${ref}" =~ ^(.*)-[0-9]+$ ]]; then
    ref="${BASH_REMATCH[1]}"
  fi
  printf '%s' "${ref}"
}

git_ci_commit() {
  git -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
    -c user.name="github-actions[bot]" \
    commit -m "$1"
}

# Production syncs clone the engine at a commit SHA. A branch name floats.
require_pinned_engine_sha() {
  if [ -z "${FORK_SYNC_ENGINE_REPO:-}" ]; then
    return 0
  fi
  case "${FORK_SYNC_ENGINE_REF:-}" in
    [0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f])
      return 0
      ;;
  esac
  echo "FORK_SYNC_ENGINE_REF must be a 40-character commit SHA. A branch is not a production pin."
  echo "Got: '${FORK_SYNC_ENGINE_REF:-}'"
  exit 1
}

# GitHub-hosted job: rebuild nothing on the VM. Run this script inside the
# image that has opencode on PATH. The runner's network is the container
# network (--network host) so LLM Hub and Langfuse egress match the runner.
fork_sync_enter_ci_image() {
  if [ "${GITHUB_ACTIONS:-}" != "true" ] || [ "${FORK_SYNC_INSIDE_IMAGE:-}" = "1" ]; then
    return 0
  fi
  test -n "${SCRIPT_DIR:-}" || { echo "SCRIPT_DIR is required"; exit 1; }
  local image="aie-fork-sync-ci"
  local env_file
  docker build -t "${image}" -f "${SCRIPT_DIR}/Dockerfile" "${SCRIPT_DIR}"
  env_file="$(mktemp)"
  env | grep -E '^(GITHUB_|PROJECT_|AIE_|LANGFUSE_|UPSTREAM_|FORK_SYNC_|HUSKY|BUN_|CI=)' > "${env_file}" || true
  echo "FORK_SYNC_INSIDE_IMAGE=1" >> "${env_file}"
  docker run --rm --network host \
    -v "${GITHUB_WORKSPACE}:${GITHUB_WORKSPACE}" \
    -v /tmp:/tmp \
    -w "${GITHUB_WORKSPACE}" \
    --env-file "${env_file}" \
    "${image}" \
    bash "${SCRIPT_DIR}/$(basename "$0")"
  local rc=$?
  rm -f "${env_file}"
  exit "${rc}"
}
