// Issue 454: main and the prototype, both production builds on one server version, one database and one
// browser, taking turns. node bench.mjs <runs> <cpu slowdown> [items label]
//   BASE_ROOT, DB_ROOT: the two dist folders. Prints one JSON line per sample to OUT, then a table.
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { loadavg } from "node:os";
import { createRequire } from "node:module";
const root = new URL("../../", import.meta.url).pathname;
const { chromium } = createRequire(`${root}apps/web/package.json`)("@playwright/test");
const [runs, slow, label = ""] = [Number(process.argv[2] ?? 24), Number(process.argv[3] ?? 1), process.argv[4]];
const db = (name) => `postgres://postgres:postgres@localhost:5432/${name}`;
const versions = [
  { name: "main", port: 4391, dist: process.env.BASE_ROOT },
  { name: "db", port: 4392, dist: process.env.DB_ROOT },
];
const servers = versions.map((v) =>
  spawn(process.execPath, ["--env-file=dev.env", "src/main.ts"], {
    cwd: `${root}apps/server`,
    stdio: ["ignore", "ignore", "inherit"],
    env: {
      ...process.env,
      CONTROL_DATABASE_URL: db("school_os_trial454_control"),
      CLOCK_START: "2026-12-09T15:00:00Z",
      PORT: String(v.port),
      WEB_ROOT: v.dist,
      FILE_STORAGE_DIR: "/tmp/trial454-files",
      TRUSTED_ORIGINS: `http://localhost:${v.port}`,
    },
  }),
);
const stop = () => servers.forEach((s) => s.kill());
process.on("exit", stop);
for (const v of versions)
  for (let i = 0; ; i++) {
    if (await fetch(`http://localhost:${v.port}/health`).then((r) => r.ok, () => false)) break;
    if (i > 100) throw new Error(`${v.name} did not start`);
    await new Promise((r) => setTimeout(r, 200));
  }
const browser = await chromium.launch();
const samples = [];

/** In the page: resolves to the time from `from` until the first frame drawn once `ready()` holds. */
const helpers = () => {
  window.drawn = (ready, from) =>
    new Promise((resolve) => {
      const look = () => {
        if (!ready()) return requestAnimationFrame(look);
        const channel = new MessageChannel(); // runs after this frame is painted
        channel.port1.onmessage = () => resolve(performance.now() - from);
        channel.port2.postMessage(0);
      };
      requestAnimationFrame(look);
    });
  window.gridReady = () => !!document.querySelector('[data-cell="29:0"]');
};

async function once(v, run, keep) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block" });
  const page = await context.newPage();
  const origin = `http://localhost:${v.port}`;
  await page.addInitScript(helpers);
  const signIn = await page.request.post(`${origin}/auth/dev/sign-in`, { data: { personId: "staff-math" }, headers: { origin } });
  if (!signIn.ok()) throw new Error(`sign-in ${signIn.status()}`);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: slow });
  const add = (metric, ms) => keep && (samples.push({ v: v.name, metric, ms }), process.env.OUT && appendFileSync(process.env.OUT, JSON.stringify({ label, slow, run, v: v.name, metric, ms }) + "\n"));

  // 1. The address opened afresh, empty cache.
  await page.goto(`${origin}/classes/section-30/grades`, { waitUntil: "commit" });
  add("open: address", await page.evaluate(() => drawn(gridReady, 0)));
  // 2. The tab pressed from another tab of the class, app loaded, answer already asked for once.
  await page.goto(`${origin}/classes/section-30/people`);
  await page.getByRole("link", { name: "Grades", exact: true }).first().waitFor();
  await page.waitForTimeout(300 * Math.min(slow, 3));
  add("open: tab", await page.evaluate(() => {
    const tab = [...document.querySelectorAll("main a, a")].find((a) => a.getAttribute("href")?.endsWith("/section-30/grades"));
    const from = performance.now();
    tab.click();
    return drawn(gridReady, from);
  }));
  await page.waitForTimeout(200);
  // 3. Three scores typed down a column, as a teacher does.
  for (let row = 0; row < 3; row++) {
    const cell = page.locator(`[data-cell="${(run * 3 + row) % 28}:${run % 4}"]`);
    await cell.focus();
    const next = (await cell.inputValue()) === "3" ? "4" : "3";
    await cell.fill(next);
    const timing = page.evaluate(({ next, at }) =>
      new Promise((resolve) => {
        const [r, c] = at.split(":").map(Number);
        const cell = document.querySelector(`[data-cell="${at}"]`);
        const average = cell.closest("tr").querySelectorAll("td")[0];
        const old = average.textContent;
        cell.addEventListener("keydown", (e) => {
          const from = e.timeStamp;
          const after = document.querySelector(`[data-cell="${r + 1}:${c}"]`);
          let wrong = 0;
          const watch = () => { if (cell.value !== next) wrong++; if (!stop) requestAnimationFrame(watch); };
          let stop = false;
          requestAnimationFrame(watch);
          const shown = drawn(() => cell.value === next && document.activeElement === after, from);
          const saved = drawn(() => average.textContent !== old, from);
          Promise.all([shown, saved]).then(([shown, saved]) => { stop = true; resolve({ shown, saved, wrong }); });
        }, { capture: true, once: true });
        window.armed = true;
      }), { next, at: `${(run * 3 + row) % 28}:${run % 4}` });
    await page.waitForFunction(() => window.armed);
    await page.evaluate(() => { window.armed = false; });
    await cell.press("Enter");
    const { shown, saved, wrong } = await Promise.race([timing, new Promise((_, no) => setTimeout(() => no(new Error("score timing")), 20000))]);
    add("Enter: score shown", shown);
    add("Enter: average updated", saved);
    if (wrong) add("frames with the old score", wrong);
  }
  await context.close();
}

const load = loadavg()[0];
try {
  for (const v of versions) await once(v, 0, false); // warm both servers
  for (let run = 0; run < runs; run++)
    for (const v of run % 2 ? versions.toReversed() : versions) await once(v, run, true);
} finally {
  await browser.close();
  stop();
}
const at = (list, q) => list[Math.min(list.length - 1, Math.ceil(q * list.length) - 1)];
console.log(`${label} cpu ÷${slow}, ${runs} runs each, load ${load.toFixed(2)} before, ${loadavg()[0].toFixed(2)} after`);
for (const metric of [...new Set(samples.map((s) => s.metric))])
  for (const v of versions) {
    const list = samples.filter((s) => s.metric === metric && s.v === v.name).map((s) => s.ms).sort((a, b) => a - b);
    if (list.length) console.log(`${metric.padEnd(28)} ${v.name.padEnd(5)} n=${list.length} median ${at(list, 0.5).toFixed(1)} p95 ${at(list, 0.95).toFixed(1)} max ${list.at(-1).toFixed(1)}`);
  }
process.exit();
