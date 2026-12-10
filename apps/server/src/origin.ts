import { config } from "./config.ts";

// The address people reach a school at. Production sits behind an HTTPS proxy (Caddy in compose.yaml),
// where the request the server sees is plain http, so links that carry a secret must not copy it.
export function publicOrigin(hostname: string, requestUrl?: string) {
  if (!config.dev) return `https://${hostname}`;
  return requestUrl ? new URL(requestUrl).origin : `http://${hostname}:${config.PORT}`;
}
