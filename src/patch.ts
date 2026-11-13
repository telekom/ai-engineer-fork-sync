import { z } from "zod"

export const VerifyCheckSchema = z.object({
  pattern: z.string().min(1),
  path: z.string().min(1),
  expect: z.enum(["present", "absent"]).default("present"),
})

export const PatchSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  strategy: z.enum(["add", "modify", "removal"]),
  intent: z.string().min(1),
  targets: z.array(z.string().min(1)).min(1),
  verify: z.array(VerifyCheckSchema).min(1),
})

export type Strategy = Patch["strategy"]
export type VerifyCheck = z.infer<typeof VerifyCheckSchema>
export type Patch = z.infer<typeof PatchSchema>
export type PatchInput = z.input<typeof PatchSchema>

export function definePatch(input: PatchInput): Patch {
  return PatchSchema.parse(input)
}
