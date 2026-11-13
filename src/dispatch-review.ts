import { tmpdir } from "os"
import { join } from "path"
import { applyLangfuseEnv } from "./langfuse"
import { log, secretStatus } from "./log"
import { qualifyAgentModel } from "./agent-config"
import { seedOpencodeHome } from "./opencode-home"
import { classifyAgentFailure } from "./dispatch-opencode"

export type ReviewDispatchInput = {
  treeRoot: string
  aieRef: string
  reviewBranch: string
}

function reviewHeader(input: ReviewDispatchInput) {
  return `# Fork-sync review — ${input.aieRef} → ${input.reviewBranch}`
}

export type SecurityReviewInline = {
  rules: string
  hits: string
  allowlist: string
}

export function buildSecurityReviewPrompt(input: ReviewDispatchInput, inline?: SecurityReviewInline) {
  if (!inline) {
    return [
      reviewHeader(input),
      "",
      "Security triage only. Read these files under the current working directory:",
      "- script/fork-sync/out/diffs/security-rules.md",
      "- script/fork-sync/out/diffs/security-hits-agent.md",
      "- script/fork-sync/out/diffs/security-allowlist.md",
      "",
      "Triage only the hits listed in security-hits-agent.md (S1–S8). Do not grep the tree.",
      "Output markdown with ONLY:",
      "- `## Security checks` table (all eight check ids)",
      "- `## Needs attention` blocks for risk/needs-human security checks",
      "- `## Passed security checks` one-liners for ok checks",
      "",
      "Do not review catalog Objectives. Do not edit any files.",
    ].join("\n")
  }
  return [
    reviewHeader(input),
    "",
    "Security triage only. All inputs are inline below — do **not** use tools to read files, grep, or glob.",
    "Do **not** open security-hits.md or invent paths like security-hosts.md.",
    "",
    "Triage only hits under `security-hits-agent.md` (S1–S8). Checks with no hits → `ok`.",
    "Output markdown with ONLY:",
    "- `## Security checks` table (all eight check ids)",
    "- `## Needs attention` blocks for risk/needs-human security checks",
    "- `## Passed security checks` one-liners for ok checks",
    "",
    "Do not review catalog Objectives.",
    "",
    "---",
    "",
    "## security-rules.md",
    "",
    inline.rules.trim(),
    "",
    "---",
    "",
    "## security-hits-agent.md",
    "",
    inline.hits.trim(),
    "",
    "---",
    "",
    "## security-allowlist.md",
    "",
    inline.allowlist.trim(),
  ].join("\n")
}

export function buildObjectiveReviewPrompt(input: ReviewDispatchInput) {
  return [
    reviewHeader(input),
    "",
    "Objective review only. Read these files under the current working directory:",
    "- script/fork-sync/out/diffs/objectives.md",
    "- script/fork-sync/out/diffs/review-rules.md",
    "- script/fork-sync/out/diffs/unexpected.md",
    "- For each Objective id in objectives.md, read:",
    "  - script/fork-sync/out/diffs/<id>.vs-last-release.diff",
    "  - script/fork-sync/out/diffs/<id>.vs-upstream.diff",
    "",
    `Context: last release ${input.aieRef}, review branch ${input.reviewBranch}.`,
    "",
    "Apply review-rules.md (R1–R10). Output markdown with ONLY:",
    "- `| Objective | Verdict | Summary |` table for every catalog Objective",
    "- `## Needs attention` blocks for risk/needs-human Objectives",
    "- `## Passed objectives` one-liners for ok Objectives",
    "",
    "Do not review security checks. Do not edit any files.",
  ].join("\n")
}

