// `pnpm ticket`: race-safe issue claims for parallel agent threads that share one GitHub account.
// A claim is an append-only trail of `<!-- school-os:claim {...} -->` comments on the issue. Folding
// the trail in comment order (GitHub's comment IDs only grow) gives every reader the same winner, so
// a thread posts its claim, reads the trail back, and backs off if an earlier claim is still live.
// Times come from GitHub's comment timestamps, not the agents' clocks.
import { randomUUID } from "node:crypto";
import * as z from "zod";

export const LEASE_HOURS = 4;
export const CLAIMED_LABEL = "agent:claimed";
const READY_LABEL = "ready-for-agent";
const LEASE_MS = LEASE_HOURS * 60 * 60 * 1000;
const MARKER = /<!-- school-os:claim (\{.*\}) -->/s;

const ClaimEvent = z.object({
  kind: z.literal("claim"),
  claimId: z.string(),
  agent: z.string(),
  branch: z.string(),
  scope: z.array(z.string()),
  claimedAt: z.string(),
  expiresAt: z.string(),
  pr: z.string().nullable(),
});
const LeaseEvent = z.discriminatedUnion("kind", [
  ClaimEvent,
  z.object({ kind: z.literal("heartbeat"), claimId: z.string(), at: z.string() }),
  z.object({ kind: z.literal("pr"), claimId: z.string(), pr: z.string(), at: z.string() }),
  z.object({ kind: z.literal("release"), claimId: z.string(), reason: z.string(), at: z.string() }),
]);
type LeaseEvent = z.infer<typeof LeaseEvent>;

export type Comment = { id: number; body: string; createdAt: string };
export type PullRequest = {
  number: number;
  url: string;
  title: string;
  body: string;
  files: string[];
};
export type Issue = { number: number; title: string; assignees: number; openBlockers: number };

/** Everything the CLI needs from GitHub. `gh.ts` implements it with the gh CLI; tests fake it. */
export interface GitHub {
  comments(issue: number): Comment[];
  addComment(issue: number, body: string): Comment;
  deleteComment(id: number): void;
  /** Adds or removes the claimed label and the `@me` assignee. */
  setClaimed(issue: number, claimed: boolean): void;
  /** Open issues with `label`, in map order when `map` is given. */
  issues(label: string, map?: number): Issue[];
  openPullRequests(): PullRequest[];
}

export type Deps = { github: GitHub; agent: string; branch: string; now: () => Date };

export type Lease = {
  issue: number;
  claimId: string;
  agent: string;
  branch: string;
  scope: string[];
  claimedAt: string;
  expiresAt: string;
  pr: string | null;
  commentId: number;
};
type LeaseState =
  | { kind: "none" }
  | { kind: "live"; lease: Lease }
  | { kind: "expired"; lease: Lease };

function eventComment(event: LeaseEvent): string {
  return `<!-- school-os:claim ${JSON.stringify(event)} -->\n${summary(event)}`;
}

function summary(event: LeaseEvent): string {
  let text: string; // assigned in every case, so tsc checks the switch is exhaustive
  switch (event.kind) {
    case "claim":
      text = `Claimed by \`${event.agent}\` on \`${event.branch}\` until ${event.expiresAt}. Scope: ${event.scope.map((p) => `\`${p}\``).join(", ")}.`;
      break;
    case "heartbeat":
      text = `Lease renewed for ${LEASE_HOURS} hours.`;
      break;
    case "pr":
      text = `Pull request: ${event.pr}`;
      break;
    case "release":
      text = `Claim released: ${event.reason}`;
      break;
  }
  return text;
}

function parseEvent(body: string): LeaseEvent | null {
  const json = MARKER.exec(body)?.[1];
  if (json === undefined) return null;
  try {
    const parsed = LeaseEvent.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const plus = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString();

/** Folds an issue's claim trail into its lease as of `at`. A lease whose PR is still open never expires. */
function leaseState(
  issue: number,
  comments: Comment[],
  openPrs: ReadonlySet<string>,
  at: Date,
): LeaseState {
  const live = (lease: Lease | null, time: number): lease is Lease =>
    lease !== null &&
    (Date.parse(lease.expiresAt) > time || (lease.pr !== null && openPrs.has(lease.pr)));
  let lease: Lease | null = null;
  for (const comment of [...comments].sort((a, b) => a.id - b.id)) {
    const event = parseEvent(comment.body);
    if (event === null) continue;
    if (event.kind === "claim") {
      if (live(lease, Date.parse(comment.createdAt))) continue; // lost the race
      lease = {
        issue,
        claimId: event.claimId,
        agent: event.agent,
        branch: event.branch,
        scope: event.scope,
        claimedAt: comment.createdAt,
        expiresAt: plus(comment.createdAt, LEASE_MS),
        pr: event.pr,
        commentId: comment.id,
      };
      continue;
    }
    if (lease?.claimId !== event.claimId) continue;
    switch (event.kind) {
      case "heartbeat":
        lease = { ...lease, expiresAt: plus(comment.createdAt, LEASE_MS) };
        break;
      case "pr":
        lease = { ...lease, pr: event.pr, expiresAt: plus(comment.createdAt, LEASE_MS) };
        break;
      case "release":
        lease = null;
        break;
    }
  }
  if (lease === null) return { kind: "none" };
  return live(lease, at.getTime()) ? { kind: "live", lease } : { kind: "expired", lease };
}

/** Issue numbers a pull request body closes (`Closes #12`, `fixes #3`, ...). */
function linkedIssues(body: string): number[] {
  return [...body.matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)\b/gi)].map((m) =>
    Number(m[1]),
  );
}

