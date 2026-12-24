// The only file in this module that talks to the API (ADR 0002).
import {
  hashKey,
  MutationObserver,
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { queryCollectionOptions } from "@tanstack/query-db-collection";
import {
  createCollection,
  eq,
  lte,
  type PendingMutation,
  toArray,
  useLiveQuery,
} from "@tanstack/react-db";
import { useApi, type ApiCache, type ApiUtils, readNow } from "@school-os/contract/react";
import {
  changedVersion,
  type ErrorKind,
  errorKind,
  type LineItem,
  type Person,
  periodOn,
  type Result,
} from "@school-os/contract";

export { useClosedGrades } from "@school-os/contract/react";

/** Who is signed in, their school and students, and the school's today. */
export function useMe() {
  const api = useApi();
  return useSuspenseQuery(api.core.me.queryOptions()).data;
}

/** Starts the gradebook's fetch for today's period, the one the tab opens on, once we know who is signed in. */
export function preloadGradebook({ api, queryClient }: ApiCache, sectionId: string) {
  const me = queryClient.getQueryData(api.core.me.queryKey());
  if (!me) return;
  const gradingPeriodId = periodOn(me.school.gradingPeriods, me.today)?.id ?? "";
  void queryClient.prefetchQuery(
    api.gradebook.section.queryOptions({ input: { sectionId, gradingPeriodId } }),
  );
}

/** A class's gradebook for one grading period; today's when none is given. */
export function useSectionGradebook(sectionId: string, gradingPeriodId?: string) {
  const api = useApi();
  return useQuery(api.gradebook.section.queryOptions({ input: { sectionId, gradingPeriodId } }));
}

export function useClassGlance(sectionId: string) {
  const api = useApi();
  return useQuery(api.gradebook.glance.queryOptions({ input: { sectionId } }));
}

export function useStudentGrades(studentId: string) {
  const api = useApi();
  return useQuery(api.gradebook.studentGrades.queryOptions({ input: { studentId } }));
}

export function useClassPage(studentId: string, sectionId: string) {
  const api = useApi();
  return useQuery(api.gradebook.classPage.queryOptions({ input: { studentId, sectionId } }));
}

export function useGradeTrend(studentId: string) {
  const api = useApi();
  return useQuery(api.gradebook.trend.queryOptions({ input: { studentId } }));
}

export function useTodo(studentId: string) {
  const api = useApi();
  return useQuery(api.assignments.todo.queryOptions({ input: { studentId } }));
}

const cellKey = (r: Pick<Result, "lineItemId" | "studentId">) => `${r.lineItemId}:${r.studentId}`;

/** The class's students, work and results as DB collections, all cut from the one gradebook answer. */
function createBook(
  api: ApiUtils,
  queryClient: QueryClient,
  input: { sectionId: string; gradingPeriodId: string },
) {
  const { queryKey, queryFn } = api.gradebook.section.queryOptions({ input });
  const id = `${input.sectionId}:${input.gradingPeriodId}`;
  const source = { queryClient, queryKey, queryFn };
  /** Sends a score through the app's client, so the offline queue still holds what can't be sent. */
  const save = async (
    mutations: readonly PendingMutation<Result>[],
    write: (row: Result) => Promise<void>,
  ) => {
    for (const { modified } of mutations) {
      const { lineItemId, studentId, score } = modified;
      const saved = await new MutationObserver(
        queryClient,
        api.gradebook.setResult.mutationOptions(),
      ).mutate({ lineItemId, studentId, score });
      // The typed score is dropped when this returns, so the collection must hold it by then. A queued
      // score resolves to undefined: keep what was typed, and don't ask a server that hasn't got it.
      await write(saved ?? modified);
      if (!saved) continue;
      void queryClient.invalidateQueries({ queryKey: api.gradebook.key() });
      void queryClient.invalidateQueries({ queryKey: api.assignments.key() });
    }
  };
  const book = {
    // A collection has no order of its own, so rows carry the place the server gave them.
    students: createCollection(
      queryCollectionOptions({
        ...source,
        id: `students:${id}`,
        select: (book) => [
          ...book.students.map((person, place) => ({ person, id: person.id, place, left: false })),
          ...(book.left ?? []).map((person, place) => ({
            person,
            id: person.id,
            place,
            left: true,
          })),
        ],
        getKey: (s) => s.id,
      }),
    ),
    lineItems: createCollection(
      queryCollectionOptions({
        ...source,
        id: `line-items:${id}`,
        select: (book) =>
          book.lineItems.map((item, place) => ({ item, id: item.id, dueAt: item.dueAt, place })),
        getKey: (li) => li.id,
      }),
    ),
    results: createCollection(
      queryCollectionOptions({
        ...source,
        id: `results:${id}`,
        select: (book) => book.results,
        getKey: cellKey,
        onInsert: ({ transaction, collection }) =>
          save(transaction.mutations, collection.utils.writeUpsert),
        onUpdate: ({ transaction, collection }) =>
          save(transaction.mutations, collection.utils.writeUpsert),
      }),
    ),
  };
  // DB keeps its rows when Query drops the answer they came from (sign-out, an ended session, View as,
  // a refused refetch), so nobody's records would stay in memory only if this empties them too.
  const queryHash = hashKey(queryKey);
  let held = false;
  queryClient.getQueryCache().subscribe(({ type, query }) => {
    if (query.queryHash !== queryHash) return;
    if (query.state.data !== undefined && type !== "removed") held = true;
    else if (held) {
      held = false;
      for (const collection of Object.values(book)) void collection.cleanup({ dependents: true });
    }
  });
  return book;
}
export type BookCollections = ReturnType<typeof createBook>;

// One set per class and period, as Query has one answer: a second visit reads the same rows.
export const books = new WeakMap<QueryClient, Map<string, BookCollections>>();
export function useBookCollections(sectionId: string, gradingPeriodId: string) {
  const api = useApi();
  const queryClient = useQueryClient();
  const open = books.get(queryClient) ?? new Map<string, BookCollections>();
  books.set(queryClient, open);
  const key = `${sectionId}:${gradingPeriodId}`;
  const book = open.get(key) ?? createBook(api, queryClient, { sectionId, gradingPeriodId });
  open.set(key, book);
  return book;
}

/** Work that is due, newest first, and each student with their results on it. Undefined until loaded. */
export function useBookRows(book: BookCollections, today: string, left: boolean) {
  // Sorts after every time of day today.
  const endOfToday = `${today}~`;
  const items = useLiveQuery({
    query: (q) =>
      q
        .from({ li: book.lineItems })
        .where(({ li }) => lte(li.dueAt, endOfToday))
        .orderBy(({ li }) => li.place, "desc"),
  });
  const rows = useLiveQuery({
    query: (q) =>
      q
        .from({ s: book.students })
        .where(({ s }) => eq(s.left, left))
        .orderBy(({ s }) => s.place)
        .select(({ s }) => ({
          id: s.id,
          person: s.person,
          results: toArray(
            q
              .from({ r: book.results })
              .innerJoin({ li: book.lineItems }, ({ r, li }) => eq(r.lineItemId, li.id))
              .where(({ r }) => eq(r.studentId, s.id))
              .where(({ li }) => lte(li.dueAt, endOfToday))
              .select(({ r }) => r),
          ),
        })),
  });
  return items.isReady && rows.isReady ? { items: items.data, rows: rows.data } : undefined;
}

/** Enters a score: it shows at once and goes back if refused. `onError` gets why. */
export function setScore(
  { results }: BookCollections,
  item: Pick<LineItem, "id" | "schoolId">,
  studentId: Person["id"],
  score: number | null,
  onError: (kind: ErrorKind) => void,
) {
  const key = cellKey({ lineItemId: item.id, studentId });
  const now = results.get(key);
  if (score === (now?.score ?? null)) return;
  const change = now
    ? results.update(key, (draft) => {
        draft.score = score;
      })
    : results.insert({
        id: key,
        schoolId: item.schoolId,
        lineItemId: item.id,
        studentId,
        status: "graded",
        score,
        submittedAt: null,
        gradedAt: null,
      });
  change.when("settled").catch((error: unknown) => onError(errorKind(error)));
}

/** Sets or clears a student's final grade, then refreshes the gradebook. */
export function useSetFinalGrade({ onError }: { onError: (kind: ErrorKind) => void }) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.gradebook.setFinalGrade.mutationOptions({
      onError: (error) => onError(errorKind(error)),
      onSuccess: () => queryClient.invalidateQueries({ queryKey: api.gradebook.key() }),
    }),
  );
}

/** A class's grading rules, to change them. Asked afresh each time the editor opens. */
export function useGradingRules(sectionId: string) {
  const api = useApi();
  return useQuery({
    ...api.gradebook.gradingRules.queryOptions({ input: { sectionId } }),
    gcTime: 0,
  });
}

/** Saves a class's categories and rules, then refreshes every grade and the lists that offer the categories. */
export function useSetGradingRules() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.gradebook.setGradingRules.mutationOptions({
      // Before the refusal shows: what a save does to closed quarters may be what changed (issue 893).
      onError: (error, { sectionId }) =>
        changedVersion(error) === undefined
          ? undefined
          : queryClient.invalidateQueries({
              queryKey: api.gradebook.gradingRules.key({ input: { sectionId } }),
            }),
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: api.gradebook.key() });
        void queryClient.invalidateQueries({ queryKey: api.assignments.key() });
      },
    }),
  );
}

/** The class's rules as stored now. */
export function useLoadGradingRules(sectionId: string) {
  const api = useApi();
  const queryClient = useQueryClient();
  return () =>
    readNow(queryClient, api.gradebook.gradingRules.queryOptions({ input: { sectionId } }));
}
