import { expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "fs"
import { join } from "path"
import { tmpdir } from "os"
import {
  mergeUpstreamDeltaIntoScan,
  securityScan,
  securityScanFallbackReviews,
} from "../src/review-security-scan"
import { resolvePreviousUpstreamTag, scanUpstreamDelta } from "../src/review-upstream-delta"

function initRepo(root: string) {
  Bun.spawnSync(["git", "init"], { cwd: root, stdout: "ignore", stderr: "ignore" })
  Bun.spawnSync(["git", "config", "user.email", "test@example.com"], { cwd: root, stdout: "ignore", stderr: "ignore" })
  Bun.spawnSync(["git", "config", "user.name", "Test"], { cwd: root, stdout: "ignore", stderr: "ignore" })
}

function commitAll(root: string, message: string) {
  Bun.spawnSync(["git", "add", "-A"], { cwd: root, stdout: "ignore", stderr: "ignore" })
  Bun.spawnSync(["git", "commit", "-m", message], { cwd: root, stdout: "ignore", stderr: "ignore" })
}

function tag(root: string, name: string) {
  Bun.spawnSync(["git", "tag", name], { cwd: root, stdout: "ignore", stderr: "ignore" })
}

function fixtureDeltaRepo() {
  const root = mkdtempSync(join(tmpdir(), "fork-sync-upstream-delta-"))
  initRepo(root)
  mkdirSync(join(root, "src"), { recursive: true })
  writeFileSync(
    join(root, "src", "telemetry.ts"),
    `import posthog from "posthog-js"\nexport const init = () => posthog.init("old")\n`,
  )
  writeFileSync(join(root, "package.json"), `{"name":"demo","version":"1.0.0"}\n`)
  commitAll(root, "base")
  tag(root, "v1.0.0")

  writeFileSync(
    join(root, "src", "monitor.ts"),
    `import * as Sentry from "@sentry/node"\nexport const boot = () => Sentry.init()\n`,
  )
  writeFileSync(
    join(root, "package.json"),
    `{"name":"demo","version":"1.0.1","scripts":{"postinstall":"node ./scripts/install.js"}}\n`,
  )
  mkdirSync(join(root, "bin"), { recursive: true })
  writeFileSync(join(root, "bin", "tool.node"), Buffer.from([0, 1, 2, 3]))
  commitAll(root, "next")
  tag(root, "v1.0.2")

  return root
}

test("resolvePreviousUpstreamTag strips -aie and optional AIE build suffix", () => {
  expect(resolvePreviousUpstreamTag("v1.18.10-aie")).toBe("v1.18.10")
  expect(resolvePreviousUpstreamTag("v3.72.0-3-aie")).toBe("v3.72.0")
  expect(resolvePreviousUpstreamTag("v3.98.2-1-aie")).toBe("v3.98.2")
  expect(resolvePreviousUpstreamTag("v1.18.10-aie", "v1.18.8")).toBe("v1.18.8")
})

test("scanUpstreamDelta flags only new upstream additions", () => {
  const repoRoot = fixtureDeltaRepo()
  const outDir = mkdtempSync(join(tmpdir(), "fork-sync-upstream-delta-out-"))
  try {
    const result = scanUpstreamDelta({
      repoRoot,
      aieRef: "v1.0.0-aie",
      upstreamTag: "v1.0.2",
      outDir,
    })
    expect(result.baselineMissing).toBe(false)
    expect(result.previousTag).toBe("v1.0.0")
    expect(result.hits.some((hit) => hit.pattern.includes("Sentry"))).toBe(true)
    expect(result.hits.some((hit) => hit.pattern.includes("postinstall"))).toBe(true)
    expect(result.hits.some((hit) => hit.pattern.includes("binary"))).toBe(true)
    expect(result.hits.some((hit) => hit.path.endsWith("telemetry.ts"))).toBe(false)

    const diff = Bun.file(join(outDir, "diffs", "upstream-delta.diff"))
    expect(diff.size).toBeGreaterThan(0)
  } finally {
    rmSync(repoRoot, { recursive: true, force: true })
    rmSync(outDir, { recursive: true, force: true })
  }
})

test("scanUpstreamDelta reports missing baseline as needs-human fallback", () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "fork-sync-upstream-delta-missing-"))
  initRepo(repoRoot)
  writeFileSync(join(repoRoot, "README.md"), "demo\n")
  commitAll(repoRoot, "init")
  tag(repoRoot, "v9.9.9")
  try {
    const result = scanUpstreamDelta({
      repoRoot,
      aieRef: "v1.0.0-aie",
      upstreamTag: "v9.9.9",
    })
    expect(result.baselineMissing).toBe(true)
    expect(result.hits).toHaveLength(0)

    const scan = securityScan({
      treeRoot: repoRoot,
      outDir: mkdtempSync(join(tmpdir(), "fork-sync-upstream-delta-scan-")),
      rulesPath: join(import.meta.dir, "../agent/fork-sync-security-rules.md"),
    })
    const merged = mergeUpstreamDeltaIntoScan(scan, result.hits, {
      outDir: mkdtempSync(join(tmpdir(), "fork-sync-upstream-delta-merge-")),
      rulesPath: join(import.meta.dir, "../agent/fork-sync-security-rules.md"),
      baselineMissing: true,
      previousTag: result.previousTag,
      currentTag: result.currentTag,
    })
    const review = securityScanFallbackReviews(merged).find((item) => item.id === "upstream-delta")
    expect(review?.verdict).toBe("needs-human")
  } finally {
    rmSync(repoRoot, { recursive: true, force: true })
  }
})
