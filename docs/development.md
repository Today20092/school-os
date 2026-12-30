# Building screens on the fake school

The app always talks to the real server (`apps/server`), and in development the server runs on a generated fake school loaded into PostgreSQL ([ADR 0002](adr/0002-screens-talk-only-to-the-api-contract.md), issue 305). This page is for anyone, person or agent, adding or changing a screen.

## Run it

```sh
pnpm install
pnpm db:up   # the shared PostgreSQL container; needs Docker
pnpm dev
```

`pnpm dev` loads a fresh fake school into this worktree's own databases (`school_os_dev_<hash>` and `school_os_dev_<hash>_control`, so it never wipes another worktree's), starts the server on a free port, and the app on port 5173 with Vite passing API calls on to it. The server's clock starts at the fake school's day. Every start reseeds, so changes you make last until you restart.

Open the address it prints. Use the account menu at the bottom of the sidebar to **view as** another fake person: the app signs in as them through `POST /auth/dev/sign-in`, which exists only in development and tests. The choice is kept in the browser until you change it. With no choice the app signs in as the math teacher.

### Checking a screen in the browser

For an agent, or anyone who wants the app on a spare port:

1. Run `pnpm dev:agent` in the background. It does what `pnpm dev` does on a free port, waits until the server and the page answer, then prints `dev:agent server: <url>` and `dev:agent ready: <url>` (and a Tailscale URL when Tailscale runs). Open the page only after the ready line.
2. Go straight to the page you are checking, as the person you need, instead of clicking through the menus: `<url>/<page>?as=<id>`, with an ID from [the fake school](#the-fake-school).
3. Read the page as an accessibility snapshot to check structure and text. Take a screenshot only to judge looks, and only of the element in question.

Stopping the command, or killing it, stops both the app and the server.

To check a screen without driving the browser yourself, run `pnpm verify:screen --route /exports --as staff-principal --as staff-math`. It opens the screen as each person, fails on console errors, crashes and 5xx answers, and prints what each person saw. [The feature map](agents/feature-map.md) lists every route with who may and may not open it, and the [`verify-school-os` skill](../.claude/skills/verify-school-os/SKILL.md) has the steps. A pull request that adds or changes a screen updates the map.

### Screenshots

The README's app screenshots come from the fake school. To make them again, after a change to a screen they show:

```sh
pnpm db:up
pnpm screenshots
```

It starts `pnpm dev:agent` on a freshly seeded school, opens each screen as its fake person, and saves three WebP files per screen in `docs/images/screenshots/`: `<screen>.webp` (desktop, light, 1440 × 900), `<screen>-dark.webp` (desktop, dark) and `<screen>-phone.webp` (375 × 812 at twice the pixels, light). The screens and the people are listed in `scripts/screenshots/shots.ts`. The browser's clock is fixed at the fake school's day and time, so a second run gives the same pictures. Commit the files it changes, and check that the README's alt text still describes them.

## Agent tools

- `pnpm check:fast`: quick feedback while you edit, in seconds instead of minutes. It checks formatting, types, colours and logical sides on the whole repo, and lints and runs the tests related to the files this branch changes against `origin/main` (`vitest related`), all at once. It doesn't replace `pnpm check`, which you still run before you open a pull request.
- `pnpm worktrees`: lists worktrees and prunes merged ones; see [Cleaning up worktrees](branch-workflow.md#cleaning-up-worktrees).
- `pnpm ticket`: claims an issue before you start; see [the issue tracker](agents/issue-tracker.md#claiming-with-pnpm-ticket).
- Claude Code hook (`.claude/settings.json`, rules in `scripts/guard/`): before a shell command that runs `git commit`, it blocks the commit if it has no `-s` (DCO). It also warns when a branch changes a Drizzle schema without a migration in `apps/server/drizzle/`, or changes `apps/web/src/router.tsx` without `apps/web/e2e/layout.e2e.ts`. Other agents get the same checks from CI (`scripts/check-signoff.sh`, `pnpm check:db`, the layout check).

## Run it on the server

The server (`apps/server`: Hono, oRPC and Drizzle on PostgreSQL, [ADR 0010](https://github.com/Today20092/school-os/pull/68)) answers every procedure of the contract. `pnpm dev` runs it for you; this section is for running its parts by hand.

Each school has its own database ([ADR 0004](adr/0004-one-database-per-school.md)). A control database lists the schools: their ID, the host name their requests arrive on, and their database URL. The server picks the school from the request's host.

```sh
pnpm db:up        # starts (or creates) the one PostgreSQL container, school-os-pg on port 5432

pnpm db:seed      # creates and migrates the databases, loads the fake school for host "localhost"
pnpm server       # the server on port 3000
pnpm --filter @school-os/web dev   # the app alone, passing API calls on to port 3000
```

- `pnpm db:up` needs Docker. It is safe to run again: it starts the container if it is stopped and waits until it accepts connections. Every worktree and agent thread shares this one container; don't create your own on another port. It runs the image `compose.yaml` pins (PostgreSQL 19). If it says the container runs an older major version, remove it as it tells you and run it again; it holds only generated data. Another PostgreSQL 19 server also works through `CONTROL_DATABASE_URL`.
- `pnpm db:migrate` creates the control database if it is missing, migrates it, then migrates every school database it lists. It is the one command for a clean database. `pnpm db:seed` runs the same migrations first.
- Set `CONTROL_DATABASE_URL` for another database (default `postgres://postgres:postgres@localhost:5432/school_os_control`). The fake school's database is `school_os_fake` on the same server. Vite passes `/rpc`, `/auth`, `/files`, `/sign-in-methods`, `/api`, `/health` and the `/calendar/….ics` feeds on to `SERVER_URL` (default `http://localhost:3000`).
- Settings come from environment variables, read once in `apps/server/src/config.ts`; add a new one there. The server counts as production unless `NODE_ENV` is `development` or `test`, so a forgotten variable fails closed. `pnpm server` sets `NODE_ENV=development` (from `apps/server/dev.env`), and Vitest sets `test`. In development `CLOCK_START` (an ISO time) starts the server's clock at that moment, so the fake school's records stay current; production ignores it. Development also skips the per-person request limit, since one person clicking around the fake school is all its traffic. Production refuses to start without `BETTER_AUTH_SECRET` (32 characters or more) and `SMTP_URL`.
- Sign-in is Better Auth (#109, `apps/server/src/auth.ts`) at `/auth/*`. In development, View as signs in through `POST /auth/dev/sign-in` with `{ "personId" }`, and email sign-in links print to the console. Links go only to addresses that belong to a person of the school. Google sign-in needs `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. The Google Classroom import (`apps/server/src/classroom.ts`) reads Google's API only with `GOOGLE_CLASSROOM_IMPORT=on` ([docs/deploy.md](deploy.md)); in development and tests, and in the fake school, it reads a made-up Classroom (`packages/contract/src/classroom-demo.ts`) built from the school's own classes, with one student and one category school-os doesn't know. Who may see what lives in `apps/server/src/access.ts`, the one place for permission checks.
- REST for OpenAPI clients is at `/api`, the RPC endpoint the web app uses is at `/rpc`.
- After a change to `apps/server/src/db/*-schema.ts`, run `pnpm --filter @school-os/server db:generate` and commit the new files in `apps/server/drizzle/`. `pnpm check:db` (run in CI) fails when a schema change has no migration, or when a journal's `when` timestamps are out of order, as happens when two branches each add a migration: then regenerate yours on top of main. It also fails on new SQL that drops data or locks a table; if that is safe, say why in `-- school-os:allow-destructive <reason>` at the top of the file.
- `apps/server/src/server.test.ts` and `communication.test.ts` pin what each person sees through snapshots in `apps/server/src/__snapshots__/`, recorded when the server still matched the old in-browser fake school. When a change to the seed or a procedure changes them on purpose, re-record with `pnpm vitest run <file> --update` and read the diff. Server suites that need PostgreSQL use `describePostgres` from `apps/server/src/testing.ts`: they run against `CONTROL_DATABASE_URL`, or against the `pnpm db:up` server when that is unset. If it doesn't answer, the whole run fails and asks you to run `pnpm db:up`. Without Docker, set `SKIP_DB_TESTS=1` to run only the other tests, and say so in your pull request; CI never skips them. Local runs use 4 test workers and longer time limits than CI, because other threads share the PC and its PostgreSQL. The control database is created if it is missing.
- The screen tests in `apps/web/src/screens/` run the real server in the same process (`apps/web/src/testing/app.tsx`, on the `happy-dom-server` test environment that keeps Node's `fetch`), so they also need PostgreSQL and follow the same rule (`describeServer`).

Every browser check runs on the real stack (`apps/web/playwright.config.ts`): it builds the app, seeds this worktree's own `school_os_e2e_<hash>` and `school_os_e2e_<hash>_control` databases (so it never wipes your dev school or another worktree's run), adds a second school on `127.0.0.1` with only a Principal in it (`school_os_e2e_<hash>_new`, for `journeys.new-school.e2e.ts`), and serves the build from `apps/server` on the worktree's own port with the clock at the fake school's day. The names and the port come from the worktree's folder (`scripts/dev-database.ts`), so several worktrees can run the checks at the same time, each with its own migrations; if two folders happen to get the same port, the later run stops with `EADDRINUSE`: run them one after the other. Don't start two runs in one worktree: the second stops the same way once the first one's server is up, but before that they reseed the same databases. If you switch a worktree to a branch with other migrations and seeding fails, or a page misses a column, drop its `school_os_e2e_<hash>` databases; `pnpm worktrees prune` drops them with the worktree. Specs sign in with `apps/web/e2e/sign-in.ts`; `apps/web/e2e/people.ts` opens the app as several people at once, each on their own device. Its projects are `desktop` and `phone` (`pnpm check:speed`), `layout` (`pnpm check:layout`), `journeys` (`pnpm check:journeys`, `journeys*.e2e.ts`; a journey that changes who is on staff is tagged `@staffing` and runs after the rest in `journeys-staffing` (the run fails if an untagged one does), add `--no-deps` to run one alone), and `server` (`pnpm check:e2e:server`, `server*.e2e.ts`, which fail on any console error). It needs `pnpm db:up`; CI gives each e2e job its own PostgreSQL service. A failed journey leaves its error and step, the text of the page and a screenshot of each person's screen in `apps/web/test-results`, which CI uploads as `e2e-test-results-<shard>`. Traces stay off, because they slow down passing journeys too; to get one, run that journey here with `--trace on`.

### Which test goes where

A browser test takes seconds of CI on every run and can fail at random, so keep one only if it guards something serious or likely to break:

- **In the browser** (`apps/web/e2e`): a person doing a real task, as each role that uses it; who may see or do something; saving, drafts, offline, undo and lost or slow connections; keyboard, focus, touch, layout and scrolling; a bug that only a browser shows.
- **In a fast test** (`apps/web/src/screens/`, which renders the whole app on the real server, or a test beside the code): exact wording, a label or badge, sorting, dates and numbers, an empty or failed state, a link or redirect, and one more combination of a rule that is already tested.

When unsure, use the browser. Before you move a browser test, break the product code on purpose and see the fast test fail. Never move or delete one because it is slow or fails at random: find out why it fails.

### Checking a rule with an oracle

An oracle (`*.oracle.test.ts`, with [TanStack Oracles](https://github.com/TanStack/oracles)) states a rule in one sentence, works out the right answer from that sentence alone, and compares it with the code on hundreds of made-up cases. `packages/contract/src/access.oracle.test.ts` holds who may see a student, their work and school news. `pnpm test` runs it like any other test.

- **Worth writing** for a rule about privacy, access or grades where several things combine (roles, dates, classes, family links), so nobody can list every case by hand. For one screen, one message or a rule with a few cases, write an ordinary test.
- **Every rule quotes its written source** in `authority`: a document here, an issue, or words the app shows people. Never take a rule from the code, since the code is what it checks. When no document decides a case, leave it out, say so in `limits`, and open an issue for the owner.
- **Never change a rule to make a failure pass.** A failure means the code is wrong, or the written rule changed. Fix the code, or change the document first with the owner's yes, then the rule, in the same pull request. The cold verifier checks this.
- **Some cases are new on every run**, so a failure can show up on a change that didn't cause it. It is still a real case, and the output prints it. To run it again, use the printed `oracle-replay` command from `packages/contract`, with the file as `src/access.oracle.test.ts`. File a bug or fix it, don't rerun until it passes.
- **After you change an access rule**, run `pnpm --filter @school-os/contract oracle:gaps` (under a minute). It breaks `access.ts` in small ways, one at a time, and lists each break no rule notices: add the missing rule or case. It is not a CI check.

Dependabot updates `@tanstack/oracles` alone, since each `0.0.x` may change how rules are checked. Read its changelog and run `oracle:gaps` before you merge one.

## Load tests

`pnpm check` runs the timed PostgreSQL suites one at a time after the rest of the tests. Database setup in a parallel suite can otherwise erase the timing signal for search and the 5,000-job burst. Run `pnpm exec vitest run --project timing` to repeat both with the same limits.

`pnpm load` (`apps/server/load.ts`, issue 443) measures how one server holds up in a school day's busiest moments. It needs `pnpm db:up` and takes a few minutes. It seeds the fake school into its own `school_os_load` and `school_os_load_control` databases, adds four copies of each student to the same classes (290 students, so a class holds 30), then runs each scenario on a freshly started server in development mode:

- **Classroom burst**: 30 signed-in students of one class open their home screen and the same assignment at the same moment.
- **Palette search** sends 30 simultaneous name lookups, document searches and linked questions in Arabic and English. Staff and students share one school. This includes cold startup and queueing. The separate CI search quality test checks the 150 ms p95 budget for individual calls against the generated school and reports a warm eight-request burst.
- **Morning rush**: 250 staff and students sign in over 30 seconds, and each opens their home screen.
- **Outage reconnect**: every teacher's device comes back online at once and sends its queue in order (each class's attendance, a score for each student on one assignment, and a reply in a thread), with idempotency keys as the offline queue sends them. Then every change is sent again at once, as if every answer was lost. Each change must be saved once: no student marked twice, no result saved twice, one message per reply. Marks and scores replace themselves (a fixed mark ID, a unique result), so the message count is what tests the idempotency keys; the other two guard those constraints.

It prints a table: p50 and p95 latency for reads and writes (sign-ins count as writes), the share of calls that failed, the server's peak resident memory, the peak memory of the `school-os-pg` container (every database on it, not only this school; "unknown" without Docker) and the most connections the school's database held (the default pool has 8). It exits 1 when a scenario has a failed call, a duplicate, or a server plus PostgreSQL peak over 2 GB. Pool exhaustion shows as failed calls: a request waits 5 seconds for a connection, then fails with a 500.

The connection count can read one above the pool size for a moment while a closed connection's backend exits.

The numbers depend on the machine and on what else uses the shared PostgreSQL, so compare runs on the same machine. Baseline, 2026-12-16, on a Windows development PC (Ryzen 9 3950X, PostgreSQL in Docker on WSL, shared with other threads):

| Scenario | Requests | Read p50 / p95 | Write p50 / p95 | Errors | Server peak | PostgreSQL peak |
| --- | --- | --- | --- | --- | --- | --- |
| Classroom burst | 180 | 1719 / 1773 ms | - | 0% | 276 MiB | 863 MiB |
| Morning rush | 1483 | 39 / 54 ms | 12 / 19 ms | 0% | 274 MiB | 916 MiB |
| Outage reconnect | 788 | - | 254 / 1631 ms | 0% | 276 MiB | 919 MiB |

What it shows: the server and PostgreSQL together peak near 1.2 GB, inside the 2 GB budget (and the PostgreSQL figure counts every database on the shared container), and the bottleneck is the school's pool of 4 connections. In the classroom burst all 180 reads queue for those 4, so even the fastest waits about 1.7 seconds. While other threads loaded the shared PostgreSQL, the same burst and the morning rush failed with 500s: requests waited the pool's 5 seconds for a connection and gave up. Tune the pool size and connection wait against these numbers.

After issue 449, 2026-12-16, same PC, run back to back with the baseline code (before, after, before, after) because other threads were loading the shared PostgreSQL. Each signed-in request now reads the school's time zone, staff roles and groups from a per-school cache instead of three queries, reuses its date formatter, and the school pool holds 8 connections instead of 4 (8 schools open at a time instead of 16, so the host's total stays at 79):

| Scenario | Before: read or write p95 | After: read or write p95 |
| --- | --- | --- |
| Classroom burst (reads) | 2198 ms, 2474 ms | 1437 ms, 1016 ms |
| Morning rush (reads) | 61 ms, 86 ms | 121 ms, 41 ms |
| Outage reconnect (writes) | 2175 ms, 1879 ms | 1551 ms, 1245 ms |

No call failed, and peak memory didn't change (server about 280 MiB). A CPU profile of the burst showed the server busy 60 to 90% of the time, building queries and parsing results, so a pool above 8 did no better: fewer queries per request is what helps next.

After issue 696, requests that arrive together share their reads (`apps/server/src/db/share.ts`). Identical reads run once, and reads of one person's rows run as one query for everyone waiting. Nothing is cached: a query starts only after every caller it answers has asked, so nobody gets data older than their request. The burst went from about 2,250 queries to about 210, where one student's six calls alone take about 78. `query-count.test.ts` fails when either number grows.

Measured 2026-12-20 on the same Windows PC, `pnpm load` run before, after, before, after (read p50 / p95; writes for the outage):

| Scenario | Before | After |
| --- | --- | --- |
| Classroom burst (reads) | 903 / 969 ms, 946 / 1030 ms | 327 / 372 ms, 323 / 372 ms |
| Morning rush (reads) | 21 / 29 ms, 22 / 30 ms | 21 / 30 ms, 21 / 30 ms |
| Palette search (reads) | 169 / 330 ms, 149 / 300 ms | 122 / 278 ms, 122 / 278 ms |
| Outage reconnect (writes) | 190 / 1802 ms, 150 / 895 ms | 118 / 671 ms, 130 / 750 ms |

Most of what is left is the freshly started server itself: the same burst repeated on a warm server answered in 140 to 190 ms (p50), and 180 requests that touch no database took 200 ms on a cold server. When you add a read to a screen many people open at once, use `shared` or `batched`; the query must depend on nothing but their arguments.

### Hosted school capacity

Run `pnpm load --schools 3`, `pnpm load --schools 7` and `pnpm load --schools 12` against
the shared development PostgreSQL, with no other dev servers or tests running. Each school
gets its own generated database of 150 students on a separate loopback address. One server
handles all schools. The classroom burst and morning rush start at the same time in each
school. The last scenario compresses one school's rush into five seconds while the others
make light use of Home. The report gives the other schools' latency and errors separately.
A failed call from any school fails the run.

The multi-school run checks a 4 GiB budget and sets `MAX_SCHOOL_POOLS` to the greater of
seven and the number of schools. To compare with the default pool count, set
`MAX_SCHOOL_POOLS=7` in the shell before running it. Apply CPU and memory limits outside
the harness. It reports process and PostgreSQL peak memory and the combined number of school
connections. Run it on a machine or VM that matches the intended host before sizing a deployment.

Measured on 29 December 2026 on a Windows development PC with PostgreSQL 19 in Docker.
The load process and app shared one logical CPU and a 2 GiB memory limit. PostgreSQL had
a one-CPU quota in a Docker VM with just under 2 GiB of RAM. This covers the app and
database, with no proxy, backups, network transit or browser rendering.

| Schools | Classroom read p95 | Morning read / sign-in p95 | Failed calls in the morning | Peak app + DB | Other schools during one busy school's rush |
| --- | --- | --- | ---: | ---: | --- |
| 3 | 2.96 s | 1.40 s / 0.65 s | 0 of 2,970 | 645 MiB | 0 of 120 failed, read p95 0.87 s |
| 7 | 6.66 s | 23.98 s / 10.38 s | 0 of 6,930 | 1,297 MiB | 0 of 360 failed, read p95 1.47 s |
| 12, first run | 12.57 s | 44.03 s / 20.56 s | 780 of 11,095 | 1,705 MiB | 0 of 660 failed, read p95 2.53 s |
| 12, second run | not recorded | not recorded | not recorded | not recorded | 183 of 596 failed, read p95 not recorded |

The classroom bursts recorded in the table had no failed calls. **At twelve schools,
isolation was not reliable on this host**: with twelve pools, one busy school's rush
failed no calls from the other schools in the first run and 183 of 596 in the second. Plan
for the worse run.

At twelve schools, rerunning with the original seven-pool setting under the same CPU
and memory limits exhausted PostgreSQL connections during classroom sign-in (`53300`).
The harness reports the failed setup and still runs the remaining scenarios.

| Twelve schools | Classroom burst | Morning-rush calls failed | Other schools' calls failed in the busy-school run | Most school connections |
| --- | --- | ---: | ---: | ---: |
| Original seven pools, eight connections each | Stopped at sign-in | 2,155 of 2,271 | 286 of 344 | 90 |
| Twelve pools, five connections each, first run | 0 of 2,160 failed | 780 of 11,095 | 0 of 660 | 61 |
| Twelve pools, five connections each, second run | not recorded | not recorded | 183 of 596 | not recorded |

A failed sign-in leaves no session for the Home requests that would follow it, so the
failing runs attempted fewer calls. The new setting removes the connection churn at
twelve schools, but the simultaneous morning rush still timed out waiting for connections
on this host, and one busy school could still make the others' calls fail.

### Staff Hub load and access checks

Run `pnpm db:up` and `pnpm load:staff`. The command seeds separate disposable databases, calls the authenticated procedures, and drops its databases on exit. Use `--small` for the first stage or `--roster` to exercise the largest directory with 10,000 posts. The full run adds 100, 1,000 and 5,000 learners to the demo school in stages. It includes three school years, 400 messages per topic, a mix of common and rare phrases, and one generated PDF reference per 250 messages. One fifth of the topics are outside the reader’s history window.

Each stage checks that eight attempts to send the same post produce one copy, eight voters produce eight votes, older links enforce the history cutoff, and searching a caption finds its file while searching a storage key finds nothing. A second page of common results must move backwards without exposing a prior school year.

On an idle host, `pnpm load:staff --budget` enforces local regression limits of 500 ms p95 per request, 1,500 ms p95 per eight-person burst and 128 KiB mean JSON per sample for this fixture. All runs check the process against 2 GiB. These limits allow headroom over the following Windows development run on 18 December 2026 with local PostgreSQL. They measure authenticated server work including JSON, without network transit, client rendering or file bytes.

| Staff | Messages | Inbox | First unread | Old link | Rare search | Common search | Files | Send | 8 reconnects | 8 votes |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 27 | 10,000 | 29 | 29 | 29 | 26 | 31 | 25 | 33 | 83 | 104 |
| 117 | 200,000 | 37 | 32 | 30 | 48 | 48 | 26 | 40 | 63 | 124 |
| 517 | 2,000,000 | 43 | 33 | 34 | 87 | 76 | 31 | 48 | 137 | 231 |

Values are milliseconds at p95. There are 16 samples for individual reads and sends, eight for searches, file listings and badges, four reconnect bursts and three vote bursts. With this few samples, p95 is the slowest observation. The largest directory averaged 96,012 bytes. Process RSS peaked at 239 MiB excluding PostgreSQL. Read badges took 100 ms at p95 at the largest size.

The load check also measures eight requests to recheck a full page of 250 queued replies after the quoted posts have disappeared. Every request must flag all 250 missing sources without reporting a delivery. The same latency and response size limits apply.

With two million messages, collecting every matching ID before limiting the page took 7,728 ms for the common phrase (four samples) and 694 ms for the rare phrase (eight). Limiting each authorised source before combining the results and indexing messages with files or polls removed that full result sort. Compare the same phrases and data sizes on the same host when changing the query.

## The fake school

`packages/fake-data` builds Cedar Hill Academy, a small K–12 school, from a fixed seed, so every run has the same people. `pnpm db:seed`, `pnpm dev` and the tests load it into PostgreSQL; the app never imports it. The school's "today" is **Wednesday, December 9, 2026**, in quarter 2.

| View as                 | `?as=`             | Who                                                                          |
| ----------------------- | ------------------ | ---------------------------------------------------------------------------- |
| Nadia Haddad-Al-Rashidi | `guardian-demo-1`  | Parent of three: Maryam (grade 2), Abdur-Rahman (grade 7), Layla (grade 10)  |
| Maryam                  | `student-demo-k5`  | Student, grade 2                                                             |
| Abdur-Rahman            | `student-demo-7`   | Student, grade 7                                                             |
| Layla                   | `student-demo-10`  | Student, grade 10                                                            |
| Sara Mansour            | `staff-math`       | Math teacher (the default). Dashboard, classes, calendar, inbox and projects |
| Ustadha Mona Fadel      | `staff-arabic`     | Arabic teacher                                                               |
| Ustadh Bilal Rashid     | `staff-islamic`    | Islamic Studies teacher                                                      |
| Sheikh Idris Diallo     | `staff-quran`      | Qur'an teacher                                                               |
| Ustadha Maryam Haddad   | `staff-tafseer`    | Tafseer teacher for grades 9–12                                               |
| Leila Barakat           | `staff-homeroom-2` | 2nd grade homeroom teacher                                                   |
| Daniel Toure            | `staff-homeroom-4` | 4th grade teacher with a child in 4th grade                                  |
| Khadija Abdullah-Rahman | `staff-principal`  | Principal                                                                    |
| Dina Kamal              | `staff-office`     | Office                                                                       |
| Samir Latif             | `staff-billing`    | Billing, Staff Hub access, no household messages                             |
| Huda Karim              | `staff-assistant`  | Math 7 assistant, Staff Hub access, no grades or household messages          |

To open the app as someone without the menu, add `?as=<id>` to the address, for example `http://localhost:5173/?as=staff-principal`. It does what choosing them in View as does, and the choice stays after you remove it. It works only in development; a real school's build ignores it.

Cedar Hill offers English and Arabic. Each school sets its `languages` and `defaultLanguage`; a person's saved language outside that list falls back to the default (`schoolLanguage` in the contract).

The data has the hard cases: Arabic names, long names, a family with four children and a child with parents in two homes. Changes you make last until you restart `pnpm dev`.

**Port in progress.** The data is moving to a new model (`packages/contract/src/schemas.ts`, `packages/fake-data/src/generate.ts`). Today every screen (home, messages, calendar, the class pages, gradebook, attendance, Grades and projects) follows the viewer through it.

## The public demo

`apps/demo` is the demo at <https://school-os-demo.ayoub-abedrabbo.workers.dev> ([#717](https://github.com/Today20092/school-os/issues/717)). Each visitor gets their own fake school, and all of it runs in their browser: no server, no cost per visitor, and nothing they type leaves their device.

- The page (`src/demo.tsx`) shows the demo bar and the app, `apps/web`, in a frame. The frame's `fetch` goes to a worker (`src/worker.ts`) that runs `apps/server` as it is, on [PGlite](https://pglite.dev), PostgreSQL compiled for browsers. `src/server/` holds the browser stand-ins for `pg` and the Node modules the server imports. When the server starts to use another one, the demo's build or tests fail; add the stand-in there, not in the server.
- `pnpm --filter @school-os/demo seed` makes the starting database, already migrated and seeded, so a visitor waits for a download of about 7 MB and no migration.
- The clock always opens at the fake school's day. Changes are saved in the browser (IndexedDB) until "Start over", or until a deploy changes the migrations or the fake school.
- Several tabs share one school: one tab runs it, and another takes over when that tab closes. They also share one signed-in person: picking another role in one tab reopens the others as that person.
- `VITE_DEMO` marks the build. The app reads it only to hide its feedback buttons, whose notes nobody would read, and Sign out, because there is no sign-in page.
- Links pick a person: `?as=<personId>` on any route.

`pnpm --filter @school-os/demo test` builds it and runs its browser tests: a visitor's tasks in Chromium, a phone, Firefox and WebKit, and every route in the feature map in Chromium. They live in `apps/demo/e2e`, not in `apps/web/e2e`, because they need the demo's build. `.github/workflows/deploy-demo.yml` deploys it after CI passes on `main`.

What doesn't work there: file uploads (refused with a message), opening attached files and calendar feed links, importing curriculum standards from a link (a file works), and live updates, which arrive by the app's regular refresh instead. Messages, emails and notifications are saved but never sent.

## How a screen gets its data

1. The **contract** (`packages/contract`) defines every request and response with Zod and oRPC. The real server (`apps/server`) answers the same contract.
2. The **server** (`apps/server`) answers it from PostgreSQL and enforces who may see what in `apps/server/src/access.ts` ([ADR 0007](adr/0007-privacy-defaults.md)). View as signs in as the chosen person, so every call after that answers as them.
3. Screens call their module's **data hooks** (`modules/<id>/src/hooks.ts`), never the client. The shell's own hooks are in `apps/web/src/core/hooks.ts`. `pnpm check` fails if a screen imports the client.

To add data a screen needs: add a procedure to the module's contract file (`packages/contract/src/modules/<group>.ts`), add any tables to `apps/server/src/db/school-schema.ts` and load the fake school's rows in `seed.ts` (from `packages/fake-data/src/data/<group>.ts`), answer it in `apps/server/src/<group>.ts` with a server test, add a hook, then use the hook in the screen. A new module adds its own files plus one line in each barrel ([ADR 0009](adr/0009-repo-layout-and-tooling.md)).

## Where things go

- `modules/<id>/`: one package per module ([ADR 0005](adr/0005-small-core-everything-else-a-module.md)) with `manifest.ts`, `hooks.ts`, `pages/` and `index.ts`.
- `modules/<id>/src/manifest.ts`: the module's roles and menu entries (`nav`). The shell builds the menu from the manifests (`navFor`), so a person sees only the modules their role uses. An entry with a narrower rule, such as "not Billing", sets `visible`.
- `apps/web/src/router.tsx`: every route, in code (TanStack Router). `apps/web` holds only the shell, the router, providers, translation setup and View as.
- `apps/web/src/locales/`: every string, in English and Arabic. A test fails if Arabic is missing a key ([ADR 0011](adr/0011-translations-with-i18next.md)). Screens not yet ported still have English in place; translate a screen when you change it.
- Styles use logical sides (`ms-`, `pe-`, `start-`, `text-end`) so Arabic mirrors. `pnpm check:rtl` fails on `ml-`, `left-`, `text-left` and similar unless a `physical-ok: <reason>` comment explains it.
- Text people write (messages, announcements, subjects) gets `dir="auto"` on its block, or `<bdi>` when it sits inside a sentence, so Arabic in an English screen (and the reverse) reads in the right direction.
- `packages/ui`: shared components, tokens and the app shell ([design system](design-system.md)).
- Language: the switch saves the choice on the person's account (`core.setLanguage`, #25), and the saved choice wins over the device's stored one when they sign in.

## Known shortcuts

- The fake school and server ship in the app bundle. They go once every module is on the real server (#6).
- The fake school lives in memory: a page reload resets it. Switching View as keeps it.
- Help opens the page for the current screen in a side panel. The pages live in `apps/help` (the help site, #29) and ship with the app, so Help works offline; see `apps/help/README.md`.
- The feedback button sends the note and its page to the server (#132). The Principal reads them at `/feedback`, the host with `pnpm school-os feedback` ([admin command line](admin-cli.md)), and `HOST_EMAIL` gets an email for each. Every error state opens the same sheet through `openFeedback` in `apps/web/src/lib/error-report.ts`, with the error's code.
- The Arabic text is machine-drafted. A fluent speaker at the pilot school should review it before families see it.