/** @deprecated combined prompt; review now runs security and objectives separately */
export function buildReviewPrompt(input: ReviewDispatchInput) {
  return [
    buildSecurityReviewPrompt(input),
    "",
    buildObjectiveReviewPrompt(input),
  ].join("\n")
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

function transportRetryable(output: string, error?: unknown) {
  const text = `${output}\n${error instanceof Error ? error.message : String(error ?? "")}`
  return /upstream transport error|error decoding response body|Unexpected server error|ECONNRESET|ETIMEDOUT/i.test(
    text,
  )
}

async function dispatchWithRetry(
  prompt: string,
  input: ReviewDispatchInput,
  label: string,
  agent = "fork-sync-review",
) {
  try {
    return await dispatchOpencodeAgent(prompt, input, label, agent)
  } catch (error) {
    if (!transportRetryable("", error)) throw error
    log("review:retry", `${label} after transport error`)
    return await dispatchOpencodeAgent(prompt, input, `${label}-retry`, agent)
  }
}

export function buildSecurityFixPrompt(
  input: ReviewDispatchInput,
  replies: { checkId: string; author: string; body: string }[],
  inline?: SecurityReviewInline,
) {
  const threadLines = replies.flatMap((reply) => [
    `### \`${reply.checkId}\` (@${reply.author})`,
    "",
    reply.body,
    "",
  ])
  const lines = [
    reviewHeader(input),
    "",
    "Developer-approved security fixes. Apply code changes for ONLY the checks below.",
    "",
    ...threadLines,
  ]
  if (!inline) {
    lines.push(
      "Read under the current working directory:",
      "- script/fork-sync/out/review-dev-replies.md",
      "- script/fork-sync/out/diffs/security-rules.md",
      "- script/fork-sync/out/diffs/security-hits-agent.md",
      "- script/fork-sync/out/diffs/security-allowlist.md",
      "- script/fork-sync/out/diffs/objectives.md",
      "",
    )
  } else {
    lines.push(
      "Rules, hits, and the host allowlist are inline below. Do **not** read `script/fork-sync/out`.",
      "Do **not** open `security-hits.md` or invent paths like `security-hosts.md`.",
      "Edit source files in this checkout only, using relative paths.",
      "",
      "---",
      "",
      "## security-rules.md",
      "",
      inline.rules.trim(),
      "",
      "---",
      "",
      "## security-hits-agent.md",
      "",
      inline.hits.trim(),
      "",
      "---",
      "",
      "## security-allowlist.md",
      "",
      inline.allowlist.trim(),
      "",
    )
  }
  lines.push(
    "Make minimal edits per security-rules.md. Output the Security fixes applied markdown from your agent instructions.",
  )
  return lines.join("\n")
}

async function dispatchOpencodeAgent(
  prompt: string,
  input: ReviewDispatchInput,
  label: string,
  agent: string,
) {
  applyLangfuseEnv()
  seedOpencodeHome()
  const model = qualifyAgentModel(process.env.FORK_SYNC_CHEAP_MODEL?.trim() ?? "")
  const args = [
    "opencode",
    "run",
    "--dir",
    input.treeRoot,
    "--agent",
    agent,
    "--title",
    `fork-sync:review:${label}`,
  ]
  if (model) args.push("--model", model)
  args.push(prompt)

  if (secretStatus("AIE_API_KEY") === "missing") {
    log("review:auth", "AIE_API_KEY is missing — hub will likely return CloudWAF 418")
  }

  log("review:start", label, {
    model: model || "(config default)",
    aie_ref: input.aieRef,
    branch: input.reviewBranch,
  })
  const started = Date.now()
  const db =
    process.env.OPENCODE_DB ??
    join(tmpdir(), `fork-sync-review-${label}-${started}-${process.pid}.db`)
  const proc = Bun.spawn(args, {
    cwd: input.treeRoot,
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
  log("review:exit", label, { code, ms: Date.now() - started, hint: hint ? "yes" : "no" })
  if (code !== 0 || hint) throw new Error(hint || `opencode review failed (${label}, exit ${code})`)
  return output
}

export async function dispatchSecurityFixViaOpencode(
  input: ReviewDispatchInput,
  replies: { checkId: string; author: string; body: string }[],
  inline?: SecurityReviewInline,
) {
  return dispatchWithRetry(
    buildSecurityFixPrompt(input, replies, inline),
    input,
    "security-fix",
    "fork-sync-security-fix",
  )
}

export async function dispatchSecurityReviewViaOpencode(
  input: ReviewDispatchInput,
  inline: SecurityReviewInline,
) {
  return dispatchWithRetry(
    buildSecurityReviewPrompt(input, inline),
    input,
    "security",
    "fork-sync-security-triage",
  )
}

export async function dispatchObjectiveReviewViaOpencode(input: ReviewDispatchInput) {
  return dispatchWithRetry(buildObjectiveReviewPrompt(input), input, "objectives", "fork-sync-review")
}

export async function dispatchReviewViaOpencode(input: ReviewDispatchInput) {
  const diffDir = join(input.treeRoot, "script/fork-sync/out/diffs")
  const inline = {
    rules: await Bun.file(join(diffDir, "security-rules.md")).text(),
    hits: await Bun.file(join(diffDir, "security-hits-agent.md")).text(),
    allowlist: await Bun.file(join(diffDir, "security-allowlist.md")).text(),
  }
  const security = await dispatchSecurityReviewViaOpencode(input, inline)
  const objectives = await dispatchObjectiveReviewViaOpencode(input)
  return `${security.trim()}\n\n${objectives.trim()}\n`
}
