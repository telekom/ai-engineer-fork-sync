import { expect, test } from "bun:test"
import {
  REVIEW_NOTE_MARKER,
  collectSecurityDiscussionReplies,
  filterFixRequestedReplies,
  isFixRequested,
  parseSecurityDiscussionId,
  renderPr,
  securityDiscussionMarker,
  testPackageName,
  upsertPullRequest,
  upsertPullRequestComment,
  upsertSecurityDiscussions,
} from "../src/pr"

const repository = "acme/opencode"

test("renderPr describes the try-out package and does not mention a client -aie tag as done", () => {
  const pr = renderPr({
    upstreamTag: "v1.18.18",
    testTag: "v1.18.18-test",
    reviewBranch: "sync/1.18.18-aie",
    targetBranch: "aie",
    aieRef: "v1.18.10-aie",
    model: "ai-engineer/Qwen3.6-35B-A3B-FP8",
    actor: "kristof",
    conformity: "PASS",
    repository,
    registryHost: "npm.pkg.github.com",
    serverHost: "github.com",
    packageName: "@aie/opencode",
    npmScope: "@aie",
    results: [
      {
        id: "binary-launcher-aie",
        strategy: "modify",
        status: "ok",
        how: "fallback",
        verify: { id: "binary-launcher-aie", ok: true, checks: [] },
      },
      {
        id: "publish-github",
        strategy: "add",
        status: "ok",
        how: "checkout",
        verify: { id: "publish-github", ok: true, checks: [] },
      },
    ],
  })
  expect(testPackageName("v1.18.18-test")).toBe("1.18.18-test")
  expect(pr.title).toContain("v1.18.18")
  expect(pr.title).toContain("v1.18.18-test")
  expect(pr.body).toContain("@aie/opencode@1.18.18-test")
  expect(pr.body).toContain("dist-tag **test**")
  expect(pr.body).toContain("npm config set @aie:registry https://npm.pkg.github.com")
  expect(pr.body).toContain('//npm.pkg.github.com/:_authToken="YOUR_GITHUB_TOKEN"')
  expect(pr.body).toContain("fallback (copied, not agent)")
  expect(pr.body).toContain("Do **not** create `v1.18.18-aie`")
  expect(pr.body).toContain("sync/1.18.18-aie")
  expect(pr.body).toContain("This pull request is for **review and tester install**")
  expect(pr.body).toContain("the pull request")
  expect(pr.body.toLowerCase()).not.toContain("gitlab")
})

test("renderPr for vsix tells testers to download the GitHub Release, not npmjs", () => {
  const pr = renderPr({
    upstreamTag: "v3.80.1",
    testTag: "v3.80.1-test",
    reviewBranch: "sync/3.80.1-aie",
    targetBranch: "aie",
    aieRef: "v3.72.0-1-aie",
    model: "ai-engineer/Qwen3.6-35B-A3B-FP8",
    actor: "kristof",
    conformity: "PASS",
    repository: "acme/zoo",
    registryHost: "npm.pkg.github.com",
    serverHost: "github.com",
    packageName: "zoo-code",
    npmScope: "@aie",
    installKind: "vsix",
    genericPackage: "zoocode-aie",
    results: [
      {
        id: "actions",
        strategy: "add",
        status: "ok",
        how: "checkout",
        verify: { id: "actions", ok: true, checks: [] },
      },
    ],
  })
  expect(pr.body).toContain(
    "https://github.com/acme/zoo/releases/download/v3.80.1-test/zoo-code-3.80.1-test.vsix",
  )
  expect(pr.body).toContain("GitHub Release `v3.80.1-test`")
  expect(pr.body).toContain("Authorization: Bearer YOUR_GITHUB_TOKEN")
  expect(pr.body).toContain("code --install-extension zoo-code-3.80.1-test.vsix")
  expect(pr.body).toContain("**not** an npm package")
  expect(pr.body).toContain("registry.npmjs.org")
  expect(pr.body).not.toContain("npm install -g")
  expect(pr.body).not.toContain("npm.pkg.github.com")
  expect(pr.body.toLowerCase()).not.toContain("gitlab")
})

