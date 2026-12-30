# school-os: working rules

Status: alpha. The server (`apps/server`) serves every procedure from PostgreSQL; development, tests and the browser checks run on it too, seeded with the generated fake school (#305). Fake data never reaches a school's app; only the public demo (`apps/demo`) ships it. The pilot starts when the school approves it. The plan is a decision map in this repo's GitHub issues: one issue labelled `wayfinder:map`, with one child issue per decision (labels `wayfinder:research`, `wayfinder:grilling`, `wayfinder:prototype`, `wayfinder:task`).

## Commands

Node 24+, pnpm 11. Run `pnpm check` before you say a change is done; CI runs the same command and `pnpm build`.

- `pnpm dev`: seeds this worktree's fake school on the shared PostgreSQL (`pnpm db:up` first), starts the server, and the app on port 5173, on all interfaces.
- `pnpm dev:agent`: the same on free ports, for a browser check: use the URL it prints once it is ready, adding `?as=<personId>` to pick the fake person; see [Checking a screen in the browser](docs/development.md#checking-a-screen-in-the-browser).
- `pnpm verify:screen --route <path> --as <personId>`: opens a screen in a real browser as each fake person and fails on a console error, crash or 5xx. Follow the `verify-school-os` skill (`.claude/skills/verify-school-os/SKILL.md`) after you change a screen, a permission or the data a screen shows; routes and roles are in [the feature map](docs/agents/feature-map.md).
- `pnpm compare:shots --before <png> --after <png> --out <png> --box x,y,width,height`: joins two screenshots side by side in one picture and boxes what changed in red; `--crop` zooms in.
- `pnpm check:fast`: lint and related tests for this branch's changed files, plus types (`tsrs`) and the UI checks, in seconds. Use it while editing; it doesn't replace `pnpm check`, whose official `tsc` has the final say on types.
- `pnpm worktrees [status|prune] [--apply]`: lists worktrees with PR state and prunes merged, clean ones; see [Cleaning up worktrees](docs/branch-workflow.md#cleaning-up-worktrees).
- `pnpm check`: oxfmt check, oxlint (type-aware, through `tsrs`), `tsc`, `check:unused` (knip: unused files, exports and dependencies; config in `knip.jsonc`), Vitest, then `check:ui` (raw colours, token contrast) and `check:rtl` (no physical left/right classes). `pnpm fix` formats and applies lint fixes.
- `pnpm db:up`: starts the one shared PostgreSQL container (`school-os-pg`, port 5432) that the server, `pnpm dev` and the tests use. Reuse it; don't create your own. Without it the tests fail; `SKIP_DB_TESTS=1` runs only those that don't need it.
- `pnpm server`, `pnpm db:migrate`, `pnpm db:seed`: the server and its databases; see [docs/development.md](docs/development.md#run-it-on-the-server).
- `pnpm school-os <command> [--json]`: the admin command line (install, add-school, migrate, backup, restore, upgrade, revoke-sessions, admin grant-principal); see [docs/admin-cli.md](docs/admin-cli.md).
- `pnpm check:db`: migration journals in order and no schema change without a migration, and no new migration that drops data or locks a table without a stated reason; CI runs it.
- `pnpm load`: the load baseline (classroom burst, morning rush, outage reconnect) on its own seeded school; prints latency, errors and peak memory, and fails on a failed call, a duplicate save or over 2 GB. See [Load tests](docs/development.md#load-tests).
- `pnpm cold-review <PR> <SHA> <PASS|FIX> <notes.md>`: records a cold verifier's verdict on the pull request and sets its `cold-review` status; see [Cold verifier](docs/branch-workflow.md#cold-verifier).
- `pnpm ticket <next|status|claim|heartbeat|pr|release|reap> [--json]`: race-safe issue claims for parallel agent threads; see [Claiming with `pnpm ticket`](docs/agents/issue-tracker.md#claiming-with-pnpm-ticket).
- `pnpm build`, `pnpm openapi` (writes `packages/contract/openapi.json`, not committed).

## Layout

See [ADR 0009](docs/adr/0009-repo-layout-and-tooling.md).

- `apps/server`: the Hono + oRPC + Drizzle server, one PostgreSQL database per school found through a control database (ADR 0004). See [Run it on the server](docs/development.md#run-it-on-the-server).
- `apps/web`: the Vite app. Routes, the shell (sidebar built from module manifests, theme, language, View as, help and feedback), translations (`src/locales/<lang>/<area>.ts`, ADR 0011) and the choice of API client. No feature screens.
- `apps/site`: the public website (Astro, static pages plus one Worker route for founding school applications, on Cloudflare Workers). Read [Site structure](docs/site-structure.md) before you add or move a component there.
- `apps/demo`: the public demo (#717): `apps/web` and `apps/server` built to run together in the visitor's browser, on PostgreSQL compiled for it, with the fake school. The server runs there unchanged, so new Node-only code in it needs a browser stand-in. Read [The public demo](docs/development.md#the-public-demo) before you change it.
- `packages/contract`: the oRPC + Zod contract (one file per module in `src/modules/<group>.ts`), record types, `ModuleManifest`, and `ApiProvider`/`useApi` (`@school-os/contract/react`).
- `packages/fake-data`: the deterministic fake school (`generateDataset`, `DEMO`) that `pnpm db:seed` and the tests load into PostgreSQL, with `src/data/<group>.ts` per module. Only apps/server imports it, never the app (issue 305); the demo gets it through the server's seed.
- `packages/ui`: shadcn components on UI SDK ([ADR 0012](docs/adr/0012-ui-sdk-instead-of-base-ui.md)), the app shell and the theme tokens (`src/styles/tokens.css`, the only file with raw colours).
- `modules/<name>`: one package per module, `@school-os/module-<name>`: `manifest.ts`, `hooks.ts` (the only file that calls the API), `pages/`.
- Import other packages only through their `exports`. Lint blocks oRPC outside the contract and server, and API access from module pages.
- Add components with `pnpm ui:add <name>` (shadcn) or `pnpm ui:add @cnippet/<name>` ([Cnippet](https://ui.cnippet.dev), built for Base UI, so port it to UI SDK). Preview with `--dry-run` first. Run read-only shadcn commands (`info`, `docs`, `search`, `view`) from the UI package too: `pnpm --filter @school-os/ui exec shadcn <command>`; at the repo root they fail with `monorepo_root`. Don't use `npx shadcn`: the local CLI carries a patch (`patches/@shadcn__registry@0.3.1.patch`) that fixes Windows paths with a dot folder such as `.t3`, which made the stock CLI write files to the home folder. Drop the patch once upstream fixes it.

- **Principles**: before you design or build anything people use, read [What we care about](docs/principles.md) and check hard decisions against it. Before you write a school rule into code or ask the owner to pick one (who may post or approve, a deadline or time, which grades or roles take part, a list of kinds or categories, what happens to past records), ask "is this the school's choice?" If it is, make it a setting or permission with a sensible default, tell the owner which default you chose, and don't wait for an answer; fix it in code only for law, privacy or safety, and say why ([The school decides its own rules](docs/principles.md#the-school-decides-its-own-rules)). When schools do the whole job differently, take the first yes in [When schools work differently](docs/principles.md#when-schools-work-differently).
- **What people need**: before you plan, ticket, build or review anything people see (a feature, screen, control or notification), use the `ux-intent` skill (if you don't have it: `npx skills add Today20092/skills --skill ux-intent --global -y -a <your agent, such as codex>`). Say who needs it and why, or recommend leaving it out, and check that they can find it, understand it and use it with a keyboard, phone or screen reader.
- **Browser test per feature**: a pull request that adds a feature or changes what people can do adds or updates a journey test (`apps/web/e2e/journeys*.e2e.ts`, a new area in its own `journeys.<area>.e2e.ts`; `server.<area>.e2e.ts` if it must run alone) that does that task in a real browser, the way the person would: clicks each button the task needs and checks what changes on screen, as each role that uses it. "The screen opens" is not enough. The cold verifier returns `FIX` without one. Keep browser tests for real tasks, privacy, saving and what only a browser can show; details go in a fast test ([Which test goes where](docs/development.md#which-test-goes-where)).
- **Rules checked on made-up cases**: before you change who may see what, or an `*.oracle.test.ts` file, read [Checking a rule with an oracle](docs/development.md#checking-a-rule-with-an-oracle).
- **Ideas first**: an idea for something new (a feature, a screen, a school rule) starts as a thread in [Ideas](https://github.com/Today20092/school-os/discussions/categories/ideas), not as code. Build only from a ticket labelled `ready-for-agent`; a new idea gets one after the owner says yes ([From idea to ticket](CONTRIBUTING.md#from-idea-to-ticket)). Something that exists and goes wrong needs no thread: file an issue. A ticket whose first line offers it to someone is theirs until the date in it.
- **New feature from a contributor**: when your pull request comes from a fork and lets people do or see something new, its description says what it is, who has the problem and why add it, and shows screenshots of every screen it changes, working ([what to write and how to attach them](docs/working-with-agents.md#a-new-feature-explain-it-and-show-it)). Leave auto-merge off: it merges only after the owner says yes.
- **Before and after pictures**: whenever you show the owner a changed screen (pull request, comment or chat), put before and after side by side in one picture with a red box around what changed, using `pnpm compare:shots`; never as two pictures ([how](docs/working-with-agents.md#a-new-feature-explain-it-and-show-it)).
- **Screens and data**: before you add or change a screen, read [Building screens on the fake school](docs/development.md): the people to view as, and how a screen gets its data.
- **UI**: before any styling, colour, theme, layout or shared-component change, or choosing a button, tag, tab, icon or link, read [the design system](docs/design-system.md). Every string goes through `t()` in English and Arabic ([ADR 0011](docs/adr/0011-translations-with-i18next.md)).
- **Privacy**: before you show, export or send personal data, or add a role or permission, read [Privacy rules](docs/privacy.md).
- **Fake data only**: use generated fake data everywhere. Never put real student, parent or staff data in this repo or on development machines.
- **Research**: one note per question in `docs/research/`, plus a row in its `README.md` index. Notes about the pilot school itself stay in that school's private repo.
- **Releases**: for version selection, release stages or release preparation, read [the versioning policy](docs/releasing.md).
- **What's new**: for a change people will notice in the app, add a short English and Arabic [update note](docs/updates.md) in `scripts/updates/notes/<PR number>.json` once the draft PR is open. Include it before review so builds without Git get the change too. For internal work with a `feat:`, `fix:` or `perf:` title, omit the note and put `[skip updates]` in the PR title.
- **Branches and pull requests**: for worktrees, branches, pull requests or merging, read [the Git workflow](docs/branch-workflow.md). Before you start, check open pull requests and claim the issue with `pnpm ticket claim`. A thread that edits files works in its own worktree, ends each task with a pull request, gets a `PASS` from a [cold verifier](docs/branch-workflow.md#cold-verifier) recorded with `pnpm cold-review` unless it is docs-only, and then turns on auto-merge. A child agent opens its own pull request too.
- **Commits**: sign off with `git commit -s` (DCO), write messages as `type: summary`, and keep each pull request to one change. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Keep the code easy to change

- Keep to the seams already decided. Screens reach the server only through the oRPC contract and each module's data hooks ([ADR 0002](docs/adr/0002-screens-talk-only-to-the-api-contract.md)). Each table has one owner and only the owner writes to it; another module may read it in a query, but asks the owner for a change or a rule about the data ([ADR 0005](docs/adr/0005-small-core-everything-else-a-module.md)). School logic is plain TypeScript, with one adapter for each outside system.
- Prefer deep modules: a small interface that hides a lot of behaviour. Before you add a module, wrapper or helper, apply the deletion test: would deleting it put the complexity in one place, or only move it? Add it only if it puts it in one place.
- Test through a module's interface, so a refactor that keeps behaviour keeps its tests green.
- After a module has changed in three or more pull requests, it is due for an architecture review. Only the owner can run `/improve-codebase-architecture`, so ask them to run it on the module, or file an issue saying the module is due.

## TypeScript

`tsconfig.json` and `.oxlintrc.json` enforce the strict settings: no `any`, no `!` (except tests and fake data), no unchecked `as`, exhaustive switches. Don't turn a rule off to get past it; fix the type. For what lint can't check:

- Data from outside (requests, URLs, storage, files) arrives as `unknown`. Parse it once where it enters, with the Zod schema from the contract when one exists, and trust the types after that.
- Model variants as a discriminated union on a `kind` field, not an object of optional fields.
- Use `satisfies` to check a value's shape; use `as` only after validation, and `as const` freely.
- When a missing index forces `!`, change the shape instead: a named default, a non-empty tuple, or an early return.
- Person and section IDs are branded (`PersonId`, `SectionId` in the contract, made with Zod `.brand()`). Get one from parsed API data or `PersonId.parse(...)`, never `as`. Brand another ID kind the same way when mixing it up would be a real bug.

## Agent skills

- **Domain docs**: before you name a domain concept or work in an area an ADR covers, read `docs/agents/domain.md`.
- **Issue tracker**: GitHub Issues through the `gh` CLI. Commands, sub-issues, blocking and wayfinder operations are in `docs/agents/issue-tracker.md`.
- **Triage labels**: when a skill names a triage role, map it to our label with `docs/agents/triage-labels.md`.
