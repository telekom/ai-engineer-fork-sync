import { test, expect } from "bun:test"
import { mkdtempSync, mkdirSync, writeFileSync } from "fs"
import { execSync } from "child_process"
import { tmpdir } from "os"
import { join } from "path"
import { checkDrift } from "../src/drift"
import { definePatch } from "../src/patch"

function gitTree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "drift-"))
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel)
    mkdirSync(join(abs, ".."), { recursive: true })
    writeFileSync(abs, content)
  }
  execSync("git init -q && git add -A && git -c user.email=a@b -c user.name=a commit -qm x", { cwd: root })
  return root
}

function ownPatch(pattern: string, target: string) {
  return definePatch({
    id: "p",
    title: "p",
    strategy: "modify",
    intent: "x",
    targets: [target],
    verify: [{ pattern, path: target }],
  })
}

test("missing present-pattern and uncovered marker are reported (read from the ref)", async () => {
  const root = gitTree({ "a.ts": "const u = 1\n", "other.ts": "import '@aie/thing'\n" })
  const report = await checkDrift([ownPatch("AIE_PACKAGE_NAME", "a.ts")], root, { ref: "HEAD" })
  expect(report.missing).toEqual([{ id: "p", pattern: "AIE_PACKAGE_NAME", path: "a.ts" }])
  expect(report.uncovered.some((u) => u.marker === "@aie" && u.file === "other.ts")).toBe(true)
  expect(report.ok).toBe(false)
})

test("catalog, fork-sync workflow, and .opencode are not uncovered", async () => {
  const root = gitTree({
    ".github/workflows/publish.yml": "AIE_BRANCH: aie\n# fork-sync-reapply\n",
    ".github/workflows/fork-sync.yml": "fork-sync-reapply:\n  script: []\n",
    "script/fork-sync/config.ts": 'markers: ["AIE_BRANCH", "fork-sync-reapply"]\n',
    "script/fork-sync/src/patches.ts": "intent: AIE_BRANCH and fork-sync-reapply\n",
    ".opencode/agent/fork-sync-reapply.md": "AIE_BRANCH\n",
  })
  const p = definePatch({
    id: "actions",
    title: "ci",
    strategy: "add",
    intent: "x",
    targets: [".github/workflows/publish.yml"],
    verify: [{ pattern: "AIE_BRANCH", path: ".github/workflows/publish.yml" }],
  })
  const report = await checkDrift([p], root, { ref: "HEAD", markers: ["AIE_BRANCH", "fork-sync-reapply"] })
  expect(report.uncovered).toEqual([])
  expect(report.ok).toBe(true)
})

test("a pattern missing on AIE_REF is present when the tooling ref has the file", async () => {
  const root = gitTree({ "old.yml": "publish_stable\n" })
  const base = execSync("git rev-parse HEAD", { cwd: root }).toString().trim()
  mkdirSync(join(root, ".github/workflows"), { recursive: true })
  writeFileSync(join(root, ".github/workflows/aie-publish-test.yml"), "publish_test\nzoocode-aie\n")
  execSync("git add -A && git -c user.email=a@b -c user.name=a commit -qm tooling", { cwd: root })
  const tooling = execSync("git rev-parse HEAD", { cwd: root }).toString().trim()
  const prev = process.env.FORK_SYNC_TOOLING_REF
  process.env.FORK_SYNC_TOOLING_REF = tooling
  try {
    const report = await checkDrift(
      [
        definePatch({
          id: "github-vsix-test",
          title: "try-out",
          strategy: "add",
          intent: "x",
          targets: [".github/workflows/aie-publish-test.yml"],
          verify: [{ pattern: "publish_test", path: ".github/workflows/aie-publish-test.yml" }],
        }),
      ],
      root,
      { ref: base },
    )
    expect(report.missing).toEqual([])
    expect(report.ok).toBe(true)
  } finally {
    if (prev === undefined) delete process.env.FORK_SYNC_TOOLING_REF
    else process.env.FORK_SYNC_TOOLING_REF = prev
  }
})

test("docs are ignored: a marker in a *.md / specs / patches file is not uncovered", async () => {
  const root = gitTree({ "config/opencode.jsonc": "x", "specs/note.md": "uses @aie scope", "README.md": "@aie" })
  const p = definePatch({
    id: "c",
    title: "c",
    strategy: "add",
    intent: "x",
    targets: ["config/opencode.jsonc"],
    verify: [{ pattern: "x", path: "config/opencode.jsonc" }],
  })
  const report = await checkDrift([p], root, { ref: "HEAD" })
  expect(report.uncovered).toEqual([])
  expect(report.ok).toBe(true)
})
