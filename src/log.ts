/** Job-log lines. Never pass secrets in `extra`. */
export function log(step: string, message = "", extra: Record<string, string | number | boolean | undefined> = {}) {
  const bits = Object.entries(extra)
    .filter(([, value]) => value !== undefined && value !== "")
    .map(([key, value]) => `${key}=${value}`)
    .join(" ")
  const parts = [`[fork-sync]`, step]
  if (message) parts.push(message)
  if (bits) parts.push(bits)
  console.log(parts.join(" "))
}

export function secretStatus(name: string): "set" | "missing" {
  return process.env[name]?.trim() ? "set" : "missing"
}
