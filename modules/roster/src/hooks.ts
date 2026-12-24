// The only file in this module that talks to the API (ADR 0002).
import {
  keepPreviousData,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import type { ApiClient, PersonId, SectionId } from "@school-os/contract";
import { type ApiCache, useApi, useKeptWhenGone } from "@school-os/contract/react";

/** The viewer, with the school's today. */
export function useMe() {
  const api = useApi();
  return useSuspenseQuery(api.core.me.queryOptions()).data;
}

/** The teacher's day, from the same one request as the rest of teacher Home (issue 445). */
export function useTeacherDay() {
  const api = useApi();
  return useQuery(api.home.teacher.queryOptions());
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

/** Students who were in the class until they left the school. */
export function useDeparted(sectionId: string) {
  const api = useApi();
  return useQuery(api.core.departed.queryOptions({ input: { sectionId } }));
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

/** Starts what every class tab shows (the class and its people) when a link into it is hovered or tapped. */
export function preloadClass({ api, queryClient }: ApiCache, sectionId: string) {
  void queryClient.prefetchQuery(api.core.sections.queryOptions({ input: {} }));
  void queryClient.prefetchQuery({
    ...api.core.roster.queryOptions({ input: { sectionId } }),
    retry: false,
  });
}

/** Starts the Assignments tab's fetch when a link to it is hovered or tapped. */
export function preloadAssignments({ api, queryClient }: ApiCache, sectionId: string) {
  void queryClient.prefetchQuery(api.assignments.list.queryOptions({ input: { sectionId } }));
}

/** A class's assignments, newest due first, with how many turned each in, and its categories. */
export function useAssignments(sectionId: string) {
  const api = useApi();
  return useQuery(api.assignments.list.queryOptions({ input: { sectionId } }));
}

/** The class's units, for putting new work in one. */
export function useUnits(sectionId: SectionId) {
  const api = useApi();
  return useQuery(api.units.list.queryOptions({ input: { sectionId } }));
}

/** One assignment's grading queue: each student on the register with their work and result. */
export function useGradingQueue(assignmentId: string) {
  const api = useApi();
  return useQuery({
    ...api.assignments.queue.queryOptions({ input: { assignmentId } }),
    retry: false,
  });
}

/**
 * Saving or grading work changes the class's lists, the gradebook and what students see, and a
 * typed score changes what the quiz's marking shows (issue 307).
 */
function useRefreshWork() {
  const api = useApi();
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: api.assignments.key() }),
      queryClient.invalidateQueries({ queryKey: api.gradebook.key() }),
      queryClient.invalidateQueries({ queryKey: api.quizzes.key() }),
      // New work can start in a unit, and a unit shows its work's title and due date.
      queryClient.invalidateQueries({ queryKey: api.units.key() }),
    ]);
}

export function useSaveAssignment() {
  const api = useApi();
  const refresh = useRefreshWork();
  // Refused, the work may have changed; unanswered, it may be saved. The screen catches up.
  return useMutation(
    api.assignments.save.mutationOptions({ onSuccess: refresh, onError: () => void refresh() }),
  );
}

/** An assignment as it is now, for a form whose save was refused. */
export function useLoadAssignment() {
  const api = useApi();
  const queryClient = useQueryClient();
  return (assignmentId: string) =>
    queryClient.fetchQuery({
      ...api.assignments.queue.queryOptions({ input: { assignmentId } }),
      staleTime: 0,
    });
}

export function useGrade() {
  const api = useApi();
  const refresh = useRefreshWork();
  // A queued grade resolves to undefined: refreshing now would show the server without it.
  return useMutation(
    api.assignments.grade.mutationOptions({ onSuccess: (result) => result && refresh() }),
  );
}

