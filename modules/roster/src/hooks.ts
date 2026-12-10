// The only file in this module that talks to the API (ADR 0002).
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { useApi, useScreenAvailable } from "@school-os/contract/react";

/** The viewer, with the school's today. */
export function useMe() {
  const api = useApi();
  return useSuspenseQuery(api.core.me.queryOptions()).data;
}

/** Classes the viewer may see: a teacher's own, or every class for the principal and office. */
export function useSections() {
  const api = useApi();
  return useQuery(api.core.sections.queryOptions({ input: {} }));
}

/** Today's attendance for each class, in the order given, so a list can show what's still to take. */
export function useSectionsAttendance(sectionIds: string[]) {
  const api = useApi();
  return useQueries({
    queries: sectionIds.map((sectionId) =>
      api.attendance.sectionToday.queryOptions({ input: { sectionId } }),
    ),
  });
}

/** The grade spread, who is falling behind and the most-missed work, for a class preview. */
export function useClassGlance(sectionId: string) {
  const api = useApi();
  return useQuery(api.gradebook.glance.queryOptions({ input: { sectionId } }));
}

export function useRoster(sectionId: string) {
  const api = useApi();
  // A refusal won't change on retry, so "Class not found" shows at once.
  return useQuery({ ...api.core.roster.queryOptions({ input: { sectionId } }), retry: false });
}

/** Announcements posted to this class, newest first. */
export function useClassAnnouncements(sectionId: string) {
  const api = useApi();
  return useQuery(
    api.announcements.list.queryOptions({
      input: {},
      select: (list) =>
        list.filter((a) => a.audience.scope === "section" && a.audience.sectionId === sectionId),
    }),
  );
}

/** A class's assignments, newest due first, with how many turned each in, and its categories. */
export function useAssignments(sectionId: string) {
  const api = useApi();
  return useQuery(api.assignments.list.queryOptions({ input: { sectionId } }));
}

/** One assignment's grading queue: each student on the register with their work and result. */
export function useGradingQueue(assignmentId: string) {
  const api = useApi();
  return useQuery({
    ...api.assignments.queue.queryOptions({ input: { assignmentId } }),
    retry: false,
  });
}

/** Saving or grading work changes the class's lists, the gradebook and what students see. */
function useRefreshWork() {
  const api = useApi();
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: api.assignments.key() }),
      queryClient.invalidateQueries({ queryKey: api.gradebook.key() }),
    ]);
}

export function useSaveAssignment() {
  const api = useApi();
  return useMutation(api.assignments.save.mutationOptions({ onSuccess: useRefreshWork() }));
}

export function useGrade() {
  const api = useApi();
  return useMutation(api.assignments.grade.mutationOptions({ onSuccess: useRefreshWork() }));
}

export function useSetPosted() {
  const api = useApi();
  return useMutation(api.assignments.setPosted.mutationOptions({ onSuccess: useRefreshWork() }));
}

/** Upload to and link to the school's file storage. */
export { useFiles } from "@school-os/contract/react";

/** Whether the school's server has the screen at this path yet; hide links to it if not. */
export { useScreenAvailable };
