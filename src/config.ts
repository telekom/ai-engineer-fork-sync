import { resolve } from "path"
import { pathToFileURL } from "url"
import { z } from "zod"
import { definePatch, PatchSchema, type Patch } from "./patch"

export const ForkSyncConfigSchema = z.object({
  patches: z.array(PatchSchema).min(1),
  packageName: z.string().min(1),
  npmScope: z.string().min(1).default("@aie"),
  installKind: z.enum(["npm", "vsix", "source"]).default("npm"),
  genericPackage: z.string().min(1).optional(),
  installNotes: z.string().min(1).optional(),
  installCommands: z.array(z.string().min(1)).optional(),
  defaultAieRef: z.string().min(1).optional(),
  markers: z.array(z.string().min(1)).optional(),
  securityAllowlistHosts: z.array(z.string().min(1)).optional(),
  targetBranch: z.string().min(1).default("aie"),
  packageDir: z.string().min(1).optional(),
})

export type ForkSyncConfig = z.infer<typeof ForkSyncConfigSchema>
export type ForkSyncConfigInput = z.input<typeof ForkSyncConfigSchema>

function treeRoot() {
  return process.env.FORK_SYNC_TREE ?? process.cwd()
}

async function importFile(path: string) {
  return import(pathToFileURL(resolve(path)).href)
}

function fromModule(mod: Record<string, unknown>, fallbackPackageName: string): ForkSyncConfig {
  if (mod.config !== undefined) return ForkSyncConfigSchema.parse(mod.config)
  if (mod.default !== undefined) return ForkSyncConfigSchema.parse(mod.default)
  if (Array.isArray(mod.PATCHES)) {
    return ForkSyncConfigSchema.parse({
      patches: mod.PATCHES,
      packageName: fallbackPackageName,
    })
  }
  throw new Error(`No config, default, or PATCHES export in catalog file`)
}

export async function loadConfig(tree = treeRoot()): Promise<ForkSyncConfig> {
  const fallbackPackageName = process.env.FORK_SYNC_PACKAGE_NAME?.trim() ?? ""
  const explicit = process.env.FORK_SYNC_CONFIG?.trim()
  const candidates = explicit
    ? [explicit]
    : [
        resolve(tree, "script/fork-sync/config.ts"),
        resolve(tree, "script/fork-sync/src/patches.ts"),
      ]
  for (const path of candidates) {
    if (!(await Bun.file(path).exists())) continue
    return fromModule((await importFile(path)) as Record<string, unknown>, fallbackPackageName)
  }
  throw new Error(
    `No fork-sync catalog found. Set FORK_SYNC_CONFIG or add script/fork-sync/config.ts under ${tree}`,
  )
}

export function outDir() {
  return process.env.FORK_SYNC_OUT_DIR?.trim() || resolve(import.meta.dir, "..", "out")
}

export function aieRef(config?: Pick<ForkSyncConfig, "defaultAieRef">) {
  return process.env.AIE_REF?.trim() || config?.defaultAieRef || "origin/aie"
}

export { definePatch }
export type { Patch }
