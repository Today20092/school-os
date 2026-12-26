// The shell's data hooks: the only shell file that talks to the API (ADR 0002).
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import {
  PersonId,
  type QuietHours,
  SectionId,
  type NameTarget,
  type RecentRecord,
} from "@school-os/contract";
import { useApi } from "@school-os/contract/react";

/** Who is signed in and their school. Suspends until loaded, so the shell never renders without them. */
export function useMe() {
  const api = useApi();
  return useSuspenseQuery(api.core.me.queryOptions()).data;
}

/** Development only: the people the View as switch offers. */
export function useViewers() {
  const api = useApi();
  return useQuery(api.core.viewers.queryOptions());
}

/** Sends a note from the feedback button with the page it came from (issue 132). */
export function useSendFeedback() {
  const api = useApi();
  // The sheet stays open and says what to do, so a failure offers no second report.
  return useMutation(api.feedback.send.mutationOptions({ meta: { reportsItself: true } }));
}

export function useSetLanguage() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.core.setLanguage.mutationOptions({
      // A queued change resolves to undefined: refreshing now would show the old language.
      onSuccess: (result) =>
        result && queryClient.invalidateQueries({ queryKey: api.core.me.key() }),
    }),
  );
}

/** Turns the person's single-key shortcuts on or off; takes effect at once, before the server answers. */
export function useSetSingleKeyShortcuts() {
  const api = useApi();
  const queryClient = useQueryClient();
  const key = api.core.me.queryKey();
  return useMutation(
    api.core.setSingleKeyShortcuts.mutationOptions({
      onMutate: ({ on }) =>
        queryClient.setQueryData(key, (me) => me && { ...me, singleKeyShortcuts: on }),
      // Offline, the refetch below fails too and would leave the unsaved value showing.
      onError: (_error, { on }) =>
        queryClient.setQueryData(key, (me) => me && { ...me, singleKeyShortcuts: !on }),
      onSettled: () => queryClient.invalidateQueries({ queryKey: api.core.me.key() }),
    }),
  );
}

/** Saves when the person's notifications wait (issue 759); shows at once, before the server answers. */
export function useSetQuietHours() {
  const api = useApi();
  const queryClient = useQueryClient();
  const key = api.core.me.queryKey();
  const show = (quietHours: QuietHours) =>
    queryClient.setQueryData(key, (me) => me && { ...me, quietHours });
  return useMutation(
    api.core.setQuietHours.mutationOptions({
      // One save after another, so the last choice made is the one kept.
      scope: { id: "quiet-hours" },
      onMutate: (hours) => {
        const before = queryClient.getQueryData(key)?.quietHours;
        show(hours);
        return before;
      },
      onError: (_error, _hours, before) => {
        if (before) show(before);
      },
      onSettled: () => queryClient.invalidateQueries({ queryKey: api.core.me.key() }),
    }),
  );
}

const KEY = "view-as";

/** The fake person chosen with View as, or undefined for the signed-in person. */
export function storedViewerId(): string | undefined {
  try {
    return localStorage.getItem(KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

export function storeViewerId(id: string) {
  try {
    localStorage.setItem(KEY, id);
  } catch {
    // Not saved; the switch lasts until reload.
  }
}

/** Drops the View as person, for a server that won't sign them in. */
export function forgetViewerId() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing was saved.
  }
}

/** Development only: the person `?as=<personId>` asks for (docs/development.md), or undefined. */
export function viewerFromUrl(search: string): PersonId | undefined {
  const id = PersonId.safeParse(new URLSearchParams(search).get("as"));
  return id.success && id.data !== "" ? id.data : undefined;
}

/** Development only: sign in as another fake person. */
export function useSetViewer() {
  const queryClient = useQueryClient();
  return (id: string) => {
    storeViewerId(id);
    // resetQueries, not clear: clear drops the cache without telling mounted screens, so they kept the old person.
    void queryClient.resetQueries();
  };
}

/** Resolves after `ms`, or rejects once `signal` aborts. */
const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const wait = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(wait);
      reject(signal.reason);
    });
  });

/** Search terms never reach URLs or storage. Changing the query immediately removes the previous results. */
export function usePaletteSearch(
  text: string,
  active: boolean,
  recent: RecentRecord[],
  pathname: string,
) {
  const api = useApi();
  const query = active ? text.trim() : "";
  const current = /^\/classes\/([^/]+)/.exec(pathname)?.[1];
  const input = {
    query,
    ...(active && recent.length && { recent }),
    ...(current && { sectionId: SectionId.parse(current) }),
  };
  const question = /(?:[?؟]$|^(?:who|where|when|what|من|أين|اين|متى|ما|ماذا)\s)/iu.test(query);
  const operation = question ? api.core.answer : api.core.find;
  const enabled = active && (query.length >= 2 || (!query && recent.length > 0));
  const search = useQuery({
    ...operation.queryOptions({ input }),
    queryFn: async ({ signal }) => {
      if (query) await pause(220, signal);
      return operation.call(input, { signal });
    },
    enabled,
    gcTime: 0,
    retry: false,
    refetchOnMount: "always",
    refetchInterval: 15_000,
  });
  return {
    results: enabled && search.isSuccess ? search.data.items : [],
    kind: enabled && search.isSuccess ? search.data.kind : undefined,
    status: !enabled ? "idle" : search.isPending ? "loading" : search.isError ? "error" : "idle",
    // Never follow an old hit or receipt if the viewer lost access while the list was open.
    check: (signal: AbortSignal) => operation.call(input, { signal }),
  } as const;
}

export function useNicknames(target: NameTarget) {
  const api = useApi();
  const names = useQuery({
    ...api.core.names.queryOptions({ input: target }),
    gcTime: 0,
    retry: false,
  });
  const change = useMutation(
    api.core.changeName.mutationOptions({
      gcTime: 0,
      meta: { reportsItself: true },
      onSuccess: async () => {
        await names.refetch();
      },
    }),
  );
  return { names, change };
}

/** The classes the viewer may see, for the palette's class step (issue 474); the classes screen reads the same. */
export function useSections(enabled: boolean) {
  const api = useApi();
  return useQuery({ ...api.core.sections.queryOptions({ input: {} }), enabled });
}