const normalize = (path: string) =>
  path
    .replaceAll("\\", "/")
    .replace(/^\.(?:\/|$)/, "")
    .replace(/\/+$/, "");

/** Paths from `a` that touch `b`: the same path, or one inside the other. `.` is the whole repo. */
export function sharedPaths(a: readonly string[], b: readonly string[]): string[] {
  const inside = (x: string, y: string) => y === "" || x === y || x.startsWith(`${y}/`);
  const hits = new Set<string>();
  for (const x of a.map(normalize))
    for (const y of b.map(normalize)) {
      if (inside(x, y)) hits.add(x || ".");
      else if (inside(y, x)) hits.add(y || ".");
    }
  return [...hits];
}

/** A unit of in-flight work: a claim's declared scope or an open pull request's files. */
type Work = { label: string; issues: number[]; paths: string[] };
export type Overlap = { a: string; b: string; paths: string[] };

function overlaps(work: Work[]): Overlap[] {
  const result: Overlap[] = [];
  work.forEach((a, i) => {
    for (const b of work.slice(i + 1)) {
      if (a.issues.some((n) => b.issues.includes(n))) continue; // a claim and its own PR
      const paths = sharedPaths(a.paths, b.paths);
      if (paths.length > 0) result.push({ a: a.label, b: b.label, paths });
    }
  });
  return result;
}

const leaseWork = (lease: Lease): Work => ({
  label: `claim #${lease.issue}`,
  issues: [lease.issue],
  paths: lease.scope,
});
const prWork = (pr: PullRequest): Work => ({
  label: `PR #${pr.number}`,
  issues: linkedIssues(pr.body),
  paths: pr.files,
});

export type Board = {
  live: Lease[];
  expired: Lease[];
  pullRequests: {
    number: number;
    url: string;
    title: string;
    issues: number[];
    modules: string[];
  }[];
  overlaps: Overlap[];
  frontier: Issue[];
};

/** Top two path segments, e.g. `modules/grades` or `apps/server`. */
const moduleOf = (path: string) => normalize(path).split("/").slice(0, 2).join("/");

function readLeases(deps: Deps, openPrs: ReadonlySet<string>) {
  return deps.github
    .issues(CLAIMED_LABEL)
    .map((issue) =>
      leaseState(issue.number, deps.github.comments(issue.number), openPrs, deps.now()),
    );
}

export function board(deps: Deps, map?: number): Board {
  const prs = deps.github.openPullRequests();
  const states = readLeases(deps, new Set(prs.map((pr) => pr.url)));
  const live = states.flatMap((s) => (s.kind === "live" ? [s.lease] : []));
  const expired = states.flatMap((s) => (s.kind === "expired" ? [s.lease] : []));
  const taken = new Set([
    ...live.map((l) => l.issue),
    ...prs.flatMap((pr) => linkedIssues(pr.body)),
  ]);
  return {
    live,
    expired,
    pullRequests: prs.map((pr) => ({
      number: pr.number,
      url: pr.url,
      title: pr.title,
      issues: linkedIssues(pr.body),
      modules: [...new Set(pr.files.map(moduleOf))],
    })),
    overlaps: overlaps([...live.map(leaseWork), ...prs.map(prWork)]),
    frontier: deps.github
      .issues(READY_LABEL, map)
      .filter((i) => i.assignees === 0 && i.openBlockers === 0 && !taken.has(i.number)),
  };
}

