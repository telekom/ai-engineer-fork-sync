#!/usr/bin/env bun
/**
 * After a successful re-apply: write the pull request body and create/update the GitHub pull request.
 * Does not tag releases. The workflow tags vX.Y.Z-test separately.
 */
import { mkdirSync } from "fs"
import { join } from "path"
import { loadLocalEnv } from "./src/local-env"
import { aieRef, loadConfig, outDir } from "./src/config"
import { githubApiContext, githubServerHost, renderPr, upsertPullRequest } from "./src/pr"
import { log } from "./src/log"
import type { ReapplyHow, ReapplyResult } from "./src/reapply"

loadLocalEnv()

const destDir = outDir()
mkdirSync(destDir, { recursive: true })

const tree = process.env.FORK_SYNC_TREE ?? process.cwd()
const config = await loadConfig(tree)
const upstreamTag = process.env.UPSTREAM_TAG ?? ""
const tagNoV = upstreamTag.replace(/^v/, "")
const testTag = process.env.TEST_TAG ?? `v${tagNoV}-test`
const reviewBranch = process.env.REVIEW_BRANCH ?? `sync/${tagNoV}-aie`
const targetBranch = process.env.PR_TARGET_BRANCH ?? config.targetBranch
const ref = aieRef(config)
const model = process.env.FORK_SYNC_CHEAP_MODEL?.trim() || "(config default)"
const actor = process.env.GITHUB_ACTOR || process.env.USER || "ci"
const conformity = process.env.CONFORMITY === "FAIL" ? "FAIL" : "PASS"
const github = githubApiContext()
const registryHost = process.env.NPM_REGISTRY_HOST ?? "npm.pkg.github.com"
const serverHost = githubServerHost()

const howById = new Map<string, ReapplyHow>()
const report = await Bun.file(join(destDir, "report.md")).text().catch(() => "")
for (const line of report.split("\n")) {
  const match = line.match(/^\| (\S+) \| \S+ \| (\S+) \| \S+ \|/)
  const id = match?.[1]
  const how = match?.[2]
  if (id && how && id !== "Patch" && id !== "---") howById.set(id, how as ReapplyHow)
}

const results: ReapplyResult[] = config.patches.map((p) => ({
  id: p.id,
  strategy: p.strategy,
  status: "ok",
  how: howById.get(p.id) ?? (p.strategy === "modify" ? "fallback" : p.strategy === "removal" ? "removal" : "checkout"),
  verify: { id: p.id, ok: true, checks: [] },
}))

const pr = renderPr({
  upstreamTag,
  testTag,
  reviewBranch,
  targetBranch,
  aieRef: ref,
  model,
  actor,
  results,
  conformity,
  repository: github.repository,
  registryHost,
  serverHost,
  packageName: config.packageName,
  npmScope: config.npmScope,
  installKind: config.installKind,
  genericPackage: config.genericPackage,
  installNotes: config.installNotes,
  installCommands: config.installCommands,
})

await Bun.write(join(destDir, "pr.md"), `# ${pr.title}\n\n${pr.body}`)
log("pr:written", pr.title)

if (!github.ready) {
  log("pr:skip", "missing GITHUB_REPOSITORY or a token (PROJECT_ACCESS_TOKEN or GITHUB_TOKEN)")
  process.exit(0)
}

const saved = await upsertPullRequest({
  apiBase: github.apiBase,
  repository: github.repository,
  token: github.token,
  sourceBranch: reviewBranch,
  targetBranch,
  title: pr.title,
  body: pr.body,
})
await Bun.write(join(destDir, "pr-url.txt"), `${saved.html_url}\n`)
log("pr:upsert", saved.html_url, { number: saved.number })
console.log(`Pull request: ${saved.html_url}`)
