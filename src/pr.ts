import type { ReapplyHow, ReapplyResult } from "./reapply"

export type PrInput = {
  upstreamTag: string
  testTag: string
  reviewBranch: string
  targetBranch: string
  aieRef: string
  model: string
  actor: string
  results: ReapplyResult[]
  conformity: "PASS" | "FAIL"
  repository: string
  registryHost: string
  serverHost: string
  packageName: string
  npmScope: string
  installKind?: "npm" | "vsix" | "source"
  genericPackage?: string
  installNotes?: string
  installCommands?: string[]
}

export function testPackageName(tag: string) {
  return tag.replace(/^v/, "")
}

export function githubServerHost() {
  const raw = process.env.GITHUB_SERVER_URL ?? "https://github.com"
  return raw.replace(/^https?:\/\//, "").replace(/\/$/, "")
}

export function githubApiContext() {
  const apiBase = (process.env.GITHUB_API_URL ?? "https://api.github.com").replace(/\/$/, "")
  const repository = process.env.GITHUB_REPOSITORY?.trim() ?? ""
  const token = process.env.PROJECT_ACCESS_TOKEN?.trim() || process.env.GITHUB_TOKEN?.trim() || ""
  return { apiBase, repository, token, ready: Boolean(repository && token) }
}

function expandInstallLine(line: string, input: PrInput, version: string) {
  return line
    .replaceAll("$TEST_TAG", input.testTag)
    .replaceAll("$REVIEW_BRANCH", input.reviewBranch)
    .replaceAll("$VERSION", version)
    .replaceAll("$PACKAGE_NAME", input.packageName)
}

function tryOutSection(input: PrInput, version: string) {
  if (input.installKind === "vsix") {
    const generic = input.genericPackage ?? input.packageName
    const vsixName = `${input.packageName}-${version}.vsix`
    const url = `https://${input.serverHost}/${input.repository}/releases/download/${input.testTag}/${encodeURIComponent(vsixName)}`
    return [
      `Automation tagged \`${input.testTag}\`. That starts the release workflow`,
      `and uploads \`${vsixName}\` to GitHub Release \`${input.testTag}\` (package \`${generic}\`).`,
      ``,
      `This is **not** an npm package. \`npm install ${input.packageName}\` looks up registry.npmjs.org.`,
      ``,
      "```bash",
      `curl -L \\`,
      `  -H "Authorization: Bearer YOUR_GITHUB_TOKEN" \\`,
      `  -H "Accept: application/octet-stream" \\`,
      `  -o ${vsixName} \\`,
      `  "${url}"`,
      `code --install-extension ${vsixName}`,
      "```",
    ]
  }
  if (input.installKind === "source") {
    const commands = (input.installCommands ?? [
      "git fetch origin tag $TEST_TAG",
      "git checkout $TEST_TAG",
    ]).map((line) => expandInstallLine(line, input, version))
    return [
      `Automation tagged \`${input.testTag}\`. That tag is for review only — there is no npm`,
      `or GitHub Packages publish.`,
      ``,
      `This is **not** an npm package. \`npm install -g ${input.packageName}\` looks up registry.npmjs.org.`,
      ...(input.installNotes ? ["", input.installNotes] : []),
      ``,
      "```bash",
      ...commands,
      "```",
    ]
  }
  return [
    `Automation tagged \`${input.testTag}\`. That starts \`build_test_package\` / \`publish_test\``,
    `and publishes \`${input.packageName}@${version}\` under dist-tag **test** (not latest).`,
    ``,
    "```bash",
    `npm config set ${input.npmScope}:registry https://${input.registryHost}`,
    `npm config set //${input.registryHost}/:_authToken="YOUR_GITHUB_TOKEN"`,
    `npm install -g ${input.packageName}@${version}`,
    "```",
  ]
}

export function renderPr(input: PrInput) {
  const version = testPackageName(input.testTag)
  const fallbacks = input.results.filter((r) => r.how === "fallback")
  const title = `chore(fork-sync): re-apply AIE onto ${input.upstreamTag} (try-out ${input.testTag})`
  const lines = [
    `AIE customizations re-applied onto pristine \`${input.upstreamTag}\`.`,
    ``,
    `This pull request is for **review and tester install**. It is **not** a client release.`,
    `Do **not** create \`${input.upstreamTag}-aie\` until testers are happy.`,
    ``,
    `## Try-out package`,
    ``,
    ...tryOutSection(input, version),
    ``,
    `## What landed`,
    ``,
    `| Patch | How | Status |`,
    `| --- | --- | --- |`,
    ...input.results.map((r) => `| ${r.id} | ${howLabel(r.how)} | ${r.status} |`),
    ``,
    `Conformity: **${input.conformity}**`,
    `AIE file source: \`${input.aieRef}\``,
    `Agent model: \`${input.model}\``,
    `Started by: \`${input.actor}\``,
    ``,
    fallbacks.length
      ? [
          `## Agent did not rewrite these files`,
          ``,
          `CloudWAF / agent failure. Copied the last shipped AIE file instead. Review:`,
          ...fallbacks.map((r) => `- \`${r.id}\``),
          ``,
        ].join("\n")
      : `Modify patches were applied by the agent.`,
    ``,
    `## Review note`,
    ``,
    `Target is \`${input.targetBranch}\`. If that branch is behind this upstream, the pull request`,
    `diff looks huge. The real AIE delta is the re-apply commit on \`${input.reviewBranch}\`.`,
    ``,
    `Branch: \`${input.reviewBranch}\` (name only — not a distribution tag).`,
  ]
  return { title, body: lines.flat().join("\n").trim() + "\n" }
}

function howLabel(how: ReapplyHow) {
  if (how === "fallback") return "fallback (copied, not agent)"
  if (how === "agent") return "agent"
  if (how === "checkout") return "copied"
  return how
}

export type PullRequest = { number: number; html_url: string; head?: { ref?: string; sha?: string } }
export type PullRequestNote = { id: number; body: string; author?: { username?: string } }
export type PullRequestDiscussion = { id: string; notes: PullRequestNote[] }

type GitHubComment = {
  id: number
  body?: string
  html_url?: string
  user?: { login?: string }
  in_reply_to_id?: number | null
}

export const REVIEW_NOTE_MARKER = "<!-- fork-sync-review -->"
export const SECURITY_DISCUSSION_MARKER_PREFIX = "<!-- fork-sync-review-security:"

export function securityDiscussionMarker(checkId: string) {
  return `${SECURITY_DISCUSSION_MARKER_PREFIX}${checkId} -->`
}

export function parseSecurityDiscussionId(body: string) {
  const match = body.match(/<!-- fork-sync-review-security:([^>]+) -->/)
  return match?.[1]?.trim() ?? ""
}

function githubHeaders(token: string) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "Content-Type": "application/json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "aie-fork-sync",
  }
}

