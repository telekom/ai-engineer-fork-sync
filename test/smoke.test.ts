import { test, expect } from "bun:test"
import { mkdtempSync, writeFileSync } from "fs"
import { execSync } from "child_process"
import { tmpdir } from "os"
import { join } from "path"
import { reapplyAll } from "../src/reapply"
import { renderReport } from "../src/report"
import { checkDrift } from "../src/drift"
import { definePatch } from "../src/patch"

test("end-to-end compose with fake deps produces a report", async () => {
  const root = mkdtempSync(join(tmpdir(), "smoke-"))
  writeFileSync(join(root, "a.ts"), "const u = 'aie-strive'\n")
  execSync("git init -q && git add -A && git -c user.email=a@b -c user.name=a commit -qm x", { cwd: root })
  const p = definePatch({
    id: "binary-launcher-aie",
    title: "p",
    strategy: "modify",
    intent: "x",
    targets: ["a.ts"],
    verify: [{ pattern: "aie-strive", path: "a.ts" }],
  })
  const results = await reapplyAll([p], root, { dispatchModify: async () => {}, materializeAdd: async () => {} })
  const drift = await checkDrift([p], root, { ref: "HEAD" })
  const md = renderReport({ tag: "vTEST", drift, results })
  expect(md).toContain("1/1 ok")
})
