import { expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "fs"
import { join } from "path"
import { tmpdir } from "os"
import {
  SECURITY_CHECK_IDS,
  resetSecurityScanBackendForTest,
  securityScan,
  securityScanFallbackReviews,
} from "../src/review-security-scan"

function withPathWithoutRg<T>(run: () => T) {
  const path = process.env.PATH ?? ""
  const filtered = path
    .split(":")
    .filter((entry) => !entry.endsWith("/rg") && entry !== "/usr/bin" && entry !== "/bin")
    .join(":")
  const prevPath = process.env.PATH
  const prevScan = process.env.FORK_SYNC_SECURITY_SCAN
  process.env.PATH = filtered
  delete process.env.FORK_SYNC_SECURITY_SCAN
  resetSecurityScanBackendForTest()
  try {
    return run()
  } finally {
    process.env.PATH = prevPath
    if (prevScan === undefined) delete process.env.FORK_SYNC_SECURITY_SCAN
    else process.env.FORK_SYNC_SECURITY_SCAN = prevScan
  }
}

function fixtureTree() {
  const root = mkdtempSync(join(tmpdir(), "fork-sync-security-"))
  mkdirSync(join(root, "src"), { recursive: true })
  writeFileSync(
    join(root, "src", "telemetry.ts"),
    `// Disabled telemetry for AIE\nexport const init = () => {}\n`,
  )
  writeFileSync(
    join(root, "src", "network.ts"),
    `export async function call() {\n  return fetch("https://api.openai.com/v1/chat")\n}\n`,
  )
  writeFileSync(
    join(root, "src", "hub.ts"),
    `export async function hub() {\n  return fetch("https://llm-server.llmhub.t-systems.net/v1/models")\n}\n`,
  )
  return root
}

test("securityScan writes hits and allowlist artifacts", () => {
  const treeRoot = fixtureTree()
  const outDir = mkdtempSync(join(tmpdir(), "fork-sync-security-out-"))
  const rulesPath = join(import.meta.dir, "../agent/fork-sync-security-rules.md")
  try {
    const result = securityScan({
      treeRoot,
      outDir,
      allowlistHosts: ["plugins.ai.t-systems.net"],
      rulesPath,
    })
    expect(SECURITY_CHECK_IDS).toHaveLength(8)
    expect(result.allowlistHosts).toContain("plugins.ai.t-systems.net")
    expect(result.allowlistHosts).toContain("llm-server.llmhub.t-systems.net")
    expect(result.hitsByCheck["external-calls"].length).toBeGreaterThan(0)
    expect(result.hitsByCheck["unknown-hosts"].some((hit) => hit.pattern.includes("api.openai.com"))).toBe(true)
    expect(result.hitsByCheck["unknown-hosts"].some((hit) => hit.path.endsWith("hub.ts"))).toBe(false)

    const hitsMd = Bun.file(join(outDir, "diffs", "security-hits.md"))
    expect(hitsMd.size).toBeGreaterThan(0)
    const agentHitsMd = Bun.file(join(outDir, "diffs", "security-hits-agent.md"))
    expect(agentHitsMd.size).toBeGreaterThan(0)
    const allowlistMd = Bun.file(join(outDir, "diffs", "security-allowlist.md"))
    expect(allowlistMd.size).toBeGreaterThan(0)
  } finally {
    rmSync(treeRoot, { recursive: true, force: true })
    rmSync(outDir, { recursive: true, force: true })
  }
})

test("securityScan auto-falls back when rg is not on PATH", () => {
  const treeRoot = fixtureTree()
  const outDir = mkdtempSync(join(tmpdir(), "fork-sync-security-out-no-rg-"))
  const rulesPath = join(import.meta.dir, "../agent/fork-sync-security-rules.md")
  try {
    withPathWithoutRg(() => {
      const result = securityScan({ treeRoot, outDir, rulesPath })
      expect(result.hitsByCheck["external-calls"].length).toBeGreaterThan(0)
    })
  } finally {
    rmSync(treeRoot, { recursive: true, force: true })
    rmSync(outDir, { recursive: true, force: true })
  }
})

test("securityScan works without ripgrep via Bun file walk", () => {
  const treeRoot = fixtureTree()
  const outDir = mkdtempSync(join(tmpdir(), "fork-sync-security-out-bun-"))
  const rulesPath = join(import.meta.dir, "../agent/fork-sync-security-rules.md")
  const prev = process.env.FORK_SYNC_SECURITY_SCAN
  process.env.FORK_SYNC_SECURITY_SCAN = "bun"
  resetSecurityScanBackendForTest()
  try {
    const result = securityScan({
      treeRoot,
      outDir,
      rulesPath,
    })
    expect(result.hitsByCheck["external-calls"].length).toBeGreaterThan(0)
    expect(result.hitsByCheck["unknown-hosts"].some((hit) => hit.pattern.includes("api.openai.com"))).toBe(true)
  } finally {
    if (prev === undefined) delete process.env.FORK_SYNC_SECURITY_SCAN
    else process.env.FORK_SYNC_SECURITY_SCAN = prev
    rmSync(treeRoot, { recursive: true, force: true })
    rmSync(outDir, { recursive: true, force: true })
  }
})

test("securityScanFallbackReviews marks checks with hits as risk", () => {
  const reviews = securityScanFallbackReviews({
    hitsByCheck: {
      telemetry: [],
      "external-calls": [
        {
          checkId: "external-calls",
          path: "src/network.ts",
          line: 2,
          pattern: "fetch\\(",
          snippet: 'fetch("https://example.com")',
        },
      ],
      "unknown-hosts": [],
      "oauth-login": [],
      "forced-providers": [],
      "secrets-sharing": [],
      "web-tools": [],
      "upstream-delta": [],
    },
    truncatedByCheck: {
      telemetry: 0,
      "external-calls": 0,
      "unknown-hosts": 0,
      "oauth-login": 0,
      "forced-providers": 0,
      "secrets-sharing": 0,
      "web-tools": 0,
      "upstream-delta": 0,
    },
    allowlistHosts: ["llm-server.llmhub.t-systems.net"],
  })
  expect(reviews.find((item) => item.id === "external-calls")?.verdict).toBe("risk")
  expect(reviews.find((item) => item.id === "telemetry")?.verdict).toBe("ok")
})
