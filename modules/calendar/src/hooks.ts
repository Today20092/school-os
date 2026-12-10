// The only file in this module that talks to the API (ADR 0002).
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import type { SectionId } from "@school-os/contract";
import { useApi } from "@school-os/contract/react";

/** Who is signed in, their children and the school's today. The shell has already loaded it. */
export function useMe() {
  const api = useApi();
  return useSuspenseQuery(api.core.me.queryOptions()).data;
}

/** The classes whose events this person sees, for the calendar checkboxes. */
export function useCalendarSections() {
  const api = useApi();
  return useQuery(api.calendar.sections.queryOptions());
}

/** Events on school dates from `from` to `to` (YYYY-MM-DD, inclusive). Keeps the last range on screen while the next loads. */
export function useCalendarEvents(from: string, to: string) {
  const api = useApi();
  return useQuery({
    ...api.calendar.events.queryOptions({ input: { from, to } }),
    placeholderData: keepPreviousData,
  });
}

export function useAddPersonalEvent() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.calendar.createPersonal.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: api.calendar.events.key() }),
    }),
  );
}

/** An iCal file to download: the viewer's dates or the school's public events. */
export function useCalendarFile() {
  const api = useApi();
  return useMutation(api.calendar.feed.mutationOptions());
}

/** The viewer's own feed link, or one class's when `sectionId` is set; each has its own token. */
export function useCalendarFeedLink(enabled: boolean, sectionId?: SectionId) {
  const api = useApi();
  return useQuery({
    ...api.calendar.feedLink.queryOptions({ input: sectionId ? { sectionId } : {} }),
    enabled,
    retry: false,
  });
}

export function useResetCalendarFeed() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.calendar.resetFeed.mutationOptions({
      onSuccess: (feed, input) =>
        queryClient.setQueryData(
          api.calendar.feedLink.queryKey({ input: input?.sectionId ? input : {} }),
          feed,
        ),
    }),
  );
}

/** The school's feed switches; principal only (#36). */
export function useFeedSettings(enabled: boolean) {
  const api = useApi();
  return useQuery({ ...api.calendar.feedSettings.queryOptions(), enabled });
}

export function useSetFeedSettings() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.calendar.setFeedSettings.mutationOptions({
      onSuccess: (s) => {
        queryClient.setQueryData(api.calendar.feedSettings.queryKey(), s);
        void queryClient.invalidateQueries({ queryKey: api.calendar.feedLink.key() });
      },
    }),
  );
}
