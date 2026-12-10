// Outbound URLs that users give the server (webhooks, push subscriptions). Both adapters of the
// contract apply the same rule, so it lives here.

/**
 * Refuses endpoints on the school's own network unless the admin allows it,
 * so a webhook can't be used to reach internal machines.
 * shortcut: checks the URL's literal host only; the real sender must also check
 * the address DNS resolves to, at send time.
 */
export function isPrivateEndpoint(url: string) {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  } catch {
    return true;
  }
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
  const v4 = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (host.includes(":"))
    return (
      host === "::1" ||
      host === "::" ||
      /^f[cd]/.test(host) ||
      /^fe[89ab]/.test(host) ||
      host.startsWith("::ffff:")
    );
  return false;
}

/** Hosts of the browser push services: Chrome, Firefox, Safari and Edge. */
const pushServiceHosts = [
  "fcm.googleapis.com",
  "push.services.mozilla.com",
  "push.apple.com",
  "notify.windows.com",
];

/**
 * True only for an HTTPS URL on a known browser push service. An allowlist, not a block list,
 * because a public DNS name can resolve to the server's own network and the server POSTs here.
 */
export function isPushServiceEndpoint(url: string) {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  return (
    parsed.protocol === "https:" &&
    pushServiceHosts.some((h) => host === h || host.endsWith(`.${h}`))
  );
}
