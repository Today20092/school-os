// `pnpm worktrees [status|prune] [--apply]`: see docs/branch-workflow.md#cleaning-up-worktrees.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import * as z from "zod";
import { worktreeDatabases } from "../dev-database.ts";
import {
  branchVerdicts,
  isEmptied,
  latestPrs,
  orphanDatabases,
  worktreeVerdict,
  type Branch,
  type Worktree,
  type WorktreeFacts,
} from "./plan.ts";

const USAGE = `Usage: pnpm worktrees [status|prune] [--apply]
  status            each worktree's branch, PR state, uncommitted files and node_modules
  prune             preview removing clean worktrees, their databases, and gone branches whose PR merged
  prune --apply     remove them`;

const run = (cmd: string, args: string[], cwd?: string) =>
  execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], cwd });
const lines = (text: string) => text.split("\n").filter((line) => line.trim() !== "");
// Git prints forward slashes on Windows; compare paths without case or slash differences.
const samePath = (a: string, b: string) =>
  a.replaceAll("\\", "/").toLowerCase() === b.replaceAll("\\", "/").toLowerCase();

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { apply: { type: "boolean" } },
});
const command = positionals[0] ?? "status";
if (command !== "status" && command !== "prune") {
  console.error(USAGE);
  process.exit(1);
}