function repoPath(repository: string) {
  const slash = repository.indexOf("/")
  if (slash <= 0 || slash !== repository.lastIndexOf("/") || slash === repository.length - 1) {
    throw new Error(`repository must be owner/repo, got ${repository}`)
  }
  return `${encodeURIComponent(repository.slice(0, slash))}/${encodeURIComponent(repository.slice(slash + 1))}`
}

function groupReviewComments(comments: GitHubComment[]): PullRequestDiscussion[] {
  const byId = new Map(comments.map((comment) => [comment.id, comment]))
  function rootId(comment: GitHubComment) {
    let current = comment
    const seen = new Set<number>()
    while (current.in_reply_to_id && byId.has(current.in_reply_to_id) && !seen.has(current.id)) {
      seen.add(current.id)
      const parent = byId.get(current.in_reply_to_id)
      if (!parent) break
      current = parent
    }
    return current.id
  }
  const groups = new Map<number, GitHubComment[]>()
  for (const comment of comments) {
    const id = rootId(comment)
    const notes = groups.get(id) ?? []
    notes.push(comment)
    groups.set(id, notes)
  }
  return [...groups.entries()].map(([id, notes]) => ({
    id: String(id),
    notes: notes
      .sort((a, b) => a.id - b.id)
      .map((note) => ({
        id: note.id,
        body: note.body ?? "",
        author: { username: note.user?.login },
      })),
  }))
}

