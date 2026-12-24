import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, use, useMemo, useSyncExternalStore, type ReactNode, useState } from "react";
import { mayInClass } from "./abilities.ts";
import { errorKind } from "./errors.ts";
import { type QueryScope, refreshConfirmed } from "./freshness.ts";
import { periodClosed } from "./grading.ts";
import type { ApiClient } from "./index.ts";

/** Query keys and options for every procedure; the same keys wherever they are made. */
export function createApiUtils(client: ApiClient) {
  return createTanstackQueryUtils(client);
}

export type ApiUtils = ReturnType<typeof createApiUtils>;

/** What a route loader warms: the app's query cache and the keys to fill it under. */
export type ApiCache = { api: ApiUtils; queryClient: QueryClient };

/** The school's file storage (POST /files on the server). */
export type FileStore = {
  upload: (
    file: File,
    options?: { staffHub: boolean; signal: AbortSignal },
  ) => Promise<{ key: string }>;
  /** Where a stored file downloads from; undefined when there is nowhere to fetch it (tests). */
  url: (key: string) => string | undefined;
};

/** Without the app's file storage (tests): uploads get a key so screens work, and nothing downloads. */
const noStorage: FileStore = {
  upload: async () => ({ key: `fake-${crypto.randomUUID()}` }),
  url: () => undefined,
};

/** Changes saved on this device that wait to be sent: the offline queue (ADR 0003). */
export type PendingChanges = {
  subscribe: (onChange: () => void) => () => void;
  /** The same array until it changes. */
  get: () => readonly { key?: string; path: string; input: unknown }[];
  /** False when the device couldn't store one of them, so closing the page loses it. */
  kept?: () => boolean;
  cancel?: (key: string) => void;
  retry?: () => void;
  retained?: (path: string) =>
    | {
        items: readonly { key: string; input: unknown }[];
        clear: (outcomes: ReadonlyMap<string, "sent" | "revoked">) => void;
      }
    | undefined;
};
const noChanges: readonly { path: string; input: unknown }[] = [];
const nothingPending: PendingChanges = { subscribe: () => () => {}, get: () => noChanges };

type Context = {
  utils: ApiUtils;
  files: FileStore;
  pending: PendingChanges;
};
const ApiContext = createContext<Context | null>(null);

/** The app picks the client (the school-os server over HTTP); modules never do. */
export function ApiProvider({
  client,
  files = noStorage,
  pending = nothingPending,
  children,
}: {
  client: ApiClient;
  files?: FileStore | undefined;
  pending?: PendingChanges | undefined;
  children: ReactNode;
}) {
  const value = useMemo(
    () => ({ utils: createApiUtils(client), files, pending }),
    [client, files, pending],
  );
  return <ApiContext value={value}>{children}</ApiContext>;
}

function useApiContext() {
  const api = use(ApiContext);
  if (!api) throw new Error("useApi() needs an <ApiProvider> above it.");
  return api;
}

/** For module data hooks only. Screens call hooks such as useRoster(), never this. */
export function useApi(): ApiUtils {
  return useApiContext().utils;
}

/** For module data hooks only: upload to and link to the school's file storage. */
export function useFiles(): FileStore {
  return useApiContext().files;
}

/** Module access checks include refused changes that could still be copied or retried. */
export function useRetainedChanges() {
  return useApiContext().pending.retained;
}

/**
 * For module data hooks only: the inputs of changes to `path` (such as "attendance.take") saved on
 * this device and not yet sent, so a screen keeps showing them until the server has them. Unknown
 * data from storage: parse it before use.
 */
export function usePendingChanges(path: string): readonly unknown[] {
  const { pending } = useApiContext();
  const changes = useSyncExternalStore(pending.subscribe, pending.get, pending.get);
  return changes.flatMap((c) => (c.path === path ? [c.input] : []));
}

/** For module data hooks only: whether every unsent change is stored on this device, asked when called. */
export function useChangesKept(): () => boolean {
  const { pending } = useApiContext();
  return () => pending.kept?.() ?? true;
}

/**
 * For module data hooks and the screens that show a class's grades: undefined while the grading period
 * is open. Once it has closed, whether this person may still change its grades, and the staff who may
 * (issue 893). `names` is undefined until the server has answered; the grades show locked until then,
 * and `failed` says why it didn't.
 */
