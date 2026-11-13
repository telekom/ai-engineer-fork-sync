import type { Patch } from "./patch"
import type { ReapplyHow } from "./reapply"
import { REVIEW_NOTE_MARKER, securityDiscussionMarker } from "./pr"
import { SECURITY_CHECK_IDS, type SecurityScanResult, securityScanFallbackReviews } from "./review-security-scan"

export type ReviewVerdict = "ok" | "risk" | "needs-human"

export type ObjectiveReview = {
  id: string
  verdict: ReviewVerdict
  summary: string
  rules?: string
  problem?: string
  evidence?: string
  fix?: string
  /** Legacy / agent-verbose fields kept for artifact detail */
  whatChanged?: string
  whyBad?: string
  suggestedAction?: string
}

export type ParsedReviewReport = {
  objectives: ObjectiveReview[]
  security: ObjectiveReview[]
}

const VERDICT_ORDER: ReviewVerdict[] = ["needs-human", "risk", "ok"]

export { REVIEW_NOTE_MARKER } from "./pr"
export { SECURITY_CHECK_IDS } from "./review-security-scan"

export function extractAgentReport(output: string) {
  const fenced = output.match(/```(?:md|markdown)?\s*\n([\s\S]*?)```/g)
  if (fenced?.length) {
    const last = fenced[fenced.length - 1]?.match(/```(?:md|markdown)?\s*\n([\s\S]*?)```/)
    if (last?.[1]?.includes("# Fork-sync review")) return last[1].trim() + "\n"
  }
  const start = output.indexOf("# Fork-sync review")
  if (start >= 0) return output.slice(start).trim() + "\n"
  return ""
}

function firstLine(text?: string) {
  return text?.split("\n").map((line) => line.trim()).find(Boolean) ?? ""
}

function trimSummary(text: string, max = 140) {
  const line = firstLine(text)
  if (line.length <= max) return line
  return `${line.slice(0, max - 1).trim()}…`
}

function parseField(section: string, names: string[]) {
  for (const name of names) {
    const match = section.match(new RegExp(`\\*\\*${name}:\\*\\*\\s*([\\s\\S]*?)(?=\\n\\*\\*|\\n## |\\n### |$)`, "i"))
    if (match?.[1]?.trim()) return match[1].trim()
  }
  return undefined
}

function normalizeSummary(objective: ObjectiveReview) {
  if (objective.summary.trim() && !/^review manually/i.test(objective.summary)) {
    return trimSummary(objective.summary)
  }
  if (objective.verdict === "ok") {
    return trimSummary(objective.whatChanged || objective.problem || "—") || "—"
  }
  return (
    trimSummary(objective.problem || objective.whyBad || objective.whatChanged || objective.suggestedAction || "") ||
    "Review required"
  )
}

function parseTableRows(section: string, skipIds: Set<string>) {
  const byId = new Map<string, ObjectiveReview>()
  const tableRows = [...section.matchAll(/^\|\s*([^|]+?)\s*\|\s*(ok|risk|needs-human)\s*\|\s*([^|]*)\|/gim)]
  for (const row of tableRows) {
    const id = row[1]?.trim()
    const verdict = row[2]?.toLowerCase() as ReviewVerdict
    const summary = row[3]?.trim() || ""
    if (!id || skipIds.has(id)) continue
    byId.set(id, { id, verdict, summary: summary || "—" })
  }
  return byId
}

