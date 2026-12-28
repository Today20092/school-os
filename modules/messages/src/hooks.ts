// The only file in this module that talks to the API (ADR 0002).
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import type { MessageCursor, MessageFilter } from "@school-os/contract";
import { useApi, usePendingChanges } from "@school-os/contract/react";
import { z } from "zod";

export { useSetEnterToSend } from "@school-os/contract/react";

/** Who is signed in. The shell has loaded it before any screen renders. */
export function useMe() {
  const api = useApi();
  return useSuspenseQuery(api.core.me.queryOptions()).data;
}

export function useThreads({
  folder = "inbox",
  phrase = "",
  sectionId,
  studentId,
}: Omit<MessageFilter, "before"> = {}) {
  const api = useApi().messaging.inbox;
  return useInfiniteQuery({
    queryKey: [...api.key(), { folder, phrase, sectionId, studentId }],
    initialPageParam: null as MessageCursor | null,
    queryFn: ({ pageParam, signal }) =>
      api.call(
        { folder, phrase, sectionId, studentId, before: pageParam ?? undefined },
        { signal },
      ),
    getNextPageParam: (page) => page.next,
    gcTime: 0,
  });
}

export function useThread(threadId?: string, anchor?: string) {
  const api = useApi().messaging.history;
  return useQuery({
    ...api.queryOptions({ input: { threadId: threadId ?? "", ...(anchor && { anchor }) } }),
    enabled: !!threadId,
    retry: false,
    gcTime: 0,
  });
}

/** Each older exceptional read needs the same authorization and its own audit entry. */
export function useEarlier(threadId: string, reason?: string) {
  const api = useApi().messaging;
  return useMutation({
    mutationFn: (before: MessageCursor) =>
      reason
        ? api.oversee.call({ threadId, reason, before })
        : api.history.call({ threadId, before }),
  });
}

export function useUnreadCount() {
  const q = useThreads();
  const first = q.data?.pages[0];
  return { ...q, data: first ? { count: first.unread } : undefined };
}

export function useRecipients() {
  const api = useApi();
  return useQuery(api.messaging.recipients.queryOptions());
}

/** A group's name and the families the viewer may write to from its page (issue 962). */
export function useGroupFamilies(groupId: string) {
  const api = useApi();
  const group = useQuery(api.groups.get.queryOptions({ input: { id: groupId } }));
  const families = useQuery(api.messaging.groupRecipients.queryOptions({ input: { groupId } }));
  return { name: group.data?.groups[0]?.name, group, families };
}

/** Every change refreshes the thread list, so the menu count follows at once. */
function useRefresh() {
  const api = useApi();
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: api.messaging.key() });
}

export function useStart() {
  const api = useApi();
  return useMutation(api.messaging.start.mutationOptions({ onSuccess: useRefresh() }));
}

/**
 * The reply shows in the thread while it sends (usePendingReplies), so the box can clear at once.
 * `onError` gets the reply the server refused, even after the screen has closed, so it can go back
 * in the box.
 */
export function useSend({ onError }: { onError: (body: string) => void }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const refresh = useRefresh();
  return useMutation(
    api.messaging.send.mutationOptions({
      onError: (_error, input) => onError(input.body),
      // Undefined: queued offline (ADR 0003). usePendingReplies shows it until the server has it.
      onSuccess: async (thread) => {
        if (!thread) return;
        // The saved thread shows at once, so the reply never vanishes while the list refreshes.
        queryClient.setQueryData(api.messaging.threads.queryKey(), (threads) =>
          threads?.map((t) => (t.id === thread.id ? thread : t)),
        );
        queryClient.setQueryData(
          api.messaging.history.queryKey({ input: { threadId: thread.id } }),
          thread,
        );
        await refresh();
      },
    }),
  );
}

const PendingReply = z.object({ threadId: z.string(), body: z.string() });
/** Replies to a thread saved on this device and not sent yet, oldest first. */
export function usePendingReplies(threadId: string): string[] {
  return usePendingChanges("messaging.send").flatMap((input) => {
    const reply = PendingReply.safeParse(input);
    return reply.success && reply.data.threadId === threadId ? [reply.data.body] : [];
  });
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
