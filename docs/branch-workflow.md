# Git workflow

One task, one branch, one pull request into `main`. There is no `development` branch and no stacked pull requests unless the owner asks for one, or a child agent's work depends on another unmerged branch (see [Delegated work](#delegated-work)).

## Worktrees

A thread that changes files works in its own worktree, based on the current `main`. Several threads often run at once. If two of them edit the main checkout, one switches the branch under the other, and work gets mixed up or lost.

A thread that only reads, answers questions or plans can stay in the main checkout. It moves to a worktree when it starts to edit.

- **Inside T3 Code:** let T3 create the worktree. A thread that started in the main checkout moves itself with `t3_worktree_handoff` before it edits. T3 runs `pnpm install --frozen-lockfile` when it creates a worktree; if `node_modules` is missing, run it yourself.
- **Outside T3 Code only:** `git worktree add -b <branch> ../school-os-<task> origin/main`, then `pnpm install` in the new folder. An agent running in T3 uses T3's worktree instead.

Keep one branch per worktree, and keep it checked out there until the pull request is open. T3's `pull_request_create` fails with "not checked out in any worktree" otherwise.

Git-ignored files, such as `.env` files, do not reach a new worktree. Copy one from the main checkout if the task needs it, and never commit it.

## Before you start

Check that no one else is building the same thing. Look at open pull requests (`gh pr list`) and remote branches (`git fetch && git branch -r`) for the same area, and build on them instead of starting over. Then claim the issue: assign it to yourself and comment that you are on it (see [the issue tracker](agents/issue-tracker.md)).

## Each task

1. **Commit, never stash.** Every worktree shares the same stash list, so a stash can end up in the wrong task. Commit work in progress instead.
2. **Run `pnpm check`** before you say a change is done.
3. **End with a pull request.** Every code or docs task ends with a signed-off commit (`git commit -s`, see [CONTRIBUTING.md](../CONTRIBUTING.md)) and a pull request to `main`. Opening a pull request is safe. Nothing reaches `main` until CI passes and it merges.
4. **Get CI green.** Watch the pull request's checks and fix failures until they pass.
5. **Turn on auto-merge.** After you open the pull request, queue it with `gh pr merge --auto --merge`. GitHub merges it once CI passes; you don't need to ask the owner first. Advance a local `main` with `git pull --ff-only`, and never force-push it.
6. **Clean up.** After the merge, remove the worktree (through T3, or `git worktree remove <path>`) once it has no uncommitted or unmerged work. GitHub deletes the remote branch.

## Delegated work

A child agent follows the same steps and opens its own pull request. If its work depends on another unmerged branch, it bases its branch on that one and opens a draft pull request against it. An orchestrator's brief always asks the child for a pull request and its URL.

## What a merge runs

- CI (`.github/workflows/ci.yml`) runs `pnpm check` and `pnpm build` on every pull request and on every push to `main`.
- Nothing deploys yet, and there are no tags or releases. For version numbers, stages and releases, see [the versioning policy](releasing.md).

## Repository settings

- `main` needs a pull request and a passing `check` job. Force pushes and deleting `main` are blocked.
- A branch does not have to be up to date with `main` before it merges. CI runs again on `main` after each merge, so a conflict shows there, and with many open pull requests this saves a round of updates and re-runs for each one. Turn the rule on if a deploy ever runs from `main` without waiting for that CI run.
- Auto-merge is on, and merged branches are deleted.