function worktrees(): Worktree[] {
  return run("git", ["worktree", "list", "--porcelain"])
    .split(/\n\s*\n/)
    .flatMap((block) => {
      const fields = new Map(
        lines(block).map((line) => {
          const space = line.indexOf(" ");
          return space === -1 ? [line, ""] : [line.slice(0, space), line.slice(space + 1)];
        }),
      );
      const path = fields.get("worktree");
      if (path === undefined || fields.has("bare")) return [];
      return [
        {
          path,
          head: fields.get("HEAD") ?? "",
          branch: fields.get("branch")?.replace(/^refs\/heads\//, "") ?? null,
          prunable: fields.has("prunable"),
        },
      ];
    });
}

function branches(): Branch[] {
  return lines(
    run("git", [
      "for-each-ref",
      "--format=%(refname:short)%09%(objectname)%09%(upstream:track)",
      "refs/heads",
    ]),
  ).map((line) => {
    const [name = "", tip = "", track = ""] = line.split("\t");
    return { name, tip, gone: track === "[gone]" };
  });
}

const PullRequests = z.array(
  z.object({
    number: z.number(),
    state: z.enum(["OPEN", "CLOSED", "MERGED"]),
    headRefName: z.string(),
    headRefOid: z.string(),
  }),
);

run("git", ["fetch", "--prune", "--quiet", "origin"]);
const prs = latestPrs(
  PullRequests.parse(
    JSON.parse(
      run("gh", [
        "pr",
        "list",
        "--state",
        "all",
        "--limit",
        "500",
        "--json",
        "number,state,headRefName,headRefOid",
      ]),
    ),
  ),
);
const current = run("git", ["rev-parse", "--show-toplevel"]).trim();
const list = worktrees();
/** A worktree's uncommitted files, and whether a removal that failed partway only emptied it. */
function changesIn(path: string) {
  const changes = lines(run("git", ["status", "--porcelain"], path));
  return { changes, emptied: isEmptied(changes, lines(run("git", ["ls-files"], path)).length) };
}
/** How many uncommitted files hold work: none in an emptied worktree. */
function dirtyFiles(path: string) {
  const { changes, emptied } = changesIn(path);
  return emptied ? 0 : changes.length;
}
const facts: WorktreeFacts[] = list.map((w, i) => {
  const present = !w.prunable && existsSync(w.path);
  return {
    ...w,
    main: i === 0,
    current: samePath(w.path, current),
    dirty: present ? dirtyFiles(w.path) : null,
    nodeModules: present && existsSync(join(w.path, "node_modules")),
  };
});

if (command === "status") {
  for (const w of facts) {
    const pr = w.branch ? prs.get(w.branch) : undefined;
    const verdict = worktreeVerdict(w, prs);
    console.log(
      [
        w.path,
        `  branch ${w.branch ?? "(detached)"} · PR ${pr ? `#${pr.number} ${pr.state.toLowerCase()}` : "none"}` +
          ` · ${w.dirty === null ? "folder missing" : `${w.dirty} uncommitted`}` +
          ` · node_modules ${w.nodeModules ? "yes" : "no"}`,
        `  ${verdict.kind === "remove" ? "can be pruned" : `keep: ${verdict.reason}`}`,
      ].join("\n"),
    );
  }
  const heavy = facts.filter((w) => w.nodeModules && /^c:/i.test(w.path)).length;
  console.log(`\n${facts.length} worktrees, ${heavy} with node_modules on C:.`);
  process.exit(0);
}

const apply = values.apply === true;
const say = (text: string) => console.log(`${apply ? "" : "would "}${text}`);
let failures = 0;
const attempt = (text: string, action: () => void) => {
  say(text);
  if (!apply) return;
  try {
    action();
  } catch (error) {
    failures++;
    console.error(`  failed: ${error instanceof Error ? error.message.trim() : String(error)}`);
  }
};

const PG = "school-os-pg"; // scripts/db-up.mjs starts it.
// A stalled Docker never answers, so don't wait for it forever.
const docker = (...args: string[]) =>
  execFileSync("docker", ["exec", PG, ...args], { encoding: "utf8", timeout: 60_000 });
let databases = new Set<string>();
try {
  const query = "select datname from pg_database";
  databases = new Set(
    lines(docker("psql", "-U", "postgres", "-Atc", query)).map((name) => name.trim()),
  );
} catch {
  console.log("PostgreSQL didn't answer, so worktrees' databases stay.");
}

// Worked out before removing anything, so a worktree removed below is not listed twice.
const kept = new Set(
  list.filter((w) => existsSync(w.path)).flatMap((w) => worktreeDatabases(w.path)),
);
let stale = false;
for (const w of facts) {
  if (worktreeVerdict(w, prs).kind !== "remove") continue;
  if (w.dirty === null) {
    say(`forget missing worktree ${w.path}`);
    stale = true;
    continue;
  }
  const own = worktreeDatabases(w.path).filter((db) => databases.has(db));
  const drops = own.length > 0 ? `, and databases ${own.join(", ")}` : "";
  attempt(`remove worktree ${w.path} and branch ${w.branch ?? ""}${drops}`, () => {
    // Looked at again now: someone may have committed or restored files since the list was made.
    if (run("git", ["rev-parse", "HEAD"], w.path).trim() !== w.head)
      throw new Error("it has new commits since the list was made");
    const force = changesIn(w.path).emptied ? ["--force"] : [];
    run("git", ["worktree", "remove", ...force, w.path]);
    // Only once the worktree is gone: git refuses to remove one with new work, which keeps its school.
    for (const db of own) docker("dropdb", "-U", "postgres", "--if-exists", db);
    if (w.branch) run("git", ["branch", "-D", w.branch]);
  });
}
if (stale && apply) run("git", ["worktree", "prune"]);
for (const db of orphanDatabases(databases, kept))
  attempt(`drop database ${db}: its worktree is gone`, () =>
    docker("dropdb", "-U", "postgres", "--if-exists", db),
  );
for (const { branch, verdict } of branchVerdicts(branches(), list, prs)) {
  if (verdict.kind === "remove")
    attempt(`delete gone branch ${branch.name}`, () => run("git", ["branch", "-D", branch.name]));
  else console.log(`keep gone branch ${branch.name}: ${verdict.reason}`);
}
if (!apply) console.log("\nDry run: nothing changed. Run `pnpm worktrees prune --apply` to do it.");
process.exitCode = failures ? 1 : 0;
