import { expect, test } from "bun:test"
import {
  REVIEW_NOTE_MARKER,
  extractAgentReport,
  parseReviewReport,
  renderFallbackReview,
  renderReviewReport,
  renderSecurityDiscussionNote,
  summaryTableLines,
  worstVerdict,
} from "../src/review-report"
import { securityDiscussionMarker } from "../src/pr"
import { definePatch } from "../src/patch"
import {
  buildObjectiveReviewPrompt,
  buildReviewPrompt,
  buildSecurityFixPrompt,
  buildSecurityReviewPrompt,
} from "../src/dispatch-review"
import { SECURITY_CHECK_IDS } from "../src/review-security-scan"

const patches = [
  definePatch({
    id: "binary-launcher-aie",
    title: "launcher",
    strategy: "modify",
    intent: "wire @aie",
    targets: ["bin/app"],
    verify: [{ pattern: "@aie", path: "bin/app" }],
  }),
  definePatch({
    id: "publish-github",
    title: "publish",
    strategy: "add",
    intent: "github publish",
    targets: ["script/publish.ts"],
    verify: [{ pattern: "@aie", path: "script/publish.ts" }],
  }),
]

test("extractAgentReport pulls markdown from fenced or plain output", () => {
  const plain = "thinking...\n# Fork-sync review — v1.0-aie → sync/2.0-aie\n\n| Objective | Verdict | Summary |"
  expect(extractAgentReport(plain)).toContain("# Fork-sync review")
  const fenced = "done\n```md\n# Fork-sync review — x\n\n| a | ok | — |\n```"
  expect(extractAgentReport(fenced)).toContain("# Fork-sync review")
})

test("parseReviewReport reads security and objective sections", () => {
  const md = `# Fork-sync review — v1.0-aie → sync/2.0-aie

## Security checks

| Check | Verdict | Summary |
| --- | --- | --- |
| telemetry | ok | no active telemetry |
| unknown-hosts | risk | openai.com fetch in runtime |

| Objective | Verdict | Summary |
| --- | --- | --- |
| binary-launcher-aie | needs-human | fallback copied last release |
| publish-github | ok | unchanged vs last release |

## Needs attention

### \`unknown-hosts\` — risk

**Rules:** S3
**Problem:** Phone-home to vendor API.
**Evidence:**
- \`src/net.ts:12\` — https://api.openai.com
**Fix:**
1. Disable or redirect to hub

### \`binary-launcher-aie\` — needs-human

**Rules:** R2
**Problem:** Last AIE file copied onto new upstream.
**Evidence:**
- \`bin/app\` — matches last release byte-for-byte
**Fix:**
1. Re-run modify with AIE_API_KEY

## Passed security checks

- **telemetry** — no active telemetry

## Passed objectives

- **publish-github** — unchanged vs last release; @aie scope correct
`
  const parsed = parseReviewReport(md, patches)
  expect(parsed.security).toHaveLength(SECURITY_CHECK_IDS.length)
  expect(parsed.security.find((item) => item.id === "unknown-hosts")?.verdict).toBe("risk")
  expect(parsed.security.find((item) => item.id === "telemetry")?.verdict).toBe("ok")
  expect(parsed.objectives).toHaveLength(2)
  expect(parsed.objectives[0]?.verdict).toBe("needs-human")
  expect(parsed.objectives[0]?.rules).toBe("R2")
  expect(parsed.objectives[1]?.verdict).toBe("ok")
  expect(worstVerdict([...parsed.security, ...parsed.objectives])).toBe("needs-human")
})

test("renderReviewReport compact pull request format collapses ok rows", () => {
  const md = renderReviewReport({
    aieRef: "v1.0-aie",
    reviewBranch: "sync/2.0-aie",
    security: [
      { id: "telemetry", verdict: "ok", summary: "no telemetry hits" },
      {
        id: "unknown-hosts",
        verdict: "risk",
        summary: "vendor API fetch",
        rules: "S3",
        problem: "openai.com in runtime",
        evidence: "- `src/net.ts:12`",
        fix: "1. Redirect to hub",
      },
    ],
    objectives: [
      {
        id: "publish-github",
        verdict: "ok",
        summary: "@aie publish script unchanged",
      },
      {
        id: "binary-launcher-aie",
        verdict: "needs-human",
        summary: "self-update hits public npm",
        rules: "R3",
        problem: "isAieScope() always false",
        evidence: "- `installation/index.ts`",
        fix: "1. Inject AIE_SCOPE at build time",
      },
    ],
    forPr: true,
  })
  expect(md).toContain(REVIEW_NOTE_MARKER)
  expect(md).toContain("## Security checks")
  expect(md).toContain("| Check | Verdict | Summary |")
  expect(md).toContain("| Objective | Verdict | Summary |")
  expect(md).toContain("## Needs attention")
  expect(md).toContain("**Problem:** openai.com in runtime")
  expect(md).toContain("<details>")
  expect(md).toContain("**telemetry** — no telemetry hits")
  expect(md).toContain("**publish-github** — @aie publish script unchanged")
  expect(md).not.toContain("Suggested action")
})

test("renderReviewReport artifact keeps verbose detail under attention items", () => {
  const md = renderReviewReport({
    aieRef: "v1.0-aie",
    reviewBranch: "sync/2.0-aie",
    security: [{ id: "telemetry", verdict: "ok", summary: "clean" }],
    objectives: [
      {
        id: "binary-launcher-aie",
        verdict: "needs-human",
        summary: "broken",
        problem: "short problem",
        whatChanged: "very long upstream drift narrative that should only appear in artifact detail",
      },
    ],
    forPr: false,
  })
  expect(md).toContain("Full agent detail")
  expect(md).toContain("very long upstream drift")
  expect(md).not.toContain("<summary>Passed (")
})

