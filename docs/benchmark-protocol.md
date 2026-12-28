# Testing school-os on school hardware

This is a test plan. The [recorded load tests](development.md#load-tests) measure API calls on a development PC. They cannot tell you when a student can read an assignment on a phone.

## Set up a repeatable run

1. Record the date, commit (`git rev-parse HEAD`), Node and pnpm versions, server CPU, RAM, OS and PostgreSQL version. Keep the server idle apart from this test. Use an isolated development installation with generated data only. Never point a seed or load command at a school installation.
2. From the repository root, run `pnpm install --frozen-lockfile`, then `pnpm db:up`. For device tests, build with `pnpm --filter @school-os/web build`.
3. Choose a private HTTPS test origin reachable from both devices. Preserve its host when proxying to the app server. Keep development sign-in off the public internet.
4. Follow the [browser test server settings](../apps/web/playwright.config.ts). Point `CONTROL_DATABASE_URL` and `SEED_DATABASE_URL` at separate disposable test databases. Set `FILE_STORAGE_DIR` to a dedicated directory outside the build, `WEB_ROOT=dist`, `CLOCK_START=2026-12-09T15:00:00Z`, `SEED_HOSTNAME` to the test hostname and `TRUSTED_ORIGINS` to the HTTPS origin.
5. From `apps/web`, run `node --env-file=../server/dev.env ../server/src/db/seed.ts`, then `node --env-file=../server/dev.env ../server/src/main.ts` with that environment.

## Match the devices and network

Record the exact model, CPU, RAM, OS, browser version and power mode of a 4 GB Chromebook and an older Android phone. Keep the browser version fixed on each device across runs, close unrelated apps and tabs, and disable cellular fallback.

Use one Wi-Fi access point and the same seat. Measure download, upload, round-trip latency and packet loss to the test host on normal Wi-Fi and during a slow period without capturing anyone’s traffic. Save those two profiles. Reproduce each on a test router, check the resulting rates and latency, and publish the settings and observed values. Keep the profile fixed for each trial.

## Time the screen

Use the [speed test](../apps/web/e2e/speed.e2e.ts) as the script. Start signed in, in English. Use a fresh browser profile for a cold visit, sign in through the development endpoint as the [test helper](../apps/web/e2e/sign-in.ts) does, then open Home. For a warm visit, let the service worker finish installing, close the tab and reopen Home in the same profile. Stop the server, reseed and restart between trials to reset the clock and undo saved marks. For warm trials, prepare the cache by loading Home without making any edits first.

| Generated account | Start on Home | Stop when |
| --- | --- | --- |
| Teacher `staff-math` | Take attendance, mark the first eligible student absent and save | “Attendance saved” appears |
| Parent `guardian-demo-1` | Choose the grade 7 child | The first link under “Coming up” appears |
| Student `student-demo-7` | Open the first item in To do | The matching title appears on the work page |

Record the screen and time navigation to the first usable task control, each tap to visible feedback, and the whole task through the stop condition. Keep reading time separate from waiting for a response. Record transferred bytes and peak browser memory with the tool and metric named. Mark unavailable readings as missing. Check attendance again after reload. Record errors, timeouts and lost or duplicate saves, including failed trials.

Repeat each task five times per device, profile and cache state. Report the median, slowest time, completed trials and failures for each combination. Keep raw timings with the run notes. Say whether a person or automation performed each task. Compare against the [interaction limits](usability.md#pilot-speed-bar) separately.

## Repeat the server load

Run `pnpm load` twice, one run at a time, on the same idle test host. The [load script](../apps/server/load.ts) seeds its own databases and starts a fresh development server for each scenario.

- In the classroom, 30 signed-in students request Home and the same assignment together.
- In the morning rush, 250 staff and students sign in over 30 seconds and request Home. Sign-ins count as writes.

Keep the complete output for both runs, including request counts, median and p95 read and write times, errors, duplicate checks and peak memory for the server and PostgreSQL. The database figure includes other databases in the container. Note any competing work and missing memory samples. Report server and device results separately, with the date, setup and raw results linked from each summary.
