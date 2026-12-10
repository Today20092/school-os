# Building screens on the fake school

The app runs entirely in the browser against a fake school, so you can build and click through every screen without a server ([ADR 0002](adr/0002-screens-talk-only-to-the-api-contract.md)). This page is for anyone, person or agent, adding or changing a screen.

## Run it

```sh
pnpm install
pnpm dev
```

Open the address Vite prints. Use the account menu at the bottom of the sidebar to **view as** another fake person. The choice is kept in the browser until you change it.

## Run it on the server

The real server (`apps/server`: Hono, oRPC and Drizzle on PostgreSQL, [ADR 0010](https://github.com/Today20092/school-os/pull/68)) answers the same contract. It serves core (sign-in, View as, language, classes, rosters, cover teachers, the notice inbox), assignments, attendance, the gradebook, messages, announcements and the calendar with its feeds. The list is `served` in `apps/web/src/main.tsx`. Everything else (projects, discussions, admin screens and so on) still comes from the fake school in the browser.

Each school has its own database ([ADR 0004](adr/0004-one-database-per-school.md)). A control database lists the schools: their ID, the host name their requests arrive on, and their database URL. The server picks the school from the request's host.

```sh
# Any PostgreSQL 16+ works. This one is throwaway:
docker run -d --name school-os-pg -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:18-alpine

pnpm db:seed      # creates and migrates the databases, loads the fake school for host "localhost"
pnpm server       # the server on port 3000
VITE_API=server pnpm dev
```

- `pnpm db:migrate` creates the control database if it is missing, migrates it, then migrates every school database it lists. It is the one command for a clean database. `pnpm db:seed` runs the same migrations first.
- Set `CONTROL_DATABASE_URL` for another database (default `postgres://postgres:postgres@localhost:5432/school_os_control`). The fake school's database is `school_os_fake` on the same server. Vite passes `/rpc` on to `SERVER_URL` (default `http://localhost:3000`).
- Settings come from environment variables, read once in `apps/server/src/config.ts`; add a new one there. The server counts as production unless `NODE_ENV` is `development` or `test`, so a forgotten variable fails closed. `pnpm server` sets `NODE_ENV=development` (from `apps/server/dev.env`), and Vitest sets `test`. Production refuses to start without `BETTER_AUTH_SECRET` (32 characters or more) and `SMTP_URL`.
- Sign-in is Better Auth (#109, `apps/server/src/auth.ts`) at `/auth/*`. In development, View as signs in through `POST /auth/dev/sign-in` with `{ "personId" }`, and email sign-in links print to the console. Links go only to addresses that belong to a person of the school. Google sign-in needs `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Who may see what lives in `apps/server/src/access.ts`, the one place for permission checks.
- REST for OpenAPI clients is at `/api`, the RPC endpoint the web app uses is at `/rpc`.
- After a change to `apps/server/src/db/*-schema.ts`, run `pnpm --filter @school-os/server db:generate` and commit the new files in `apps/server/drizzle/`.
- `apps/server/src/server.test.ts` checks that each served procedure answers exactly as the fake school does. Server suites that need PostgreSQL use `describePostgres` from `apps/server/src/testing.ts`: they run when `CONTROL_DATABASE_URL` is set, skip on a laptop without it, and fail in CI without it. The control database is created if it is missing.

To move a procedure to the server: add its tables to `school-schema.ts`, load them in `seed.ts`, implement it in `apps/server`, add it to the server test, and add its name to `served` in `apps/web/src/main.tsx`.

## The fake school

`packages/fake-data` builds Cedar Hill Academy, a small K–12 school, from a fixed seed, so every run has the same people. The school's "today" is **Wednesday, December 9, 2026**, in quarter 2.

| View as                  | Who                                                                          |
| ------------------------ | ---------------------------------------------------------------------------- |
| Nadia Haddad-Al-Rashidi  | Parent of three: Maryam (grade 2), Abdur-Rahman (grade 7), Layla (grade 10)  |
| Maryam                   | Student, grade 2                                                             |
| Abdur-Rahman             | Student, grade 7                                                             |
| Layla                    | Student, grade 10                                                            |
| Sara Mansour             | Math teacher (the default). Dashboard, classes, calendar, inbox and projects |
| Leila Barakat            | 2nd grade homeroom teacher                                                   |
| Khadija Abdullah-Rahman  | Principal                                                                    |
| Dina Kamal               | Office                                                                       |
| Samir Latif              | Billing: no messages                                                         |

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
