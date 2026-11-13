import { expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "fs"
import { execSync } from "child_process"
import { tmpdir } from "os"
import { join } from "path"
import { materializeReviewDiffs } from "../src/review-diff"
import { definePatch } from "../src/patch"

function gitCommit(root: string, message: string) {
  execSync(`git add -A && git -c user.email=a@b -c user.name=a commit -qm ${message}`, { cwd: root })
}

test("materializeReviewDiffs writes per-objective diffs and unexpected paths", () => {
  const root = mkdtempSync(join(tmpdir(), "review-diff-"))
  mkdirSync(join(root, "packages/opencode/bin"), { recursive: true })
  mkdirSync(join(root, "vendor"), { recursive: true })
  writeFileSync(join(root, "packages/opencode/bin/opencode"), "upstream\n@aie\n")
  writeFileSync(join(root, "vendor/models-dev-api.json"), '{"models":[]}\n')
  mkdirSync(join(root, ".git/info"), { recursive: true })
  execSync("git init -q", { cwd: root })
  gitCommit(root, "aie-release")
  execSync("git tag aie-ref", { cwd: root })

  writeFileSync(join(root, "packages/opencode/bin/opencode"), "upstream\n")
  gitCommit(root, "upstream")
  execSync("git tag upstream-tag", { cwd: root })

  writeFileSync(join(root, "packages/opencode/bin/opencode"), "upstream\n@aie\n")
  mkdirSync(join(root, "extra"), { recursive: true })
  writeFileSync(join(root, "extra/aie.ts"), "export const marker = '@aie'\n")
  gitCommit(root, "reapply")

  const outDir = mkdtempSync(join(tmpdir(), "review-out-"))
  const rulesPath = join(import.meta.dir, "../agent/fork-sync-review-rules.md")
  const patch = definePatch({
    id: "binary-launcher-aie",
    title: "launcher",
    strategy: "modify",
    intent: "wire @aie lookup",
    targets: ["packages/opencode/bin/opencode", "vendor/models-dev-api.json"],
    verify: [{ pattern: "@aie", path: "packages/opencode/bin/opencode" }],
  })

  materializeReviewDiffs({
    patches: [patch],
    treeRoot: root,
    outDir,
    upstreamTag: "upstream-tag",
    aieRef: "aie-ref",
    reviewBranch: "sync/1.0.0-aie",
    howById: new Map([["binary-launcher-aie", "agent"]]),
    rulesPath,
  })

  const objectives = readFileSync(join(outDir, "diffs/objectives.md"), "utf8")
  expect(objectives).toContain("binary-launcher-aie")
  expect(objectives).toContain("**how:** agent")

  const vsUpstream = readFileSync(join(outDir, "diffs/binary-launcher-aie.vs-upstream.diff"), "utf8")
  expect(vsUpstream).toContain("@aie")

  const vendorSummary = readFileSync(join(outDir, "diffs/binary-launcher-aie.vs-last-release.diff"), "utf8")
  expect(vendorSummary).toContain("Vendor summary")

  const unexpected = readFileSync(join(outDir, "diffs/unexpected.md"), "utf8")
  expect(unexpected).toContain("extra/aie.ts")
  expect(unexpected).toContain("AIE marker hit")
})
