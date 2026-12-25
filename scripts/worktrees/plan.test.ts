import { describe, expect, it } from "vitest";
import { worktreeDatabases } from "../dev-database.ts";
import {
  branchVerdicts,
  isEmptied,
  latestPrs,
  orphanDatabases,
  worktreeVerdict,
  type PullRequest,
  type WorktreeFacts,
} from "./plan.ts";

const pr = (number: number, state: PullRequest["state"], branch: string, oid: string) =>
  ({ number, state, headRefName: branch, headRefOid: oid }) satisfies PullRequest;
const tree = (over: Partial<WorktreeFacts>): WorktreeFacts => ({
  path: "C:/w/x",
  head: "aaa",
  branch: "feat/x",
  prunable: false,
  main: false,
  current: false,
  dirty: 0,
  nodeModules: true,
  ...over,
});

describe("worktree pruning", () => {
  // Newest first, as gh returns them: the reopened PR wins over the old merged one.
  const prs = latestPrs([
    pr(9, "OPEN", "feat/open", "ooo"),
    pr(8, "MERGED", "feat/x", "aaa"),
    pr(7, "MERGED", "feat/open", "old"),
    pr(6, "CLOSED", "feat/closed", "ccc"),
  ]);
  const verdict = (over: Partial<WorktreeFacts>) => worktreeVerdict(tree(over), prs);

  it("removes a clean worktree whose branch merged at its current commit", () => {
    expect(verdict({})).toEqual({ kind: "remove" });
  });

  it("keeps main, current, dirty, detached, open, closed, unknown and reused worktrees", () => {
    const reason = (over: Partial<WorktreeFacts>) => {
      const v = verdict(over);
      return v.kind === "keep" ? v.reason : "remove";
    };
    expect(reason({ main: true })).toBe("main worktree");
    expect(reason({ current: true })).toBe("current worktree");
    expect(reason({ dirty: 3 })).toBe("3 uncommitted files");
    expect(reason({ branch: null })).toBe("detached HEAD");
    expect(reason({ branch: "feat/open", head: "ooo" })).toBe("PR #9 is open");
    expect(reason({ branch: "feat/closed", head: "ccc" })).toBe("PR #6 was closed without merging");
    expect(reason({ branch: "feat/none" })).toBe("no pull request");
    expect(reason({ head: "bbb" })).toBe("reused: new commits after PR #8 merged");
  });

  it("forgets worktrees whose folder is gone", () => {
    expect(verdict({ prunable: true, dirty: null })).toEqual({ kind: "remove" });
  });

  it("deletes only gone branches that merged and no worktree uses", () => {
    const result = branchVerdicts(
      [
        { name: "feat/x", tip: "aaa", gone: true },
        { name: "feat/y", tip: "yyy", gone: true },
        { name: "feat/live", tip: "lll", gone: false },
        { name: "feat/used", tip: "uuu", gone: true },
      ],
      [{ path: "C:/w/u", head: "uuu", branch: "feat/used", prunable: false }],
      prs,
    );
    expect(result.map((r) => [r.branch.name, r.verdict.kind])).toEqual([
      ["feat/x", "remove"],
      ["feat/y", "keep"],
    ]);
  });
});

describe("an emptied worktree", () => {
  it("has every tracked file deleted and nothing else", () => {
    expect(isEmptied([" D a.ts", " D b.ts"], 2)).toBe(true);
  });
  it.each([
    ["a file left", [" D a.ts"], 2],
    ["a new file", [" D a.ts", " D b.ts", "?? c.ts"], 2],
    ["an edit", [" D a.ts", " M b.ts"], 2],
    ["staged deletions", ["D  a.ts", "D  b.ts"], 2],
    ["no changes", [], 0],
  ])("is not one with %s", (_, changes, tracked) => {
    expect(isEmptied(changes, tracked)).toBe(false);
  });
});

describe("orphanDatabases", () => {
  it("lists the dev and browser check databases whose worktree is gone, and nobody else's", () => {
    const gone = worktreeDatabases("/w/gone");
    const kept = worktreeDatabases("/w/kept");
    const shared = [
      "school_os_dev",
      "school_os_control",
      "school_os_e2e",
      "school_os_e2e_control",
      "school_os_e2e_new",
    ];
    expect(orphanDatabases([...kept, ...gone, ...shared], new Set(kept))).toEqual(gone);
  });
});