export async function findOpenPullRequest(opts: {
  apiBase: string
  repository: string
  token: string
  sourceBranch: string
}): Promise<PullRequest | null> {
  const owner = opts.repository.slice(0, opts.repository.indexOf("/"))
  const listUrl = `${opts.apiBase}/repos/${repoPath(opts.repository)}/pulls?state=open&head=${encodeURIComponent(`${owner}:${opts.sourceBranch}`)}&per_page=20`
  const listed = await fetch(listUrl, { headers: githubHeaders(opts.token) })
  if (!listed.ok) throw new Error(`list pull requests failed (${listed.status}): ${await listed.text()}`)
  const open = (await listed.json()) as PullRequest[]
  if (!Array.isArray(open)) throw new Error("list pull requests returned an unexpected payload")
  return open.find((pr) => pr.head?.ref === opts.sourceBranch) ?? null
}

export async function upsertPullRequestComment(opts: {
  apiBase: string
  repository: string
  token: string
  pullNumber: number
  body: string
  marker?: string
}) {
  const repo = repoPath(opts.repository)
  const marker = opts.marker ?? REVIEW_NOTE_MARKER
  const headers = githubHeaders(opts.token)
  const notesUrl = `${opts.apiBase}/repos/${repo}/issues/${opts.pullNumber}/comments`
  const listed = await fetch(`${notesUrl}?per_page=100`, { headers })
  if (!listed.ok) throw new Error(`list pull request comments failed (${listed.status}): ${await listed.text()}`)
  const notes = (await listed.json()) as GitHubComment[]
  if (!Array.isArray(notes)) throw new Error("list pull request comments returned an unexpected payload")
  for (const note of notes) {
    if (!note.body?.includes(marker)) continue
    const deleted = await fetch(`${opts.apiBase}/repos/${repo}/issues/comments/${note.id}`, {
      method: "DELETE",
      headers,
    })
    if (!deleted.ok) throw new Error(`delete pull request comment failed (${deleted.status}): ${await deleted.text()}`)
  }
  const payload = opts.body.includes(marker) ? opts.body : `${marker}\n\n${opts.body}`
  const created = await fetch(notesUrl, {
    method: "POST",
    headers,
    body: JSON.stringify({ body: payload }),
  })
  if (!created.ok) throw new Error(`create pull request comment failed (${created.status}): ${await created.text()}`)
  return (await created.json()) as GitHubComment
}

export async function listPullRequestDiscussions(opts: {
  apiBase: string
  repository: string
  token: string
  pullNumber: number
}) {
  const listed = await fetch(
    `${opts.apiBase}/repos/${repoPath(opts.repository)}/pulls/${opts.pullNumber}/comments?per_page=100`,
    { headers: githubHeaders(opts.token) },
  )
  if (!listed.ok) throw new Error(`list pull request review comments failed (${listed.status}): ${await listed.text()}`)
  const comments = (await listed.json()) as GitHubComment[]
  if (!Array.isArray(comments)) throw new Error("list pull request review comments returned an unexpected payload")
  return groupReviewComments(comments)
}

async function updatePullRequestReviewComment(opts: {
  apiBase: string
  repository: string
  token: string
  noteId: number
  body: string
}) {
  const updated = await fetch(`${opts.apiBase}/repos/${repoPath(opts.repository)}/pulls/comments/${opts.noteId}`, {
    method: "PATCH",
    headers: githubHeaders(opts.token),
    body: JSON.stringify({ body: opts.body }),
  })
  if (!updated.ok) throw new Error(`update pull request review comment failed (${updated.status}): ${await updated.text()}`)
  return (await updated.json()) as GitHubComment
}

