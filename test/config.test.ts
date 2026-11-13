import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { loadConfig } from "../src/config"
import { definePatch } from "../src/patch"

test("loadConfig reads config.ts from the consumer tree", async () => {
  const root = mkdtempSync(join(tmpdir(), "fork-sync-config-"))
  const dir = join(root, "script/fork-sync")
  mkdirSync(dir, { recursive: true })
  const catalog = join(dir, "catalog.mjs")
  writeFileSync(
    catalog,
    `export const config = ${JSON.stringify({
      packageName: "@aie/demo",
      defaultAieRef: "v1.0.0-aie",
      patches: [
        definePatch({
          id: "demo",
          title: "Demo",
          strategy: "add",
          intent: "x",
          targets: ["a.ts"],
          verify: [{ pattern: "X", path: "a.ts" }],
        }),
      ],
    })}\n`,
  )
  const prev = process.env.FORK_SYNC_CONFIG
  process.env.FORK_SYNC_CONFIG = catalog
  const loaded = await loadConfig(root)
  if (prev === undefined) delete process.env.FORK_SYNC_CONFIG
  else process.env.FORK_SYNC_CONFIG = prev
  expect(loaded.packageName).toBe("@aie/demo")
  expect(loaded.npmScope).toBe("@aie")
  expect(loaded.installKind).toBe("npm")
  expect(loaded.defaultAieRef).toBe("v1.0.0-aie")
  expect(loaded.patches[0]?.id).toBe("demo")
})

test("loadConfig falls back to PATCHES export plus FORK_SYNC_PACKAGE_NAME", async () => {
  const root = mkdtempSync(join(tmpdir(), "fork-sync-patches-"))
  const dir = join(root, "script/fork-sync/src")
  mkdirSync(dir, { recursive: true })
  const patches = join(dir, "patches.mjs")
  writeFileSync(
    patches,
    `export const PATCHES = ${JSON.stringify([
      definePatch({
        id: "legacy",
        title: "Legacy",
        strategy: "removal",
        intent: "x",
        targets: ["gone.ts"],
        verify: [{ pattern: "legacy", path: "gone.ts", expect: "absent" }],
      }),
    ])}\n`,
  )
  const prevConfig = process.env.FORK_SYNC_CONFIG
  const prevPkg = process.env.FORK_SYNC_PACKAGE_NAME
  process.env.FORK_SYNC_CONFIG = patches
  process.env.FORK_SYNC_PACKAGE_NAME = "@aie/other"
  const loaded = await loadConfig(root)
  if (prevConfig === undefined) delete process.env.FORK_SYNC_CONFIG
  else process.env.FORK_SYNC_CONFIG = prevConfig
  if (prevPkg === undefined) delete process.env.FORK_SYNC_PACKAGE_NAME
  else process.env.FORK_SYNC_PACKAGE_NAME = prevPkg
  expect(loaded.packageName).toBe("@aie/other")
  expect(loaded.patches[0]?.id).toBe("legacy")
})
