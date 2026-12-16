// The shell's data hooks: the only shell file that talks to the API (ADR 0002).
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { PersonId } from "@school-os/contract";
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
