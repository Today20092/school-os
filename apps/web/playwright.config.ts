import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";
import { e2eDatabase, e2ePort } from "../../scripts/dev-database.ts";

// The production build served by the real apps/server, as the Docker image runs it, on PostgreSQL seeded
// with the fake school (docs/development.md#browser-checks). Each worktree has its own port and
// databases on the shared server (scripts/dev-database.ts), so worktrees can run at the same time, each
// with its own migrations. Specs pick a person with the development sign-in (e2e/sign-in.ts).
const worktree = fileURLToPath(new URL("../../", import.meta.url));
const port = e2ePort(worktree);
const name = e2eDatabase(worktree);
const base = new URL(
  process.env["CONTROL_DATABASE_URL"] ??
    "postgres://postgres:postgres@localhost:5432/school_os_control",
);
const database = (db: string) => Object.assign(new URL(base), { pathname: `/${db}` }).href;
const origin = `http://localhost:${port}`;
const newSchool = "127.0.0.1";
// Journeys that act as the host (the command line) reach the run's own control database by this.
const control = database(`${name}_control`);
process.env["E2E_CONTROL_DATABASE_URL"] = control;
const newSchoolOrigin = `http://${newSchool}:${port}`;
process.env["E2E_NEW_SCHOOL_ORIGIN"] = newSchoolOrigin;

const staffing = /@staffing/;
const allStaff = "all-staff.check.ts";
const journeys = {
  testMatch: "journeys*.e2e.ts",
  fullyParallel: true,
  // A journey switches people many times; give each step room.
  expect: { timeout: 20_000 },
  // A service worker that takes over a page just as a test calls `page.route` can leave the route
  // ignored, so a "lost" save really arrives (issue 742). server.offline-shell.e2e.ts tests the worker.
  use: { viewport: { width: 1280, height: 800 }, serviceWorkers: "block" as const },
};

export default defineConfig({
  testDir: "e2e",
  forbidOnly: !!process.env["CI"],
  // CI runners are given to this job alone, so use every core (the default is half).
  ...(process.env["CI"] ? { workers: "100%" } : {}),
  reporter: "list",
  use: { baseURL: origin, locale: "en-US" },
  projects: [
    // Speed bar (docs/usability.md) at desktop and phone width.
    {
      name: "desktop",
      testMatch: "speed.e2e.ts",
      use: { viewport: { width: 1280, height: 800 } },
    },
    {
      name: "phone",
      testMatch: "speed.e2e.ts",
      use: { viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true },
    },
    // Each screen is its own test, so the screens run side by side; the layout check sets its own widths.
    // Keyboard checks (accessibility.e2e.ts) ride along, so `pnpm check:layout` and CI run them too.
    {
      name: "layout",
      testMatch: ["layout.e2e.ts", "accessibility.e2e.ts"],
      fullyParallel: true,
    },
    // Multi-step journeys across roles (issue 321), by area in journeys.<area>.e2e.ts (issue 595).
    { name: "journeys-before", testMatch: allStaff, grep: /note who/ },
    { name: "journeys", grepInvert: staffing, dependencies: ["journeys-before"], ...journeys },
    // A journey that changes who is on staff changes who reads "All staff", so Staff Hub holds back
    // every message being written elsewhere for review. Tag it @staffing: it runs after the others.
    // journeys-after fails the run when an untagged one did (e2e/all-staff.check.ts).
    {
      name: "journeys-after",
      testMatch: allStaff,
      grep: /left All staff/,
      dependencies: ["journeys"],
    },
    { name: "journeys-staffing", grep: staffing, dependencies: ["journeys-after"], ...journeys },
    // Sign-in, saved changes, files, feeds, sign-out. Specs change shared records, so
    // `pnpm check:e2e:server` runs them one at a time.
    {
      name: "server",
      testMatch: "server*.e2e.ts",
      use: { viewport: { width: 1280, height: 800 } },
    },
  ],
  webServer: {
    // E2E_PREBUILT=1 serves the dist/ that `pnpm build` already made, so CI builds the app once.
    // Seeding first wipes the last run's changes.
    command: [
      // Stop before touching a school or build that another run on this port is using.
      `node -e "net.createServer().listen(${port},'0.0.0.0',function(){this.close()})"`,
      ...(process.env["E2E_PREBUILT"] ? [] : ["vite build"]),
      "node --env-file=../server/dev.env ../server/src/db/seed.ts",
      // An empty school for journeys.new-school.e2e.ts, beside the fake one.
      `node --env-file=../server/dev.env ../server/src/admin/seed-new-school.ts ${newSchool} ${name}_new`,
      "node --env-file=../server/dev.env ../server/src/main.ts",
    ].join(" && "),
    // Its own log line, not `url`: that accepts any server on the port, such as another worktree's.
    wait: { stdout: /school-os server started/ },
    env: {
      CONTROL_DATABASE_URL: control,
      SEED_DATABASE_URL: database(name),
      SEED_HOSTNAME: "localhost",
      // The fake school's day, so its seeded records are today's (apps/server/src/clock.ts).
      CLOCK_START: "2026-12-09T15:00:00Z",
      PORT: String(port),
      WEB_ROOT: "dist",
      // Outside dist/, which the server serves to anyone.
      FILE_STORAGE_DIR: "files/e2e",
      TRUSTED_ORIGINS: `${origin},${newSchoolOrigin}`,
    },
    timeout: 240_000,
  },
});
