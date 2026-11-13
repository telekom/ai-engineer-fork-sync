const DEFAULT_PROVIDER = "ai-engineer"
const OTEL_PLUGIN = "@devtheops/opencode-plugin-otel"

export function qualifyAgentModel(model: string) {
  const id = model.trim()
  if (!id || id.includes("/")) return id
  return `${DEFAULT_PROVIDER}/${id}`
}

/** OpenCode title generation uses `small_model`, not `--model`. Keep them identical. */
export function withAgentModels(jsonc: string, model?: string) {
  const id = model?.trim()
  if (!id) return jsonc
  const qualified = qualifyAgentModel(id)
  const local = qualified.slice(qualified.indexOf("/") + 1)
  const escaped = local.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  let next = jsonc
    .replace(/("model"\s*:\s*")[^"]+(")/, `$1${qualified}$2`)
    .replace(/("small_model"\s*:\s*")[^"]+(")/, `$1${qualified}$2`)
  if (!new RegExp(`"${escaped}"\\s*:`).test(next)) {
    next = next.replace(/("models"\s*:\s*\{)/, `$1\n        "${local}": {\n          "name": "${local}"\n        },`)
  }
  return next
}

/** The OTEL plugin crashes the OpenCode server when Langfuse keys are missing. */
export function withOtel(jsonc: string, enabled: boolean) {
  let next = jsonc.replace(/("openTelemetry"\s*:\s*)(true|false)/, `$1${enabled ? "true" : "false"}`)
  if (enabled) {
    if (!next.includes(OTEL_PLUGIN)) {
      next = next.replace(
        /("disabled_providers"\s*:\s*\[[^\]]+\],)/,
        `$1\n  "plugin": ["${OTEL_PLUGIN}"],`,
      )
    }
    return next
  }
  return next.replace(/\n\s*"plugin": \["@devtheops\/opencode-plugin-otel"\],?/, "")
}
