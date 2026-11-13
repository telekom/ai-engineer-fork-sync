/**
 * Central Langfuse:
 *   https://llmops.telekom.de
 *
 * Maps LANGFUSE_* to:
 *   - OTEL_*              (OpenCode built-in experimental.openTelemetry)
 *   - OPENCODE_OTLP_*     (@devtheops/opencode-plugin-otel, HTTP/protobuf)
 *
 * Langfuse ingest is OTLP/HTTP only (not gRPC):
 *   {base}/api/public/otel + Authorization Basic + x-langfuse-ingestion-version=4
 */
export const DEFAULT_LANGFUSE_BASE_URL = "https://llmops.telekom.de"

export type LangfuseStatus = {
  configured: boolean
  reason: string
  endpoint?: string
  tracesEndpoint?: string
}

function env(name: string) {
  return process.env[name]?.trim() ?? ""
}

export function langfuseBaseUrl() {
  return env("LANGFUSE_BASE_URL") || env("LANGFUSE_HOST") || DEFAULT_LANGFUSE_BASE_URL
}

export function otelEndpoint(base: string) {
  const trimmed = base
    .replace(/\/+$/, "")
    .replace(/\/v1\/(traces|logs|metrics)$/, "")
    .replace(/\/api\/public\/otel$/, "")
  return `${trimmed}/api/public/otel`
}

function authHeader() {
  const token = Buffer.from(`${env("LANGFUSE_PUBLIC_KEY")}:${env("LANGFUSE_SECRET_KEY")}`).toString("base64")
  return `Authorization=Basic ${token},x-langfuse-ingestion-version=4`
}

export function langfuseStatus(): LangfuseStatus {
  const missing = [
    !env("LANGFUSE_SECRET_KEY") && "LANGFUSE_SECRET_KEY",
    !env("LANGFUSE_PUBLIC_KEY") && "LANGFUSE_PUBLIC_KEY",
  ].filter((name): name is string => Boolean(name))
  if (missing.length) return { configured: false, reason: `missing ${missing.join(", ")}` }
  const endpoint = otelEndpoint(langfuseBaseUrl())
  return { configured: true, reason: "ok", endpoint, tracesEndpoint: `${endpoint}/v1/traces` }
}

function githubRunUrl() {
  if (process.env.GITHUB_JOB_URL?.trim()) return process.env.GITHUB_JOB_URL.trim()
  const server = process.env.GITHUB_SERVER_URL?.trim().replace(/\/$/, "")
  const repository = process.env.GITHUB_REPOSITORY?.trim()
  const runId = process.env.GITHUB_RUN_ID?.trim()
  if (!server || !repository || !runId) return ""
  return `${server}/${repository}/actions/runs/${runId}`
}

function resourceAttributes() {
  const runUrl = githubRunUrl()
  const attrs = [
    "service.name=aie-fork-sync",
    process.env.UPSTREAM_TAG && `fork_sync.upstream_tag=${encodeURIComponent(process.env.UPSTREAM_TAG)}`,
    process.env.GITHUB_ACTOR && `github.actor=${encodeURIComponent(process.env.GITHUB_ACTOR)}`,
    process.env.GITHUB_RUN_ID && `github.run_id=${encodeURIComponent(process.env.GITHUB_RUN_ID)}`,
    process.env.GITHUB_JOB && `github.job=${encodeURIComponent(process.env.GITHUB_JOB)}`,
    runUrl && `github.run_url=${encodeURIComponent(runUrl)}`,
  ].filter((entry): entry is string => Boolean(entry))
  const existing = process.env.OTEL_RESOURCE_ATTRIBUTES?.trim()
  return [existing, ...attrs].filter(Boolean).join(",")
}

function setDefault(name: string, value: string) {
  if (!process.env[name]?.trim()) process.env[name] = value
}

/** Idempotent. Safe to call from run.ts and dispatch-opencode.ts. */
export function applyLangfuseEnv(): LangfuseStatus {
  const status = langfuseStatus()
  if (process.env.FORK_SYNC_LANGFUSE_APPLIED === "1") return status
  if (!status.configured || !status.endpoint || !status.tracesEndpoint) return status

  process.env.FORK_SYNC_LANGFUSE_APPLIED = "1"
  const headers = authHeader()
  setDefault("OTEL_EXPORTER_OTLP_PROTOCOL", "http/protobuf")
  setDefault("OTEL_EXPORTER_OTLP_ENDPOINT", status.endpoint)
  setDefault("OTEL_EXPORTER_OTLP_HEADERS", headers)
  setDefault("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT", status.tracesEndpoint)
  setDefault("OTEL_EXPORTER_OTLP_TRACES_HEADERS", headers)
  setDefault("OTEL_EXPORTER_OTLP_LOGS_ENDPOINT", `${status.endpoint}/v1/logs`)
  setDefault("OTEL_EXPORTER_OTLP_LOGS_HEADERS", headers)
  setDefault("OTEL_SERVICE_NAME", "aie-fork-sync")
  process.env.OTEL_RESOURCE_ATTRIBUTES = resourceAttributes()

  // @devtheops/opencode-plugin-otel — Langfuse does not accept gRPC.
  setDefault("OPENCODE_ENABLE_TELEMETRY", "1")
  setDefault("OPENCODE_OTLP_PROTOCOL", "http/protobuf")
  setDefault("OPENCODE_OTLP_ENDPOINT", status.endpoint)
  setDefault("OPENCODE_OTLP_HEADERS", headers)
  setDefault("OPENCODE_RESOURCE_ATTRIBUTES", resourceAttributes())
  setDefault(
    "OPENCODE_SPAN_ATTRIBUTES",
    [
      process.env.GITHUB_ACTOR && `github.actor=${process.env.GITHUB_ACTOR}`,
      process.env.GITHUB_RUN_ID && `github.run_id=${process.env.GITHUB_RUN_ID}`,
      process.env.UPSTREAM_TAG && `fork_sync.upstream_tag=${process.env.UPSTREAM_TAG}`,
    ]
      .filter(Boolean)
      .join(","),
  )
  return status
}
