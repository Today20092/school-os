// The only file in this module that talks to the API (ADR 0002).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { applyMove } from "@school-os/contract";
import { useApi } from "@school-os/contract/react";

export function useMe() {
  const api = useApi();
  return useQuery(api.core.me.queryOptions());
}

/** Projects, the staff who can own or help, and the change log. */
export function useProjects() {
  const api = useApi();
  return useQuery(api.projects.list.queryOptions());
}

/** Every change refetches the list, so order, the log and "changed" stay true. */
function useRefresh() {
  const api = useApi();
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: api.projects.key() });
}

export function useCreateProject() {
  const api = useApi();
  const onSettled = useRefresh();
  return useMutation(api.projects.create.mutationOptions({ onSettled }));
}

export function useUpdateProject() {
  const api = useApi();
  const onSettled = useRefresh();
  return useMutation(api.projects.update.mutationOptions({ onSettled }));
}

export function useDeleteProject() {
  const api = useApi();
  const onSettled = useRefresh();
  return useMutation(api.projects.delete.mutationOptions({ onSettled }));
}

export function useCommentProject() {
  const api = useApi();
  const onSettled = useRefresh();
  return useMutation(api.projects.comment.mutationOptions({ onSettled }));
}

export function useAddStep() {
  const api = useApi();
  const onSettled = useRefresh();
  return useMutation(api.projects.addStep.mutationOptions({ onSettled }));
}

export function useChangeStep() {
  const api = useApi();
  const onSettled = useRefresh();
  return useMutation(api.projects.changeStep.mutationOptions({ onSettled }));
}

export function useDeleteStep() {
  const api = useApi();
  const onSettled = useRefresh();
  return useMutation(api.projects.deleteStep.mutationOptions({ onSettled }));
}

export function useUndoStep() {
  const api = useApi();
  const onSettled = useRefresh();
  return useMutation(api.projects.undoStep.mutationOptions({ onSettled }));
}

/** Moves show at once; a refused move puts the project back. */
export function useMoveProject() {
  const api = useApi();
  const queryClient = useQueryClient();
  const onSettled = useRefresh();
  const queryKey = api.projects.list.queryKey();
  return useMutation(
    api.projects.move.mutationOptions({
      onMutate: async ({ id, stage, position }) => {
        await queryClient.cancelQueries({ queryKey });
        const before = queryClient.getQueryData(queryKey);
        if (before)
          queryClient.setQueryData(queryKey, {
            ...before,
            projects: applyMove(before.projects, id, stage, position ?? Infinity),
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