export function useSetPosted() {
  const api = useApi();
  const queryClient = useQueryClient();
  const refresh = useRefreshWork();
  return useMutation(
    api.assignments.setPosted.mutationOptions({
      // Into what the gradebook and this page keep, so neither says the opposite if its refresh fails.
      onSuccess: async (assignment, { assignmentId, posted }) => {
        const { sectionId } = assignment.lineItem;
        const book = { queryKey: api.gradebook.section.key({ input: { sectionId } }) };
        // An older answer still on its way would bring the old state back.
        await queryClient.cancelQueries(book);
        queryClient.setQueriesData<Awaited<ReturnType<ApiClient["gradebook"]["section"]>>>(
          book,
          (b) => {
            if (!b?.lineItems.some((li) => li.id === assignmentId)) return b;
            const others = b.held.filter((id) => id !== assignmentId);
            return { ...b, held: posted ? others : [...others, assignmentId] };
          },
        );
        queryClient.setQueryData(
          api.assignments.queue.queryKey({ input: { assignmentId } }),
          (queue) => queue && { ...queue, assignment },
        );
        return refresh();
      },
    }),
  );
}

/** Give one student a different due date, or put them back on the class's (issue 197). */
export function useSetDueDate() {
  const api = useApi();
  return useMutation(api.assignments.setDueDate.mutationOptions({ onSuccess: useRefreshWork() }));
}

/** Copy an assignment into another class the teacher teaches (issue 198). */
export function useCopyAssignment() {
  const api = useApi();
  return useMutation(api.assignments.copy.mutationOptions({ onSuccess: useRefreshWork() }));
}

/** Upload to and link to the school's file storage. */
export { useClosedGrades, useFiles } from "@school-os/contract/react";

/** Groups that aren't classes, as far as the viewer may see each, with the school's kinds (issue 483). */
export function useGroups() {
  const api = useApi();
  return useQuery(api.groups.list.queryOptions());
}

/** One group, as far as the viewer may see it (issue 962). */
export function useGroup(id: string) {
  const api = useApi();
  return useQuery({ ...api.groups.get.queryOptions({ input: { id } }), retry: false });
}

/** The group as last read, kept once it is deleted: its open editor stays until that is read. */
export function useKeptGroup({ data, error }: ReturnType<typeof useGroup>) {
  return useKeptWhenGone(data, error);
}

/** The families the viewer may message for a group they run or manage; empty otherwise. */
export function useGroupRecipients(groupId: string, enabled: boolean) {
  const api = useApi();
  return useQuery({
    ...api.messaging.groupRecipients.queryOptions({ input: { groupId } }),
    enabled,
  });
}

/** Today's register of a group, to show whether it still needs taking. */
export function useGroupRegisterToday(groupId: string, enabled: boolean) {
  const api = useApi();
  return useQuery({ ...api.attendance.groupToday.queryOptions({ input: { groupId } }), enabled });
}

/** Groups and kinds as stored now, for "load theirs". The list: a deleted group isn't an error there. */
export function useLoadGroups() {
  const api = useApi();
  const queryClient = useQueryClient();
  return () => queryClient.fetchQuery({ ...api.groups.list.queryOptions(), staleTime: 0 });
}

/** The group as stored now, which also updates its page. */
export function useLoadGroup() {
  const api = useApi();
  const queryClient = useQueryClient();
  return (id: string) =>
    queryClient.fetchQuery({ ...api.groups.get.queryOptions({ input: { id } }), staleTime: 0 });
}

function useRefreshGroups() {
  const api = useApi();
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: api.groups.key() });
}

export function useSaveGroup() {
  const api = useApi();
  const onSettled = useRefreshGroups();
  return useMutation(api.groups.save.mutationOptions({ onSettled }));
}

export function useDeleteGroup() {
  const api = useApi();
  const queryClient = useQueryClient();
  // Only the list: asking again for the page of a group just deleted would answer "not found".
  const onSuccess = () => queryClient.invalidateQueries({ queryKey: api.groups.list.key() });
  return useMutation(api.groups.delete.mutationOptions({ onSuccess }));
}

/** Rename, add or remove the school's group kinds, or mark one private (issue 512). */
export function useSaveGroupKinds() {
  const api = useApi();
  const onSuccess = useRefreshGroups();
  return useMutation(api.groups.saveKinds.mutationOptions({ onSuccess }));
}

