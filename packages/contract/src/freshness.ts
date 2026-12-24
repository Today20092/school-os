import { generateOperationKey } from "@orpc/tanstack-query";
import type { Query, QueryClient } from "@tanstack/react-query";
import type { Contract, ProcedurePath } from "./index.ts";

/** How long data stays fresh before a screen showing it asks the server again (issue 445). */
export const FRESH_FOR = {
  /** Home screens: asked again each time one opens, while the last answer shows. */
  live: 0,
  /** Attendance, results, work and messages, which change all through the school day. The default. */
  changing: 30_000,
  /** Who the person is, classes, rosters and settings, which change a few times a term. */
  settled: 10 * 60_000,
} as const;

/** A procedure, or a whole module's procedures. */
export type QueryScope = ProcedurePath | keyof Contract;

const SETTLED: readonly QueryScope[] = [
  "core.me",
  "core.sections",
  "core.roster",
  "core.teachers",
  "core.permissions",
  "calendar.sections",
  "calendar.feedSettings",
];

/** The query key prefix every query under `scope` shares. */
const scopeKey = (scope: QueryScope) => generateOperationKey(scope.split("."));

/** Gives home screens and settled data their freshness; everything else keeps the client's default. */
export function setFreshness(queryClient: QueryClient) {
  queryClient.setQueryDefaults(scopeKey("home"), { staleTime: FRESH_FOR.live });
  for (const scope of SETTLED)
    queryClient.setQueryDefaults(scopeKey(scope), { staleTime: FRESH_FOR.settled });
}

/**
 * Marks the queries under these scopes stale and refetches the ones on screen. `only` leaves some
 * of them alone.
 */
export const refresh = (
  queryClient: QueryClient,
  scopes: readonly QueryScope[],
  only?: (query: Query) => boolean,
) =>
  Promise.all(
    scopes.map((s) =>
      queryClient.invalidateQueries({ queryKey: scopeKey(s), ...(only && { predicate: only }) }),
    ),
  );

const again = new WeakSet<Query>();
/**
 * Is this query already trying again after a failure? A change that restarted it would start its
 * tries over, so where changes keep coming its error, and "Try again", would never show (issue 998).
 * Leave it: when it succeeds it loads once more, because its answer may be from before the change.
 */
export function leaveRetrying(query: Query) {
  if (query.state.fetchStatus !== "fetching" || !query.state.fetchFailureCount) return false;
  if (!again.has(query)) {
    again.add(query);
    query.promise
      ?.then(() => setTimeout(() => query.isActive() && query.fetch().catch(() => undefined)))
      .catch(() => undefined)
      .finally(() => again.delete(query));
  }
  return true;
}

/**
 * Refreshes like `refresh`, waits for any queries that starts (such as a new week's list), then
 * says whether every query on screen under these scopes came back from the server since: none
 * paused offline, failed, left from before or still loading at `deadline` (a `Date.now()` time,
 * shared with the caller's own wait). A printout is prepared only on `true` (issue 672).
 */
export async function refreshConfirmed(
  queryClient: QueryClient,
  scopes: readonly QueryScope[],
  deadline: number,
) {
  const asked = Date.now();
  await refresh(queryClient, scopes).catch(() => undefined);
  const onScreen = () =>
    scopes.flatMap((s) =>
      queryClient.getQueryCache().findAll({ queryKey: scopeKey(s), type: "active" }),
    );
  while (onScreen().some((q) => q.state.fetchStatus === "fetching") && Date.now() < deadline)
    await new Promise((next) => setTimeout(next, 25));
  return onScreen().every(
    ({ state }) =>
      state.status === "success" && state.fetchStatus === "idle" && state.dataUpdatedAt >= asked,
  );
}
