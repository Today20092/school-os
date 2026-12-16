// The only file in this module that talks to the API (ADR 0002).
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useApi } from "@school-os/contract/react";

/** Who is signed in, their school and students, and the school's today. */
export function useMe() {
  const api = useApi();
  return useSuspenseQuery(api.core.me.queryOptions()).data;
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

export function useGradeTrend(studentId: string) {
  const api = useApi();
  return useQuery(api.gradebook.trend.queryOptions({ input: { studentId } }));
}

export function useTodo(studentId: string) {
  const api = useApi();
  return useQuery(api.assignments.todo.queryOptions({ input: { studentId } }));
}

/** Saves one score, then refreshes the averages and the class overview. */
export function useSetResult({ onError }: { onError: () => void }) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.gradebook.setResult.mutationOptions({
      onError,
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
export function useSetFinalGrade({ onError }: { onError: () => void }) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.gradebook.setFinalGrade.mutationOptions({
      onError,
      onSuccess: () => queryClient.invalidateQueries({ queryKey: api.gradebook.key() }),
    }),
  );
}

/** Saves a class's late and missing rules and drop-lowest counts, then refreshes every grade. */
export function useSetGradingRules() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.gradebook.setGradingRules.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: api.gradebook.key() }),
    }),
  );
}
