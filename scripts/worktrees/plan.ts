// Decides which local worktrees and branches `pnpm worktrees prune` may remove. Pure: main.ts gathers the facts.

export interface Worktree {
  path: string;
  head: string;
  /** Null when detached. */
  branch: string | null;
  /** Git says its folder is gone. */
  prunable: boolean;
}

export interface PullRequest {
  number: number;
  state: "OPEN" | "CLOSED" | "MERGED";
  headRefName: string;
  headRefOid: string;
}

export interface Branch {
  name: string;
  tip: string;
  /** Its upstream branch was deleted on the remote. */
  gone: boolean;
}

export interface WorktreeFacts extends Worktree {
  main: boolean;
  current: boolean;
  /** Changed and untracked files; null when the folder is missing. */
  dirty: number | null;
  nodeModules: boolean;
}

export type Verdict = { kind: "remove" } | { kind: "keep"; reason: string };

/** The newest pull request for each branch. `prs` must be newest first, as `gh pr list` returns them. */
export function latestPrs(prs: PullRequest[]): Map<string, PullRequest> {
  const byBranch = new Map<string, PullRequest>();
  for (const pr of prs) if (!byBranch.has(pr.headRefName)) byBranch.set(pr.headRefName, pr);
  return byBranch;
}

/** Whether these `git status --porcelain` lines say only that every tracked file is deleted. */
export const isEmptied = (changes: string[], tracked: number) =>
  changes.length > 0 &&
  changes.length === tracked &&
  changes.every((line) => line.startsWith(" D "));

/** Why a branch's commits are or aren't safely merged. */
function merged(tip: string, pr: PullRequest | undefined): Verdict {
  if (!pr) return { kind: "keep", reason: "no pull request" };
  if (pr.state === "OPEN") return { kind: "keep", reason: `PR #${pr.number} is open` };
  if (pr.state === "CLOSED")
    return { kind: "keep", reason: `PR #${pr.number} was closed without merging` };
  return tip === pr.headRefOid
    ? { kind: "remove" }
    : { kind: "keep", reason: `reused: new commits after PR #${pr.number} merged` };
}

export function worktreeVerdict(w: WorktreeFacts, prs: Map<string, PullRequest>): Verdict {
  if (w.main) return { kind: "keep", reason: "main worktree" };
  if (w.current) return { kind: "keep", reason: "current worktree" };
  if (w.prunable || w.dirty === null) return { kind: "remove" };
  if (w.dirty > 0) return { kind: "keep", reason: `${w.dirty} uncommitted files` };
  if (!w.branch) return { kind: "keep", reason: "detached HEAD" };
  return merged(w.head, prs.get(w.branch));
}

/** Gone branches no worktree uses. Branches with a live upstream are left alone. */
export function branchVerdicts(
  branches: Branch[],
  worktrees: Worktree[],
  prs: Map<string, PullRequest>,
): { branch: Branch; verdict: Verdict }[] {
  const used = new Set(worktrees.map((w) => w.branch));
  return branches
    .filter((b) => b.gone && !used.has(b.name))
    .map((branch) => ({ branch, verdict: merged(branch.tip, prs.get(branch.name)) }));
}

/**
 * `pnpm dev` and browser check databases whose worktree is gone: removed by T3, git or by hand rather than
 * by prune. `kept` holds the databases of every worktree that still exists.
 */
export function orphanDatabases(databases: Iterable<string>, kept: ReadonlySet<string>) {
  return [...databases].filter(
    (name) => /^school_os_(dev|e2e)_[0-9a-f]{8}(_control|_new)?$/.test(name) && !kept.has(name),
  );
}