test("renderFallbackReview flags fallback modify patches and scan-only security", () => {
  const md = renderFallbackReview({
    patches: [patches[0]!],
    howById: new Map([["binary-launcher-aie", "fallback"]]),
    aieRef: "v1.0-aie",
    reviewBranch: "sync/2.0-aie",
    reason: "CloudWAF",
    securityScan: {
      hitsByCheck: {
        telemetry: [],
        "external-calls": [],
        "unknown-hosts": [
          {
            checkId: "unknown-hosts",
            path: "src/net.ts",
            line: 1,
            pattern: "unknown host api.openai.com",
            snippet: "https://api.openai.com",
          },
        ],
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
    },
    forPr: true,
  })
  expect(md).toContain("needs-human")
  expect(md).toContain("R2")
  expect(md).toContain("| unknown-hosts | risk |")
  expect(md).toContain("## Needs attention")
})

test("buildSecurityReviewPrompt references compact agent hits only", () => {
  const prompt = buildSecurityReviewPrompt({ treeRoot: "/tree", aieRef: "v1.0-aie", reviewBranch: "sync/2.0-aie" })
  expect(prompt).toContain("security-hits-agent.md")
  expect(prompt).toContain("security-rules.md")
  expect(prompt).toContain("Security triage only")
  expect(prompt).toContain("Do not review catalog Objectives")
})

test("buildSecurityReviewPrompt inlines scan artifacts and forbids tool use", () => {
  const prompt = buildSecurityReviewPrompt(
    { treeRoot: "/tree", aieRef: "v1.0-aie", reviewBranch: "sync/2.0-aie" },
    { rules: "# S1", hits: "# hits", allowlist: "# allow" },
  )
  expect(prompt).toContain("All inputs are inline below")
  expect(prompt).toContain("Do **not** open security-hits.md")
  expect(prompt).toContain("security-hosts.md")
  expect(prompt).toContain("# hits")
  expect(prompt).not.toContain("Read these files under the current working directory")
})

test("buildSecurityFixPrompt lists developer-approved checks only", () => {
  const prompt = buildSecurityFixPrompt(
    { treeRoot: "/tree", aieRef: "v1.0-aie", reviewBranch: "sync/2.0-aie" },
    [{ checkId: "telemetry", author: "dev1", body: "please fix" }],
  )
  expect(prompt).toContain("### `telemetry` (@dev1)")
  expect(prompt).toContain("review-dev-replies.md")
  expect(prompt).toContain("Developer-approved security fixes")
})

test("buildSecurityFixPrompt inlines scan artifacts and skips out/ reads", () => {
  const prompt = buildSecurityFixPrompt(
    { treeRoot: "/tree", aieRef: "v1.0-aie", reviewBranch: "sync/2.0-aie" },
    [{ checkId: "external-calls", author: "dev1", body: "fix" }],
    { rules: "# S2", hits: "# external hits", allowlist: "# allow" },
  )
  expect(prompt).toContain("### `external-calls` (@dev1)")
  expect(prompt).toContain("Do **not** read `script/fork-sync/out`")
  expect(prompt).toContain("# external hits")
  expect(prompt).toContain("# allow")
  expect(prompt).not.toContain("Read under the current working directory")
})

test("buildObjectiveReviewPrompt references objective diffs only", () => {
  const prompt = buildObjectiveReviewPrompt({ treeRoot: "/tree", aieRef: "v1.0-aie", reviewBranch: "sync/2.0-aie" })
  expect(prompt).toContain("script/fork-sync/out/diffs/objectives.md")
  expect(prompt).toContain("Objective review only")
  expect(prompt).toContain("Do not review security checks")
})

test("buildReviewPrompt still combines both passes", () => {
  const prompt = buildReviewPrompt({ treeRoot: "/tree", aieRef: "v1.0-aie", reviewBranch: "sync/2.0-aie" })
  expect(prompt).toContain("security-hits-agent.md")
  expect(prompt).toContain("objectives.md")
})

test("renderReviewReport with splitSecurityThreads omits security from Needs attention", () => {
  const md = renderReviewReport({
    aieRef: "v1.0-aie",
    reviewBranch: "sync/2.0-aie",
    security: [
      { id: "telemetry", verdict: "risk", summary: "posthog", problem: "active telemetry" },
      { id: "unknown-hosts", verdict: "ok", summary: "clean" },
    ],
    objectives: [
      { id: "publish-github", verdict: "needs-human", summary: "broken", problem: "scope wrong" },
    ],
    forPr: true,
    splitSecurityThreads: true,
  })
  expect(md).toContain("separate pull request review threads")
  expect(md).toContain("### `publish-github`")
  expect(md).not.toContain("### `telemetry`")
})

test("renderSecurityDiscussionNote includes marker and reply instructions", () => {
  const body = renderSecurityDiscussionNote(
    {
      id: "unknown-hosts",
      verdict: "risk",
      summary: "vendor API",
      rules: "S3",
      problem: "openai.com fetch",
      evidence: "- `src/net.ts:12`",
      fix: "1. Redirect to hub",
    },
    { aieRef: "v1.0-aie", reviewBranch: "sync/2.0-aie" },
  )
  expect(body).toContain(securityDiscussionMarker("unknown-hosts"))
  expect(body).toContain("Reply on **this thread**")
  expect(body).toContain("**Problem:** openai.com fetch")
})

test("summaryTableLines includes security and objectives", () => {
  const lines = summaryTableLines(
    [{ id: "publish-github", verdict: "ok", summary: "fine" }],
    [{ id: "telemetry", verdict: "ok", summary: "clean" }],
  )
  expect(lines.join("\n")).toContain("telemetry")
  expect(lines.join("\n")).toContain("publish-github")
})
