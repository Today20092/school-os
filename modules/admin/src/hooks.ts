// The only file in this module that talks to the API (ADR 0002).
import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
  useMutationState,
} from "@tanstack/react-query";
import { errorKind, type QuietHours, type SchoolHours } from "@school-os/contract";
import { useApi, readNow } from "@school-os/contract/react";
import { forgetAlerts, noteAlertStarted } from "./alert-marker.ts";

/** Who is signed in. The shell has already loaded it, so this never waits. */
export function useMe() {
  const api = useApi();
  return useSuspenseQuery(api.core.me.queryOptions()).data;
}

// The admin queries take `enabled`: a screen passes false when the viewer may not use it, so a
// visit never sends a request the server will refuse.

export function usePermissions(enabled: boolean) {
  const api = useApi();
  return useQuery({ ...api.core.permissions.queryOptions(), enabled });
}

/** Refreshes core too, so a change to the viewer's own permissions updates the menu. */
export function useGiveRole() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.core.giveRole.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: api.core.key() }),
    }),
  );
}

/** Creates a role, or changes one for everyone who holds it. */
export function useSaveRole() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.core.saveRole.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: api.core.key() }),
    }),
  );
}

export function useDeleteRole() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.core.deleteRole.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: api.core.key() }),
    }),
  );
}

/** One staff group as it is stored now; null once it is gone. */
export function useLoadStaffGroup() {
  const api = useApi();
  const queryClient = useQueryClient();
  return async (groupId: string) => {
    const now = await readNow(queryClient, api.core.permissions.queryOptions());
    return now.groups.find((g) => g.id === groupId) ?? null;
  };
}

/** The groups whose save is on its way: until then the list shows them from before it. */
export function useSavingGroups() {
  const mutationKey = useApi().core.saveGroup.mutationKey();
  return useMutationState({
    filters: { mutationKey, status: "pending" },
    select: ({ state: { variables: v } }) =>
      typeof v === "object" && v && "id" in v ? v.id : undefined,
  });
}

/** Makes a staff group, or changes who is in one and the roles they get. */
export function useSaveGroup() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.core.saveGroup.mutationOptions({
      // The announcement form lists staff groups too. After a failure too: an answer can be lost.
      onSettled: () =>
        Promise.all([
          queryClient.invalidateQueries({ queryKey: api.core.key() }),
          queryClient.invalidateQueries({ queryKey: api.announcements.staffGroups.key() }),
        ]),
    }),
  );
}

export function useDeleteGroup() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.core.deleteGroup.mutationOptions({
      // The announcement form lists staff groups too.
      onSuccess: () =>
        Promise.all([
          queryClient.invalidateQueries({ queryKey: api.core.key() }),
          queryClient.invalidateQueries({ queryKey: api.announcements.staffGroups.key() }),
        ]),
    }),
  );
}

export function useTakeRole() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.core.takeRole.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: api.core.key() }),
    }),
  );
}

/** Gives or takes the teacher role (issue 284). */
export function useSetTeacher() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.core.setTeacher.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: api.core.key() }),
    }),
  );
}

/** Every class, for choosing which one needs cover. */
export function useAllSections(enabled: boolean) {
  const api = useApi();
  return useQuery({ ...api.core.sections.queryOptions({ input: {} }), enabled });
}

export function useTeachers(enabled: boolean) {
  const api = useApi();
  return useQuery({ ...api.core.teachers.queryOptions(), enabled });
}

/** Grants cover, then refreshes core so the audit log and class lists show it. */
export function useGrantCover() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.core.grantCover.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: api.core.key() }),
    }),
  );
}

/** Cover running today or still to come. */
export function useCovers(enabled: boolean) {
  const api = useApi();
  return useQuery({ ...api.core.covers.queryOptions(), enabled });
}

export function useTakeCoverBack() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.core.takeCoverBack.mutationOptions({
      onSuccess: (_result, { id }) => {
        // Off the list at once, even if the refresh below fails.
        queryClient.setQueryData(api.core.covers.queryKey(), (list) =>
          list?.filter((c) => c.id !== id),
        );
        return queryClient.invalidateQueries({ queryKey: api.core.key() });
      },
    }),
  );
}

