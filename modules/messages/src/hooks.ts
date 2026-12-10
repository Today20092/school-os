// The only file in this module that talks to the API (ADR 0002).
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useApi } from "@school-os/contract/react";

/** Who is signed in. The shell has loaded it before any screen renders. */
export function useMe() {
  const api = useApi();
  return useSuspenseQuery(api.core.me.queryOptions()).data;
}

export function useThreads() {
  const api = useApi();
  return useQuery(api.messaging.threads.queryOptions());
}

/** Unread threads outside Archived: the number beside Messages in the menu. */
export function useUnreadCount() {
  const api = useApi();
  return useQuery({
    ...api.messaging.threads.queryOptions(),
    select: (threads) => ({ count: threads.filter((t) => t.unread && !t.archived).length }),
  });
}

/** The classes the viewer may write about. Empty for parents, who reply only. */
export function useRecipients() {
  const api = useApi();
  return useQuery(api.messaging.recipients.queryOptions());
}

/** Every change refreshes the thread list, so the menu count follows at once. */
function useRefresh() {
  const api = useApi();
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: api.messaging.threads.key() });
}

export function useStart() {
  const api = useApi();
  return useMutation(api.messaging.start.mutationOptions({ onSuccess: useRefresh() }));
}

export function useSend() {
  const api = useApi();
  return useMutation(api.messaging.send.mutationOptions({ onSuccess: useRefresh() }));
}

/** Principal and Office open a thread they are not in; the server records the reason. */
export function useOversee() {
  const api = useApi();
  return useMutation(api.messaging.oversee.mutationOptions());
}

export function useUpdateThread() {
  const api = useApi();
  return useMutation(api.messaging.update.mutationOptions({ onSuccess: useRefresh() }));
}
