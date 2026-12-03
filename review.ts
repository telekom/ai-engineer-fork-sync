#!/usr/bin/env bun
/**
 * Advisory AI review after fork-sync re-apply.
 * Writes review.md, echoes summary to job log, posts a pull request comment. Always exits 0 on findings.
 */
import { mkdirSync } from "fs"
import { join } from "path"
import { loadLocalEnv } from "./src/local-env"
import { aieRef, loadConfig, outDir } from "./src/config"
import { materializeReviewDiffs } from "./src/review-diff"
import { mergeUpstreamDeltaIntoScan, securityScan, securityScanFallbackReviews } from "./src/review-security-scan"
import { scanUpstreamDelta } from "./src/review-upstream-delta"
import {
  dispatchObjectiveReviewViaOpencode,
  dispatchSecurityFixViaOpencode,
  dispatchSecurityReviewViaOpencode,
} from "./src/dispatch-review"
import {
  extractAgentReport,
  howByIdFromReport,
  parseReviewReport,
  renderDeveloperRepliesArtifact,
  renderFallbackReview,
  renderReviewReport,
  renderSecurityDiscussionNote,
  summaryTableLines,
  type ObjectiveReview,
} from "./src/review-report"
import {
  collectSecurityDiscussionReplies,
  filterFixRequestedReplies,
  findOpenPullRequest,
  githubApiContext,
  listPullRequestDiscussions,
  upsertPullRequestComment,
  upsertSecurityDiscussions,
} from "./src/pr"
import { seedReviewAgentConfig } from "./src/review-agent-config"
import { log } from "./src/log"

loadLocalEnv()

const engineDir = import.meta.dir
const tree = process.env.FORK_SYNC_TREE ?? process.cwd()
const config = await loadConfig(tree)
const ref = aieRef(config)
const upstreamTag = process.env.UPSTREAM_TAG ?? "unknown"
const tagNoV = upstreamTag.replace(/^v/, "").replace(/^rust-v/, "")
const reviewBranch = process.env.REVIEW_BRANCH ?? `sync/${tagNoV}-aie`
const destDir = outDir()
mkdirSync(destDir, { recursive: true })

const reportPath = join(destDir, "report.md")
const report = await Bun.file(reportPath).text().catch(() => "")
const howById = howByIdFromReport(report)

const rulesPath = join(engineDir, "agent/fork-sync-review-rules.md")
materializeReviewDiffs({
  patches: config.patches,
  treeRoot: tree,
  outDir: destDir,
  upstreamTag,
  aieRef: ref,
  reviewBranch,
  howById,
  rulesPath,
  markers: config.markers,
})
log("review:diffs", "materialized", { dir: join(destDir, "diffs") })

const securityRulesPath = join(engineDir, "agent/fork-sync-security-rules.md")

await seedReviewAgentConfig(destDir, engineDir)

const github = githubApiContext()
let devReplies: ReturnType<typeof collectSecurityDiscussionReplies> = []
let fixReplies: ReturnType<typeof filterFixRequestedReplies> = []
if (github.ready) {
  const pr = await findOpenPullRequest({
    apiBase: github.apiBase,
    repository: github.repository,
    token: github.token,
    sourceBranch: reviewBranch,
  })
  if (pr) {
    const discussions = await listPullRequestDiscussions({
      apiBase: github.apiBase,
      repository: github.repository,
      token: github.token,
      pullNumber: pr.number,
    })
    devReplies = collectSecurityDiscussionReplies(discussions)
    await Bun.write(join(destDir, "review-dev-replies.md"), renderDeveloperRepliesArtifact(devReplies))
    fixReplies = filterFixRequestedReplies(devReplies)
  }
}

let securityScanResult = runSecurityScan()
log("review:security-scan", "done", { hits: JSON.stringify(scanHitCounts(securityScanResult)) })

const diffDir = join(destDir, "diffs")
if (fixReplies.length) {
  log("review:security-fix", `${fixReplies.length} developer fix request(s)`)
  try {
    const fixOutput = await dispatchSecurityFixViaOpencode(
      { treeRoot: tree, aieRef: ref, reviewBranch },
      fixReplies,
      await readSecurityInline(diffDir),
    )
    await Bun.write(join(destDir, "review-security-fix.raw.md"), fixOutput)
    securityScanResult = runSecurityScan()
    log("review:security-scan", "refreshed after security fix", { hits: JSON.stringify(scanHitCounts(securityScanResult)) })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    log("review:security-fix-failed", reason)
    await Bun.write(join(destDir, "review-security-fix.raw.md"), `# Security fix failed\n\n${reason}\n`)
  }
}

let objectives: ObjectiveReview[] = config.patches.map((patch) => ({
  id: patch.id,
  verdict: "needs-human" as const,
  summary: "Review did not complete",
}))
let security: ObjectiveReview[] = securityScanFallbackReviews(securityScanResult)
const agentParts: string[] = []

const securityInline = await readSecurityInline(diffDir)

