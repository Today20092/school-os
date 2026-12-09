# school-os: working rules

Status: early frontend on fake data. The plan is a decision map in this repo's GitHub issues (the `wayfinder:map` issue and its child issues).

- **Commands**: `pnpm install`, then `pnpm dev`. Before you finish, run `pnpm check` (format, lint, types, tests, UI tokens and contrast); CI runs the same command. One test file: `pnpm --filter @workspace/fake-data exec vitest run src/grading.test.ts`. Fix formatting with `pnpm exec prettier --write .`.

- **Principles**: before you design or build anything people use, read [What we care about](docs/principles.md) and check hard decisions against it.
- **Screens and data**: before you add or change a screen, read [Building screens on the fake school](docs/development.md): the demo people to view as, and how a screen gets its data.
- **UI**: before any styling, colour, theme, layout or shared-component change, read [the design system](docs/design-system.md).
- **Privacy**: before you show, export or send personal data, or add a role or permission, read [Privacy rules](docs/privacy.md).
- **Fake data only**: use generated fake data everywhere. Never put real student, parent or staff data in this repo or on development machines.
- **Research**: one note per question in `docs/research/`, plus a row in its `README.md` index. Notes about the pilot school itself stay in that school's private repo.
- **Releases**: for version selection, release stages or release preparation, read [the versioning policy](docs/releasing.md).
- **Commits**: commit or push only when the user asks. Sign off with `git commit -s` (DCO), write messages as `type: summary`, and keep each pull request to one change. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Keep the code easy to change

- Keep to the seams already decided. `pnpm check` enforces [ADR 0002](docs/adr/0002-screens-talk-only-to-the-api-contract.md) (screens use the data hooks, never the API client). Modules reach core and each other only through typed interfaces and events, never through each other's tables ([ADR 0005](docs/adr/0005-small-core-everything-else-a-module.md)). School logic is plain TypeScript, with one adapter for each outside system.
- Prefer deep modules: a small interface that hides a lot of behaviour. Before you add a module, wrapper or helper, apply the deletion test: would deleting it put the complexity in one place, or only move it? Add it only if it puts it in one place.
- Test through a module's interface, so a refactor that keeps behaviour keeps its tests green.
- After a module has changed in three or more pull requests, run `/improve-codebase-architecture` on it and file its findings as issues.

## Agent skills

- **Domain docs**: before you name a domain concept or work in an area an ADR covers, read `docs/agents/domain.md`.
- **Issue tracker**: GitHub Issues through the `gh` CLI. Commands, sub-issues, blocking and wayfinder operations are in `docs/agents/issue-tracker.md`.
- **Triage labels**: when a skill names a triage role, map it to our label with `docs/agents/triage-labels.md`.
