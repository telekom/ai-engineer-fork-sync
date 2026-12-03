#!/usr/bin/env bun
/**
 * Conformity gate: verify every patch's grep checks on FORK_SYNC_TREE.
 * Does not re-apply patches, does not run package tests, does not tag releases.
 *
 *   FORK_SYNC_TREE=/path/to/fork bun run check-conformity.ts
 *   FORK_SYNC_CHECK_DRIFT=1 AIE_REF=vX.Y.Z-aie bun run check-conformity.ts
 */
import { mkdirSync } from "fs"
import { join } from "path"
import { loadLocalEnv } from "./src/local-env"
import { aieRef, loadConfig, outDir } from "./src/config"
import { runVerify, type VerifyResult } from "./src/verify"
import { checkDrift } from "./src/drift"
import { log } from "./src/log"

loadLocalEnv()

const tree = process.env.FORK_SYNC_TREE ?? process.cwd()
const config = await loadConfig(tree)
const checkDriftFlag = process.env.FORK_SYNC_CHECK_DRIFT === "1"
const ref = aieRef(config)

const destDir = outDir()
mkdirSync(destDir, { recursive: true })

log("conformity:start", "", {
  tree,
  package: config.packageName,
  patches: config.patches.length,
  drift: checkDriftFlag ? ref : "off",
})

const results: VerifyResult[] = []
for (const patch of config.patches) {
  results.push(await runVerify(patch, tree))
}

const lines: string[] = []
lines.push(`# AIE conformity report`)
lines.push(``)
lines.push(`Tree: \`${tree}\``)
lines.push(`Package: \`${config.packageName}\``)
lines.push(``)
lines.push(`| Patch | Strategy | Status |`)
lines.push(`| --- | --- | --- |`)
for (const r of results) {
  const patch = config.patches.find((p) => p.id === r.id)!
  lines.push(`| ${r.id} | ${patch.strategy} | ${r.ok ? "ok" : "FAIL"} |`)
  if (!r.ok) {
    for (const c of r.checks.filter((x) => !x.ok)) {
      lines.push(
        `| ↳ | | expect \`${c.check.expect}\` \`${c.check.pattern}\` in \`${c.check.path}\` |`,
      )
    }
  }
}

const verifyOk = results.every((r) => r.ok)
lines.push(``)
lines.push(`Verify: **${results.filter((r) => r.ok).length}/${results.length} ok**`)

let driftOk = true
if (checkDriftFlag) {
  const drift = await checkDrift(config.patches, tree, { ref, markers: config.markers })
  driftOk = drift.ok
  lines.push(``)
  lines.push(`## Drift vs \`${ref}\``)
  lines.push(drift.ok ? "ok" : "FAIL")
  if (drift.missing.length) {
    lines.push(``)
    lines.push(`Missing present-patterns:`)
    for (const m of drift.missing) lines.push(`- \`${m.id}\`: \`${m.pattern}\` in \`${m.path}\``)
  }
  if (drift.uncovered.length) {
    lines.push(``)
    lines.push(`Uncovered markers:`)
    for (const u of drift.uncovered) lines.push(`- \`${u.marker}\` in \`${u.file}\``)
  }
}

const md = lines.join("\n") + "\n"
await Bun.write(join(destDir, "conformity.md"), md)
console.log(md)

if (!verifyOk || !driftOk) {
  log("conformity:end", "FAIL")
  console.error("conformity: FAIL — branch is not AIE-conformant")
  process.exit(1)
}
log("conformity:end", "PASS")
console.log("conformity: PASS")
process.exit(0)