try {
  const securityOutput = await dispatchSecurityReviewViaOpencode(
    { treeRoot: tree, aieRef: ref, reviewBranch },
    securityInline,
  )
  const securityReport = extractAgentReport(securityOutput)
  if (!securityReport) throw new Error("security review did not contain a Fork-sync review report")
  agentParts.push(securityReport)
  security = parseReviewReport(securityReport, config.patches).security
} catch (error) {
  const reason = error instanceof Error ? error.message : String(error)
  log("review:fallback", `security: ${reason}`)
  security = securityScanFallbackReviews(securityScanResult)
}

try {
  const objectiveOutput = await dispatchObjectiveReviewViaOpencode({ treeRoot: tree, aieRef: ref, reviewBranch })
  const objectiveReport = extractAgentReport(objectiveOutput)
  if (!objectiveReport) throw new Error("objective review did not contain a Fork-sync review report")
  agentParts.push(objectiveReport)
  objectives = parseReviewReport(objectiveReport, config.patches).objectives
} catch (error) {
  const reason = error instanceof Error ? error.message : String(error)
  log("review:fallback", `objectives: ${reason}`)
  const fallbackMd = renderFallbackReview({
    patches: config.patches,
    howById,
    aieRef: ref,
    reviewBranch,
    reason,
    forPr: false,
  })
  objectives = parseReviewReport(fallbackMd, config.patches).objectives
}

if (agentParts.length) {
  await Bun.write(join(destDir, "review-agent.raw.md"), agentParts.join("\n\n---\n\n"))
}

const artifactMd = renderReviewReport({ aieRef: ref, reviewBranch, objectives, security, forPr: false })
const prMd = renderReviewReport({
  aieRef: ref,
  reviewBranch,
  objectives,
  security,
  forPr: true,
  splitSecurityThreads: true,
})
const securityThreads = security
  .filter((check) => check.verdict !== "ok")
  .map((check) => ({
    checkId: check.id,
    body: renderSecurityDiscussionNote(check, { aieRef: ref, reviewBranch }),
  }))
if (securityThreads.length) {
  await Bun.write(
    join(destDir, "review-security-threads.md"),
    securityThreads.map((thread) => thread.body).join("\n\n---\n\n") + "\n",
  )
}
const reviewPath = join(destDir, "review.md")
await Bun.write(reviewPath, artifactMd)
await Bun.write(join(destDir, "review-pr.md"), prMd)
console.log(summaryTableLines(objectives, security).join("\n"))

if (!github.ready) {
  log("review:note-skip", "missing GITHUB_REPOSITORY or a token (PROJECT_ACCESS_TOKEN or GITHUB_TOKEN)")
  process.exit(0)
}

const pr = await findOpenPullRequest({
  apiBase: github.apiBase,
  repository: github.repository,
  token: github.token,
  sourceBranch: reviewBranch,
})
if (!pr) {
  log("review:note-skip", `no open pull request for ${reviewBranch}`)
  process.exit(0)
}

if (devReplies.length) {
  log("review:dev-replies", `${devReplies.length} reply(ies) on security threads`)
}

const note = await upsertPullRequestComment({
  apiBase: github.apiBase,
  repository: github.repository,
  token: github.token,
  pullNumber: pr.number,
  body: prMd,
})

let threadCount = 0
let posted: { checkId: string; discussionId: string; created: boolean }[] = []
if (securityThreads.length) {
  posted = await upsertSecurityDiscussions({
    apiBase: github.apiBase,
    repository: github.repository,
    token: github.token,
    pullNumber: pr.number,
    threads: securityThreads,
  })
  threadCount = posted.length
  log("review:security-threads", `${threadCount} discussion(s)`)
}

await Bun.write(
  join(destDir, "review-pr-url.txt"),
  `${note.html_url ?? pr.html_url}\n${posted.map((thread) => `${pr.html_url}#discussion_r${thread.discussionId}`).join("\n")}\n`,
)
log("review:note", pr.html_url)
console.log(`Review posted to pull request: ${pr.html_url}`)
if (threadCount) console.log(`Security threads: ${threadCount}`)
process.exit(0)

function runSecurityScan() {
  const scan = securityScan({
    treeRoot: tree,
    outDir: destDir,
    allowlistHosts: config.securityAllowlistHosts,
    rulesPath: securityRulesPath,
  })
  const delta = scanUpstreamDelta({
    repoRoot: tree,
    aieRef: ref,
    upstreamTag,
    allowlistHosts: config.securityAllowlistHosts,
    outDir: destDir,
  })
  return mergeUpstreamDeltaIntoScan(scan, delta.hits, {
    outDir: destDir,
    rulesPath: securityRulesPath,
    baselineMissing: delta.baselineMissing,
    previousTag: delta.previousTag,
    currentTag: delta.currentTag,
  })
}

function scanHitCounts(result: ReturnType<typeof runSecurityScan>) {
  return Object.fromEntries(Object.entries(result.hitsByCheck).map(([id, hits]) => [id, hits.length]))
}

async function readSecurityInline(dir: string) {
  return {
    rules: await Bun.file(join(dir, "security-rules.md")).text(),
    hits: await Bun.file(join(dir, "security-hits-agent.md")).text(),
    allowlist: await Bun.file(join(dir, "security-allowlist.md")).text(),
  }
}
