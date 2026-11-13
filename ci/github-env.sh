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

git_ci_commit() {
  git -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
    -c user.name="github-actions[bot]" \
    commit -m "$1"
}
