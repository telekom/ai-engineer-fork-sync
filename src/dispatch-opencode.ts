import { tmpdir } from "os"
import { join } from "path"
import type { Patch } from "./patch"
import type { ModifyFn } from "./reapply"
import { applyLangfuseEnv } from "./langfuse"
import { log, secretStatus } from "./log"
import { qualifyAgentModel } from "./agent-config"
import { seedOpencodeHome } from "./opencode-home"

export type ModifyPromptOpts = { npmScope?: string }

export function buildModifyPrompt(patch: Patch, opts: ModifyPromptOpts = {}): string {
  const scope = opts.npmScope?.trim() || process.env.FORK_SYNC_NPM_SCOPE?.trim() || "@aie"
  const invented = `${scope}-scoped`
  const greps = patch.verify.map((check) => {
    const verb = check.expect === "absent" ? "MUST NOT contain" : "MUST contain"
    return `  - ${verb} ${JSON.stringify(check.pattern)} in ${check.path}`
  })
  return [
    `Re-apply AIE customization "${patch.id}" onto the files already in this checkout (current upstream).`,
    `Do not reconstruct an old release. Do not copy last-AIE contents. Edit the current files so the intent holds.`,
    `If your edit fails the greps below, CI discards it and copies last release — that is a failed re-apply.`,
    `Intent: ${patch.intent}`,
    `Targets: ${patch.targets.join(", ")}`,
    `Acceptance greps (must all pass):`,
    ...greps,
    `The AIE npm scope is "${scope}" (packages live at node_modules/${scope}/<name>). Never invent a scope named "${invented}".`,
    `Work only in the current working directory. Read and edit the targets as relative paths (e.g. ${patch.targets[0]}). Never invent absolute /Users/... paths.`,
    `Do not fetch URLs or look up docs. webfetch and websearch are disabled.`,
    `Log out loud: first say which files you will edit and why, then after edits list each path and what changed.`,
    `When every acceptance grep passes, stop. Do not re-read edited files with line offsets from before the edit (they go stale if the file shrinks). A Read "offset out of range" is not a patch failure.`,
  ].join("\n")
}

export function classifyAgentFailure(output: string) {
  if (/CloudWAF|The access is blocked|appears to be an attack/.test(output) || /<font[^>]*>418<\/font>/.test(output)) {
    return "CloudWAF 418 — LLM Hub blocked the request. Usually a missing or wrong AIE_API_KEY, not a patch bug."
  }
  const missing = output.match(/Model not found:\s*(\S+)/)
  if (missing) {
    return `OpenCode never loaded ${missing[1]}. Bun.spawn drops runtime env unless env is passed explicitly; check opencode_config in the start log.`
  }
  if (/Unexpected token 200002|start token 200006/.test(output)) {
    return "gpt-oss Harmony stream failed (often the title/small_model call). Set small_model to a chat model, or pass --title to skip title generation."
  }
  if (/"name":\s*"UnknownError"/.test(output)) {
    return "OpenCode server crashed during the LLM stream (UnknownError). Check opencode.log in artifacts. Often the OTEL plugin with no Langfuse keys, or --model missing the ai-engineer/ prefix."
  }
  if (/upstream transport error|error decoding response body/i.test(output)) {
    return "LLM Hub transport error (response decode failed). Retry the job or set FORK_SYNC_CHEAP_MODEL to GLM-5.3-Flash-Preview."
  }
  if (/permission requested: external_directory|The user rejected permission/.test(output)) {
    return "Agent read a path outside the worktree (often a typo in an absolute /Users/... path). Use relative targets only; falling back to last AIE file."
  }
  if (/Failed query:[\s\S]*CREATE TABLE/.test(output)) {
    return "opencode DB migration failed, usually a concurrent-startup race on the shared opencode.db. Each agent now gets its own OPENCODE_DB; if it recurs, set FORK_SYNC_MODIFY_CONCURRENCY=1."
  }
  return ""
}

async function tee(stream: ReadableStream<Uint8Array> | undefined, sink: (chunk: string) => void) {
  if (!stream) return
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    const text = decoder.decode(value, { stream: true })
    sink(text)
    process.stdout.write(text)
  }
}

export const dispatchViaOpencode: ModifyFn = async (patch, treeRoot) => {
  const langfuse = applyLangfuseEnv()
  seedOpencodeHome()
  const prompt = buildModifyPrompt(patch)

  const model = qualifyAgentModel(process.env.FORK_SYNC_CHEAP_MODEL?.trim() ?? "")
  const args = [
    "opencode",
    "run",
    "--dir",
    treeRoot,
    "--agent",
    "fork-sync-reapply",
    "--title",
    `fork-sync:${patch.id}`,
  ]
  if (model) args.push("--model", model)
  args.push(prompt)

  const key = secretStatus("AIE_API_KEY")
  if (key === "missing") {
    log("agent:auth", "AIE_API_KEY is missing — hub will likely return CloudWAF 418")
  }

  log("agent:start", patch.id, {
    model: model || "(config default)",
    langfuse: langfuse.configured ? "on" : "off",
    otel: langfuse.endpoint,
    aie_key: key,
    opencode_config: process.env.OPENCODE_CONFIG ?? "missing",
    targets: patch.targets.join(","),
  })
  const started = Date.now()
  const db =
    process.env.OPENCODE_DB ??
    join(tmpdir(), `fork-sync-${patch.id}-${started}-${process.pid}.db`)
  const proc = Bun.spawn(args, {
    cwd: treeRoot,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, OPENCODE_DB: db },
  })
  let output = ""
  await Promise.all([
    tee(proc.stdout, (chunk) => {
      output += chunk
    }),
    tee(proc.stderr, (chunk) => {
      output += chunk
    }),
  ])
  const code = await proc.exited
  const hint = classifyAgentFailure(output)
  log("agent:exit", patch.id, { code, ms: Date.now() - started, hint: hint ? "yes" : "no" })
  if (code !== 0 || hint) {
    await dumpOpencodeLog(patch.id)
    if (hint) log("agent:fail", patch.id, { hint })
    throw new Error(hint || `opencode run failed for ${patch.id} (exit ${code})`)
  }
}

async function dumpOpencodeLog(patchId: string) {
  const data = process.env.XDG_DATA_HOME?.trim() || join(process.env.HOME || "", ".local/share")
  const logFile = Bun.file(join(data, "opencode/log/opencode.log"))
  if (!(await logFile.exists())) {
    console.warn(`[fork-sync] no opencode.log under ${data}/opencode/log`)
    return
  }
  const text = await logFile.text()
  const tail = text.slice(-12000)
  console.warn(`[fork-sync] opencode.log tail (${patchId}):\n${tail}`)
  const destDir = process.env.FORK_SYNC_OUT_DIR?.trim()
  if (destDir) await Bun.write(join(destDir, `opencode-${patchId}.log`), text)
}
