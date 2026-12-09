import type { ReapplyResult } from "./reapply"
import type { DriftReport } from "./drift"

export type ReportInput = { tag: string; drift: DriftReport; results: ReapplyResult[] }

export function renderReport({ tag, drift, results }: ReportInput): string {
  const okCount = results.filter((r) => r.status === "ok").length
  const lines: string[] = []
  lines.push(`# Fork-Sync Re-Apply Report — ${tag}`, "")
  lines.push(`**Patches re-applied:** ${okCount}/${results.length} ok`, "")
  const fallbacks = results.filter((r) => r.how === "fallback")
  lines.push("| Patch | Strategy | How | Status |", "| --- | --- | --- | --- |")
  for (const r of results) lines.push(`| ${r.id} | ${r.strategy} | ${r.how} | ${r.status} |`)
  if (fallbacks.length) {
    lines.push("", "## Agent fallbacks (not silent)", "")
    lines.push("These `modify` patches were **not** rewritten by the agent.")
    lines.push("The last shipped AIE file was copied instead. Review them.")
    for (const r of fallbacks) lines.push(`- \`${r.id}\``)
  }
  lines.push("", "## Drift", "")
  lines.push(`- status: ${drift.ok ? "ok" : "ATTENTION"}`)
  for (const m of drift.missing) lines.push(`- missing pattern: \`${m.pattern}\` (patch ${m.id})`)
  for (const u of drift.uncovered) lines.push(`- uncovered marker \`${u.marker}\` in \`${u.file}\``)
  lines.push("", "## Next step", "")
  lines.push("CI force-pushes the sync branch and opens a draft pull request. It does not create tags.")
  lines.push("Do not create `vX.Y.Z-aie` until testers are happy.")
  return lines.join("\n") + "\n"
}
