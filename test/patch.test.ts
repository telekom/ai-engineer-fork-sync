import { test, expect } from "bun:test"
import { definePatch, PatchSchema } from "../src/patch"

test("definePatch normalizes defaults", () => {
  const p = definePatch({
    id: "demo",
    title: "Demo",
    strategy: "modify",
    intent: "Ensure X holds.",
    targets: ["packages/app/src/x.ts"],
    verify: [{ pattern: "X", path: "packages/app/src/x.ts" }],
  })
  expect(p.id).toBe("demo")
  expect(p.strategy).toBe("modify")
  expect(p.verify[0]).toMatchObject({ expect: "present" })
  expect(() => PatchSchema.parse(p)).not.toThrow()
})
