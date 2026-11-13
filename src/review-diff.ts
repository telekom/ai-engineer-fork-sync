import { mkdirSync, readFileSync, writeFileSync } from "fs"
import { join } from "path"
import { DEFAULT_MARKERS } from "./drift"
import type { Patch } from "./patch"
import type { ReapplyHow } from "./reapply"

export type ReviewDiffInput = {
  patches: Patch[]
  treeRoot: string
  outDir: string
  upstreamTag: string
  aieRef: string
  reviewBranch: string
  howById: Map<string, ReapplyHow>
  rulesPath: string
}

const VENDOR_SUMMARY_PATHS = new Set(["vendor/models-dev-api.json"])

function isVendorSummary(path: string) {
  return (
    VENDOR_SUMMARY_PATHS.has(path) ||
    path === "vendor/solidjs-start" ||
    path.startsWith("vendor/solidjs-start/")
  )
}

function gitDiff(repoRoot: string, fromRef: string, toRef: string, paths: string[]) {
  if (!paths.length) return ""
  const proc = Bun.spawnSync(["git", "-C", repoRoot, "diff", fromRef, toRef, "--", ...paths], {
    stdout: "pipe",
    stderr: "pipe",
  })
  return proc.stdout.toString()
}

function gitDiffNames(repoRoot: string, fromRef: string, toRef: string) {
  const proc = Bun.spawnSync(["git", "-C", repoRoot, "diff", "--name-only", fromRef, toRef], {
    stdout: "pipe",
    stderr: "pipe",
  })
  return proc.stdout.toString().split("\n").filter(Boolean)
}

function summarizeVendorPath(repoRoot: string, ref: string, path: string) {
  const proc = Bun.spawnSync(["git", "-C", repoRoot, "ls-tree", "-r", ref, "--", path], {
    stdout: "pipe",
    stderr: "pipe",
  })
  const lines = proc.stdout.toString().split("\n").filter(Boolean)
  if (!lines.length) return `- \`${path}\`: absent at ${ref}`
  const bytes = lines.reduce((sum, line) => {
    const match = line.match(/\s(\d+)\s/)
    return sum + (match ? Number(match[1]) : 0)
  }, 0)
  return `- \`${path}\`: ${lines.length} tracked file(s), ~${bytes} blob bytes at ${ref} (full diff omitted)`
}

function expandTargets(targets: string[]) {
  const expanded = new Set<string>()
  for (const target of targets) {
    expanded.add(target)
    if (target.endsWith("/")) continue
    if (target.includes("*")) continue
    if (isVendorSummary(target)) continue
  }
  return [...expanded]
}

function diffForPatch(
  repoRoot: string,
  fromRef: string,
  toRef: string,
  patch: Patch,
  label: string,
) {
  const summaryPaths = patch.targets.filter((t) => isVendorSummary(t))
  const diffPaths = patch.targets.filter((t) => !isVendorSummary(t))
  const chunks: string[] = [`# ${patch.id} ${label}`, ""]
  if (summaryPaths.length) {
    chunks.push("## Vendor summary (full diff omitted)", "")
    for (const path of summaryPaths) {
      chunks.push(summarizeVendorPath(repoRoot, toRef, path))
      chunks.push(summarizeVendorPath(repoRoot, fromRef, path))
    }
    chunks.push("")
  }
  const body = gitDiff(repoRoot, fromRef, toRef, expandTargets(diffPaths))
  chunks.push(body.trim() || "(no diff)")
  return `${chunks.join("\n").trim()}\n`
}

function renderObjectives(
  patches: Patch[],
  howById: Map<string, ReapplyHow>,
  upstreamTag: string,
  aieRef: string,
  reviewBranch: string,
) {
  const lines = [
    `# Objectives — ${aieRef} → ${reviewBranch} (upstream ${upstreamTag})`,
    "",
  ]
  for (const patch of patches) {
    const how = howById.get(patch.id) ?? (patch.strategy === "modify" ? "fallback" : patch.strategy)
    lines.push(`## ${patch.id}`, "")
    lines.push(`- **title:** ${patch.title}`)
    lines.push(`- **strategy:** ${patch.strategy}`)
    lines.push(`- **how:** ${how}`)
    lines.push(`- **intent:** ${patch.intent}`)
    lines.push(`- **targets:** ${patch.targets.join(", ")}`)
    lines.push(`- **verify:**`)
    for (const check of patch.verify) {
      const verb = check.expect === "absent" ? "must NOT contain" : "must contain"
      lines.push(`  - ${verb} \`${check.pattern}\` in \`${check.path}\``)
    }
    lines.push("")
  }
  return `${lines.join("\n").trim()}\n`
}

function catalogTargets(patches: Patch[]) {
  const targets = new Set<string>()
  for (const patch of patches) {
    for (const target of patch.targets) targets.add(target)
  }
  return targets
}

function pathCovered(path: string, targets: Set<string>) {
  for (const target of targets) {
    if (path === target) return true
    if (target.endsWith("/") && path.startsWith(target)) return true
    if (!target.endsWith("/") && path.startsWith(`${target}/`)) return true
  }
  return (
    path.startsWith("script/fork-sync/") ||
    path.startsWith(".opencode/") ||
    path === ".github/workflows/fork-sync.yml"
  )
}

function renderUnexpected(
  repoRoot: string,
  aieRef: string,
  headRef: string,
  patches: Patch[],
  markers: string[],
) {
  const targets = catalogTargets(patches)
  const changed = gitDiffNames(repoRoot, aieRef, headRef)
  const uncovered = changed.filter((path) => !pathCovered(path, targets))
  const markerHits: string[] = []
  for (const path of uncovered) {
    const proc = Bun.spawnSync(["git", "-C", repoRoot, "show", `${headRef}:${path}`], {
      stdout: "pipe",
      stderr: "pipe",
    })
    if (!proc.success) continue
    const text = proc.stdout.toString()
    if (markers.some((marker) => text.includes(marker))) markerHits.push(path)
  }
  const lines = [
    `# Unexpected changes vs ${aieRef}`,
    "",
    "Paths changed vs last release that are not any patch target.",
    "",
  ]
  if (!uncovered.length) {
    lines.push("(none)")
    return `${lines.join("\n")}\n`
  }
  for (const path of uncovered) lines.push(`- \`${path}\`${markerHits.includes(path) ? " — AIE marker hit" : ""}`)
  return `${lines.join("\n")}\n`
}

export function materializeReviewDiffs(input: ReviewDiffInput & { markers?: string[] }) {
  const diffDir = join(input.outDir, "diffs")
  mkdirSync(diffDir, { recursive: true })
  const headRef = "HEAD"
  writeFileSync(
    join(diffDir, "objectives.md"),
    renderObjectives(input.patches, input.howById, input.upstreamTag, input.aieRef, input.reviewBranch),
  )
  writeFileSync(join(diffDir, "review-rules.md"), readFileSync(input.rulesPath, "utf8"))
  for (const patch of input.patches) {
    writeFileSync(
      join(diffDir, `${patch.id}.vs-last-release.diff`),
      diffForPatch(input.treeRoot, input.aieRef, headRef, patch, "vs last release"),
    )
    writeFileSync(
      join(diffDir, `${patch.id}.vs-upstream.diff`),
      diffForPatch(input.treeRoot, input.upstreamTag, headRef, patch, "vs upstream"),
    )
  }
  writeFileSync(
    join(diffDir, "unexpected.md"),
    renderUnexpected(
      input.treeRoot,
      input.aieRef,
      headRef,
      input.patches,
      input.markers ?? DEFAULT_MARKERS,
    ),
  )
  return diffDir
}
