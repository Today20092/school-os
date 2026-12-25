import { defineConfig } from "@playwright/test";

// The production build served by the real apps/server, as the Docker image runs it, on PostgreSQL seeded
// with the fake school (docs/development.md#browser-checks). The run gets its own control and school
// databases on the shared server, so re-seeding never wipes another worktree's school. Specs pick a
// person with the development sign-in (e2e/sign-in.ts).
const port = 4291;
const base = new URL(
  process.env["CONTROL_DATABASE_URL"] ??
    "postgres://postgres:postgres@localhost:5432/school_os_control",
);
const database = (name: string) => Object.assign(new URL(base), { pathname: `/${name}` }).href;
const origin = `http://localhost:${port}`;
const newSchool = "127.0.0.1";
// Journeys that act as the host (the command line) reach the run's own control database by this.
const control = database("school_os_e2e_control");
process.env["E2E_CONTROL_DATABASE_URL"] = control;

const staffing = /@staffing/;
const allStaff = "all-staff.check.ts";
const journeys = {
  testMatch: "journeys*.e2e.ts",
  fullyParallel: true,
  // A journey switches people many times; give each step room.
  expect: { timeout: 20_000 },
  // A service worker that takes over a page just as a test calls `page.route` can leave the route
  // ignored, so a "lost" save really arrives (issue 742). server.offline-shell.e2e.ts tests the worker.
  use: {
    viewport: { width: 1280, height: 800 },
    serviceWorkers: "block" as const,
    // Without a limit of its own, a click that waits forever uses up the whole test and hides its step
    // (issue 998). Longer than `expect` waits, so it never fails a step that a check would still pass.
    actionTimeout: 30_000,
    trace: "retain-on-failure" as const,
  },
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
      ...(process.env["E2E_PREBUILT"] ? [] : ["vite build"]),
      "node --env-file=../server/dev.env ../server/src/db/seed.ts",
      // An empty school for journeys.new-school.e2e.ts, beside the fake one.
      `node --env-file=../server/dev.env ../server/src/admin/seed-new-school.ts ${newSchool} school_os_e2e_new`,
      "node --env-file=../server/dev.env ../server/src/main.ts",
    ].join(" && "),
    url: `${origin}/health`,
    env: {
      CONTROL_DATABASE_URL: control,
      SEED_DATABASE_URL: database("school_os_e2e"),
      SEED_HOSTNAME: "localhost",
      // The fake school's day, so its seeded records are today's (apps/server/src/clock.ts).
      CLOCK_START: "2026-12-09T15:00:00Z",
      PORT: String(port),
      WEB_ROOT: "dist",
      // Outside dist/, which the server serves to anyone.
      FILE_STORAGE_DIR: "files/e2e",
      TRUSTED_ORIGINS: `${origin},http://${newSchool}:${port}`,
    },
    // Always start fresh: a server left running would test an old build and old data.
    reuseExistingServer: false,
    timeout: 240_000,
  },
});