export function useClosedGrades(sectionId: string, gradingPeriodId: string | undefined) {
  const api = useApi();
  const me = useQuery(api.core.me.queryOptions()).data;
  const periods = me?.school.gradingPeriods ?? [];
  const closed = !!me && periodClosed(periods, gradingPeriodId, me.today);
  const access = useQuery({
    ...api.gradebook.closedAccess.queryOptions({ input: { sectionId } }),
    enabled: closed,
  });
  if (!closed) return undefined;
  const period = periods.find((p) => p.id === gradingPeriodId);
  return {
    period: period?.name ?? "",
    endsOn: period?.endsOn ?? "",
    failed: access.isLoadingError
      ? { kind: errorKind(access.error), onRetry: access.refetch }
      : undefined,
    mayChange: access.data?.mayChange ?? false,
    names: access.data?.names,
  };
}

/**
 * A query's data, kept once the server says the record is gone: an editor built from it stays open
 * with what was typed until the person has read that it was deleted (issues 981, 983).
 */
export function useKeptWhenGone<T>(data: T | undefined, error: unknown): T | undefined {
  const [last, setLast] = useState(data);
  if (data !== undefined && data !== last) setLast(data);
  return data === undefined && errorKind(error) === "notFound" ? last : data;
}

/** May this person change what a piece of work is graded by (its quiz or rubric)? With why not, once its period has closed. */
export function useWorkEditing(sectionId: string, assignmentId: string) {
  const api = useApi();
  const person = useQuery(api.core.me.queryOptions()).data?.person;
  const sections = useQuery(api.core.sections.queryOptions({ input: {} }));
  const work = useQuery(api.assignments.get.queryOptions({ input: { assignmentId } }));
  const section = sections.data?.find((s) => s.id === sectionId);
  const found = useKeptWhenGone(work.data, work.error);
  const closed = useClosedGrades(sectionId, found?.assignment.lineItem.gradingPeriodId);
  const grades = !!person && !!section && mayInClass(person, section, "changeGrades");
  return { closed, canEdit: grades && !!found && (!closed || closed.mayChange) };
}

/**
 * The school's print settings, asked for again when a printable screen opens, since the
 * principal may have changed them since (issue 672). "loading" until that answer is in, "failed"
 * if it didn't come: a printout never goes out on settings that aren't confirmed.
 */
export function usePrintSettings() {
  const api = useApi();
  const me = useQuery({ ...api.core.me.queryOptions(), refetchOnMount: "always" });
  if (me.fetchStatus !== "idle") return "loading" as const;
  if (me.isError) return "failed" as const;
  return me.isSuccess ? me.data.school.print : ("loading" as const);
}

/** Saves the person's "Send with Enter" choice (issue 747); shows at once, before the server answers. */
export function useSetEnterToSend() {
  const api = useApi();
  const queryClient = useQueryClient();
  const key = api.core.me.queryKey();
  return useMutation(
    api.core.setEnterToSend.mutationOptions({
      onMutate: ({ on }) => queryClient.setQueryData(key, (me) => me && { ...me, enterToSend: on }),
      // Offline, the refetch below fails too and would leave the unsaved value showing.
      onError: (_error, { on }) =>
        queryClient.setQueryData(key, (me) => me && { ...me, enterToSend: !on }),
      onSettled: () => queryClient.invalidateQueries({ queryKey: api.core.me.key() }),
    }),
  );
}

/**
 * For a Print button: asks again for the school's settings and everything under `scopes`, and
 * says whether all of it came back by the deadline (issue 672).
 */
export function useRefreshForPrint(scopes: readonly QueryScope[]) {
  const client = useQueryClient();
  return (deadline: number) => refreshConfirmed(client, ["core.me", ...scopes], deadline);
}

/** Keep the queue key outside the message payload so another tab can cancel a waiting retry. */
export function useOutbox(path: string) {
  const { pending } = useApiContext();
  const changes = useSyncExternalStore(pending.subscribe, pending.get, pending.get);
  return changes
    .filter((c) => c.path === path)
    .map(({ key, input }) => ({
      input,
      cancel: () => {
        if (key) pending.cancel?.(key);
      },
      retry: () => pending.retry?.(),
    }));
}

export {
  FRESH_FOR,
  type QueryScope,
  leaveRetrying,
  refresh,
  refreshConfirmed,
  setFreshness,
} from "./freshness.ts";
