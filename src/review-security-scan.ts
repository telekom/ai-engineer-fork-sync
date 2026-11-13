import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "fs"
import { join } from "path"
import { log } from "./log"

export const SECURITY_CHECK_IDS = [
  "telemetry",
  "external-calls",
  "unknown-hosts",
  "oauth-login",
  "forced-providers",
  "secrets-sharing",
  "web-tools",
  "upstream-delta",
] as const

export type SecurityCheckId = (typeof SECURITY_CHECK_IDS)[number]

export type SecurityHit = {
  checkId: SecurityCheckId
  path: string
  line: number
  pattern: string
  snippet: string
}

export type SecurityScanResult = {
  hitsByCheck: Record<SecurityCheckId, SecurityHit[]>
  truncatedByCheck: Record<SecurityCheckId, number>
  allowlistHosts: string[]
  upstreamDeltaBaselineMissing?: boolean
}

const DEFAULT_ALLOWLIST = [
  "llm-server.llmhub.t-systems.net",
  "github.com",
  "npm.pkg.github.com",
  "localhost",
  "127.0.0.1",
]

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

const MAX_HITS_PER_CHECK = 40
const AGENT_HITS_PER_CHECK = 8

const SKIP_PATH_PATTERNS = [
  /(^|\/)tests?\//i,
  /(^|\/)__tests__\//,
  /\.(test|spec)\.[jt]sx?$/,
  /(^|\/)docs?\//i,
  /\.(md|mdx)$/,
  /(^|\/)storybook\//i,
  /(^|\/)\.storybook\//,
  /(^|\/)i18n\//i,
  /(^|\/)content\//,
  /packages\/web\//,
  /packages\/storybook\//,
  /packages\/console\//,
  /(^|\/)e2e\//i,
  /(^|\/)fixtures?\//i,
  /(^|\/)specs?\//i,
  /(^|\/)locales?\//i,
]

const RG_EXCLUDES = [
  "--glob",
  "!node_modules/**",
  "--glob",
  "!.git/**",
  "--glob",
  "!dist/**",
  "--glob",
  "!out/**",
  "--glob",
  "!coverage/**",
  "--glob",
  "!vendor/models-dev-api.json",
  "--glob",
  "!vendor/solidjs-start/**",
  "--glob",
  "!**/*.lock",
  "--glob",
  "!**/bun.lock",
  "--glob",
  "!**/package-lock.json",
  "--glob",
  "!**/pnpm-lock.yaml",
]

const WHOLE_TREE_CHECK_IDS = SECURITY_CHECK_IDS.filter((id) => id !== "upstream-delta")

const CHECK_PATTERNS: Record<Exclude<SecurityCheckId, "upstream-delta">, string[]> = {
  telemetry: [
    "posthog",
    "PostHog",
    "sentry",
    "Sentry",
    "segment",
    "mixpanel",
    "openTelemetry",
    "experimental_telemetry",
    "analytics\\.track",
    "capture\\(",
  ],
  "external-calls": ["fetch\\(", "axios\\.", "http\\.request", "https\\.request", "WebSocket\\("],
  "unknown-hosts": ["https?://[^\\s\"'<>]+", "wss://[^\\s\"'<>]+"],
  "oauth-login": [
    "oauth",
    "OAuth",
    "authorize\\?",
    "token.*exchange",
    "auth/callback",
    "loginWith",
    "revoke",
    "refreshAccessToken",
    "exchangeCodeForTokens",
  ],
  "forced-providers": [
    "openrouter",
    "opencode\\.ai/zen",
    "api\\.openai\\.com",
    "api\\.anthropic\\.com",
    "disabled_providers",
    "FORCED_DISABLED",
  ],
  "secrets-sharing": [
    "sk-[a-zA-Z0-9]{20,}",
    "ghp_[a-zA-Z0-9]{20,}",
    "glpat-[a-zA-Z0-9]{20,}",
    '"share"\\s*:\\s*"enabled"',
    "share:\\s*\"enabled\"",
    "AIE_API_KEY\\s*=\\s*['\"][^'\"]+['\"]",
  ],
  "web-tools": [
    '"webfetch"\\s*:\\s*"allow"',
    '"websearch"\\s*:\\s*"allow"',
    "webfetch:\\s*true",
    "websearch:\\s*true",
    "webfetch:\\s*\"allow\"",
  ],
}

