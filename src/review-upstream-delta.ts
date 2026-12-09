import { mkdirSync, writeFileSync } from "fs"
import { join } from "path"
import { log } from "./log"
import type { SecurityHit } from "./review-security-scan"
import { shouldSkipRelativePath } from "./review-security-scan"

const MONITORING_PATTERNS = [
  { pattern: "posthog", label: "posthog" },
  { pattern: "PostHog", label: "PostHog" },
  { pattern: "sentry", label: "sentry" },
  { pattern: "Sentry", label: "Sentry" },
  { pattern: "segment", label: "segment" },
  { pattern: "mixpanel", label: "mixpanel" },
  { pattern: "openTelemetry", label: "openTelemetry" },
  { pattern: "OpenTelemetry", label: "OpenTelemetry" },
  { pattern: "datadog", label: "datadog" },
  { pattern: "Datadog", label: "Datadog" },
  { pattern: "newrelic", label: "newrelic" },
  { pattern: "NewRelic", label: "New Relic" },
  { pattern: "dynatrace", label: "dynatrace" },
  { pattern: "Dynatrace", label: "Dynatrace" },
  { pattern: "amplitude", label: "amplitude" },
  { pattern: "Amplitude", label: "Amplitude" },
  { pattern: "fullstory", label: "fullstory" },
  { pattern: "FullStory", label: "FullStory" },
  { pattern: "logrocket", label: "logrocket" },
  { pattern: "LogRocket", label: "LogRocket" },
  { pattern: "experimental_telemetry", label: "experimental_telemetry" },
  { pattern: "analytics\\.track", label: "analytics.track" },
]

const INSTALL_SCRIPT_PATTERN =
  /"(preinstall|install|postinstall|prepare)"\s*:\s*"/

const BINARY_EXTENSIONS = [".exe", ".dll", ".so", ".dylib", ".node", ".wasm"]

const BLOCKLIST_SUFFIXES = [
  "posthog.com",
  "i.posthog.com",
  "sentry.io",
  "segment.io",
  "mixpanel.com",
  "opencode.ai",
  "openrouter.ai",
  "cline.bot",
  "api.openai.com",
  "api.anthropic.com",
]

const DEFAULT_ALLOWLIST = [
  "llm-server.llmhub.t-systems.net",
  "github.com",
  "npm.pkg.github.com",
  "localhost",
  "127.0.0.1",
]

export type UpstreamDeltaScanResult = {
  previousTag: string
  currentTag: string
  baselineMissing: boolean
  hits: SecurityHit[]
}

export function resolvePreviousUpstreamTag(aieRef: string, override?: string) {
  const fromEnv = override?.trim() || process.env.FORK_SYNC_PREVIOUS_UPSTREAM_TAG?.trim()
  if (fromEnv) return fromEnv
  // v1.18.10-aie -> v1.18.10; v3.72.0-3-aie -> v3.72.0
  return aieRef.replace(/(-\d+)?-aie$/, "")
}

function mergeAllowlist(extra?: string[]) {
  const hosts = new Set(DEFAULT_ALLOWLIST.map((host) => host.toLowerCase()))
  for (const host of extra ?? []) {
    const trimmed = host.trim().toLowerCase()
    if (trimmed) hosts.add(trimmed)
  }
  return [...hosts]
}

function gitRefExists(repoRoot: string, ref: string) {
  const proc = Bun.spawnSync(["git", "-C", repoRoot, "rev-parse", "--verify", `${ref}^{commit}`], {
    stdout: "ignore",
    stderr: "ignore",
  })
  return proc.exitCode === 0
}

function gitDiff(repoRoot: string, fromRef: string, toRef: string, args: string[]) {
  const proc = Bun.spawnSync(["git", "-C", repoRoot, "diff", ...args, fromRef, toRef], {
    stdout: "pipe",
    stderr: "pipe",
  })
  if (proc.exitCode !== 0) return ""
  return proc.stdout.toString()
}

