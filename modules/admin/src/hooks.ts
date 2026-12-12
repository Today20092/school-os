// The only file in this module that talks to the API (ADR 0002).
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useApi } from "@school-os/contract/react";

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

/** Sends an emergency alert (or a test to the sender). */
export function useSendAlert() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.alerts.send.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: api.alerts.key() }),
    }),
  );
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