export function useWebhooks(enabled: boolean) {
  const api = useApi();
  return useQuery({ ...api.webhooks.list.queryOptions(), enabled });
}

function useWebhookRefresh() {
  const api = useApi();
  const queryClient = useQueryClient();
  return { onSuccess: () => queryClient.invalidateQueries({ queryKey: api.webhooks.key() }) };
}

export function useCreateWebhook() {
  const api = useApi();
  return useMutation(api.webhooks.create.mutationOptions(useWebhookRefresh()));
}

export function usePauseWebhook() {
  const api = useApi();
  return useMutation(api.webhooks.setPaused.mutationOptions(useWebhookRefresh()));
}

export function useDeleteWebhook() {
  const api = useApi();
  return useMutation(api.webhooks.delete.mutationOptions(useWebhookRefresh()));
}

export function useTestWebhook() {
  const api = useApi();
  return useMutation(api.webhooks.test.mutationOptions(useWebhookRefresh()));
}

export function useResendWebhook() {
  const api = useApi();
  return useMutation(api.webhooks.resend.mutationOptions(useWebhookRefresh()));
}

/** Reads an import file and proposes families. Changes nothing, so it is safe to repeat. */
export function useImportPreview() {
  const api = useApi();
  return useMutation(api.imports.preview.mutationOptions());
}

/** What a staff, sections, enrolment or grades file will do. Changes nothing. */
export function useRecordsPreview() {
  const api = useApi();
  return useMutation(api.imports.previewRecords.mutationOptions());
}

/** The person's own Google Classroom classes, or why Classroom can't be read (#22). */
export function useClassroomCourses(enabled: boolean) {
  const api = useApi();
  return useQuery({ ...api.imports.classroomCourses.queryOptions(), enabled, retry: false });
}

/** Where to send the browser to give school-os read-only Classroom access. */
export function useClassroomConnect() {
  const api = useApi();
  return useMutation(
    api.imports.classroomConnect.mutationOptions({ onSuccess: ({ url }) => location.assign(url) }),
  );
}

/** What importing a Classroom class into a section will do. Changes nothing. */
export function useClassroomPreview() {
  const api = useApi();
  return useMutation(api.imports.previewClassroom.mutationOptions());
}

/** Imports a Classroom class into a section, then refreshes every screen. */
export function useClassroomCommit() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.imports.commitClassroom.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries(),
    }),
  );
}

/** Imports a staff, sections, enrolment or grades file, then refreshes every screen. */
export function useRecordsCommit() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.imports.commitRecords.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }),
  );
}

/** Adds the imported students and families, then refreshes every screen. */
export function useImportCommit() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.imports.commit.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }),
  );
}

export function useAlertAudience(enabled: boolean) {
  const api = useApi();
  return useQuery({ ...api.alerts.audience.queryOptions(), enabled });
}

/**
 * Did the server turn the alert away before the first text? A lost answer (a dropped connection, a
 * timeout, a proxy's error) says nothing about that: the texts may be out.
 */
export const surelyNotSent = (error: unknown) =>
  !["network", "server", "unknown"].includes(errorKind(error));

/** Per person, so View as never shows one sender another's alert. */
const alertKey = (api: ReturnType<typeof useApi>, personId: string) => [
  ...api.alerts.send.mutationKey(),
  personId,
];

/**
 * Sends an emergency alert (or a test to the sender). An alert leaves its entry (alert-marker.ts)
 * until it has a definite answer, also when the page that sent it has closed.
 */
export function useSendAlert() {
  const api = useApi();
  const queryClient = useQueryClient();
  const { school, person } = useMe();
  return useMutation({
    ...api.alerts.send.mutationOptions({
      onMutate: ({ test }) => (test ? undefined : noteAlertStarted(school.id, person.id)),
      onSuccess: (_alert, _input, entry) => {
        if (entry) forgetAlerts(person.id, [entry]);
      },
      onError: (error, _input, entry) => {
        if (entry && surelyNotSent(error)) forgetAlerts(person.id, [entry]);
      },
      // The sender's own Home shows the alert's notice too, and is where they check after a lost
      // answer. Not awaited: the report must show even when these can't load.
      onSettled: () => {
        void queryClient.invalidateQueries({ queryKey: api.alerts.key() });
        void queryClient.invalidateQueries({ queryKey: api.announcements.key() });
      },
    }),
    mutationKey: alertKey(api, person.id),
  });
}

