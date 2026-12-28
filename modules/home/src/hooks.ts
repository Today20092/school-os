// The only file in this module that talks to the API (ADR 0002).
// shortcut: home reads every area's procedures from here; move each area's hooks to its module when that module is ported.
import { canMarkUrgent, errorKind } from "@school-os/contract";
import { useSyncExternalStore } from "react";
import {
  onlineManager,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
  useMutationState,
} from "@tanstack/react-query";
import type { AnnouncementAudience, MemoPreviewReader } from "@school-os/contract";
import {
  readNow,
  useApi,
  usePrintSettings,
  useRefreshForPrint as useRefreshScopesForPrint,
} from "@school-os/contract/react";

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

/** Everything the student home shows, in one request. */
export function useStudentHome() {
  const api = useApi();
  return useQuery(api.home.student.queryOptions());
}

/** Everything the teacher home shows, in one request. */
export function useTeacherHome() {
  const api = useApi();
  return useQuery(api.home.teacher.queryOptions());
}

export function useStudentAttendance(studentId: string) {
  const api = useApi();
  return useQuery(api.attendance.forStudent.queryOptions({ input: { studentId } }));
}

export function useAbsencesToday() {
  const api = useApi();
  return useQuery(api.attendance.absencesToday.queryOptions());
}

const subscribeOnline = (onChange: () => void) => onlineManager.subscribe(onChange);

/** Whether calls reach the server now, or wait for the connection. */
export const useOnline = () =>
  useSyncExternalStore(subscribeOnline, () => onlineManager.isOnline());

export function useThreads() {
  const api = useApi();
  return useQuery(api.messaging.threads.queryOptions());
}

/** The last real emergency alert. Only the principal may read it. */
export function useLatestAlert(enabled: boolean) {
  const api = useApi();
  return useQuery({ ...api.alerts.latest.queryOptions(), enabled });
}

export function useAnnouncements(studentId?: string, announcementId?: string) {
  const api = useApi();
  return useQuery({
    ...api.announcements.list.queryOptions({ input: { studentId, announcementId } }),
    // A notice opened by link: never an old answer, and nothing left of one that is refused.
    ...(announcementId && { gcTime: 0, refetchOnMount: "always" as const }),
  });
}

/** One announcement as it is stored now; null once it is gone. */
export function useLoadAnnouncement() {
  const api = useApi();
  const queryClient = useQueryClient();
  const refresh = useRefreshAnnouncements();
  return async (announcementId: string) => {
    const [now] = await readNow(
      queryClient,
      api.announcements.list.queryOptions({ input: { announcementId } }),
    );
    // The page behind shows the older text until then.
    void refresh();
    return now ?? null;
  };
}

/** How many families, or staff, a post to this audience reaches; nothing is fetched while it is unknown. */
export function useAnnouncementReach(audience: AnnouncementAudience | null) {
  const api = useApi();
  return useQuery({
    ...api.announcements.reach.queryOptions({
      input: { audience: audience ?? { scope: "school" } },
    }),
    enabled: audience !== null,
  });
}

/** The school's staff groups, for the staff audience choice. Only fetched for those who may post to staff. */
export function useStaffGroups(enabled: boolean) {
  const api = useApi();
  return useQuery({ ...api.announcements.staffGroups.queryOptions(), enabled });
}

/** The school's groups that aren't classes, for the group audience choice. Fetched like useStaffGroups. */
export function useAnnouncementGroups(enabled: boolean) {
  const api = useApi();
  return useQuery({ ...api.announcements.groups.queryOptions(), enabled });
}

function useRefreshAnnouncements() {
  const api = useApi();
  const queryClient = useQueryClient();
  // Every announcements query (an edit also clears read marks) and the home screens that show them.
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: api.announcements.key() }),
      queryClient.invalidateQueries({ queryKey: api.home.key() }),
    ]);
}

export function useCreateAnnouncement() {
  const api = useApi();
  return useMutation(
    api.announcements.create.mutationOptions({ onSuccess: useRefreshAnnouncements() }),
  );
}

export function useUpdateAnnouncement() {
  const api = useApi();
  const me = useMe();
  const load = useLoadAnnouncement();
  // After a failure too: a save can land and its answer be lost.
  const options = api.announcements.update.mutationOptions({
    onSettled: useRefreshAnnouncements(),
  });
  return useMutation({
    ...options,
    mutationFn: async (input: Parameters<typeof api.announcements.update.call>[0]) => {
      // Urgent that someone else took off since: sent again by a person who may not set it, every
      // save would be refused.
      const off =
        input.urgent && !canMarkUrgent(me.person) && (await load(input.id))?.urgent === false;
      return api.announcements.update.call(off ? { ...input, urgent: false } : input);
    },
  });
}

/** Whether an edit of this one is on its way: until then what is on screen is from before it. */
export function useSavingAnnouncement(id: string | undefined) {
  const mutationKey = useApi().announcements.update.mutationKey();
  const sent = useMutationState({
    filters: { mutationKey, status: "pending" },
    select: ({ state }) => state.variables,
  });
  return sent.some((v) => typeof v === "object" && !!v && "id" in v && v.id === id);
}

export function useDeleteAnnouncement() {
  const api = useApi();
  const queryClient = useQueryClient();
  // Not its read marks: the open dialog would refetch a notice that is gone (404).
  return useMutation(
    api.announcements.delete.mutationOptions({
      onSuccess: () =>
        Promise.all([
          queryClient.invalidateQueries({ queryKey: api.announcements.list.key() }),
          queryClient.invalidateQueries({ queryKey: api.home.key() }),
        ]),
    }),
  );
}