/** The students the viewer may choose for a group's "Who is in it?" (issue 963). */
// Never a kept list: its ticks may be from before an Undo, and unticking them later misleads.
export function useGroupCandidates(id: string) {
  const api = useApi();
  return useQuery({ ...api.groups.candidates.queryOptions({ input: { id } }), gcTime: 0 });
}

// Refreshed after a refusal or a lost answer too: the save may have gone through.
export function useChangeStudents() {
  const api = useApi();
  const onSettled = useRefreshGroups();
  return useMutation(api.groups.changeStudents.mutationOptions({ onSettled }));
}

export function useUndoStudents() {
  const api = useApi();
  const onSettled = useRefreshGroups();
  return useMutation(api.groups.undoStudents.mutationOptions({ onSettled }));
}

export function useCallOffChoices(id: string) {
  const api = useApi();
  return useQuery(api.groups.callOffChoices.queryOptions({ input: { id } }));
}

/** A call-off shows on the group, the calendar, Home and the register, so all of them read again. */
export function useCallOff() {
  const api = useApi();
  const onSettled = useRefreshAll();
  return useMutation(api.groups.callOff.mutationOptions({ onSettled }));
}

export function usePutBack() {
  const api = useApi();
  const onSettled = useRefreshAll();
  return useMutation(api.groups.putBack.mutationOptions({ onSettled }));
}

export function useRestoreGroup() {
  const api = useApi();
  const onSettled = useRefreshGroups();
  return useMutation(api.groups.restore.mutationOptions({ onSettled }));
}

/** The school's switch for whether those who run an open group change its students (issue 963). */
export function useAllowGroupRunners() {
  const api = useApi();
  const onSuccess = useRefreshGroups();
  return useMutation(api.groups.allowRunners.mutationOptions({ onSuccess }));
}

/** The school's switch for attendance in groups (issue 511). */
export function useAllowGroupAttendance() {
  const api = useApi();
  const onSuccess = useRefreshGroups();
  return useMutation(api.groups.allowAttendance.mutationOptions({ onSuccess }));
}

/** One group's attendance switch: its owner's or a manager's. */
export function useSetGroupAttendance() {
  const api = useApi();
  const onSuccess = useRefreshGroups();
  return useMutation(api.groups.setAttendance.mutationOptions({ onSuccess }));
}

/** Students for the office (issue 946): everyone, or those matching a name or a parent's name. */
export function useStudents(query: string) {
  const api = useApi();
  return useQuery({
    ...api.students.list.queryOptions({ input: query ? { query } : {} }),
    // The last results stay while the next search is on its way.
    placeholderData: keepPreviousData,
  });
}

export function useStudent(studentId: PersonId, allowed: boolean) {
  const api = useApi();
  return useQuery({
    ...api.students.get.queryOptions({ input: { studentId } }),
    enabled: allowed,
    retry: false,
  });
}

/** What saving `lastDay` would do (issue 948); the last answer is marked stale while the next loads. */
export function useLeavingPreview(studentId: PersonId, lastDay: string | undefined) {
  const api = useApi();
  return useQuery({
    ...api.students.leavingPreview.queryOptions({
      input: { studentId, lastDay: lastDay ?? "" },
    }),
    enabled: lastDay !== undefined,
    placeholderData: keepPreviousData,
    staleTime: 0,
    retry: false,
  });
}

/** A last day changes class lists, attendance, conferences and lunch, so everything catches up. */
function useRefreshAll() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries();
}

export function useSetLeaving() {
  const api = useApi();
  const onSettled = useRefreshAll();
  return useMutation(api.students.setLeaving.mutationOptions({ onSettled }));
}

/** "No school contact" changes what the viewer's own messages show too, so everything catches up. */
export function useSetNoContact() {
  const api = useApi();
  const onSettled = useRefreshAll();
  return useMutation(api.students.setNoContact.mutationOptions({ onSettled }));
}

export function useUndoLeaving() {
  const api = useApi();
  const onSettled = useRefreshAll();
  return useMutation(api.students.undoLeaving.mutationOptions({ onSettled }));
}