function parseAttentionSections(section: string, byId: Map<string, ObjectiveReview>) {
  const attentionSections = section.split(/^###\s+`/m).slice(1)
  const legacySections = section.split(/^## Objective:\s*/m).slice(1)
  for (const block of attentionSections) {
    const id = block.split("`", 1)[0]?.trim()
    if (!id) continue
    byId.set(id, parseObjectiveSection(id, block))
  }
  for (const block of legacySections) {
    const id = block.split("\n", 1)[0]?.trim()
    if (!id || byId.has(id)) continue
    byId.set(id, parseObjectiveSection(id, block))
  }
  const passedRows = [...section.matchAll(/^-\s+\*\*([^*]+)\*\*\s*[—-]\s*(.+)$/gm)]
  for (const row of passedRows) {
    const id = row[1]?.trim()
    const summary = row[2]?.trim()
    if (!id || !summary) continue
    const existing = byId.get(id)
    if (existing) {
      if (!existing.summary || existing.summary === "—") existing.summary = summary
      continue
    }
    byId.set(id, { id, verdict: "ok", summary })
  }
}

function parseIds(ids: readonly string[], byId: Map<string, ObjectiveReview>, fallback: (id: string) => ObjectiveReview) {
  return ids.map((id) => {
    const objective = byId.get(id) ?? fallback(id)
    objective.summary = normalizeSummary(objective)
    return objective
  })
}

function splitReviewSections(markdown: string) {
  const securityStart = markdown.indexOf("## Security checks")
  const objectiveTable = markdown.indexOf("| Objective | Verdict | Summary |")
  const securityTableEnd = objectiveTable >= 0 ? objectiveTable : markdown.length
  const securitySection =
    securityStart >= 0 ? markdown.slice(securityStart, securityTableEnd) : ""
  const objectiveSection = objectiveTable >= 0 ? markdown.slice(objectiveTable) : markdown
  return { securitySection, objectiveSection, body: markdown }
}

export function parseSecurityReport(markdown: string) {
  const { securitySection, body } = splitReviewSections(markdown)
  const skipTable = new Set(["Objective", "Check", "---"])
  const securityById = parseTableRows(securitySection, skipTable)
  parseAttentionSections(body, securityById)
  return parseIds(SECURITY_CHECK_IDS, securityById, fallbackSecurityCheck)
}

export function parseObjectiveReport(markdown: string, patches: Patch[]) {
  const { objectiveSection, body } = splitReviewSections(markdown)
  const skipTable = new Set(["Objective", "Check", "---"])
  const objectiveById = parseTableRows(objectiveSection, skipTable)
  parseAttentionSections(body, objectiveById)
  return parseIds(
    patches.map((patch) => patch.id),
    objectiveById,
    fallbackObjective,
  )
}

export function parseReviewReport(markdown: string, patches: Patch[]): ParsedReviewReport {
  return {
    security: parseSecurityReport(markdown),
    objectives: parseObjectiveReport(markdown, patches),
  }
}

function parseObjectiveSection(id: string, section: string): ObjectiveReview {
  const verdict =
    (section.match(/—\s*(ok|risk|needs-human)/i)?.[1]?.toLowerCase() as ReviewVerdict | undefined) ||
    (section.match(/\*\*Verdict:\*\*\s*(ok|risk|needs-human)/i)?.[1]?.toLowerCase() as ReviewVerdict | undefined) ||
    "needs-human"
  return {
    id,
    verdict,
    summary: "",
    rules: parseField(section, ["Rules"]),
    problem: parseField(section, ["Problem"]),
    evidence: parseField(section, ["Evidence"]),
    fix: parseField(section, ["Fix", "Suggested action", "Suggested Action"]),
    whatChanged: parseField(section, ["What changed", "What Changed"]),
    whyBad: parseField(section, ["Why it is bad", "Why it is bad"]),
    suggestedAction: parseField(section, ["Suggested action", "Suggested Action", "Fix"]),
  }
}

function fallbackObjective(id: string): ObjectiveReview {
  return {
    id,
    verdict: "needs-human",
    summary: "Review manually — agent report missing this Objective",
  }
}

function fallbackSecurityCheck(id: string): ObjectiveReview {
  return {
    id,
    verdict: "needs-human",
    summary: "Review manually — agent report missing this security check",
  }
}

function renderAttentionBlock(objective: ObjectiveReview, includeVerbose: boolean) {
  const lines = [`### \`${objective.id}\` — ${objective.verdict}`, ""]
  const rules = objective.rules || extractRules(objective.whyBad)
  const problem = objective.problem || objective.whyBad || objective.whatChanged
  const evidence = objective.evidence
  const fix = objective.fix || objective.suggestedAction

  if (rules) lines.push(`**Rules:** ${rules}`, "")
  if (problem) lines.push(`**Problem:** ${problem}`, "")
  if (evidence) {
    lines.push("**Evidence:**", evidence.startsWith("-") ? evidence : `- ${evidence}`, "")
  } else if (includeVerbose && objective.whatChanged) {
    lines.push("**Evidence:**", `- ${firstLine(objective.whatChanged)}`, "")
  }
  if (fix) {
    lines.push("**Fix:**", fix.startsWith("1.") || fix.startsWith("-") ? fix : `1. ${fix}`, "")
  }
  if (includeVerbose) {
    if (objective.whatChanged && !problem?.includes(objective.whatChanged.slice(0, 40))) {
      lines.push("<details>", "<summary>Full agent detail</summary>", "", objective.whatChanged, "", "</details>", "")
    }
  }
  return lines.join("\n").trim()
}

function extractRules(text?: string) {
  if (!text) return undefined
  const rules = [...text.matchAll(/\b(?:R(?:10|[1-9])|S(?:10|[1-9]))\b/g)].map((match) => match[0])
  return rules.length ? [...new Set(rules)].join(", ") : undefined
}

function renderPassedSection(label: string, passed: ObjectiveReview[], forPr: boolean) {
  const lines: string[] = []
  if (!passed.length) return lines
  if (forPr) {
    lines.push(
      "<details>",
      `<summary>Passed (${passed.length} ${label})</summary>`,
      "",
    )
    for (const item of passed) lines.push(`- **${item.id}** — ${item.summary || "—"}`)
    lines.push("", "</details>", "")
    return lines
  }
  lines.push(`## Passed ${label}`, "")
  for (const item of passed) lines.push(`- **${item.id}** — ${item.summary || "—"}`)
  lines.push("")
  return lines
}

export function renderSecurityDiscussionNote(
  check: ObjectiveReview,
  opts: { aieRef: string; reviewBranch: string },
) {
  const normalized = { ...check, summary: normalizeSummary(check) }
  const lines = [
    securityDiscussionMarker(check.id),
    "",
    `## Security check \`${check.id}\` — ${check.verdict}`,
    "",
  ]
  if (normalized.rules) lines.push(`**Rules:** ${normalized.rules}`, "")
  if (normalized.problem) lines.push(`**Problem:** ${normalized.problem}`, "")
  if (normalized.evidence) {
    lines.push("**Evidence:**", normalized.evidence.startsWith("-") ? normalized.evidence : `- ${normalized.evidence}`, "")
  }
  if (normalized.fix) {
    lines.push("**Fix:**", normalized.fix.startsWith("1.") || normalized.fix.startsWith("-") ? normalized.fix : `1. ${normalized.fix}`, "")
  }
  lines.push(
    "---",
    "",
    "Reply on **this thread** when you want a follow-up fix (`fix`, `please fix`, or describe the change).",
    "Re-run **`fork-sync-review`** after updating the branch; a future pass can read thread replies and apply approved fixes.",
    "",
    `Context: ${opts.aieRef} → ${opts.reviewBranch}`,
  )
  return lines.join("\n")
}

export function renderDeveloperRepliesArtifact(
  replies: { checkId: string; author: string; body: string }[],
) {
  if (!replies.length) return "# Developer replies on security threads\n\n(none)\n"
  const lines = ["# Developer replies on security threads", ""]
  for (const reply of replies) {
    lines.push(`## ${reply.checkId} (@${reply.author})`, "", reply.body, "")
  }
  return `${lines.join("\n").trim()}\n`
}

export function renderReviewReport(opts: {
  aieRef: string
  reviewBranch: string
  objectives: ObjectiveReview[]
  security: ObjectiveReview[]
  agentFailed?: string
  /** Pull request comment: compact. Artifact: include verbose agent fields under attention items. */
  forPr?: boolean
  /** Pull request only: post each failing security check as its own review thread. */
  splitSecurityThreads?: boolean
}) {
  const forPr = opts.forPr !== false
  const splitSecurityThreads = forPr && opts.splitSecurityThreads === true
  const objectives = opts.objectives.map((objective) => ({
    ...objective,
    summary: normalizeSummary(objective),
  }))
  const security = opts.security.map((check) => ({
    ...check,
    summary: normalizeSummary(check),
  }))
  const securityAttention = security.filter((item) => item.verdict !== "ok")
  const objectiveAttention = objectives.filter((item) => item.verdict !== "ok")
  const attention = splitSecurityThreads ? objectiveAttention : [...securityAttention, ...objectiveAttention]
  const passedSecurity = security.filter((item) => item.verdict === "ok")
  const passedObjectives = objectives.filter((item) => item.verdict === "ok")

  const lines = [
    `# Fork-sync review — ${opts.aieRef} → ${opts.reviewBranch}`,
    "",
    REVIEW_NOTE_MARKER,
    "",
    "## Security checks",
    "",
    "| Check | Verdict | Summary |",
    "| --- | --- | --- |",
    ...security.map(
      (item) => `| ${item.id} | ${item.verdict} | ${item.summary.replace(/\|/g, "\\|") || "—"} |`,
    ),
    "",
  ]

  if (splitSecurityThreads && securityAttention.length) {
    lines.push(
      `> Failing security checks (${securityAttention.length}) are posted as **separate pull request review threads** — reply on a thread to request a fix.`,
      "",
    )
  }

  lines.push(
    "| Objective | Verdict | Summary |",
    "| --- | --- | --- |",
    ...objectives.map(
      (item) => `| ${item.id} | ${item.verdict} | ${item.summary.replace(/\|/g, "\\|") || "—"} |`,
    ),
    "",
  )

  if (opts.agentFailed) {
    lines.push(`> Review agent failed: ${opts.agentFailed}`, "")
  }

  if (attention.length) {
    lines.push("## Needs attention", "")
    for (const item of attention) {
      lines.push(renderAttentionBlock(item, !forPr), "")
    }
  }

  lines.push(...renderPassedSection("security checks", passedSecurity, forPr))
  lines.push(...renderPassedSection("objectives", passedObjectives, forPr))

  return `${lines.join("\n").trim()}\n`
}

export function renderFallbackReview(opts: {
  patches: Patch[]
  howById: Map<string, ReapplyHow>
  aieRef: string
  reviewBranch: string
  reason: string
  securityScan?: SecurityScanResult
  forPr?: boolean
}) {
  const objectives = opts.patches.map((patch) => {
    const how = opts.howById.get(patch.id)
    if (how === "fallback") {
      return {
        id: patch.id,
        verdict: "needs-human" as const,
        summary: "Fallback copied last AIE file onto new upstream",
        rules: "R2",
        problem: "Last AIE file was copied (fallback), not an in-place edit of current upstream.",
        evidence: `- Catalog how: fallback`,
        fix: "Re-run modify with AIE_API_KEY, or hand-edit the current upstream file.",
      }
    }
    return {
      id: patch.id,
      verdict: "needs-human" as const,
      summary: "AI review did not run",
      problem: opts.reason,
      fix: "Inspect script/fork-sync/out/diffs/ and re-run fork-sync-review.",
    }
  })
  const security = opts.securityScan ? securityScanFallbackReviews(opts.securityScan) : SECURITY_CHECK_IDS.map(fallbackSecurityCheck)
  return renderReviewReport({
    aieRef: opts.aieRef,
    reviewBranch: opts.reviewBranch,
    objectives,
    security,
    agentFailed: opts.reason,
    forPr: opts.forPr,
  })
}

export function worstVerdict(items: ObjectiveReview[]) {
  for (const verdict of VERDICT_ORDER) {
    if (items.some((item) => item.verdict === verdict)) return verdict
  }
  return "ok" as const
}

export function summaryTableLines(objectives: ObjectiveReview[], security: ObjectiveReview[]) {
  return [
    "----- fork-sync review summary -----",
    "| Check / Objective | Verdict | Summary |",
    "| --- | --- | --- |",
    ...security.map(
      (item) => `| ${item.id} | ${item.verdict} | ${normalizeSummary(item).replace(/\|/g, "\\|") || "—"} |`,
    ),
    ...objectives.map(
      (item) => `| ${item.id} | ${item.verdict} | ${normalizeSummary(item).replace(/\|/g, "\\|") || "—"} |`,
    ),
    "----------------------------------",
  ]
}

export function howByIdFromReport(report: string) {
  const howById = new Map<string, ReapplyHow>()
  for (const line of report.split("\n")) {
    const match = line.match(/^\| (\S+) \| \S+ \| (\S+) \| \S+ \|/)
    const id = match?.[1]
    const how = match?.[2]
    if (id && how && id !== "Patch" && id !== "---") howById.set(id, how as ReapplyHow)
  }
  return howById
}
