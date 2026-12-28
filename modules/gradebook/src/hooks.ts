// The only file in this module that talks to the API (ADR 0002).
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useApi, type ApiCache, readNow } from "@school-os/contract/react";
import {
  changedVersion,
  type ErrorKind,
  errorKind,
  periodOn,
  type ApiClient,
} from "@school-os/contract";

export { useClosedGrades } from "@school-os/contract/react";

type SetResultInput = Parameters<ApiClient["gradebook"]["setResult"]>[0];

/** Who is signed in, their school and students, and the school's today. */
export function useMe() {
  const api = useApi();
  return useSuspenseQuery(api.core.me.queryOptions()).data;
}

/** Starts the gradebook's fetch for today's period, the one the tab opens on, once we know who is signed in. */
export function preloadGradebook({ api, queryClient }: ApiCache, sectionId: string) {
  const me = queryClient.getQueryData(api.core.me.queryKey());
  if (!me) return;
  const gradingPeriodId = periodOn(me.school.gradingPeriods, me.today)?.id ?? "";
  void queryClient.prefetchQuery(
    api.gradebook.section.queryOptions({ input: { sectionId, gradingPeriodId } }),
  );
}

/** A class's gradebook for one grading period; today's when none is given. */
export function useSectionGradebook(sectionId: string, gradingPeriodId?: string) {
  const api = useApi();
  return useQuery(api.gradebook.section.queryOptions({ input: { sectionId, gradingPeriodId } }));
}

export function useClassGlance(sectionId: string) {
  const api = useApi();
  return useQuery(api.gradebook.glance.queryOptions({ input: { sectionId } }));
}

export function useStudentGrades(studentId: string) {
  const api = useApi();
  return useQuery(api.gradebook.studentGrades.queryOptions({ input: { studentId } }));
}

export function useStudentAttendance(studentId: string) {
  const api = useApi();
  return useQuery(api.attendance.forStudent.queryOptions({ input: { studentId } }));
}

export function useClassPage(studentId: string, sectionId: string) {
  const api = useApi();
  return useQuery(api.gradebook.classPage.queryOptions({ input: { studentId, sectionId } }));
}

export function useGradeTrend(studentId: string) {
  const api = useApi();
  return useQuery(api.gradebook.trend.queryOptions({ input: { studentId } }));
}

export function useTodo(studentId: string) {
  const api = useApi();
  return useQuery(api.assignments.todo.queryOptions({ input: { studentId } }));
}

/** Saves one score, then refreshes the averages and the class overview. `onError` gets why, and the score sent. */
export function useSetResult({
  onError,
}: {
  onError: (kind: ErrorKind, input: SetResultInput) => void;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.gradebook.setResult.mutationOptions({
      onError: (error, input) => onError(errorKind(error), input),
      // A queued score resolves to undefined: refreshing now would show the server without it.
      onSuccess: (result) =>
        result &&
        Promise.all([
          queryClient.invalidateQueries({ queryKey: api.gradebook.key() }),
          queryClient.invalidateQueries({ queryKey: api.assignments.key() }),
        ]),
    }),
  );
}

/** Sets or clears a student's final grade, then refreshes the gradebook. */
export function useSetFinalGrade({ onError }: { onError: (kind: ErrorKind) => void }) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.gradebook.setFinalGrade.mutationOptions({
      onError: (error) => onError(errorKind(error)),
      onSuccess: () => queryClient.invalidateQueries({ queryKey: api.gradebook.key() }),
    }),
  );
}

/** A class's grading rules, to change them. Asked afresh each time the editor opens. */
export function useGradingRules(sectionId: string) {
  const api = useApi();
  return useQuery({
    ...api.gradebook.gradingRules.queryOptions({ input: { sectionId } }),
    gcTime: 0,
  });
}

/** Saves a class's categories and rules, then refreshes every grade and the lists that offer the categories. */
export function useSetGradingRules() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.gradebook.setGradingRules.mutationOptions({
      // Before the refusal shows: what a save does to closed quarters may be what changed (issue 893).
      onError: (error, { sectionId }) =>
        changedVersion(error) === undefined
          ? undefined
          : queryClient.invalidateQueries({
              queryKey: api.gradebook.gradingRules.key({ input: { sectionId } }),
            }),
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: api.gradebook.key() });
        void queryClient.invalidateQueries({ queryKey: api.assignments.key() });
      },
    }),
  );
}

/** The class's rules as stored now. */
export function useLoadGradingRules(sectionId: string) {
  const api = useApi();
  const queryClient = useQueryClient();
  return () =>
    readNow(queryClient, api.gradebook.gradingRules.queryOptions({ input: { sectionId } }));
}