test("renderPr for source tells testers to run from git, not npmjs", () => {
  const pr = renderPr({
    upstreamTag: "v7.6.0",
    testTag: "v7.6.0-test",
    reviewBranch: "sync/7.6.0-aie",
    targetBranch: "aie",
    aieRef: "origin/aie",
    model: "ai-engineer/GLM-5.2",
    actor: "kristof",
    conformity: "PASS",
    repository,
    registryHost: "npm.pkg.github.com",
    serverHost: "github.com",
    packageName: "@kilocode/cli",
    npmScope: "@aie",
    installKind: "source",
    installNotes: "Do not install kilocode.kilo-code from the VS Code Marketplace — that is upstream.",
    installCommands: [
      "git fetch origin tag $TEST_TAG",
      "git checkout $TEST_TAG",
      "bun install",
      "bun run extension",
      "bun --cwd packages/opencode run dev",
    ],
    results: [
      {
        id: "telemetry-disabled",
        strategy: "modify",
        status: "ok",
        how: "agent",
        verify: { id: "telemetry-disabled", ok: true, checks: [] },
      },
    ],
  })
  expect(pr.body).toContain("git checkout v7.6.0-test")
  expect(pr.body).toContain("bun run extension")
  expect(pr.body).toContain("bun --cwd packages/opencode run dev")
  expect(pr.body).toContain("kilocode.kilo-code")
  expect(pr.body).toContain("`npm install -g @kilocode/cli` looks up registry.npmjs.org")
  expect(pr.body).toContain("GitHub Packages")
  expect(pr.body).not.toContain("npm install -g @kilocode/cli@")
  expect(pr.body).not.toContain("npm.pkg.github.com")
  expect(pr.body).not.toContain("releases/download")
})

test("upsertPullRequestComment replaces prior marker comment and prepends marker when missing", async () => {
  const calls: { url: string; method: string; body?: string; authorization?: string | null }[] = []
  const original = globalThis.fetch
  globalThis.fetch = (async (input, init) => {
    const url = String(input)
    const method = init?.method ?? "GET"
    const body = typeof init?.body === "string" ? init.body : undefined
    const headers = new Headers(init?.headers)
    calls.push({ url, method, body, authorization: headers.get("authorization") })
    expect(headers.get("private-token")).toBeNull()
    if (url.includes("/issues/5/comments?") && method === "GET") {
      return new Response(JSON.stringify([{ id: 99, body: `${REVIEW_NOTE_MARKER}\nold` }]), { status: 200 })
    }
    if (url.endsWith("/issues/comments/99") && method === "DELETE") return new Response("", { status: 204 })
    if (url.endsWith("/issues/5/comments") && method === "POST") {
      return new Response(JSON.stringify({ id: 100, body, html_url: "https://github.com/acme/opencode/pull/5#issuecomment-100" }), {
        status: 201,
      })
    }
    return new Response("{}", { status: 404 })
  }) as typeof fetch

  await upsertPullRequestComment({
    apiBase: "https://api.github.com",
    repository,
    token: "token",
    pullNumber: 5,
    body: "# Fork-sync review\n\n| Objective | Verdict | Action |",
  })

  globalThis.fetch = original
  expect(calls.every((call) => call.authorization === "Bearer token")).toBe(true)
  expect(calls.some((c) => c.method === "DELETE" && c.url.includes("/issues/comments/99"))).toBe(true)
  const post = calls.find((c) => c.method === "POST")
  expect(post?.body).toContain(REVIEW_NOTE_MARKER)
  expect(post?.body).toContain("Fork-sync review")
})

test("upsertPullRequest opens a draft when none is open and updates an existing one", async () => {
  const calls: { url: string; method: string; body?: string }[] = []
  const original = globalThis.fetch
  let open = true
  globalThis.fetch = (async (input, init) => {
    const url = String(input)
    const method = init?.method ?? "GET"
    const body = typeof init?.body === "string" ? init.body : undefined
    calls.push({ url, method, body })
    if (url.includes("/pulls?") && method === "GET") {
      return new Response(
        open
          ? JSON.stringify([{ number: 7, html_url: "https://github.com/acme/opencode/pull/7", head: { ref: "sync/1-aie" } }])
          : "[]",
        { status: 200 },
      )
    }
    if (url.endsWith("/pulls/7") && method === "PATCH") {
      return new Response(JSON.stringify({ number: 7, html_url: "https://github.com/acme/opencode/pull/7" }), { status: 200 })
    }
    if (url.endsWith("/pulls") && method === "POST") {
      return new Response(JSON.stringify({ number: 8, html_url: "https://github.com/acme/opencode/pull/8" }), { status: 201 })
    }
    return new Response("{}", { status: 404 })
  }) as typeof fetch

  const updated = await upsertPullRequest({
    apiBase: "https://api.github.com",
    repository,
    token: "token",
    sourceBranch: "sync/1-aie",
    targetBranch: "aie",
    title: "title",
    body: "body",
  })
  open = false
  const created = await upsertPullRequest({
    apiBase: "https://api.github.com",
    repository,
    token: "token",
    sourceBranch: "sync/1-aie",
    targetBranch: "aie",
    title: "title",
    body: "body",
  })
  globalThis.fetch = original
  expect(updated.number).toBe(7)
  expect(created.number).toBe(8)
  const patch = calls.find((c) => c.method === "PATCH")
  expect(patch?.body).toContain('"draft":true')
  const post = calls.find((c) => c.method === "POST")
  expect(post?.body).toContain('"draft":true')
  expect(post?.body).toContain('"head":"sync/1-aie"')
  expect(post?.body).toContain('"base":"aie"')
})

