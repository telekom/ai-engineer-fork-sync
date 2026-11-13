import { existsSync, mkdirSync, writeFileSync } from "fs"
import { join } from "path"

function homeDir() {
  return process.env.HOME?.trim() || "/tmp"
}

export function opencodeCacheDir() {
  return join(process.env.XDG_CACHE_HOME?.trim() || join(homeDir(), ".cache"), "opencode")
}

export function opencodeDataDir() {
  return join(process.env.XDG_DATA_HOME?.trim() || join(homeDir(), ".local/share"), "opencode")
}

function setDefault(name: string, value: string) {
  if (!process.env[name]?.trim()) process.env[name] = value
}

function writeIfMissing(path: string, body: string, mode?: number) {
  if (existsSync(path)) return false
  writeFileSync(path, body, mode !== undefined ? { mode } : undefined)
  return true
}

/**
 * OpenCode's Effect FileSystem.readFile is traced. On a fresh runner the
 * models.dev cache and auth store are missing; OpenCode recovers, but the
 * failed read still lands in Langfuse as `NotFound: FileSystem.readFile`.
 *
 * Seed the files so the reads succeed. OPENCODE_AUTH_CONTENT short-circuits
 * the auth.json read; OPENCODE_DISABLE_MODELS_FETCH skips models.dev egress
 * (blocked in CI) after the cache hit.
 */
export function seedOpencodeHome() {
  const cache = opencodeCacheDir()
  const data = opencodeDataDir()
  mkdirSync(cache, { recursive: true })
  mkdirSync(data, { recursive: true })
  const models = join(cache, "models.json")
  const auth = join(data, "auth.json")
  const wroteModels = writeIfMissing(models, "{}\n")
  const wroteAuth = writeIfMissing(auth, "{}\n", 0o600)
  setDefault("OPENCODE_AUTH_CONTENT", "{}")
  setDefault("OPENCODE_DISABLE_MODELS_FETCH", "1")
  return { models, auth, wroteModels, wroteAuth }
}