async function createPullRequestReviewComment(opts: {
  apiBase: string
  repository: string
  token: string
  pullNumber: number
  body: string
}) {
  const headers = githubHeaders(opts.token)
  const repo = repoPath(opts.repository)
  const pull = await fetch(`${opts.apiBase}/repos/${repo}/pulls/${opts.pullNumber}`, { headers })
  if (!pull.ok) throw new Error(`read pull request failed (${pull.status}): ${await pull.text()}`)
  const pullBody = (await pull.json()) as { head?: { sha?: string } }
  const sha = pullBody.head?.sha
  if (!sha) throw new Error("pull request head sha missing")
  const filesRes = await fetch(`${opts.apiBase}/repos/${repo}/pulls/${opts.pullNumber}/files?per_page=1`, { headers })
  if (!filesRes.ok) throw new Error(`list pull request files failed (${filesRes.status}): ${await filesRes.text()}`)
  const files = (await filesRes.json()) as { filename?: string }[]
  const path = Array.isArray(files) ? files[0]?.filename : undefined
  if (!path) throw new Error("pull request has no changed files to attach a review thread")
  const created = await fetch(`${opts.apiBase}/repos/${repo}/pulls/${opts.pullNumber}/comments`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      body: opts.body,
      commit_id: sha,
      path,
      subject_type: "file",
      side: "RIGHT",
    }),
  })
  if (!created.ok) throw new Error(`create pull request review comment failed (${created.status}): ${await created.text()}`)
  return (await created.json()) as GitHubComment
}

export type SecurityDiscussionReply = {
  checkId: string
  discussionId: string
  author: string
  body: string
}

export function isFixRequested(body: string) {
  const normalized = body.trim().toLowerCase()
  if (!normalized) return false
  return /\b(fix( it)?|please fix|go ahead|approved|lgtm|apply the fix)\b/.test(normalized)
}

export function filterFixRequestedReplies(replies: SecurityDiscussionReply[]) {
  return replies.filter((reply) => isFixRequested(reply.body))
}

export function collectSecurityDiscussionReplies(discussions: PullRequestDiscussion[]) {
  const replies: SecurityDiscussionReply[] = []
  for (const discussion of discussions) {
    const first = discussion.notes[0]
    if (!first?.body) continue
    const checkId = parseSecurityDiscussionId(first.body)
    if (!checkId) continue
    for (const note of discussion.notes.slice(1)) {
      if (!note.body?.trim()) continue
      replies.push({
        checkId,
        discussionId: discussion.id,
        author: note.author?.username ?? "unknown",
        body: note.body.trim(),
      })
    }
  }
  return replies
}

export async function upsertSecurityDiscussions(opts: {
  apiBase: string
  repository: string
  token: string
  pullNumber: number
  threads: { checkId: string; body: string }[]
}) {
  const discussions = await listPullRequestDiscussions(opts)
  const byCheckId = new Map<string, { discussionId: string; noteId: number }>()
  for (const discussion of discussions) {
    const first = discussion.notes[0]
    if (!first?.body) continue
    const checkId = parseSecurityDiscussionId(first.body)
    if (!checkId || byCheckId.has(checkId)) continue
    byCheckId.set(checkId, { discussionId: discussion.id, noteId: first.id })
  }

  const results: { checkId: string; discussionId: string; created: boolean }[] = []
  for (const thread of opts.threads) {
    const existing = byCheckId.get(thread.checkId)
    if (existing) {
      await updatePullRequestReviewComment({
        ...opts,
        noteId: existing.noteId,
        body: thread.body,
      })
      results.push({ checkId: thread.checkId, discussionId: existing.discussionId, created: false })
      continue
    }
    const created = await createPullRequestReviewComment({ ...opts, body: thread.body })
    results.push({ checkId: thread.checkId, discussionId: String(created.id), created: true })
  }
  return results
}

export async function upsertPullRequest(opts: {
  apiBase: string
  repository: string
  token: string
  sourceBranch: string
  targetBranch: string
  title: string
  body: string
}): Promise<PullRequest> {
  const headers = githubHeaders(opts.token)
  const existing = await findOpenPullRequest(opts)
  const repo = repoPath(opts.repository)
  if (existing) {
    const upd = await fetch(`${opts.apiBase}/repos/${repo}/pulls/${existing.number}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ title: opts.title, body: opts.body, draft: true }),
    })
    if (!upd.ok) throw new Error(`update pull request failed (${upd.status}): ${await upd.text()}`)
    return (await upd.json()) as PullRequest
  }
  const created = await fetch(`${opts.apiBase}/repos/${repo}/pulls`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      title: opts.title,
      body: opts.body,
      head: opts.sourceBranch,
      base: opts.targetBranch,
      draft: true,
    }),
  })
  if (!created.ok) throw new Error(`create pull request failed (${created.status}): ${await created.text()}`)
  return (await created.json()) as PullRequest
}