test("securityDiscussionMarker is stable per check id", () => {
  expect(securityDiscussionMarker("unknown-hosts")).toBe("<!-- fork-sync-review-security:unknown-hosts -->")
  expect(parseSecurityDiscussionId(securityDiscussionMarker("telemetry"))).toBe("telemetry")
})

test("isFixRequested recognizes common approval phrases", () => {
  expect(isFixRequested("please fix")).toBe(true)
  expect(isFixRequested("LGTM, go ahead")).toBe(true)
  expect(isFixRequested("looks risky, need more info")).toBe(false)
})

test("filterFixRequestedReplies keeps only approved threads", () => {
  const approved = filterFixRequestedReplies([
    { checkId: "telemetry", discussionId: "d1", author: "dev1", body: "fix" },
    { checkId: "unknown-hosts", discussionId: "d2", author: "dev2", body: "not sure yet" },
  ])
  expect(approved).toHaveLength(1)
  expect(approved[0]?.checkId).toBe("telemetry")
})

test("collectSecurityDiscussionReplies gathers human replies after the bot note", () => {
  const replies = collectSecurityDiscussionReplies([
    {
      id: "d1",
      notes: [
        { id: 1, body: `${securityDiscussionMarker("telemetry")}\nproblem` },
        { id: 2, body: "please fix", author: { username: "dev1" } },
      ],
    },
    {
      id: "d2",
      notes: [{ id: 3, body: "unrelated" }],
    },
  ])
  expect(replies).toHaveLength(1)
  expect(replies[0]?.checkId).toBe("telemetry")
  expect(replies[0]?.author).toBe("dev1")
  expect(replies[0]?.body).toBe("please fix")
})

test("upsertSecurityDiscussions updates existing thread and creates new ones", async () => {
  const calls: { url: string; method: string; body?: string }[] = []
  const original = globalThis.fetch
  globalThis.fetch = (async (input, init) => {
    const url = String(input)
    const method = init?.method ?? "GET"
    const body = typeof init?.body === "string" ? init.body : undefined
    calls.push({ url, method, body })
    if (url.includes("/pulls/5/comments?") && method === "GET") {
      return new Response(
        JSON.stringify([
          {
            id: 10,
            body: `${securityDiscussionMarker("telemetry")}\nold`,
            user: { login: "bot" },
            in_reply_to_id: null,
          },
        ]),
        { status: 200 },
      )
    }
    if (url.includes("/pulls/comments/10") && method === "PATCH") {
      return new Response(JSON.stringify({ id: 10, body }), { status: 200 })
    }
    if (url.endsWith("/repos/acme/opencode/pulls/5") && method === "GET") {
      return new Response(JSON.stringify({ head: { sha: "abc123" } }), { status: 200 })
    }
    if (url.includes("/pulls/5/files") && method === "GET") {
      return new Response(JSON.stringify([{ filename: "README.md" }]), { status: 200 })
    }
    if (url.endsWith("/pulls/5/comments") && method === "POST") {
      return new Response(JSON.stringify({ id: 11, body, user: { login: "bot" } }), { status: 201 })
    }
    return new Response("{}", { status: 404 })
  }) as typeof fetch

  const results = await upsertSecurityDiscussions({
    apiBase: "https://api.github.com",
    repository,
    token: "token",
    pullNumber: 5,
    threads: [
      { checkId: "telemetry", body: `${securityDiscussionMarker("telemetry")}\nupdated` },
      { checkId: "unknown-hosts", body: `${securityDiscussionMarker("unknown-hosts")}\nnew` },
    ],
  })

  globalThis.fetch = original
  expect(results).toHaveLength(2)
  expect(results.find((row) => row.checkId === "telemetry")?.created).toBe(false)
  expect(results.find((row) => row.checkId === "unknown-hosts")?.created).toBe(true)
  expect(calls.some((c) => c.method === "PATCH" && c.url.includes("/pulls/comments/10"))).toBe(true)
  const post = calls.find((c) => c.method === "POST" && c.url.endsWith("/pulls/5/comments"))
  expect(post?.body).toContain('"commit_id":"abc123"')
  expect(post?.body).toContain('"path":"README.md"')
  expect(post?.body).toContain('"subject_type":"file"')
})
