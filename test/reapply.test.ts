import { test, expect } from "bun:test"
import { mkdtempSync, mkdirSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { reapplyAll, reapplyPatch } from "../src/reapply"
import { runVerify } from "../src/verify"
import { definePatch } from "../src/patch"

function fixture(contents: string): string {
  const root = mkdtempSync(join(tmpdir(), "forksync-"))
  mkdirSync(join(root, "sub"), { recursive: true })
  writeFileSync(join(root, "sub", "file.ts"), contents)
  return root
}

test("verify: present passes when found; absent passes when missing", async () => {
  const root = fixture("const x = 'aie-strive'\n")
  const patch = definePatch({
    id: "t",
    title: "t",
    strategy: "modify",
    intent: "x",
    targets: ["sub/file.ts"],
    verify: [
      { pattern: "aie-strive", path: "sub/file.ts" },
      { pattern: "desktop", path: "sub/file.ts", expect: "absent" },
    ],
  })
  const res = await runVerify(patch, root)
  expect(res.ok).toBe(true)
})

test("reapply: modify runs dispatchModify and verifies result", async () => {
  const root = mkdtempSync(join(tmpdir(), "reapply-"))
  const p = definePatch({
    id: "p",
    title: "p",
    strategy: "modify",
    intent: "x",
    targets: ["a.ts"],
    verify: [{ pattern: "DONE", path: "a.ts" }],
  })
  const res = await reapplyPatch(p, root, {
    dispatchModify: async () => writeFileSync(join(root, "a.ts"), "DONE\n"),
    materializeAdd: async () => {},
  })
  expect(res.status).toBe("ok")
})

test("reapply: modify falls back to materializeAdd when the agent throws", async () => {
  const root = mkdtempSync(join(tmpdir(), "reapply-"))
  const p = definePatch({
    id: "p",
    title: "p",
    strategy: "modify",
    intent: "x",
    targets: ["a.ts"],
    verify: [{ pattern: "DONE", path: "a.ts" }],
  })
  const res = await reapplyPatch(p, root, {
    dispatchModify: async () => {
      throw new Error("agent down")
    },
    materializeAdd: async () => writeFileSync(join(root, "a.ts"), "DONE\n"),
  })
  expect(res.status).toBe("ok")
  expect(res.how).toBe("fallback")
})

test("reapply: modify falls back when the agent exits ok but verify fails", async () => {
  const root = mkdtempSync(join(tmpdir(), "reapply-"))
  const p = definePatch({
    id: "p",
    title: "p",
    strategy: "modify",
    intent: "x",
    targets: ["a.ts"],
    verify: [{ pattern: "DONE", path: "a.ts" }],
  })
  const res = await reapplyPatch(p, root, {
    dispatchModify: async () => writeFileSync(join(root, "a.ts"), "WRONG TREE\n"),
    materializeAdd: async () => writeFileSync(join(root, "a.ts"), "DONE\n"),
  })
  expect(res.status).toBe("ok")
  expect(res.how).toBe("fallback")
})

test("reapply: add uses materializeAdd to fetch deterministic files", async () => {
  const root = mkdtempSync(join(tmpdir(), "reapply-"))
  const p = definePatch({
    id: "p",
    title: "p",
    strategy: "add",
    intent: "x",
    targets: ["a.ts"],
    verify: [{ pattern: "DONE", path: "a.ts" }],
  })
  const res = await reapplyPatch(p, root, {
    dispatchModify: async () => {},
    materializeAdd: async () => writeFileSync(join(root, "a.ts"), "DONE\n"),
  })
  expect(res.status).toBe("ok")
})

test("reapplyAll: modify patches run concurrently and preserve input order", async () => {
  const root = mkdtempSync(join(tmpdir(), "reapply-all-"))
  const patches = [
    definePatch({
      id: "add-first",
      title: "add-first",
      strategy: "add",
      intent: "x",
      targets: ["add.ts"],
      verify: [{ pattern: "DONE", path: "add.ts" }],
    }),
    definePatch({
      id: "modify-a",
      title: "modify-a",
      strategy: "modify",
      intent: "x",
      targets: ["a.ts"],
      verify: [{ pattern: "DONE", path: "a.ts" }],
    }),
    definePatch({
      id: "modify-b",
      title: "modify-b",
      strategy: "modify",
      intent: "x",
      targets: ["b.ts"],
      verify: [{ pattern: "DONE", path: "b.ts" }],
    }),
    definePatch({
      id: "removal-last",
      title: "removal-last",
      strategy: "removal",
      intent: "x",
      targets: ["gone.ts"],
      verify: [{ pattern: "legacy", path: "gone.ts", expect: "absent" }],
    }),
  ]
  const timeline: { id: string; event: "start" | "end"; t: number }[] = []
  const results = await reapplyAll(patches, root, {
    dispatchModify: async (patch) => {
      timeline.push({ id: patch.id, event: "start", t: Date.now() })
      await new Promise((resolve) => setTimeout(resolve, 50))
      const target = patch.targets[0]
      if (!target) throw new Error(`patch ${patch.id} has no targets`)
      writeFileSync(join(root, target), "DONE\n")
      timeline.push({ id: patch.id, event: "end", t: Date.now() })
    },
    materializeAdd: async (patch) => {
      const target = patch.targets[0]
      if (!target) throw new Error(`patch ${patch.id} has no targets`)
      writeFileSync(join(root, target), "DONE\n")
    },
  })
  expect(results.map((result) => result.id)).toEqual(patches.map((patch) => patch.id))
  const aStart = timeline.find((event) => event.id === "modify-a" && event.event === "start")!
  const aEnd = timeline.find((event) => event.id === "modify-a" && event.event === "end")!
  const bStart = timeline.find((event) => event.id === "modify-b" && event.event === "start")!
  const bEnd = timeline.find((event) => event.id === "modify-b" && event.event === "end")!
  expect(aStart.t < bEnd.t && bStart.t < aEnd.t).toBe(true)
})
