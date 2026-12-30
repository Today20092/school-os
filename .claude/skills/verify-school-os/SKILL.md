---
name: verify-school-os
description: Verify a school-os screen in a real browser as an allowed and a blocked role, with `pnpm verify:screen` and the feature map. Use after changing a screen, route, permission or the server data a screen shows, and before opening its pull request. Also holds the cold review rubric: use it when asked to review a pull request as the cold verifier.
---

# Verify a screen

1. **Find the rows.** Open [the feature map](../../../docs/agents/feature-map.md) and pick the row of every route your change reaches, including screens that read data you changed. Done when each changed page, hook and procedure maps to a row.
2. **Run each route as an allowed person and a blocked one**, in one run:

   ```sh
   pnpm db:up
   pnpm verify:screen --route /exports --as staff-principal --as staff-math
   ```

   Without `--url` it starts `pnpm dev:agent` and stops it afterwards. For several routes, keep one `pnpm dev:agent` running and pass its URL with `--url`. The first page on a new server compiles the app, so allow it a few minutes on a busy machine. If the server stops with `relation "…" already exists`, this worktree's dev databases come from another branch's migrations: they hold only the fake school, so drop this worktree's two (`school_os_dev_<hash>` and `school_os_dev_<hash>_control`; `scripts/dev-database.ts` makes the hash) and start again. The browser checks (`pnpm check:journeys` and the others) keep their own databases, `school_os_e2e_<hash>` with `_control` and `_new`, and their own port, so they can run while another worktree's do; after such a branch switch, drop those the same way.

3. **Read what each person saw**, not only the exit code. The run exits 1 on a console error, a crash, a 5xx, a page that never finished loading, a page with nothing below its header, or the wrong person signed in. `pnpm verify:screen --all` runs every row of the map this way; CI runs it too. It can't know who should see what: compare `text` and the snapshot file with the map's "Check" column. A blocked person must see the refusal and none of the data. Done when every allowed and blocked person in the row matches.
4. **Check the other layouts** when you changed how the screen looks: `--lang ar` and `--viewport phone`, with `--screenshot <file.png>` to judge them.
5. **Update the map.** A pull request that adds or changes a screen updates its row in `docs/agents/feature-map.md` in the same pull request. `pnpm check` fails when a route has no row; only you can tell when a role or check has changed.

`refused` lists 4xx answers. They are how the server turns a blocked person away, so they don't fail the run; for an allowed person, one is a bug.

# Cold review

For the fresh agent that reviews a pull request before auto-merge ([when and how it is started](../../../docs/branch-workflow.md#cold-verifier)). You report; you change no code, labels or merge settings, and you don't record the verdict yourself.

1. **Note the commit you review**: `gh pr view <N> --json headRefOid --jq .headRefOid`. Your verdict covers only that one.
2. **Read the ticket first** (`gh issue view <M>`), then `docs/privacy.md`, and write down what must be true when the change is done. Only then read the whole diff (`gh pr diff <N>`). Treat the pull request's description as claims to check.
3. **Trace each change** into the code it touches: every caller of a changed function, who can reach each changed procedure, and what happens on empty, repeated, refused and failed calls. Done when every changed file is accounted for and each acceptance criterion is met, missed or untestable.
4. **Check privacy as someone who shouldn't get in.** For each procedure or field that returns or stores personal data: which role is refused, which test proves it, and what reaches logs, exports and error messages. Access that nobody decided is refused.
5. **Run the screens.** Follow "Verify a screen" above for each affected route, as at least one allowed and one blocked person. Skip it only when no screen shows the change, and say so. Then cover every state of each changed screen in this first round: phone and desktop width, English and Arabic, and each of its queries failing. `verify:screen` can't cause errors, so drive the page with Playwright and answer that query's `/rpc` call with a 500.
6. **Check the browser test.** A change that adds a feature or changes what people can do must add or update a journey test (`apps/web/e2e/journeys*.e2e.ts` or `server*.e2e.ts`) that does each new task as the person would: every button the task needs, then what the screen shows after. Read the test against the ticket. A missing task, or a test that only opens the screen, is `FIX`. A browser test that checks only a detail may be `FIX` too: ask to move it to a fast test ([Which test goes where](../../../docs/development.md#which-test-goes-where)).
7. **Check sensitive files.** If the diff touches a [sensitive file](../../../docs/branch-workflow.md#sensitive-files) and weakens a check (deletes or skips a test, loosens a lint rule, adds to an allowlist or baseline, or a migration allows a destructive step), say why the old rule was wrong, or return `FIX`.
   When an `*.oracle.test.ts` file changes, check each changed rule against the source it quotes. A rule changed to make a failure pass, with no change to that source, is `FIX`.
8. **Check the design.** Ask of the diff: does it repeat a job or rule that existing code already does? Does it write data another module owns ([ADR 0005](../../../docs/adr/0005-small-core-everything-else-a-module.md))? Do callers now need to know details the module could hide? Does it add a layer, option or split that nothing uses yet? Return `FIX` only when you can name the existing code to use, or the next change that would have to be made in several places.
9. **Check each finding** against the code again. It needs a concrete case: this person or input leads to this wrong result. Leave out taste.

End with the verdict and the full commit SHA on one line, then the evidence:

- `PASS`: what you ran, as whom, and anything you could not check. If a check that matters could not run, the verdict is `FIX`.
- `FIX`: each finding as `file:line`, the case that goes wrong, and the smallest fix, worst first.
