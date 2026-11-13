import { expect, test } from "bun:test"
import { classifyAgentFailure, buildModifyPrompt } from "../src/dispatch-opencode"
import { definePatch } from "../src/patch"

test("classifyAgentFailure names CloudWAF 418 as a bad hub API key", () => {
  const html = `<meta http-equiv="Server" content="CloudWAF"><title>The access is blocked.</title>418`
  expect(classifyAgentFailure(html)).toContain("AIE_API_KEY")
  expect(classifyAgentFailure("opencode run failed (exit 1)")).toBe("")
})

test("classifyAgentFailure names an unknown hub model", () => {
  const hint = classifyAgentFailure("Error: Model not found: ai-engineer/Qwen3.6-35B-A3B-FP8.")
  expect(hint).toContain("Qwen3.6-35B-A3B-FP8")
  expect(hint).toContain("Bun.spawn")
})

test("classifyAgentFailure names gpt-oss Harmony stream failure", () => {
  const hint = classifyAgentFailure("Unexpected token 200002 while expecting start token 200006")
  expect(hint).toContain("small_model")
})

test("classifyAgentFailure names a generic OpenCode stream crash", () => {
  const hint = classifyAgentFailure(`Error: { "name": "UnknownError", "data": { "message": "Unexpected server error." } }`)
  expect(hint).toContain("UnknownError")
})

test("classifyAgentFailure names hub transport decode errors", () => {
  const hint = classifyAgentFailure('Error: "upstream transport error: error decoding response body"')
  expect(hint).toContain("transport error")
  expect(hint).toContain("GLM-5.3-Flash-Preview")
})

test("classifyAgentFailure names an auto-rejected external_directory read", () => {
  const hint = classifyAgentFailure(
    "! permission requested: external_directory (/Users/example/x); auto-rejecting\nThe user rejected permission to use this specific tool call.",
  )
  expect(hint).toContain("worktree")
})

test("buildModifyPrompt lists greps and the configured npm scope", () => {
  const patch = definePatch({
    id: "binary-launcher-aie",
    title: "launcher",
    strategy: "modify",
    intent: 'path.join(modules, "@aie", name, "bin", binary)',
    targets: ["bin/app"],
    verify: [
      { pattern: "@aie", path: "bin/app" },
      { pattern: "@aie-scoped", path: "bin/app", expect: "absent" },
    ],
  })
  const prompt = buildModifyPrompt(patch, { npmScope: "@aie" })
  expect(prompt).toContain('path.join(modules, "@aie", name, "bin", binary)')
  expect(prompt).toContain(`MUST contain ${JSON.stringify("@aie")}`)
  expect(prompt).toContain(`MUST NOT contain ${JSON.stringify("@aie-scoped")}`)
  expect(prompt).toContain('Never invent a scope named "@aie-scoped"')
  expect(prompt).toContain("Do not reconstruct an old release")
  expect(prompt).toContain("Do not fetch URLs")
  expect(prompt).toContain("offset out of range")
})