export type ClaimResult =
  | { kind: "claimed"; lease: Lease; warnings: Overlap[] }
  | { kind: "refused"; reason: "already_claimed"; lease: Lease }
  | { kind: "refused"; reason: "open_pr"; pr: string }
  | { kind: "race_lost"; winner: Lease };

export function claim(deps: Deps, issue: number, scope: string[]): ClaimResult {
  const { github } = deps;
  const prs = github.openPullRequests();
  const openPrs = new Set(prs.map((pr) => pr.url));
  const before = leaseState(issue, github.comments(issue), openPrs, deps.now());
  if (before.kind === "live")
    return { kind: "refused", reason: "already_claimed", lease: before.lease };
  const linked = prs.find((pr) => linkedIssues(pr.body).includes(issue));
  if (linked) return { kind: "refused", reason: "open_pr", pr: linked.url };

  const claimedAt = deps.now().toISOString();
  const event = {
    kind: "claim",
    claimId: randomUUID(),
    agent: deps.agent,
    branch: deps.branch,
    scope,
    claimedAt,
    expiresAt: plus(claimedAt, LEASE_MS),
    pr: null,
  } satisfies LeaseEvent;
  const posted = github.addComment(issue, eventComment(event));
  // Compare and swap: read the trail back; an earlier live claim wins.
  const after = leaseState(issue, github.comments(issue), openPrs, deps.now());
  if (after.kind !== "live" || after.lease.claimId !== event.claimId) {
    github.deleteComment(posted.id);
    if (after.kind === "none") throw new Error(`Claim comment on #${issue} did not read back.`);
    return { kind: "race_lost", winner: after.lease };
  }
  github.setClaimed(issue, true);
  const others = readLeases(deps, openPrs).flatMap((s) =>
    s.kind === "live" && s.lease.issue !== issue ? [leaseWork(s.lease)] : [],
  );
  const mine = leaseWork(after.lease);
  const warnings = overlaps([mine, ...others, ...prs.map(prWork)]).filter(
    (o) => o.a === mine.label,
  );
  return { kind: "claimed", lease: after.lease, warnings };
}

export class TicketError extends Error {}

/** The caller's own lease on `issue`, live or lapsed but not yet taken over. */
function ownLease(deps: Deps, issue: number): Lease {
  const openPrs = new Set(deps.github.openPullRequests().map((pr) => pr.url));
  const state = leaseState(issue, deps.github.comments(issue), openPrs, deps.now());
  if (state.kind === "none") throw new TicketError(`#${issue} has no claim.`);
  if (state.lease.agent !== deps.agent)
    throw new TicketError(`#${issue} is claimed by ${state.lease.agent}, not ${deps.agent}.`);
  return state.lease;
}

export function heartbeat(deps: Deps, issue: number): void {
  const lease = ownLease(deps, issue);
  deps.github.addComment(
    issue,
    eventComment({ kind: "heartbeat", claimId: lease.claimId, at: deps.now().toISOString() }),
  );
}

export function attachPr(deps: Deps, issue: number, url: string): void {
  const lease = ownLease(deps, issue);
  deps.github.addComment(
    issue,
    eventComment({ kind: "pr", claimId: lease.claimId, pr: url, at: deps.now().toISOString() }),
  );
}

function releaseLease(deps: Deps, lease: Lease, reason: string): void {
  deps.github.addComment(
    lease.issue,
    eventComment({ kind: "release", claimId: lease.claimId, reason, at: deps.now().toISOString() }),
  );
}

export function release(deps: Deps, issue: number, reason: string): void {
  releaseLease(deps, ownLease(deps, issue), reason);
  deps.github.setClaimed(issue, false);
}

/** Releases every claim whose lease ran out with no open PR. Returns the reaped issue numbers. */
export function reap(deps: Deps): number[] {
  const openPrs = new Set(deps.github.openPullRequests().map((pr) => pr.url));
  const reaped: number[] = [];
  for (const issue of deps.github.issues(CLAIMED_LABEL)) {
    const state = leaseState(issue.number, deps.github.comments(issue.number), openPrs, deps.now());
    if (state.kind === "live") continue;
    if (state.kind === "expired")
      releaseLease(deps, state.lease, `lease expired at ${state.lease.expiresAt}`);
    // Someone may have claimed it since we read; only unlabel if it is still free.
    const now = leaseState(issue.number, deps.github.comments(issue.number), openPrs, deps.now());
    if (now.kind === "live") continue;
    deps.github.setClaimed(issue.number, false);
    reaped.push(issue.number);
  }
  return reaped;
}