/**
 * What this person is still sending from this tab, also from an Alerts page they have left: a
 * second page must not offer to send again. Undefined when nothing is.
 */
export function useAlertBeingSent(personId: string): "alert" | "test" | undefined {
  const mutationKey = alertKey(useApi(), personId);
  const all = useIsMutating({ mutationKey });
  const tests = useIsMutating({
    mutationKey,
    predicate: ({ state }) => Reflect.get(Object(state.variables), "test") === true,
  });
  if (all > tests) return "alert";
  return tests > 0 ? "test" : undefined;
}

/** Builds the OneRoster files on demand, for download. */
/** Every school record as JSON files, for the principal to keep or take elsewhere (issue 132). */
export function useFullExport() {
  const api = useApi();
  return useMutation(api.exports.full.mutationOptions());
}

export function useOneRosterExport() {
  const api = useApi();
  return useMutation(api.exports.oneRoster.mutationOptions());
}

export function useFeedback(enabled: boolean) {
  const api = useApi();
  return useQuery({ ...api.feedback.list.queryOptions(), enabled });
}

export function useSetFeedbackStatus() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.feedback.setStatus.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: api.feedback.key() }),
    }),
  );
}

export function useDrills(enabled: boolean) {
  const api = useApi();
  return useQuery({ ...api.drills.list.queryOptions(), enabled });
}

export function useRecordDrill() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.drills.record.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: api.drills.key() }),
    }),
  );
}

export function useChangeDrill() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.drills.change.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: api.drills.key() }),
    }),
  );
}

export function useRemoveDrill() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.drills.remove.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: api.drills.key() }),
    }),
  );
}

export function useRenameDrillKind() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.drills.renameKind.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: api.drills.key() }),
    }),
  );
}

export function useRemoveDrillKind() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.drills.removeKind.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: api.drills.key() }),
    }),
  );
}

export function useMyDrills(enabled: boolean) {
  const api = useApi();
  return useQuery({ ...api.drills.mine.queryOptions(), enabled });
}

export function useMarkDrill() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.drills.mark.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: api.drills.key() }),
    }),
  );
}

export function useDrillFollowUp() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.drills.followUp.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: api.drills.key() }),
    }),
  );
}

export function useSetDrillSelfMark() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.drills.setSelfMark.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: api.drills.key() }),
    }),
  );
}

/** How the weekly memo goes out (issue 858). */
export function useMemoSettings() {
  const api = useApi();
  return useQuery(api.memo.settings.queryOptions());
}

export function useSetMemoSettings() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.memo.setSettings.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: api.memo.key() }),
    }),
  );
}

/** The categories new classes start with. Asked afresh on each visit, so an editor never opens on an old list. */
export function useStandardCategories() {
  const api = useApi();
  return useQuery({ ...api.gradebook.standardCategories.queryOptions(), gcTime: 0 });
}

export function useSetStandardCategories() {
  const api = useApi();
  return useMutation(api.gradebook.setStandardCategories.mutationOptions());
}

export function useSetTeachersChangeCategories() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.gradebook.setTeachersChangeCategories.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: api.gradebook.key() }),
    }),
  );
}

/** What may still change after a grading period closes (issue 893). */
export function useClosedGradesSetting() {
  const api = useApi();
  return useQuery(api.gradebook.closedGrades.queryOptions());
}

export function useSetClosedGrades() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.gradebook.setClosedGrades.mutationOptions({
      onSuccess: (saved) => {
        queryClient.setQueryData(api.gradebook.closedGrades.queryKey(), saved);
        return queryClient.invalidateQueries({ queryKey: api.gradebook.key() });
      },
    }),
  );
}

