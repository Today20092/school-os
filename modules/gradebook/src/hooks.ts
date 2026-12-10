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
      onSuccess: () =>
        Promise.all([
          queryClient.invalidateQueries({ queryKey: api.gradebook.key() }),
          queryClient.invalidateQueries({ queryKey: api.assignments.key() }),
        ]),
    }),
  );
}
