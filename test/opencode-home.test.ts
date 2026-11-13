import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { seedOpencodeHome } from "../src/opencode-home"

const names = [
  "HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  "OPENCODE_AUTH_CONTENT",
  "OPENCODE_DISABLE_MODELS_FETCH",
] as const

const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]))
const roots: string[] = []

afterEach(() => {
  for (const name of names) {
    if (saved[name] === undefined) delete process.env[name]
    else process.env[name] = saved[name]
  }
  while (roots.length) {
    const root = roots.pop()
    if (root) rmSync(root, { recursive: true, force: true })
  }
})

function isolate() {
  const root = mkdtempSync(join(tmpdir(), "fork-sync-opencode-home-"))
  roots.push(root)
  process.env.HOME = root
  process.env.XDG_CACHE_HOME = join(root, "cache")
  process.env.XDG_DATA_HOME = join(root, "data")
  delete process.env.OPENCODE_AUTH_CONTENT
  delete process.env.OPENCODE_DISABLE_MODELS_FETCH
  return root
}

test("seedOpencodeHome writes missing models.json and auth.json and sets skip env", () => {
  isolate()
  const result = seedOpencodeHome()
  expect(readFileSync(result.models, "utf8")).toBe("{}\n")
  expect(readFileSync(result.auth, "utf8")).toBe("{}\n")
  expect(result.wroteModels).toBe(true)
  expect(result.wroteAuth).toBe(true)
  expect(process.env.OPENCODE_AUTH_CONTENT).toBe("{}")
  expect(process.env.OPENCODE_DISABLE_MODELS_FETCH).toBe("1")
})

test("seedOpencodeHome does not overwrite existing files or env", () => {
  const root = isolate()
  const cache = join(root, "cache", "opencode")
  const data = join(root, "data", "opencode")
  mkdirSync(cache, { recursive: true })
  mkdirSync(data, { recursive: true })
  writeFileSync(join(cache, "models.json"), '{"keep":true}')
  writeFileSync(join(data, "auth.json"), '{"keep":"auth"}')
  process.env.OPENCODE_AUTH_CONTENT = '{"from":"env"}'
  process.env.OPENCODE_DISABLE_MODELS_FETCH = "0"
  const result = seedOpencodeHome()
  expect(readFileSync(result.models, "utf8")).toBe('{"keep":true}')
  expect(readFileSync(result.auth, "utf8")).toBe('{"keep":"auth"}')
  expect(result.wroteModels).toBe(false)
  expect(result.wroteAuth).toBe(false)
  expect(process.env.OPENCODE_AUTH_CONTENT).toBe('{"from":"env"}')
  expect(process.env.OPENCODE_DISABLE_MODELS_FETCH).toBe("0")
})
