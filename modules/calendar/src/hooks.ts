// The only file in this module that talks to the API (ADR 0002).
import {
  keepPreviousData,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import type { Audience, CalendarEvent, SectionId } from "@school-os/contract";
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

/** Saves the view on the person's account. The screen has already changed, so a failure says nothing. */
export function useSetCalendarView() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.core.setCalendarView.mutationOptions({
      onMutate: ({ view }) =>
        queryClient.setQueryData(
          api.core.me.queryKey(),
          (me) => me && { ...me, calendarView: view },
        ),
    }),
  );
}

/** Events on school dates from `from` to `to` (YYYY-MM-DD, inclusive). Keeps the last range on screen while the next loads. */
export function useCalendarEvents(
  from: string,
  to: string,
  includeOtherSections = false,
  /** Undefined means every other teacher's class, so "all" never hits the contract's list cap. */
  otherSectionIds?: readonly SectionId[],
  enabled = true,
) {
  const api = useApi();
  const input = includeOtherSections
    ? {
        from,
        to,
        includeOtherSections: true,
        ...(otherSectionIds && { otherSectionIds: [...otherSectionIds] }),
      }
    : { from, to };
  return useQuery({
    ...api.calendar.events.queryOptions({ input }),
    placeholderData: keepPreviousData,
    enabled,
  });
}

/** More ranges of the same events, for what "Coming up" loads past its first 100 days. */
export function useMoreCalendarEvents(
  ranges: readonly { from: string; to: string }[],
  includeOtherSections: boolean,
  otherSectionIds: readonly SectionId[] | undefined,
) {
  const api = useApi();
  return useQueries({
    queries: ranges.map((range) =>
      api.calendar.events.queryOptions({
        input: includeOtherSections
          ? {
              ...range,
              includeOtherSections: true,
              ...(otherSectionIds && { otherSectionIds: [...otherSectionIds] }),
            }
          : range,
      }),
    ),
    combine: (results) => ({
      events: results.flatMap((r): CalendarEvent[] => (r.isSuccess ? r.data : [])),
      isPending: results.some((r) => r.isPending),
      isError: results.some((r) => r.isError),
      retry: () => results.forEach((r) => r.isError && void r.refetch()),
    }),
  });
}

/** Other teachers' classes, with grade and class names for the calendar scope control. */
export function useCalendarOtherSections(enabled: boolean) {
  const api = useApi();
  return useQuery({ ...api.calendar.otherSections.queryOptions(), enabled, retry: false });
}

export function useAddPersonalEvent() {
  const api = useApi();
  return useMutation(api.calendar.createPersonal.mutationOptions({ onSettled: useRefresh() }));
}

/** Who a shared event for `audience` would reach, or undefined to ask nothing. */
export function useEventAudience(audience: Audience | undefined) {
  const api = useApi();
  return useQuery({
    ...api.calendar.audience.queryOptions({ input: audience ?? { scope: "school" } }),
    enabled: audience !== undefined,
    refetchOnMount: "always",
  });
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

/** Conference slots (issue 205): a teacher's own, or a parent's children's teachers' open slots and bookings. */
export function useConferenceSlots() {
  const api = useApi();
  return useQuery(api.conferences.list.queryOptions());
}

/** Offer, book or cancel a conference slot; each refreshes the slots and the calendar. */
export function useConferenceChange() {
  const api = useApi();
  const queryClient = useQueryClient();
  const onSuccess = () => {
    void queryClient.invalidateQueries({ queryKey: api.conferences.list.key() });
    void queryClient.invalidateQueries({ queryKey: api.calendar.events.key() });
  };
  return {
    offer: useMutation(api.conferences.offer.mutationOptions({ onSuccess })),
    book: useMutation(api.conferences.book.mutationOptions({ onSuccess })),
    cancel: useMutation(api.conferences.cancel.mutationOptions({ onSuccess })),
  };
}

/** Every class the viewer sees, for choosing who a shared event is for (issue 360). */
export function useSchoolSections(enabled: boolean) {
  const api = useApi();
  return useQuery({ ...api.core.sections.queryOptions({ input: {} }), enabled });
}

/** Add or change a shared event; refreshes the calendar (issue 360). */
export function useSaveSchoolEvent() {
  const api = useApi();
  return useMutation(api.calendar.saveSchoolEvent.mutationOptions({ onSettled: useRefresh() }));
}

export function useUpdatePersonalEvent() {
  const api = useApi();
  return useMutation(api.calendar.updatePersonal.mutationOptions({ onSettled: useRefresh() }));
}

/** Leaves the open event's own query alone, so its pop-up doesn't say "not here" as it closes. */
export function useDeleteEvent() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.calendar.deleteEvent.mutationOptions({
      onSettled: () => queryClient.invalidateQueries({ queryKey: api.calendar.events.key() }),
    }),
  );
}

export function useRestoreEvent() {
  const api = useApi();
  return useMutation(api.calendar.restoreEvent.mutationOptions({ onSettled: useRefresh() }));
}

function useRefresh() {
  const api = useApi();
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: api.calendar.events.key() }),
      queryClient.invalidateQueries({ queryKey: api.calendar.event.key() }),
    ]);
}

/** One event for its pop-up (issue 819), fetched again at every opening. */
export function useCalendarEvent(input: { id: string; date?: string | undefined }) {
  const api = useApi();
  return useQuery({
    ...api.calendar.event.queryOptions({ input }),
    refetchOnMount: "always",
  });
}

/** The event as stored now, for "load theirs". */
export function useLoadEvent() {
  const api = useApi();
  const queryClient = useQueryClient();
  return (input: { id: string }) =>
    queryClient.fetchQuery({ ...api.calendar.event.queryOptions({ input }), staleTime: 0 });
}
