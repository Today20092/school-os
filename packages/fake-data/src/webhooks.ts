/**
 * Webhooks the school sends to outside systems (#34), following Standard
 * Webhooks (https://www.standardwebhooks.com): headers webhook-id,
 * webhook-timestamp and webhook-signature, HMAC-SHA256 over "id.timestamp.body".
 * Plain logic: the real server adds the outbox, the sender and the delivery log.
 */

export type WebhookHeaders = {
  "webhook-id": string
  "webhook-timestamp": string
  "webhook-signature": string
}

const bytes = (s: string) => new TextEncoder().encode(s)
const base64 = (b: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(b)))

/** Secrets look like "whsec_<base64>"; the key is the decoded part. */
function keyBytes(secret: string) {
  const raw = atob(secret.replace(/^whsec_/, ""))
  return Uint8Array.from(raw, (c) => c.charCodeAt(0))
}

async function sign(secret: string, content: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  )
  return `v1,${base64(await crypto.subtle.sign("HMAC", key, bytes(content)))}`
}

/**
 * Headers for one delivery. Pass both secrets while rotating, so receivers that
 * still hold the old one keep accepting events (space-separated signatures).
 */
export async function webhookHeaders(
  secrets: string[],
  id: string,
  timestamp: number,
  body: string
): Promise<WebhookHeaders> {
  const content = `${id}.${timestamp}.${body}`
  const signatures = await Promise.all(secrets.map((s) => sign(s, content)))
  return {
    "webhook-id": id,
    "webhook-timestamp": String(timestamp),
    "webhook-signature": signatures.join(" "),
  }
}

/** What a receiver does: any matching signature, timestamp within 5 minutes. */
export async function verifyWebhook(
  secret: string,
  headers: WebhookHeaders,
  body: string,
  now = Math.floor(Date.now() / 1000)
) {
  const ts = Number(headers["webhook-timestamp"])
  if (!Number.isFinite(ts) || Math.abs(now - ts) > 300) return false
  const expected = await sign(secret, `${headers["webhook-id"]}.${ts}.${body}`)
  return headers["webhook-signature"].split(" ").includes(expected)
}

/** Seconds to wait before each retry; about 3 days in all, then the endpoint is disabled. */
export const RETRY_DELAYS = [
  5, 300, 1800, 7200, 18000, 36000, 36000, 86400, 86400,
] as const

/**
 * When to try again after a failed attempt (1 = the first try failed), or null
 * to give up and disable the endpoint. Jitter of ±20% spreads retries out so a
 * receiver coming back up isn't hit by every event at once.
 */
export function nextRetry(
  failedAttempts: number,
  random: () => number = Math.random
): number | null {
  const delay = RETRY_DELAYS[failedAttempts - 1]
  if (delay === undefined) return null
  return Math.round(delay * (0.8 + random() * 0.4))
}

/**
 * Refuses endpoints on the school's own network unless the admin allows it,
 * so a webhook can't be used to reach internal machines.
 * shortcut: checks the URL's literal host only; the real sender must also check
 * the address DNS resolves to, at send time.
 */
export function isPrivateEndpoint(url: string) {
  let host: string
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, "")
  } catch {
    return true
  }
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local")
  )
    return true
  const v4 = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/)
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])]
    return (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    )
  }
  if (host.includes(":"))
    return (
      host === "::1" ||
      host === "::" ||
      /^f[cd]/.test(host) ||
      /^fe[89ab]/.test(host) ||
      host.startsWith("::ffff:")
    )
  return false
}