/** Shows emergency alerts to staff, or not, from the next alert on (issue 734). */
export function useSetStaffAlerts() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.core.setStaffAlerts.mutationOptions({
      // Applied to the cache at once, as for the print settings; the send screen asks again.
      onSuccess: (_, { on }) => {
        queryClient.setQueryData(
          api.core.me.queryKey(),
          (me) => me && { ...me, school: { ...me.school, staffAlerts: on } },
        );
        return queryClient.invalidateQueries({ queryKey: api.alerts.key() });
      },
    }),
  );
}

/** Saves the school's hours or its starting quiet hours (issue 759); core.me carries both. */
export function useSetHours() {
  const api = useApi();
  const queryClient = useQueryClient();
  const key = api.core.me.queryKey();
  const show = (hours: {
    quietHours?: QuietHours | undefined;
    schoolHours?: SchoolHours | undefined;
  }) =>
    queryClient.setQueryData(
      key,
      (me) =>
        me && {
          ...me,
          school: {
            ...me.school,
            quietHours: hours.quietHours ?? me.school.quietHours,
            // Null is a choice too: the school doesn't say.
            schoolHours:
              hours.schoolHours === undefined ? me.school.schoolHours : hours.schoolHours,
          },
        },
    );
  return useMutation(
    api.core.setHours.mutationOptions({
      // One save after another, so the last choice made is the one kept.
      scope: { id: "school-hours" },
      onMutate: (hours) => {
        const before = queryClient.getQueryData(key)?.school;
        show(hours);
        return before;
      },
      onError: (_error, _hours, before) => {
        if (before) show({ quietHours: before.quietHours, schoolHours: before.schoolHours });
      },
      // The viewer's own quiet hours follow the school's until they choose.
      onSettled: () => queryClient.invalidateQueries({ queryKey: api.core.me.key() }),
    }),
  );
}

/** The school's curriculum standard sets (issue 606). */
export function useStandardSets() {
  const api = useApi();
  return useQuery(api.standards.sets.queryOptions());
}

/** What an import would change. Saves nothing. */
export function usePreviewStandards() {
  const api = useApi();
  return useMutation(api.standards.preview.mutationOptions());
}

function useStandardsRefresh() {
  const api = useApi();
  const queryClient = useQueryClient();
  return { onSuccess: () => queryClient.invalidateQueries({ queryKey: api.standards.key() }) };
}

export function useImportStandards() {
  const api = useApi();
  const { onSuccess } = useStandardsRefresh();
  // The set may be saved even though the answer was lost, so a failure refreshes the list too.
  return useMutation(
    api.standards.import.mutationOptions({ onSuccess, onError: () => void onSuccess() }),
  );
}

export function useSetStandardsActive() {
  const api = useApi();
  return useMutation(api.standards.setActive.mutationOptions(useStandardsRefresh()));
}

/** Reads one set's standards when asked, for its download. */
export function useReadStandards() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (setId: string) =>
      queryClient.fetchQuery({
        ...api.standards.list.queryOptions({ input: { setId } }),
        staleTime: 0,
      }),
  });
}

/** Saves the school's print settings; core.me carries them, so every printout picks them up. */
export function useSetPrintSettings() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.core.setPrintSettings.mutationOptions({
      // Applied to the cache at once, so "Saved" never shows over the old settings if the refresh fails.
      onSuccess: (_, saved) => {
        queryClient.setQueryData(
          api.core.me.queryKey(),
          (me) =>
            me && {
              ...me,
              school: {
                ...me.school,
                print: {
                  paperSize: saved.paperSize ?? me.school.print.paperSize,
                  confidentialLine: saved.confidentialLine ?? me.school.print.confidentialLine,
                },
              },
            },
        );
        return queryClient.invalidateQueries({ queryKey: api.core.me.key() });
      },
    }),
  );
}

/** The school's standard categories as stored now. */
export function useLoadStandardCategories() {
  const api = useApi();
  const queryClient = useQueryClient();
  return () => readNow(queryClient, api.gradebook.standardCategories.queryOptions());
}
