// The only file in this module that talks to the API (ADR 0002).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "@school-os/contract/react";

export function useSectionAttendance(sectionId: string) {
  const api = useApi();
  return useQuery(api.attendance.sectionToday.queryOptions({ input: { sectionId } }));
}

export function useTakeAttendance(options: { onSuccess: () => void; onError: () => void }) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.attendance.take.mutationOptions({
      ...options,
      onSuccess: async () => {
        await queryClient.invalidateQueries({ queryKey: api.attendance.key() });
        options.onSuccess();
      },
    }),
  );
}

/** Records the reason for a mark, or changes it; the server audits it. */
export function useCorrectAttendance(options: { onSuccess: () => void; onError: () => void }) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.attendance.correct.mutationOptions({
      ...options,
      onSuccess: async () => {
        await queryClient.invalidateQueries({ queryKey: api.attendance.key() });
        options.onSuccess();
      },
    }),
  );
}

/** Fetches the daily register between two dates, for the office's export. */
export function useFetchRegister() {
  const api = useApi();
  const queryClient = useQueryClient();
  return (from: string, to: string) =>
    queryClient.fetchQuery(api.attendance.register.queryOptions({ input: { from, to } }));
}
