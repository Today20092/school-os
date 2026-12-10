// pnpm dev:agent: starts the web app for an agent's browser check. Picks a free port, waits until the
// page answers, prints the URLs, and keeps running until stopped.
// Vite runs in this process, so stopping it leaves no server behind.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { createServer as createNetServer } from "node:net";
import { fileURLToPath, pathToFileURL } from "node:url";

const web = fileURLToPath(new URL("../apps/web/", import.meta.url));
// Vite is the web app's dependency, not the root's.
const { createServer } = await import(
  pathToFileURL(createRequire(`${web}package.json`).resolve("vite")).href
);

const port = await new Promise((resolve, reject) => {
  const probe = createNetServer().once("error", reject);
  probe.listen(0, () => {
    const address = probe.address();
    probe.close(() => resolve(typeof address === "object" && address ? address.port : 0));
  });
});

const vite = await createServer({ root: web, server: { host: true, port, strictPort: true } });
await vite.listen();

const local = `http://localhost:${port}/`;
const deadline = Date.now() + 60_000;
for (;;) {
  try {
    if ((await fetch(local)).status === 200) break;
  } catch {
    // Not answering yet.
  }
  if (Date.now() > deadline) {
    console.error(`dev:agent: ${local} did not answer within 60 seconds.`);
    process.exit(1);
  }
  await new Promise((r) => setTimeout(r, 250));
}

let tailscale = "";
try {
  const out = execFileSync("tailscale", ["ip", "-4"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  const ip = out.trim().split(/\s+/)[0];
  if (ip) tailscale = `http://${ip}:${port}/`;
} catch {
  // Tailscale isn't installed or isn't running.
}
console.log(`dev:agent ready: ${local}`);
if (tailscale) console.log(`dev:agent tailscale: ${tailscale}`);

// On Windows, killing `pnpm dev:agent` kills pnpm but not this process, so leave when the parent goes.
const parent = process.ppid;
setInterval(() => {
  try {
    process.kill(parent, 0);
  } catch {
    process.exit(0);
  }
}, 2000).unref();