function mergeAllowlist(extra?: string[]) {
  const hosts = new Set(DEFAULT_ALLOWLIST.map((h) => h.toLowerCase()))
  for (const host of extra ?? []) {
    const trimmed = host.trim().toLowerCase()
    if (trimmed) hosts.add(trimmed)
  }
  return [...hosts].sort()
}

type ScanRow = { path: string; line: number; snippet: string }

const SKIP_DIR_NAMES = new Set(["node_modules", ".git", "dist", "out", "coverage"])
const SKIP_FILE_NAMES = new Set(["bun.lock", "package-lock.json", "pnpm-lock.yaml"])
const MAX_FILE_BYTES = 512_000
const MAX_SEARCH_ROWS = 500

let searchBackend: "rg" | "bun" | undefined

/** Test-only: backend is resolved once per process. */
export function resetSecurityScanBackendForTest() {
  searchBackend = undefined
}

function rgAvailable() {
  if (typeof Bun.which === "function" && !Bun.which("rg")) return false
  try {
    return Bun.spawnSync(["rg", "--version"], { stdout: "ignore", stderr: "ignore" }).exitCode === 0
  } catch {
    return false
  }
}

function resolveSearchBackend() {
  if (process.env.FORK_SYNC_SECURITY_SCAN === "bun") return "bun"
  if (searchBackend) return searchBackend
  if (process.env.FORK_SYNC_SECURITY_SCAN === "rg" && rgAvailable()) {
    searchBackend = "rg"
    return searchBackend
  }
  searchBackend = rgAvailable() ? "rg" : "bun"
  if (searchBackend === "bun") {
    log("review:security-scan", "ripgrep not found; using Bun file walk")
  }
  return searchBackend
}

export function shouldSkipRelativePath(relPath: string) {
  const parts = relPath.split("/")
  if (parts.some((part) => SKIP_DIR_NAMES.has(part))) return true
  if (relPath === "vendor/models-dev-api.json") return true
  if (relPath.startsWith("vendor/solidjs-start/")) return true
  const base = parts.at(-1) ?? ""
  if (SKIP_FILE_NAMES.has(base)) return true
  if (base.endsWith(".lock")) return true
  if (SKIP_PATH_PATTERNS.some((pattern) => pattern.test(relPath))) return true
  return false
}

function hitPriority(hit: SecurityHit) {
  if (hit.pattern.startsWith("blocked host")) return 0
  if (hit.pattern.startsWith("unknown host")) return 1
  return 2
}

function sortHits(hits: SecurityHit[]) {
  return [...hits].sort((left, right) => {
    const byPriority = hitPriority(left) - hitPriority(right)
    if (byPriority !== 0) return byPriority
    return left.path.localeCompare(right.path) || left.line - right.line
  })
}

function agentHitsForCheck(hits: SecurityHit[]) {
  return sortHits(hits).slice(0, AGENT_HITS_PER_CHECK)
}

function runBunSearch(treeRoot: string, pattern: string) {
  const regex = new RegExp(pattern, "i")
  const rows: ScanRow[] = []

  function walk(dir: string) {
    if (rows.length >= MAX_SEARCH_ROWS) return
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (rows.length >= MAX_SEARCH_ROWS) return
      const abs = join(dir, entry.name)
      const rel = abs.startsWith(`${treeRoot}/`) ? abs.slice(treeRoot.length + 1) : abs
      if (shouldSkipRelativePath(rel)) continue
      if (entry.isDirectory()) {
        walk(abs)
        continue
      }
      if (!entry.isFile()) continue
      const file = Bun.file(abs)
      if (file.size > MAX_FILE_BYTES) continue
      let text = ""
      try {
        text = readFileSync(abs, "utf8")
      } catch {
        continue
      }
      const lines = text.split("\n")
      for (let index = 0; index < lines.length; index++) {
        if (rows.length >= MAX_SEARCH_ROWS) return
        const line = lines[index]!
        if (!regex.test(line)) continue
        rows.push({ path: abs, line: index + 1, snippet: line.trim().slice(0, 200) })
      }
    }
  }

  walk(treeRoot)
  return rows
}

