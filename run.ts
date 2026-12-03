#!/usr/bin/env bun
import { mkdirSync } from "fs"
import { join } from "path"
import { loadLocalEnv } from "./src/local-env"
import { aieRef, loadConfig, outDir } from "./src/config"
import { checkDrift } from "./src/drift"
import { reapplyAll, materializeViaGit } from "./src/reapply"
import { renderReport } from "./src/report"
import { dispatchViaOpencode } from "./src/dispatch-opencode"
import { applyLangfuseEnv } from "./src/langfuse"
import { withAgentModels, withOtel } from "./src/agent-config"
import { log, secretStatus } from "./src/log"
import { seedOpencodeHome } from "./src/opencode-home"

loadLocalEnv()

const tag = process.env.UPSTREAM_TAG ?? "unknown"
const reapplyTree = process.env.FORK_SYNC_TREE ?? process.cwd()
const config = await loadConfig(reapplyTree)
const ref = aieRef(config)
const model = process.env.FORK_SYNC_CHEAP_MODEL?.trim() || "(config default)"
const langfuse = applyLangfuseEnv()
const opencodeHome = seedOpencodeHome()
if (!process.env.FORK_SYNC_NPM_SCOPE?.trim()) process.env.FORK_SYNC_NPM_SCOPE = config.npmScope

const destDir = outDir()
mkdirSync(destDir, { recursive: true })

const bundledConfig = join(import.meta.dir, "agent-opencode.jsonc")
if (await Bun.file(bundledConfig).exists()) {
  const chosen = process.env.FORK_SYNC_CHEAP_MODEL?.trim()
  const text = withOtel(withAgentModels(await Bun.file(bundledConfig).text(), chosen), langfuse.configured)
  const dest = join(destDir, "agent-opencode.jsonc")
  await Bun.write(dest, text)
  // Keep agent config out of the consumer tree. Kilocode (and other OpenCode
  // forks) already have .opencode/opencode.jsonc; writing over it, or pointing
  // OPENCODE_CONFIG_DIR at that folder, merges their plugins/providers and
  // crashes the public CLI.
  const isolatedDir = join(destDir, "agent-config")
  mkdirSync(join(isolatedDir, "agent"), { recursive: true })
  await Bun.write(join(isolatedDir, "opencode.jsonc"), text)
  const agentMd = join(import.meta.dir, "agent/fork-sync-reapply.md")
  if (await Bun.file(agentMd).exists()) {
    await Bun.write(join(isolatedDir, "agent/fork-sync-reapply.md"), await Bun.file(agentMd).text())
  }
  if (!process.env.OPENCODE_CONFIG?.trim()) process.env.OPENCODE_CONFIG = dest
  if (!process.env.OPENCODE_CONFIG_DIR?.trim()) process.env.OPENCODE_CONFIG_DIR = isolatedDir
  if (!process.env.OPENCODE_DISABLE_PROJECT_CONFIG?.trim()) process.env.OPENCODE_DISABLE_PROJECT_CONFIG = "1"
}

log("run:start", "", {
  tag,
  tree: reapplyTree,
  aie_ref: ref,
  model,
  package: config.packageName,
  patches: config.patches.length,
  actor: process.env.GITHUB_ACTOR || process.env.USER || "local",
  run: process.env.GITHUB_RUN_ID,
  job: process.env.GITHUB_JOB,
})
log("langfuse", langfuse.configured ? "otel on" : "otel off", {
  reason: langfuse.reason,
  protocol: langfuse.configured ? "http/protobuf" : undefined,
  endpoint: langfuse.endpoint,
  traces: langfuse.tracesEndpoint,
  secret: secretStatus("LANGFUSE_SECRET_KEY"),
  public: secretStatus("LANGFUSE_PUBLIC_KEY"),
  aie_key: secretStatus("AIE_API_KEY"),
  opencode_config: process.env.OPENCODE_CONFIG ?? "missing",
  opencode_config_dir: process.env.OPENCODE_CONFIG_DIR ?? "missing",
  disable_project_config: process.env.OPENCODE_DISABLE_PROJECT_CONFIG ?? "unset",
})
log("opencode:home", "seeded missing models.json/auth.json so Effect reads are not Langfuse errors", {
  models: opencodeHome.models,
  auth: opencodeHome.auth,
  wrote_models: opencodeHome.wroteModels,
  wrote_auth: opencodeHome.wroteAuth,
})

log("drift:start", `vs ${ref}`)
const drift = await checkDrift(config.patches, reapplyTree, { ref, markers: config.markers })
log("drift:done", drift.ok ? "ok" : "ATTENTION", {
  missing: drift.missing.length,
  uncovered: drift.uncovered.length,
})

const results = await reapplyAll(config.patches, reapplyTree, {
  dispatchModify: dispatchViaOpencode,
  materializeAdd: materializeViaGit,
})
const md = renderReport({ tag, drift, results })
await Bun.write(join(destDir, "report.md"), md)
console.log(md)

const blocked = results.some((r) => r.status === "needs-human") || !drift.ok
log("run:end", blocked ? "needs-human" : "ok", {
  patches_ok: `${results.filter((r) => r.status === "ok").length}/${results.length}`,
})
process.exit(blocked ? 1 : 0)
