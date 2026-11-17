import type { Patch } from "./patch"

export type MissingPattern = { id: string; pattern: string; path: string }
export type UncoveredHit = { marker: string; file: string }
export type DriftReport = { missing: MissingPattern[]; uncovered: UncoveredHit[]; ok: boolean }

export const DEFAULT_MARKERS = [
  "@aie",
  "aie-strive",
  "devops.t-systems",
  "publish-github",
  "postinstall-github",
  "AIE_BRANCH",
]

const isDoc = (f: string) => f.startsWith("specs/") || f.startsWith("patches/") || f.endsWith(".md")

/** Catalog, re-apply workflow, and agent prompt mention markers on purpose. */
function isTooling(f: string) {
  if (f.startsWith("script/fork-sync/")) return true
  if (f.startsWith(".opencode/")) return true
  if (f.startsWith(".github/workflows/fork-sync")) return true
  return false
}

function gitShow(repoRoot: string, ref: string, path: string): string | null {
  const proc = Bun.spawnSync(["git", "-C", repoRoot, "show", `${ref}:${path}`])
  return proc.success ? proc.stdout.toString() : null
}

function gitTracked(repoRoot: string, ref: string): string[] {
  const proc = Bun.spawnSync(["git", "-C", repoRoot, "ls-tree", "-r", "--name-only", ref])
  return proc.stdout.toString().split("\n").filter(Boolean)
}

function gitGrepFiles(repoRoot: string, ref: string, marker: string): string[] {
  const proc = Bun.spawnSync(["git", "-C", repoRoot, "grep", "-l", "-F", "-e", marker, ref])
  return proc.stdout
    .toString()
    .split("\n")
    .filter(Boolean)
    .map((line) => (line.startsWith(`${ref}:`) ? line.slice(ref.length + 1) : line))
}

export async function checkDrift(
  patches: Patch[],
  repoRoot: string,
  opts: { ref?: string; markers?: string[] } = {},
): Promise<DriftReport> {
  const ref = opts.ref ?? process.env.AIE_REF ?? "origin/aie"
  const markers = opts.markers ?? DEFAULT_MARKERS

  const tooling = process.env.FORK_SYNC_TOOLING_REF?.trim()
  const patternRefs = tooling && tooling !== ref ? [ref, tooling] : [ref]
  const missing: MissingPattern[] = []
  for (const p of patches) {
    if (p.strategy === "removal") continue
    for (const check of p.verify) {
      if (check.expect === "absent") continue
      const present = patternRefs.some((candidate) => {
        const text = gitShow(repoRoot, candidate, check.path)
        return text !== null && text.includes(check.pattern)
      })
      if (!present) missing.push({ id: p.id, pattern: check.pattern, path: check.path })
    }
  }

  const allTargets = new Set(patches.flatMap((p) => p.targets))
  const uncovered: UncoveredHit[] = []
  const tracked = gitTracked(repoRoot, ref)
  console.log(`[fork-sync] drift:scan ${tracked.length} files on ${ref} (git grep, not per-file show)`)
  for (const marker of markers) {
    for (const file of gitGrepFiles(repoRoot, ref, marker)) {
      if (isDoc(file) || isTooling(file) || allTargets.has(file)) continue
      uncovered.push({ marker, file })
    }
  }

  return { missing, uncovered, ok: missing.length === 0 && uncovered.length === 0 }
}
