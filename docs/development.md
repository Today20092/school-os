# Building screens on the fake school

The app runs entirely in the browser against a fake school, so you can build and click through every screen without a server ([ADR 0002](adr/0002-screens-talk-only-to-the-api-contract.md)). This page is for anyone, person or agent, adding or changing a screen.

## Run it

```sh
pnpm install
pnpm dev
```

Open the address Vite prints. Use the account menu at the bottom of the sidebar to **view as** another fake person. The choice is kept in the browser until you change it.

### Checking a screen in the browser

For an agent, or anyone who wants the app on a spare port:

1. Run `pnpm dev:agent` in the background. It picks a free port, waits until the page answers, then prints `dev:agent ready: <url>` (and a Tailscale URL when Tailscale runs). Open the page only after that line.
2. Go straight to the page you are checking, as the person you need, instead of clicking through the menus: `<url>/<page>?as=<id>`, with an ID from [the fake school](#the-fake-school).
3. Read the page as an accessibility snapshot to check structure and text. Take a screenshot only to judge looks, and only of the element in question.

Stopping the command stops the server.

## Run it on the server

The real server (`apps/server`: Hono, oRPC and Drizzle on PostgreSQL, [ADR 0010](https://github.com/Today20092/school-os/pull/68)) answers the same contract. It serves core (sign-in, View as, language, classes, rosters, cover teachers, the notice inbox), assignments, attendance, the gradebook, messages, announcements and the calendar with its feeds. The list is `served` in `apps/web/src/main.tsx`. Everything else (projects, discussions, admin screens and so on) still comes from the fake school in the browser.

Each school has its own database ([ADR 0004](adr/0004-one-database-per-school.md)). A control database lists the schools: their ID, the host name their requests arrive on, and their database URL. The server picks the school from the request's host.

```sh
pnpm db:up        # starts (or creates) the one PostgreSQL container, school-os-pg on port 5432

pnpm db:seed      # creates and migrates the databases, loads the fake school for host "localhost"
pnpm server       # the server on port 3000
VITE_API=server pnpm dev
```

- `pnpm db:up` needs Docker. It is safe to run again: it starts the container if it is stopped and waits until it accepts connections. Every worktree and agent thread shares this one container; don't create your own on another port. Any PostgreSQL 16+ also works through `CONTROL_DATABASE_URL`.
- `pnpm db:migrate` creates the control database if it is missing, migrates it, then migrates every school database it lists. It is the one command for a clean database. `pnpm db:seed` runs the same migrations first.
- Set `CONTROL_DATABASE_URL` for another database (default `postgres://postgres:postgres@localhost:5432/school_os_control`). The fake school's database is `school_os_fake` on the same server. Vite passes `/rpc` on to `SERVER_URL` (default `http://localhost:3000`).
- Settings come from environment variables, read once in `apps/server/src/config.ts`; add a new one there. The server counts as production unless `NODE_ENV` is `development` or `test`, so a forgotten variable fails closed. `pnpm server` sets `NODE_ENV=development` (from `apps/server/dev.env`), and Vitest sets `test`. Production refuses to start without `BETTER_AUTH_SECRET` (32 characters or more) and `SMTP_URL`.
- Sign-in is Better Auth (#109, `apps/server/src/auth.ts`) at `/auth/*`. In development, View as signs in through `POST /auth/dev/sign-in` with `{ "personId" }`, and email sign-in links print to the console. Links go only to addresses that belong to a person of the school. Google sign-in needs `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Who may see what lives in `apps/server/src/access.ts`, the one place for permission checks.
- REST for OpenAPI clients is at `/api`, the RPC endpoint the web app uses is at `/rpc`.
- After a change to `apps/server/src/db/*-schema.ts`, run `pnpm --filter @school-os/server db:generate` and commit the new files in `apps/server/drizzle/`.
- `apps/server/src/server.test.ts` checks that each served procedure answers exactly as the fake school does. Server suites that need PostgreSQL use `describePostgres` from `apps/server/src/testing.ts`: they run against `CONTROL_DATABASE_URL`, or against the `pnpm db:up` server when that is unset and the server answers. With neither they skip and print a loud warning, so `pnpm check` still passes for frontend-only work but has not tested the server; in CI they fail instead. The control database is created if it is missing.

To move a procedure to the server: add its tables to `school-schema.ts`, load them in `seed.ts`, implement it in `apps/server`, add it to the server test, and add its name to `served` in `apps/web/src/main.tsx`.

## The fake school

`packages/fake-data` builds Cedar Hill Academy, a small K–12 school, from a fixed seed, so every run has the same people. The school's "today" is **Wednesday, December 9, 2026**, in quarter 2.

| View as                 | `?as=`             | Who                                                                          |
| ----------------------- | ------------------ | ---------------------------------------------------------------------------- |
| Nadia Haddad-Al-Rashidi | `guardian-demo-1`  | Parent of three: Maryam (grade 2), Abdur-Rahman (grade 7), Layla (grade 10)  |
| Maryam                  | `student-demo-k5`  | Student, grade 2                                                             |
| Abdur-Rahman            | `student-demo-7`   | Student, grade 7                                                             |
| Layla                   | `student-demo-10`  | Student, grade 10                                                            |
| Sara Mansour            | `staff-math`       | Math teacher (the default). Dashboard, classes, calendar, inbox and projects |
| Leila Barakat           | `staff-homeroom-2` | 2nd grade homeroom teacher                                                   |
| Daniel Toure            | `staff-homeroom-4` | 4th grade teacher with a child in 4th grade                                  |
| Khadija Abdullah-Rahman | `staff-principal`  | Principal                                                                    |
| Dina Kamal              | `staff-office`     | Office                                                                       |
| Samir Latif             | `staff-billing`    | Billing: no messages                                                         |

To open the app as someone without the menu, add `?as=<id>` to the address, for example `http://localhost:5173/?as=staff-principal`. It does what choosing them in View as does, and the choice stays after you remove it. It works only in development; a real school's build ignores it.

Cedar Hill offers English and Arabic. Add `?languages=en` to the address and reload to try it as an English-only school: the language switch disappears and everyone sees English. Each school sets its `languages` and `defaultLanguage`; a person's saved language outside that list falls back to the default (`schoolLanguage` in the contract).

The data has the hard cases: Arabic names, long names, a family with four children and a child with parents in two homes. Changes you make last until you reload.

**Port in progress.** The data is moving to a new model (`packages/contract/src/schemas.ts`, `packages/fake-data/src/generate.ts`). Today every screen (home, messages, calendar, the class pages, gradebook, attendance, Grades and projects) follows the viewer through it.

## How a screen gets its data

1. The **contract** (`packages/contract`) defines every request and response with Zod and oRPC. The real server (`apps/server`) answers the same contract.
2. The **fake server** (`packages/fake-data/src/index.ts`) answers it in the browser and enforces who may see what ([ADR 0007](adr/0007-privacy-defaults.md), #26). It reads the viewer on every call, so View as takes effect at once.
3. Screens call their module's **data hooks** (`modules/<id>/src/hooks.ts`), never the client. The shell's own hooks are in `apps/web/src/core/hooks.ts`. `pnpm check` fails if a screen imports the client.

To add data a screen needs: add a procedure to the contract, answer it in the fake server with a test in `contract.test.ts`, add a hook, then use the hook in the screen.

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
- Help opens a placeholder page until the help site arrives (#29).
- The feedback button shows a thank-you but sends the note nowhere yet.
- The Arabic text is machine-drafted. A fluent speaker at the pilot school should review it before families see it.
