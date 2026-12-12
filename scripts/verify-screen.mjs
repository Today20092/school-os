// pnpm verify:screen --route <path> --as <personId>: opens one screen in a real browser as each fake
// person and fails on a console error, a crash or a 5xx. Steps: .claude/skills/verify-school-os/SKILL.md.
// Without --url it starts `pnpm dev:agent` and stops it at the end.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { extname, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const USAGE = `Usage: pnpm verify:screen --route <path> --as <personId> [--as <personId>]
  [--lang en|ar] [--viewport desktop|phone] [--screenshot <file.png>] [--url <baseUrl>] [--json]
Routes and people: docs/agents/feature-map.md`;
const VIEWPORTS = { desktop: { width: 1440, height: 900 }, phone: { width: 375, height: 812 } };

const usage = (message) => {
  console.error(`verify:screen: ${message}\n${USAGE}`);
  process.exit(2);
};
const root = fileURLToPath(new URL("../", import.meta.url));

function readOptions() {
  try {
    return parseArgs({
      options: {
        route: { type: "string" },
        as: { type: "string", multiple: true, default: [] },
        lang: { type: "string", default: "en" },
        viewport: { type: "string", default: "desktop" },
        screenshot: { type: "string" },
        url: { type: "string" },
        json: { type: "boolean", default: false },
      },
    }).values;
  } catch (error) {
    return usage(error.message);
  }
}
const options = readOptions();
const people = options.as.flatMap((ids) => ids.split(",")).filter(Boolean);
if (!options.route) usage("--route is missing.");
if (people.length === 0) usage("--as is missing.");
if (!["en", "ar"].includes(options.lang)) usage("--lang is en or ar.");
if (!Object.hasOwn(VIEWPORTS, options.viewport)) usage("--viewport is desktop or phone.");
// Git Bash on Windows rewrites `/calendar` to `C:/Program Files/Git/calendar`; undo it.
const route = options.route.replace(/^[A-Z]:\/.*?\/Git\//i, "/").replace(/^(?!\/)/, "/");

/** Starts `dev:agent` and resolves with its URL. It stops its own server when this process ends. */
function startApp() {
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("dev-agent.mjs", import.meta.url))],
    {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  process.on("exit", () => child.kill());
  return new Promise((done, fail) => {
    const log = [];
    const read = (line) => {
      log.push(line);
      const ready = /^dev:agent ready: (\S+)/.exec(line);
      if (ready) done(ready[1]);
    };
    createInterface({ input: child.stdout }).on("line", read);
    createInterface({ input: child.stderr }).on("line", read);
    child.once("exit", () => fail(new Error(`dev:agent stopped:\n${log.slice(-15).join("\n")}`)));
  });
}

/** Opens the screen as one person and reports what the browser saw. */
async function visit(browser, base, person) {
  const context = await browser.newContext({ viewport: VIEWPORTS[options.viewport] });
  // The app signs itself in as the stored View as person (apps/web/src/main.tsx).
  await context.addInitScript(
    ([viewer, lang]) => {
      localStorage.setItem("view-as", viewer);
      localStorage.setItem("language", lang);
    },
    [person, options.lang],
  );

  const page = await context.newPage();
  const errors = [];
  const refused = [];
  let signedInAs = Promise.resolve();
  page.on("pageerror", (error) => errors.push(`uncaught: ${error.message}`));
  page.on("console", (message) => {
    // The browser logs every 4xx and 5xx this way too; `response` below reports those with a URL.
    if (message.type() !== "error" || message.text().startsWith("Failed to load resource")) return;
    errors.push(`console: ${message.text()}`);
  });
  page.on("response", (response) => {
    const line = `${response.status()} ${new URL(response.url()).pathname}`;
    if (response.status() >= 500) errors.push(`http: ${line}`);
    // A 4xx is how the server turns away a person who may not see something, so it isn't a failure.
    else if (response.status() >= 400) refused.push(line);
    else if (new URL(response.url()).pathname === "/rpc/core/me") {
      signedInAs = response.json().then(
        (body) => body.json.person.id,
        () => undefined,
      );
    }
  });

  const document = await page.goto(new URL(route, base).href);
  const main = page.getByRole("main");
  const heading = main.getByRole("heading").first();
  try {
    // A refused screen can be an alert with no heading.
    await main.getByRole("heading").or(main.getByRole("alert")).first().waitFor();
    await page.waitForFunction(() => !document.querySelector('[data-slot="skeleton"]'));
    await page.waitForLoadState("networkidle");
  } catch (error) {
    errors.push(`not ready: ${error.message.split("\n")[0]}`);
  }

  // The app falls back to the demo teacher when it can't sign the person in, which would pass a
  // privacy check without testing it.
  const actual = await signedInAs;
  if (actual !== person) errors.push(`signed in as ${actual ?? "no one"}, not ${person}`);

  const out = resolve(root, "test-results/verify-screen");
  mkdirSync(out, { recursive: true });
  const snapshot = resolve(out, `${person}.yml`);
  writeFileSync(snapshot, await page.locator("body").ariaSnapshot());
  let screenshot;
  if (options.screenshot) {
    const ext = extname(options.screenshot) || ".png";
    const stem = options.screenshot.slice(0, -extname(options.screenshot).length || undefined);
    screenshot = resolve(`${stem}${people.length > 1 ? `-${person}` : ""}${ext}`);
    await page.screenshot({ path: screenshot });
  }
  const result = {
    as: person,
    url: page.url(),
    status: document?.status(),
    title: await page.title(),
    heading: (await heading.count()) ? await heading.innerText() : null,
    // A refused screen keeps its heading, so its first words say whether the person got in.
    text: (await main.count())
      ? (await main.first().innerText()).replace(/\s+/g, " ").slice(0, 500)
      : "",
    errors,
    refused: [...new Set(refused)],
    snapshot,
    screenshot,
  };
  await context.close();
  return result;
}

// Playwright is the web app's dependency, not the root's.
const require = createRequire(new URL("../apps/web/package.json", import.meta.url));
const { chromium } = (await import(pathToFileURL(require.resolve("@playwright/test")).href))
  .default;

let failed = false;
try {
  const base = options.url ?? (await startApp());
  const browser = await chromium.launch();
  try {
    const results = [];
    for (const person of people) results.push(await visit(browser, base, person));
    failed = results.some((result) => result.errors.length > 0);
    if (options.json) {
      console.log(JSON.stringify({ ok: !failed, route, results }, null, 2));
    } else {
      for (const r of results) {
        console.log(`${r.errors.length ? "FAIL" : "ok"}  ${r.as}  ${r.url}  "${r.heading}"`);
        console.log(`  text: ${r.text}`);
        for (const line of r.errors) console.log(`  ${line}`);
        for (const line of r.refused) console.log(`  refused: ${line}`);
        console.log(`  snapshot: ${r.snapshot}`);
        if (r.screenshot) console.log(`  screenshot: ${r.screenshot}`);
      }
    }
  } finally {
    await browser.close();
  }
} catch (error) {
  console.error(`verify:screen: ${error.message}`);
  failed = true;
}
// `dev:agent` is still running, so end here instead of waiting for it.
process.exit(failed ? 1 : 0);