function extractUrlHost(url: string) {
  const match = url.match(/^(?:https?|wss?):\/\/([^/?#:]+)/i)
  return match?.[1]?.toLowerCase() ?? ""
}

function hostAllowed(host: string, allowlist: string[]) {
  if (!host) return true
  const lower = host.toLowerCase()
  for (const allowed of allowlist) {
    const entry = allowed.toLowerCase()
    if (lower === entry) return true
    if (lower.endsWith(`.${entry}`)) return true
  }
  return false
}

function hostBlocked(host: string) {
  const lower = host.toLowerCase()
  return BLOCKLIST_SUFFIXES.some((suffix) => lower === suffix || lower.endsWith(`.${suffix}`))
}

function isBinaryPath(path: string) {
  const lower = path.toLowerCase()
  return BINARY_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

type AddedLine = { path: string; line: number; snippet: string }

function parseAddedLines(diffText: string) {
  const rows: AddedLine[] = []
  let currentPath = ""
  let newLine = 0
  for (const raw of diffText.split("\n")) {
    if (raw.startsWith("+++ b/")) {
      currentPath = raw.slice("+++ b/".length).trim()
      newLine = 0
      continue
    }
    const hunk = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/)
    if (hunk) {
      newLine = Number(hunk[1])
      continue
    }
    if (!currentPath || !raw.startsWith("+") || raw.startsWith("+++")) continue
    if (shouldSkipRelativePath(currentPath)) continue
    const snippet = raw.slice(1).trim().slice(0, 200)
    rows.push({ path: currentPath, line: newLine, snippet })
    newLine += 1
  }
  return rows
}

function scanMonitoringHits(rows: AddedLine[], seen: Set<string>) {
  const hits: SecurityHit[] = []
  for (const row of rows) {
    for (const entry of MONITORING_PATTERNS) {
      if (!new RegExp(entry.pattern).test(row.snippet)) continue
      const key = `${row.path}:${row.line}:${entry.label}`
      if (seen.has(key)) continue
      seen.add(key)
      hits.push({
        checkId: "upstream-delta",
        path: row.path,
        line: row.line,
        pattern: `new monitoring ${entry.label}`,
        snippet: row.snippet,
      })
    }
  }
  return hits
}

function scanHostHits(rows: AddedLine[], allowlist: string[], seen: Set<string>) {
  const hits: SecurityHit[] = []
  for (const row of rows) {
    const urls = row.snippet.match(/(?:https?|wss?):\/\/[^\s"'<>]+/gi) ?? []
    for (const url of urls) {
      const host = extractUrlHost(url)
      if (!host || hostAllowed(host, allowlist)) continue
      const key = `${row.path}:${row.line}:${host}`
      if (seen.has(key)) continue
      seen.add(key)
      hits.push({
        checkId: "upstream-delta",
        path: row.path,
        line: row.line,
        pattern: hostBlocked(host) ? `new blocked host ${host}` : `new unknown host ${host}`,
        snippet: row.snippet,
      })
    }
  }
  return hits
}

function scanInstallScriptHits(rows: AddedLine[], seen: Set<string>) {
  const hits: SecurityHit[] = []
  for (const row of rows) {
    if (!row.path.endsWith("package.json")) continue
    const match = row.snippet.match(INSTALL_SCRIPT_PATTERN)
    if (!match) continue
    const key = `${row.path}:${row.line}:${match[1]}`
    if (seen.has(key)) continue
    seen.add(key)
    hits.push({
      checkId: "upstream-delta",
      path: row.path,
      line: row.line,
      pattern: `new install script ${match[1]}`,
      snippet: row.snippet,
    })
  }
  return hits
}

function scanBinaryHits(repoRoot: string, fromRef: string, toRef: string, seen: Set<string>) {
  const hits: SecurityHit[] = []
  const numstat = gitDiff(repoRoot, fromRef, toRef, ["--numstat"])
  for (const line of numstat.split("\n").filter(Boolean)) {
    const match = line.match(/^-\s+-\s+(.+)$/)
    if (!match) continue
    const path = match[1]!.trim()
    if (shouldSkipRelativePath(path)) continue
    const key = `${path}:0:binary`
    if (seen.has(key)) continue
    seen.add(key)
    hits.push({
      checkId: "upstream-delta",
      path,
      line: 0,
      pattern: "new binary file",
      snippet: "(binary file added in upstream delta)",
    })
  }

  const nameStatus = gitDiff(repoRoot, fromRef, toRef, ["--name-status", "--diff-filter=A"])
  for (const line of nameStatus.split("\n").filter(Boolean)) {
    const match = line.match(/^A\s+(.+)$/)
    if (!match) continue
    const path = match[1]!.trim()
    if (shouldSkipRelativePath(path) || !isBinaryPath(path)) continue
    const key = `${path}:0:binary-ext`
    if (seen.has(key)) continue
    seen.add(key)
    hits.push({
      checkId: "upstream-delta",
      path,
      line: 0,
      pattern: "new binary file",
      snippet: `(added file with binary extension)`,
    })
  }
  return hits
}

function sortHits(hits: SecurityHit[]) {
  return [...hits].sort((left, right) => {
    const leftPriority = left.pattern.startsWith("new blocked host")
      ? 0
      : left.pattern.startsWith("new unknown host")
        ? 1
        : left.pattern.startsWith("new monitoring")
          ? 2
          : 3
    const rightPriority = right.pattern.startsWith("new blocked host")
      ? 0
      : right.pattern.startsWith("new unknown host")
        ? 1
        : right.pattern.startsWith("new monitoring")
          ? 2
          : 3
    if (leftPriority !== rightPriority) return leftPriority - rightPriority
    return left.path.localeCompare(right.path) || left.line - right.line
  })
}

export function scanUpstreamDelta(input: {
  repoRoot: string
  aieRef: string
  upstreamTag: string
  allowlistHosts?: string[]
  outDir?: string
  previousTagOverride?: string
}) {
  const previousTag = resolvePreviousUpstreamTag(input.aieRef, input.previousTagOverride)
  const currentTag = input.upstreamTag.trim()
  const allowlist = mergeAllowlist(input.allowlistHosts)

  if (!gitRefExists(input.repoRoot, previousTag)) {
    log("review:upstream-delta", "baseline missing", { previousTag, currentTag })
    return {
      previousTag,
      currentTag,
      baselineMissing: true,
      hits: [] as SecurityHit[],
    } satisfies UpstreamDeltaScanResult
  }

  if (!gitRefExists(input.repoRoot, currentTag)) {
    log("review:upstream-delta", "current tag missing", { previousTag, currentTag })
    return {
      previousTag,
      currentTag,
      baselineMissing: true,
      hits: [] as SecurityHit[],
    } satisfies UpstreamDeltaScanResult
  }

  const diffText = gitDiff(input.repoRoot, previousTag, currentTag, ["--unified=0"])
  if (input.outDir) {
    const diffDir = join(input.outDir, "diffs")
    mkdirSync(diffDir, { recursive: true })
    writeFileSync(join(diffDir, "upstream-delta.diff"), diffText.trim() ? `${diffText.trim()}\n` : "(no diff)\n")
  }

  const addedLines = parseAddedLines(diffText)
  const seen = new Set<string>()
  const hits = sortHits([
    ...scanMonitoringHits(addedLines, seen),
    ...scanHostHits(addedLines, allowlist, seen),
    ...scanInstallScriptHits(addedLines, seen),
    ...scanBinaryHits(input.repoRoot, previousTag, currentTag, seen),
  ])

  log("review:upstream-delta", "scanned", { previousTag, currentTag, hits: hits.length })
  return {
    previousTag,
    currentTag,
    baselineMissing: false,
    hits,
  } satisfies UpstreamDeltaScanResult
}
