#!/usr/bin/env bash
# Optional integration gate for a re-applied upstream tree.
# Run from the repo root of the re-applied checkout.
#
# Default: SKIPPED. Set FORK_SYNC_RUN_TESTS=1 to enable.
# FORK_SYNC_PACKAGE_DIR is the package to typecheck/test (consumer-specific).
set -euo pipefail

if [ "${FORK_SYNC_RUN_TESTS:-0}" != "1" ]; then
  echo "whole-tree gate: SKIPPED (FORK_SYNC_RUN_TESTS!=1)"
  echo "Conformity is enforced by check-conformity.ts"
  exit 0
fi

if [ -z "${FORK_SYNC_PACKAGE_DIR:-}" ]; then
  echo "whole-tree gate: FORK_SYNC_PACKAGE_DIR is required when FORK_SYNC_RUN_TESTS=1"
  exit 1
fi

echo "==> bun install --frozen-lockfile"
bun install --frozen-lockfile

echo "==> typecheck (${FORK_SYNC_PACKAGE_DIR})"
bun run --cwd "${FORK_SYNC_PACKAGE_DIR}" typecheck

echo "==> test (${FORK_SYNC_PACKAGE_DIR})"
bun run --cwd "${FORK_SYNC_PACKAGE_DIR}" test

echo "whole-tree gate: PASS"
