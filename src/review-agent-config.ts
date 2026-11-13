import { mkdirSync } from "fs"
import { join } from "path"
import { applyLangfuseEnv } from "./langfuse"
import { withAgentModels, withOtel } from "./agent-config"

export async function seedReviewAgentConfig(destDir: string, engineDir: string) {
  const langfuse = applyLangfuseEnv()
  const bundledConfig = join(engineDir, "agent-opencode.jsonc")
  if (!(await Bun.file(bundledConfig).exists())) return

  const chosen = process.env.FORK_SYNC_CHEAP_MODEL?.trim()
  let text = withOtel(withAgentModels(await Bun.file(bundledConfig).text(), chosen), langfuse.configured)
  const dest = join(destDir, "agent-opencode.jsonc")
  await Bun.write(dest, text)

  const isolatedDir = join(destDir, "agent-config")
  mkdirSync(join(isolatedDir, "agent"), { recursive: true })
  await Bun.write(join(isolatedDir, "opencode.jsonc"), text)

  for (const name of [
    "fork-sync-reapply.md",
    "fork-sync-review.md",
    "fork-sync-security-triage.md",
    "fork-sync-security-fix.md",
  ]) {
    const agentMd = join(engineDir, "agent", name)
    if (await Bun.file(agentMd).exists()) {
      await Bun.write(join(isolatedDir, "agent", name), await Bun.file(agentMd).text())
    }
  }

  if (!process.env.OPENCODE_CONFIG?.trim()) process.env.OPENCODE_CONFIG = dest
  if (!process.env.OPENCODE_CONFIG_DIR?.trim()) process.env.OPENCODE_CONFIG_DIR = isolatedDir
  if (!process.env.OPENCODE_DISABLE_PROJECT_CONFIG?.trim()) process.env.OPENCODE_DISABLE_PROJECT_CONFIG = "1"
}
