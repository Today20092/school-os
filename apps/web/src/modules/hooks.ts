import {
  useQueries,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query"

import { orpc } from "@/lib/api"

// Each module's data hooks. Screens use these, never the client directly (ADR 0002).

export const useMe = () => useSuspenseQuery(orpc.core.me.queryOptions()).data

export const useSections = (studentId?: string) =>
  useQuery(orpc.core.sections.queryOptions({ input: { studentId } }))

export const useStudentGrades = (studentId: string) =>
  useQuery(orpc.gradebook.studentGrades.queryOptions({ input: { studentId } }))

export const useSectionGradebook = (sectionId: string) =>
  useQuery(orpc.gradebook.section.queryOptions({ input: { sectionId } }))

export const useTodo = (studentId: string) =>
  useQuery(orpc.assignments.todo.queryOptions({ input: { studentId } }))

export const useToGrade = () =>
  useQuery(orpc.assignments.toGrade.queryOptions())

export const useStudentAttendance = (studentId: string) =>
  useQuery(orpc.attendance.forStudent.queryOptions({ input: { studentId } }))

export const useSectionAttendance = (sectionId: string) =>
  useQuery(orpc.attendance.sectionToday.queryOptions({ input: { sectionId } }))

export const useAbsencesToday = () =>
  useQuery(orpc.attendance.absencesToday.queryOptions())

export const useThreads = () => useQuery(orpc.messaging.threads.queryOptions())

export const useAnnouncements = (studentId?: string) =>
  useQuery(orpc.announcements.list.queryOptions({ input: { studentId } }))

export const useEvents = (from: string, to: string, studentId?: string) =>
  useQuery(
    orpc.calendar.events.queryOptions({ input: { from, to, studentId } })
  )

export const useViewers = () => useQuery(orpc.core.viewers.queryOptions())

export const useGradeTrend = (studentId: string) =>
  useQuery(orpc.gradebook.trend.queryOptions({ input: { studentId } }))

export const useClassGlance = (sectionId: string) =>
  useQuery(orpc.gradebook.glance.queryOptions({ input: { sectionId } }))

export const useWebhooks = () => useQuery(orpc.webhooks.list.queryOptions())
function useWebhookInvalidation() {
  const queryClient = useQueryClient()
  return {
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: orpc.webhooks.key() }),
  }
}
export const useCreateWebhook = () =>
  useMutation(orpc.webhooks.create.mutationOptions(useWebhookInvalidation()))
export const usePauseWebhook = () =>
  useMutation(orpc.webhooks.setPaused.mutationOptions(useWebhookInvalidation()))
export const useDeleteWebhook = () =>
  useMutation(orpc.webhooks.delete.mutationOptions(useWebhookInvalidation()))
export const useTestWebhook = () =>
  useMutation(orpc.webhooks.test.mutationOptions(useWebhookInvalidation()))
export const useResendWebhook = () =>
  useMutation(orpc.webhooks.resend.mutationOptions(useWebhookInvalidation()))

export const usePermissions = () =>
  useQuery(orpc.core.permissions.queryOptions())

export function useSetPermissions() {
  const queryClient = useQueryClient()
  return useMutation(
    orpc.core.setPermissions.mutationOptions({
      onSuccess: () =>
        queryClient.invalidateQueries({ queryKey: orpc.core.key() }),
    })
  )
}

/** Saves the chosen language on the account so it follows the person to other devices (#25). */
export function useSetLanguage() {
  const queryClient = useQueryClient()
  return useMutation(
    orpc.core.setLanguage.mutationOptions({
      onSuccess: () =>
        queryClient.invalidateQueries({ queryKey: orpc.core.me.key() }),
    })
  )
}

type SaveCallbacks = { onSuccess?: () => void; onError?: () => void }

export function useSetResult({ onSuccess, onError }: SaveCallbacks = {}) {
  const queryClient = useQueryClient()
  return useMutation(
    orpc.gradebook.setResult.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries({ queryKey: orpc.gradebook.key() })
        onSuccess?.()
      },
      onError,
    })
  )
}

export function useTakeAttendance({ onSuccess, onError }: SaveCallbacks = {}) {
  const queryClient = useQueryClient()
  return useMutation(
    orpc.attendance.take.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries({ queryKey: orpc.attendance.key() })
        onSuccess?.()
      },
      onError,
    })
  )
}

export function useSendMessage({ onSuccess, onError }: SaveCallbacks = {}) {
  const queryClient = useQueryClient()
  return useMutation(
    orpc.messaging.send.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries({ queryKey: orpc.messaging.key() })
        onSuccess?.()
      },
      onError,
    })
  )
}

/** Marks a thread read when it is opened, so unread counts drop at once. */
export function useMarkRead() {
  const queryClient = useQueryClient()
  return useMutation(
    orpc.messaging.markRead.mutationOptions({
      onSuccess: () =>
        queryClient.invalidateQueries({ queryKey: orpc.messaging.key() }),
    })
  )
}

/** Today's attendance for several classes at once, in the same order. */
export const useSectionsAttendance = (sectionIds: string[]) =>
  useQueries({
    queries: sectionIds.map((sectionId) =>
      orpc.attendance.sectionToday.queryOptions({ input: { sectionId } })
    ),
  })

/** Reads an import file and proposes families. Changes nothing, so it is safe to repeat. */
export function useImportPreview() {
  return useMutation(orpc.imports.preview.mutationOptions())
}

/** Adds the imported students and families, then refreshes every screen. */
export function useImportCommit() {
  const queryClient = useQueryClient()
  return useMutation(
    orpc.imports.commit.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries(),
    })
  )
}

export const useAlertAudience = () =>
  useQuery(orpc.alerts.audience.queryOptions())
export const useLatestAlert = (enabled = true) =>
  useQuery(orpc.alerts.latest.queryOptions({ enabled }))

/** Sends an emergency alert (or a test to the sender), then refreshes announcements. */
export function useSendAlert() {
  const queryClient = useQueryClient()
  return useMutation(
    orpc.alerts.send.mutationOptions({
      onSuccess: () =>
        Promise.all([
          queryClient.invalidateQueries({ queryKey: orpc.alerts.key() }),
          queryClient.invalidateQueries({ queryKey: orpc.announcements.key() }),
        ]),
    })
  )
}

/** Builds an iCal feed on demand, for download. */
export const useCalendarFeed = () =>
  useMutation(orpc.calendar.feed.mutationOptions())

/** Builds the OneRoster files on demand, for download. */
export const useOneRosterExport = () =>
  useMutation(orpc.exports.oneRoster.mutationOptions())

export const useProjects = () => useQuery(orpc.projects.list.queryOptions())

/** Each project change refreshes the board and the staff calendar (project due dates). */
function useProjectInvalidation() {
  const queryClient = useQueryClient()
  return {
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: orpc.projects.key() }),
        queryClient.invalidateQueries({ queryKey: orpc.calendar.key() }),
      ]),
  }
}
export const useCreateProject = () =>
  useMutation(orpc.projects.create.mutationOptions(useProjectInvalidation()))
export const useMoveProject = () =>
  useMutation(orpc.projects.move.mutationOptions(useProjectInvalidation()))
export const useDeleteProject = () =>
  useMutation(orpc.projects.delete.mutationOptions(useProjectInvalidation()))
export const useCommentProject = () =>
  useMutation(orpc.projects.comment.mutationOptions(useProjectInvalidation()))