function runRipgrep(treeRoot: string, pattern: string) {
  let proc
  try {
    proc = Bun.spawnSync(
      ["rg", "--no-heading", "--line-number", "--max-count", "500", "-i", pattern, treeRoot, ...RG_EXCLUDES],
      { stdout: "pipe", stderr: "pipe" },
    )
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      searchBackend = "bun"
      log("review:security-scan", "ripgrep missing at runtime; using Bun file walk")
      return runBunSearch(treeRoot, pattern)
    }
    throw error
  }
  if (proc.exitCode !== 0 && proc.exitCode !== 1) return []
  return proc.stdout
    .toString()
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const match = line.match(/^([^:]+):(\d+):(.*)$/)
      if (!match) return null
      return {
        path: match[1]!,
        line: Number(match[2]),
        snippet: match[3]!.trim().slice(0, 200),
      }
    })
    .filter((row): row is ScanRow => row !== null)
}

function runPatternSearch(treeRoot: string, pattern: string) {
  if (resolveSearchBackend() === "bun") return runBunSearch(treeRoot, pattern)
  try {
    return runRipgrep(treeRoot, pattern)
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error
    searchBackend = "bun"
    log("review:security-scan", "ripgrep missing at runtime; using Bun file walk")
    return runBunSearch(treeRoot, pattern)
  }
}

