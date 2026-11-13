import { join } from "path"
import { log } from "./log"
import type { Patch, VerifyCheck } from "./patch"

export type CheckResult = { check: VerifyCheck; ok: boolean }
export type VerifyResult = { id: string; ok: boolean; checks: CheckResult[] }

async function runGrep(c: VerifyCheck, treeRoot: string): Promise<boolean> {
  const file = Bun.file(join(treeRoot, c.path))
  if (!(await file.exists())) return c.expect === "absent"
  const hay = await file.text()
  const present = hay.includes(c.pattern)
  return c.expect === "absent" ? !present : present
}

export async function runVerify(patch: Patch, treeRoot: string): Promise<VerifyResult> {
  const checks: CheckResult[] = []
  for (const check of patch.verify) {
    const ok = await runGrep(check, treeRoot)
    checks.push({ check, ok })
    log("verify", patch.id, {
      expect: check.expect,
      ok: ok ? "pass" : "fail",
      path: check.path,
      pattern: check.pattern,
    })
  }
  return { id: patch.id, ok: checks.every((c) => c.ok), checks }
}
