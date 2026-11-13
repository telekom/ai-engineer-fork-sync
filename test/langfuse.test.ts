import { expect, test } from "bun:test"
import { applyLangfuseEnv, DEFAULT_LANGFUSE_BASE_URL, langfuseStatus, otelEndpoint } from "../src/langfuse"

const names = [
  "LANGFUSE_SECRET_KEY",
  "LANGFUSE_PUBLIC_KEY",
  "LANGFUSE_BASE_URL",
  "LANGFUSE_HOST",
  "OTEL_EXPORTER_OTLP_ENDPOINT",
  "OTEL_EXPORTER_OTLP_HEADERS",
  "OTEL_EXPORTER_OTLP_PROTOCOL",
  "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
  "OTEL_EXPORTER_OTLP_TRACES_HEADERS",
  "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT",
  "OTEL_EXPORTER_OTLP_LOGS_HEADERS",
  "OTEL_SERVICE_NAME",
  "OTEL_RESOURCE_ATTRIBUTES",
  "OPENCODE_ENABLE_TELEMETRY",
  "OPENCODE_OTLP_PROTOCOL",
  "OPENCODE_OTLP_ENDPOINT",
  "OPENCODE_OTLP_HEADERS",
  "FORK_SYNC_LANGFUSE_APPLIED",
  "UPSTREAM_TAG",
  "GITHUB_ACTOR",
  "GITHUB_RUN_ID",
] as const

function withEnv(values: Partial<Record<(typeof names)[number], string | undefined>>, fn: () => void) {
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]))
  for (const name of names) delete process.env[name]
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  try {
    fn()
  } finally {
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name]
      else process.env[name] = saved[name]
    }
  }
}

test("defaults to llmops.telekom.de when BASE_URL is unset", () => {
  expect(DEFAULT_LANGFUSE_BASE_URL).toBe("https://llmops.telekom.de")
  withEnv({
    LANGFUSE_SECRET_KEY: "sk-test",
    LANGFUSE_PUBLIC_KEY: "pk-test",
  }, () => {
    const status = langfuseStatus()
    expect(status.endpoint).toBe("https://llmops.telekom.de/api/public/otel")
  })
})

test("otelEndpoint normalizes host, /otel, and /v1/traces to Langfuse OTLP base", () => {
  expect(otelEndpoint("https://langfuse.example.com")).toBe("https://langfuse.example.com/api/public/otel")
  expect(otelEndpoint("https://langfuse.example.com/")).toBe("https://langfuse.example.com/api/public/otel")
  expect(otelEndpoint("https://langfuse.example.com/api/public/otel")).toBe(
    "https://langfuse.example.com/api/public/otel",
  )
  expect(otelEndpoint("https://langfuse.example.com/api/public/otel/v1/traces")).toBe(
    "https://langfuse.example.com/api/public/otel",
  )
})

test("langfuse maps CI secrets to Langfuse-compatible OTLP/HTTP", () => {
  withEnv({}, () => {
    const status = langfuseStatus()
    expect(status.configured).toBe(false)
    expect(status.reason).toContain("LANGFUSE_SECRET_KEY")
    expect(status.reason).toContain("LANGFUSE_PUBLIC_KEY")
    expect(status.reason).not.toContain("LANGFUSE_BASE_URL")
  })

  const auth = `Authorization=Basic ${Buffer.from("pk-test:sk-test").toString("base64")},x-langfuse-ingestion-version=4`

  withEnv({
    LANGFUSE_SECRET_KEY: "sk-test",
    LANGFUSE_PUBLIC_KEY: "pk-test",
    LANGFUSE_BASE_URL: "https://langfuse.example.com/api/public/otel/v1/traces",
    UPSTREAM_TAG: "v1.18.18",
    GITHUB_ACTOR: "kristof",
    GITHUB_RUN_ID: "99",
  }, () => {
    const status = applyLangfuseEnv()
    expect(status.configured).toBe(true)
    expect(status.endpoint).toBe("https://langfuse.example.com/api/public/otel")
    expect(status.tracesEndpoint).toBe("https://langfuse.example.com/api/public/otel/v1/traces")
    expect(process.env.OTEL_EXPORTER_OTLP_PROTOCOL).toBe("http/protobuf")
    expect(process.env.OTEL_EXPORTER_OTLP_ENDPOINT).toBe("https://langfuse.example.com/api/public/otel")
    expect(process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT).toBe(
      "https://langfuse.example.com/api/public/otel/v1/traces",
    )
    expect(process.env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT).toBe("https://langfuse.example.com/api/public/otel/v1/logs")
    expect(process.env.OTEL_EXPORTER_OTLP_HEADERS).toBe(auth)
    expect(process.env.OTEL_EXPORTER_OTLP_TRACES_HEADERS).toBe(auth)
    expect(process.env.OTEL_SERVICE_NAME).toBe("aie-fork-sync")
    expect(process.env.OTEL_RESOURCE_ATTRIBUTES).toContain("github.actor=kristof")
    expect(process.env.OTEL_RESOURCE_ATTRIBUTES).toContain("github.run_id=99")
    expect(process.env.OPENCODE_ENABLE_TELEMETRY).toBe("1")
    expect(process.env.OPENCODE_OTLP_PROTOCOL).toBe("http/protobuf")
    expect(process.env.OPENCODE_OTLP_ENDPOINT).toBe("https://langfuse.example.com/api/public/otel")
    expect(process.env.OPENCODE_OTLP_HEADERS).toBe(auth)
  })

  withEnv({
    LANGFUSE_SECRET_KEY: "sk-test",
    LANGFUSE_PUBLIC_KEY: "pk-test",
    LANGFUSE_BASE_URL: "https://langfuse.example.com",
    OTEL_EXPORTER_OTLP_ENDPOINT: "https://already.set/otel",
  }, () => {
    applyLangfuseEnv()
    expect(process.env.OTEL_EXPORTER_OTLP_ENDPOINT).toBe("https://already.set/otel")
  })
})
