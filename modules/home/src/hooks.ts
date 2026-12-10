// The only file in this module that talks to the API (ADR 0002).
// shortcut: home reads every area's procedures from here; move each area's hooks to its module when that module is ported.
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import type { Audience } from "@school-os/contract";
import { useApi, useScreenAvailable } from "@school-os/contract/react";

/** Who is signed in. The shell has already loaded it, so this never suspends in practice. */
export function useMe() {
  const api = useApi();
  return useSuspenseQuery(api.core.me.queryOptions()).data;
}

export function useSections(studentId?: string) {
  const api = useApi();
  return useQuery(api.core.sections.queryOptions({ input: { studentId } }));
}

export function useStudentGrades(studentId: string) {
  const api = useApi();
  return useQuery(api.gradebook.studentGrades.queryOptions({ input: { studentId } }));
}

export function useTodo(studentId: string) {
  const api = useApi();
  return useQuery(api.assignments.todo.queryOptions({ input: { studentId } }));
}

export function useToGrade() {
  const api = useApi();
  return useQuery(api.assignments.toGrade.queryOptions());
}

export function useStudentAttendance(studentId: string) {
  const api = useApi();
  return useQuery(api.attendance.forStudent.queryOptions({ input: { studentId } }));
}

/** Today's attendance for several classes at once, in the same order. */
export function useSectionsAttendance(sectionIds: string[]) {
  const api = useApi();
  return useQueries({
    queries: sectionIds.map((sectionId) =>
      api.attendance.sectionToday.queryOptions({ input: { sectionId } }),
    ),
  });
}

export function useAbsencesToday() {
  const api = useApi();
  return useQuery(api.attendance.absencesToday.queryOptions());
}

export function useThreads() {
  const api = useApi();
  return useQuery(api.messaging.threads.queryOptions());
}

/** The last real emergency alert. Only the principal may read it. */
export function useLatestAlert(enabled: boolean) {
  const api = useApi();
  return useQuery({ ...api.alerts.latest.queryOptions(), enabled });
}

export function useAnnouncements(studentId?: string) {
  const api = useApi();
  return useQuery(api.announcements.list.queryOptions({ input: { studentId } }));
}

/** How many families a post to this audience reaches; nothing is fetched while it is unknown. */
export function useAnnouncementReach(audience: Audience | null) {
  const api = useApi();
  return useQuery({
    ...api.announcements.reach.queryOptions({
      input: { audience: audience ?? { scope: "school" } },
    }),
    enabled: audience !== null,
  });
}

function useRefreshAnnouncements() {
  const api = useApi();
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: api.announcements.list.key() });
}

export function useCreateAnnouncement() {
  const api = useApi();
  return useMutation(
    api.announcements.create.mutationOptions({ onSuccess: useRefreshAnnouncements() }),
  );
}

export function useUpdateAnnouncement() {
  const api = useApi();
  return useMutation(
    api.announcements.update.mutationOptions({ onSuccess: useRefreshAnnouncements() }),
  );
}

export function useDeleteAnnouncement() {
  const api = useApi();
  return useMutation(
    api.announcements.delete.mutationOptions({ onSuccess: useRefreshAnnouncements() }),
  );
}

/** One assignment with a student's work and (posted) result; the signed-in student by default. */
export function useAssignment(assignmentId: string, studentId?: string) {
  const api = useApi();
  return useQuery({
    ...api.assignments.get.queryOptions({ input: { assignmentId, studentId } }),
    retry: false,
  });
}

export function useSubmitWork() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.assignments.submit.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: api.assignments.key() }),
    }),
  );
}

/** Upload to and link to the school's file storage. */
export { useFiles } from "@school-os/contract/react";

export function useEvents(from: string, to: string, studentId?: string) {
  const api = useApi();
  return useQuery(api.calendar.events.queryOptions({ input: { from, to, studentId } }));
}

/** Whether the school's server has the screen at this path yet; hide links to it if not. */
export { useScreenAvailable };
