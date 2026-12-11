import { rm } from "fs/promises"
import { relative, resolve } from "path"
import type { Patch } from "./patch"
import { log } from "./log"
import { runVerify, type VerifyResult } from "./verify"

export type ModifyFn = (patch: Patch, treeRoot: string) => Promise<void>
export type MaterializeFn = (patch: Patch, treeRoot: string) => Promise<void>
export type ReapplyDeps = { dispatchModify: ModifyFn; materializeAdd: MaterializeFn }
export type ReapplyHow = "agent" | "checkout" | "fallback" | "removal" | "error"
export type ReapplyResult = {
  id: string
  strategy: Patch["strategy"]
  status: "ok" | "needs-human"
  how: ReapplyHow
  verify: VerifyResult
}

function createMutex() {
  let chain = Promise.resolve()
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn)
    chain = run.then(
      () => {},
      () => {},
    )
    return run
  }
}

const materializeMutex = createMutex()

function modifyConcurrencyLimit() {
  const raw = process.env.FORK_SYNC_MODIFY_CONCURRENCY?.trim()
  if (!raw) return Infinity
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 1) return Infinity
  return Math.floor(n)
}

async function runWithConcurrency<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  if (limit === Infinity || limit >= items.length) {
    await Promise.all(items.map((item) => fn(item)))
    return
  }
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const item = items[next++]
        if (item === undefined) return
        await fn(item)
      }
    }),
  )
}

function materializeRefs() {
  const primary = process.env.AIE_REF ?? "origin/aie"
  const tooling = process.env.FORK_SYNC_TOOLING_REF?.trim()
  if (tooling && tooling !== primary) return [primary, tooling]
  return [primary]
}

export const materializeViaGit: MaterializeFn = async (patch, treeRoot) =>
  materializeMutex(async () => {
    const refs = materializeRefs()
    const missing: string[] = []
    for (const target of patch.targets) {
      let checkedOut = false
      for (const ref of refs) {
        log("checkout", patch.id, { ref, target })
        const proc = Bun.spawn(["git", "checkout", ref, "--", target], {
          cwd: treeRoot,
          stdout: "inherit",
          stderr: "inherit",
        })
        if ((await proc.exited) === 0) {
          checkedOut = true
          break
        }
      }
      if (!checkedOut) missing.push(target)
    }
    if (missing.length === patch.targets.length) {
      throw new Error(
        `materializeAdd failed for ${patch.id}: none of ${patch.targets.join(", ")} exist on ${refs.join(" or ")}`,
      )
    }
    if (missing.length) log("checkout:skip", patch.id, { ref: refs.join(","), missing: missing.join(",") })
  })

export async function reapplyPatch(patch: Patch, treeRoot: string, deps: ReapplyDeps): Promise<ReapplyResult> {
  log("patch:start", patch.id, { strategy: patch.strategy, targets: patch.targets.join(",") })
  let stepOk = true
  let how: ReapplyHow = patch.strategy === "removal" ? "removal" : "checkout"
  try {
    if (patch.strategy === "add") {
      await deps.materializeAdd(patch, treeRoot)
      how = "checkout"
    } else if (patch.strategy === "modify") {
      try {
        await deps.dispatchModify(patch, treeRoot)
        how = "agent"
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        log("patch:fallback", patch.id, { reason })
        console.warn(
          `[fork-sync] AGENT DID NOT APPLY ${patch.id}. Copied last AIE file instead. ${reason}`,
        )
        await deps.materializeAdd(patch, treeRoot)
        how = "fallback"
      }
      const afterAgent = await runVerify(patch, treeRoot)
      if (!afterAgent.ok && how === "agent") {
        const reason = "agent exited 0 but verify still failed (likely edited the wrong tree)"
        log("patch:fallback", patch.id, { reason })
        console.warn(
          `[fork-sync] AGENT DID NOT APPLY ${patch.id}. Copied last AIE file instead. ${reason}`,
        )
        await deps.materializeAdd(patch, treeRoot)
        how = "fallback"
      }
    } else {
      for (const target of patch.targets) {
        const root = resolve(treeRoot)
        const abs = resolve(root, target)
        const rel = relative(root, abs)
        if (!rel || rel.startsWith("..")) throw new Error(`refusing to remove ${target}`)
        log("patch:removal", patch.id, { target })
        await rm(abs, { recursive: true, force: true })
      }
      how = "removal"
    }
  } catch (err) {
    stepOk = false
    how = "error"
    const reason = err instanceof Error ? err.message : String(err)
    log("patch:error", patch.id, { reason })
  }
  const verify = await runVerify(patch, treeRoot)
  const status = stepOk && verify.ok ? "ok" : "needs-human"
  log("patch:done", patch.id, { status, how, verify: verify.ok ? "pass" : "fail" })
  return { id: patch.id, strategy: patch.strategy, status, how, verify }
}

export async function reapplyAll(patches: Patch[], treeRoot: string, deps: ReapplyDeps): Promise<ReapplyResult[]> {
  log("reapply:all", `${patches.length} patches`)
  const resultsById = new Map<string, ReapplyResult>()
  const nonModify = patches.filter((patch) => patch.strategy !== "modify")
  const modify = patches.filter((patch) => patch.strategy === "modify")
  const concurrency = modifyConcurrencyLimit()

  for (const patch of nonModify) {
    resultsById.set(patch.id, await reapplyPatch(patch, treeRoot, deps))
  }

  if (modify.length) {
    log("reapply:modify-wave", `${modify.length} patches`, {
      concurrency: concurrency === Infinity ? "unlimited" : concurrency,
    })
    await runWithConcurrency(modify, concurrency, async (patch) => {
      resultsById.set(patch.id, await reapplyPatch(patch, treeRoot, deps))
    })
  }

  return patches.map((patch) => resultsById.get(patch.id)!)
}
