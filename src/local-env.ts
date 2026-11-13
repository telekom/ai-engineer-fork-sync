import { existsSync, readFileSync } from "fs"
import { join } from "path"

function loadFile(path: string) {
  if (!existsSync(path)) return
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("#")) continue
    const eq = trimmed.indexOf("=")
    if (eq < 0) continue
    const key = trimmed.slice(0, eq).trim()
    let value = trimmed.slice(eq + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    if (!process.env[key]?.trim()) process.env[key] = value
  }
}

/** Highest-priority file first. Existing process.env always wins. */
export function loadLocalEnv() {
  const tree = process.env.FORK_SYNC_TREE?.trim()
  const files = [
    process.env.FORK_SYNC_ENV?.trim(),
    tree ? join(tree, "script/fork-sync/.env") : undefined,
    join(process.cwd(), "script/fork-sync/.env"),
    join(import.meta.dir, "..", ".env"),
  ]
  for (const path of files) {
    if (path) loadFile(path)
  }
}
