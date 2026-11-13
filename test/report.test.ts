import { test, expect } from "bun:test"
import { renderReport } from "../src/report"

test("report summarizes results and flags needs-human", () => {
  const md = renderReport({
    tag: "v1.16.1",
    drift: { missing: [], uncovered: [{ marker: "@aie", file: "x.ts" }], ok: false },
    results: [
      {
        id: "provider-ai-engineer",
        strategy: "removal",
        status: "ok",
        how: "removal",
        verify: { id: "provider-ai-engineer", ok: true, checks: [] },
      },
      {
        id: "binary-launcher-aie",
        strategy: "modify",
        status: "needs-human",
        how: "fallback",
        verify: { id: "binary-launcher-aie", ok: false, checks: [] },
      },
    ],
  })
  expect(md).toContain("v1.16.1")
  expect(md).toContain("needs-human")
  expect(md).toContain("binary-launcher-aie")
  expect(md).toContain("removal")
  expect(md).toContain("1/2") // ok count
  expect(md).toContain("x.ts") // drift surfaced
  expect(md).toContain("fallback")
  expect(md).toContain("Agent fallbacks")
})