function extractUrlHost(url: string) {
  const match = url.match(/^(?:https?|wss?):\/\/([^/?#:]+)/i)
  return match?.[1]?.toLowerCase() ?? ""
}

function hostAllowed(host: string, allowlist: string[]) {
  if (!host) return true
  const lower = host.toLowerCase()
  for (const allowed of allowlist) {
    const a = allowed.toLowerCase()
    if (lower === a) return true
    if (lower.endsWith(`.${a}`)) return true
  }
  return false
}

function hostBlocked(host: string) {
  const lower = host.toLowerCase()
  return BLOCKLIST_SUFFIXES.some((suffix) => lower === suffix || lower.endsWith(`.${suffix}`))
}

function scanCheck(checkId: Exclude<SecurityCheckId, "upstream-delta">, treeRoot: string, allowlist: string[]) {
  const patterns = CHECK_PATTERNS[checkId]
  const seen = new Set<string>()
  const hits: SecurityHit[] = []

  for (const pattern of patterns) {
    for (const row of runPatternSearch(treeRoot, pattern)) {
      if (checkId === "unknown-hosts") {
        const urls = row.snippet.match(/(?:https?|wss?):\/\/[^\s"'<>]+/gi) ?? []
        for (const url of urls) {
          const host = extractUrlHost(url)
          if (!host || hostAllowed(host, allowlist)) continue
          const key = `${row.path}:${row.line}:${host}`
          if (seen.has(key)) continue
          seen.add(key)
          hits.push({
            checkId,
            path: row.path,
            line: row.line,
            pattern: hostBlocked(host) ? `blocked host ${host}` : `unknown host ${host}`,
            snippet: row.snippet,
          })
        }
        continue
      }

      const key = `${row.path}:${row.line}:${pattern}`
      if (seen.has(key)) continue
      seen.add(key)
      hits.push({ checkId, path: row.path, line: row.line, pattern, snippet: row.snippet })
    }
  }

  return hits
}

function renderAllowlistMd(allowlist: string[]) {
  const lines = ["# Security allowlist", "", "Hosts considered approved for this consumer:", ""]
  for (const host of allowlist) lines.push(`- \`${host}\``)
  lines.push("", "## Blocklist suffixes (engine-wide)", "")
  for (const suffix of BLOCKLIST_SUFFIXES) lines.push(`- \`*.${suffix}\` / \`${suffix}\``)
  return `${lines.join("\n")}\n`
}

function renderHitsMd(
  title: string,
  intro: string,
  hitsByCheck: Record<SecurityCheckId, SecurityHit[]>,
  truncatedByCheck: Record<SecurityCheckId, number>,
) {
  const lines = [title, "", intro, ""]
  for (const checkId of SECURITY_CHECK_IDS) {
    const hits = hitsByCheck[checkId]
    const extra = truncatedByCheck[checkId]
    lines.push(`## ${checkId}`, "")
    if (!hits.length) {
      lines.push("(no hits)", "")
      continue
    }
    for (const hit of hits) {
      lines.push(`- \`${hit.path}:${hit.line}\` — ${hit.pattern}`)
      lines.push(`  > ${hit.snippet.replace(/\n/g, " ")}`)
    }
    if (extra > 0) lines.push(`- *(+${extra} more)*`, "")
    lines.push("")
  }
  return `${lines.join("\n")}\n`
}

export function securityScan(input: {
  treeRoot: string
  outDir: string
  allowlistHosts?: string[]
  rulesPath: string
}) {
  const allowlistHosts = mergeAllowlist(input.allowlistHosts)
  const hitsByCheck = {} as Record<SecurityCheckId, SecurityHit[]>
  const truncatedByCheck = {} as Record<SecurityCheckId, number>

  for (const checkId of WHOLE_TREE_CHECK_IDS) {
    const all = sortHits(scanCheck(checkId, input.treeRoot, allowlistHosts))
    hitsByCheck[checkId] = all.slice(0, MAX_HITS_PER_CHECK)
    truncatedByCheck[checkId] = Math.max(0, all.length - MAX_HITS_PER_CHECK)
  }
  hitsByCheck["upstream-delta"] = []
  truncatedByCheck["upstream-delta"] = 0

  const agentHitsByCheck = {} as Record<SecurityCheckId, SecurityHit[]>
  const agentTruncatedByCheck = {} as Record<SecurityCheckId, number>
  for (const checkId of SECURITY_CHECK_IDS) {
    const all = hitsByCheck[checkId]
    agentHitsByCheck[checkId] = agentHitsForCheck(all)
    agentTruncatedByCheck[checkId] = Math.max(0, all.length - AGENT_HITS_PER_CHECK)
  }

  const diffDir = join(input.outDir, "diffs")
  mkdirSync(diffDir, { recursive: true })
  writeFileSync(join(diffDir, "security-rules.md"), readFileSync(input.rulesPath, "utf8"))
  writeFileSync(join(diffDir, "security-allowlist.md"), renderAllowlistMd(allowlistHosts))
  writeFileSync(
    join(diffDir, "security-hits.md"),
    renderHitsMd(
      "# Security grep hits",
      "Full grep sample for humans. The review agent reads security-hits-agent.md instead.",
      hitsByCheck,
      truncatedByCheck,
    ),
  )
  writeFileSync(
    join(diffDir, "security-hits-agent.md"),
    renderHitsMd(
      "# Security grep hits (agent sample)",
      `Compact sample for AI triage (${AGENT_HITS_PER_CHECK} hits per check, runtime paths only). Full list in security-hits.md.`,
      agentHitsByCheck,
      agentTruncatedByCheck,
    ),
  )

  return { hitsByCheck, truncatedByCheck, allowlistHosts } satisfies SecurityScanResult
}

export function mergeUpstreamDeltaIntoScan(
  scan: SecurityScanResult,
  deltaHits: SecurityHit[],
  input: {
    outDir: string
    rulesPath: string
    baselineMissing?: boolean
    previousTag?: string
    currentTag?: string
  },
) {
  const sorted = sortHits(deltaHits)
  scan.hitsByCheck["upstream-delta"] = sorted.slice(0, MAX_HITS_PER_CHECK)
  scan.truncatedByCheck["upstream-delta"] = Math.max(0, sorted.length - MAX_HITS_PER_CHECK)
  scan.upstreamDeltaBaselineMissing = input.baselineMissing

  const agentHitsByCheck = {} as Record<SecurityCheckId, SecurityHit[]>
  const agentTruncatedByCheck = {} as Record<SecurityCheckId, number>
  for (const checkId of SECURITY_CHECK_IDS) {
    const all = scan.hitsByCheck[checkId]
    agentHitsByCheck[checkId] = agentHitsForCheck(all)
    agentTruncatedByCheck[checkId] = Math.max(0, all.length - AGENT_HITS_PER_CHECK)
  }

  const diffDir = join(input.outDir, "diffs")
  mkdirSync(diffDir, { recursive: true })
  writeFileSync(join(diffDir, "security-rules.md"), readFileSync(input.rulesPath, "utf8"))
  writeFileSync(join(diffDir, "security-allowlist.md"), renderAllowlistMd(scan.allowlistHosts))
  writeFileSync(
    join(diffDir, "security-hits.md"),
    renderHitsMd(
      "# Security grep hits",
      [
        "Full grep sample for humans. The review agent reads security-hits-agent.md instead.",
        input.previousTag && input.currentTag
          ? `Upstream delta baseline: \`${input.previousTag}\` → \`${input.currentTag}\`.`
          : "",
        input.baselineMissing ? "Upstream delta baseline tag was not found in this repo." : "",
      ]
        .filter(Boolean)
        .join(" "),
      scan.hitsByCheck,
      scan.truncatedByCheck,
    ),
  )
  writeFileSync(
    join(diffDir, "security-hits-agent.md"),
    renderHitsMd(
      "# Security grep hits (agent sample)",
      `Compact sample for AI triage (${AGENT_HITS_PER_CHECK} hits per check, runtime paths only). Full list in security-hits.md.`,
      agentHitsByCheck,
      agentTruncatedByCheck,
    ),
  )

  return scan
}

export function securityScanFallbackReviews(scan: SecurityScanResult) {
  return SECURITY_CHECK_IDS.map((id) => {
    if (id === "upstream-delta" && scan.upstreamDeltaBaselineMissing) {
      return {
        id,
        verdict: "needs-human" as const,
        summary: "Previous upstream tag not found",
        rules: "S8",
        problem: "Could not diff upstream changes since last release because the baseline tag is missing from this repo.",
        fix: "Fetch tags, set FORK_SYNC_PREVIOUS_UPSTREAM_TAG, or verify AIE_REF maps to a pristine upstream tag.",
      }
    }
    const hits = scan.hitsByCheck[id] ?? []
    const extra = scan.truncatedByCheck[id] ?? 0
    const total = hits.length + extra
    if (!total) {
      return {
        id,
        verdict: "ok" as const,
        summary: id === "upstream-delta" ? "No new upstream delta hits" : "No grep hits",
      }
    }
    const suffix = extra > 0 ? ` (+${extra} more)` : ""
    return {
      id,
      verdict: "risk" as const,
      summary: `${hits.length}${suffix} grep hit(s); AI triage did not run`,
      rules: ruleForCheck(id),
      problem: "Security grep found potential issues but the review agent did not triage them.",
      evidence: hits
        .slice(0, 5)
        .map((h) => `- \`${h.path}:${h.line}\` — ${h.pattern}`)
        .join("\n"),
      fix: "Inspect script/fork-sync/out/diffs/security-hits.md and re-run fork-sync-review.",
    }
  })
}

function ruleForCheck(id: SecurityCheckId) {
  const map: Record<SecurityCheckId, string> = {
    telemetry: "S1",
    "external-calls": "S2",
    "unknown-hosts": "S3",
    "oauth-login": "S4",
    "forced-providers": "S5",
    "secrets-sharing": "S6",
    "web-tools": "S7",
    "upstream-delta": "S8",
  }
  return map[id]
}
