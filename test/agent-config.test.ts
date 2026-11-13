import { expect, test } from "bun:test"
import { withAgentModels, withOtel, qualifyAgentModel } from "../src/agent-config"

const sample = `{
  "experimental": { "openTelemetry": false },
  "model": "ai-engineer/gpt-oss-120b",
  "small_model": "ai-engineer/gpt-oss-120b",
  "disabled_providers": ["opencode", "openrouter"],
  "provider": {
    "ai-engineer": {
      "models": {
        "gpt-oss-120b": { "name": "gpt-oss-120b" }
      }
    }
  }
}`

test("withAgentModels writes the same id into model and small_model", () => {
  const next = withAgentModels(sample, "ai-engineer/Mistral-Small-4-119B-2603")
  expect(next).toContain('"model": "ai-engineer/Mistral-Small-4-119B-2603"')
  expect(next).toContain('"small_model": "ai-engineer/Mistral-Small-4-119B-2603"')
  expect(next).not.toContain('"model": "ai-engineer/gpt-oss-120b"')
})

test("withAgentModels qualifies a bare GLM-5.2 id and adds it to the catalog", () => {
  const next = withAgentModels(sample, "GLM-5.2")
  expect(next).toContain('"model": "ai-engineer/GLM-5.2"')
  expect(next).toContain('"small_model": "ai-engineer/GLM-5.2"')
  expect(next).toContain('"GLM-5.2":')
})

test("withAgentModels leaves the file alone when no model is set", () => {
  expect(withAgentModels(sample)).toBe(sample)
})

test("qualifyAgentModel prefixes ai-engineer when the id has no slash", () => {
  expect(qualifyAgentModel("GLM-5.2")).toBe("ai-engineer/GLM-5.2")
  expect(qualifyAgentModel("ai-engineer/GLM-5.2")).toBe("ai-engineer/GLM-5.2")
})

test("withOtel enables the plugin only when Langfuse is configured", () => {
  const on = withOtel(sample, true)
  expect(on).toContain('"openTelemetry": true')
  expect(on).toContain("@devtheops/opencode-plugin-otel")
  const off = withOtel(on, false)
  expect(off).toContain('"openTelemetry": false')
  expect(off).not.toContain("@devtheops/opencode-plugin-otel")
})