/** Marks a staff notice read when its reader opens it (issue 470). */
export function useMarkAnnouncementRead() {
  const api = useApi();
  return useMutation(api.announcements.markRead.mutationOptions());
}

/** Who has and hasn't read a staff notice; only its sender asks. */
export function useAnnouncementReaders(id: string) {
  const api = useApi();
  return useQuery(api.announcements.readers.queryOptions({ input: { id } }));
}

/** Sends a staff notice again to only those who haven't read it. */
export function useRemindAnnouncement() {
  const api = useApi();
  return useMutation(api.announcements.remind.mutationOptions());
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
      onSuccess: () =>
        Promise.all([
          queryClient.invalidateQueries({ queryKey: api.assignments.key() }),
          queryClient.invalidateQueries({ queryKey: api.home.key() }),
        ]),
    }),
  );
}

/** Upload to and link to the school's file storage. */
export { useFiles } from "@school-os/contract/react";

export function useEvents(from: string, to: string, studentId?: string) {
  const api = useApi();
  return useQuery(api.calendar.events.queryOptions({ input: { from, to, studentId } }));
}

/** Staff links, and the staff groups to send one to when the viewer may add links (issue 486). */
export function useStaffLinks() {
  const api = useApi();
  return useQuery(api.links.list.queryOptions());
}

function useRefreshLinks() {
  const api = useApi();
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: api.links.list.key() });
}

export function useAddLink() {
  const api = useApi();
  return useMutation(api.links.create.mutationOptions({ onSuccess: useRefreshLinks() }));
}

export function useRemoveLink() {
  const api = useApi();
  return useMutation(api.links.delete.mutationOptions({ onSuccess: useRefreshLinks() }));
}

/** A pin shows at once; a refused one is taken back. The server puts pinned links first. */
export function usePinLink() {
  const api = useApi();
  const queryClient = useQueryClient();
  const onSettled = useRefreshLinks();
  const queryKey = api.links.list.queryKey();
  return useMutation(
    api.links.pin.mutationOptions({
      onMutate: async ({ id, pinned }) => {
        await queryClient.cancelQueries({ queryKey });
        const before = queryClient.getQueryData(queryKey);
        if (before)
          queryClient.setQueryData(queryKey, {
            ...before,
            links: before.links.map((l) => (l.id === id ? { ...l, pinned } : l)),
          });
        return { before };
      },
      onError: (_error, _input, context) => {
        if (context?.before) queryClient.setQueryData(queryKey, context.before);
      },
      onSettled,
    }),
  );
}

/** One week's memo as the signed-in person may see it (issue 481). */
export function useMemoWeek(weekOf: string | undefined, enabled = true) {
  const api = useApi();
  return useQuery({ ...api.memo.week.queryOptions({ input: { weekOf } }), enabled });
}

function useRefreshMemo() {
  const api = useApi();
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: api.memo.key() });
}

/** A lost connection or a failed server: the save may or may not have landed. */
export const unsureSave = (kind: string) => ["network", "server", "unknown"].includes(kind);

const RELOAD_WAIT_MS = 4000;

/**
 * A refusal means something changed: it is fetched before the save counts as failed, so the pop-up
 * says what happened at once. A connection that drops meanwhile doesn't hold the save forever.
 */
function useSaveRefresh() {
  const refresh = useRefreshMemo();
  return {
    onSuccess: refresh,
    onError: (error: unknown) =>
      unsureSave(errorKind(error))
        ? undefined
        : Promise.race([refresh(), new Promise((done) => setTimeout(done, RELOAD_WAIT_MS))]),
  };
}

export function useAddMemoItem() {
  const api = useApi();
  return useMutation(api.memo.add.mutationOptions(useSaveRefresh()));
}

export function useEditMemoItem() {
  const api = useApi();
  return useMutation(api.memo.edit.mutationOptions(useSaveRefresh()));
}

export function useReviewMemoItem() {
  const api = useApi();
  return useMutation(api.memo.review.mutationOptions({ onSuccess: useRefreshMemo() }));
}

/** Refreshed after a refusal too: somebody else may have taken it out. */
export function useRemoveMemoItem() {
  const api = useApi();
  return useMutation(api.memo.remove.mutationOptions({ onSettled: useRefreshMemo() }));
}

/** Refreshed after a refusal too: somebody else changed the item, or its memo went out. */
export function useUndoMemoItem() {
  const api = useApi();
  return useMutation(api.memo.undo.mutationOptions({ onSettled: useRefreshMemo() }));
}

/** What waits for the signed-in person in the memo (issue 857). */
export function useMemoNeeds() {
  const api = useApi();
  return useQuery(api.memo.needs.queryOptions());
}

/** The signed-in person's project steps that are late or due by tomorrow (issue 842). */
export function useStepNeeds() {
  const api = useApi();
  return useQuery(api.projects.needs.queryOptions());
}

export function usePublishMemo() {
  const api = useApi();
  return useMutation(api.memo.publish.mutationOptions({ onSuccess: useRefreshMemo() }));
}

/** What sending a week's memo now would do (issue 858). */
export function useMemoSendPlan(weekOf: string) {
  const api = useApi();
  return useQuery({ ...api.memo.sendPlan.queryOptions({ input: { weekOf } }), staleTime: 0 });
}

export function useMemoPreview(input: {
  weekOf: string;
  reader: MemoPreviewReader;
  gradeLevel?: number;
}) {
  const api = useApi();
  return useQuery({ ...api.memo.preview.queryOptions({ input }), staleTime: 0 });
}

export { usePrintSettings };

/** Asks again for everything this screen's printout shows (issue 672). */
export const useRefreshForPrint = () => useRefreshScopesForPrint(["memo"]);
