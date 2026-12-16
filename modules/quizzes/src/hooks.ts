// The only file in this module that talks to the API (ADR 0002).
import { useCallback, useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  mayInClass,
  PersonId,
  QUIZ_LOG_LIMIT,
  QuizLogEvent,
  type SectionId,
} from "@school-os/contract";
import { useApi } from "@school-os/contract/react";
import { deviceStorage, readDraft, saveDraft, type DraftStorage } from "@school-os/ui/lib/drafts";

/** The quiz with its answers, for the class's staff. Null before it has questions. */
export function useQuiz(assignmentId: string) {
  const api = useApi();
  return useQuery(api.quizzes.get.queryOptions({ input: { assignmentId } }));
}

/** May the viewer change grades, and so edit this page, in this class? */
export function useMayEdit(sectionId: string) {
  const api = useApi();
  const person = useQuery(api.core.me.queryOptions()).data?.person;
  const sections = useQuery(api.core.sections.queryOptions({ input: {} }));
  const section = sections.data?.find((s) => s.id === sectionId);
  return !!person && !!section && mayInClass(person, section, "changeGrades");
}

/** Per question, how the class did, from each student's latest attempt (issue 200). */
export function useQuizStats(assignmentId: string) {
  const api = useApi();
  return useQuery(api.quizzes.stats.queryOptions({ input: { assignmentId } }));
}

/** The class's students, to pick whom an accommodation is for. */
export function useClassRoster(sectionId: SectionId) {
  const api = useApi();
  return useQuery(api.core.roster.queryOptions({ input: { sectionId } }));
}

/** The quiz as a student sees it, and their attempts. */
export function useQuizAttempts(assignmentId: string, studentId: string | undefined) {
  const api = useApi();
  return useQuery(
    api.quizzes.take.queryOptions({
      input: { assignmentId, ...(studentId && { studentId: PersonId.parse(studentId) }) },
    }),
  );
}

/** A quiz's questions change its points; an attempt changes the result. Both show elsewhere. */
function useRefresh() {
  const api = useApi();
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: api.quizzes.key() }),
      queryClient.invalidateQueries({ queryKey: api.assignments.key() }),
      queryClient.invalidateQueries({ queryKey: api.gradebook.key() }),
    ]);
}

export function useSaveQuiz() {
  const api = useApi();
  return useMutation(api.quizzes.save.mutationOptions({ onSuccess: useRefresh() }));
}

/** Starts an attempt, or carries on the started one; the quiz view then shows it. */
export function useStartQuiz() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.quizzes.start.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: api.quizzes.key() }),
    }),
  );
}

/** The teacher's points for an attempt's essays; the score may then count. */
export function useMarkQuiz() {
  const api = useApi();
  return useMutation(api.quizzes.mark.mutationOptions({ onSuccess: useRefresh() }));
}

/** Entries waiting on this device for the server. Anything unreadable counts as none. */
export function readUnsent(storage: DraftStorage | undefined, key: string): QuizLogEvent[] {
  const text = readDraft(storage, key);
  if (!text) return [];
  try {
    const raw: unknown = JSON.parse(text);
    const parsed = QuizLogEvent.array().safeParse(raw);
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

const writeUnsent = (
  storage: DraftStorage | undefined,
  key: string,
  events: readonly QuizLogEvent[],
) => saveDraft(storage, key, events.length > 0 ? JSON.stringify(events) : "");

/**
 * A started attempt's leave-tab log (issue 308). Each entry waits on the device, scoped to this
 * attempt, until the server has it, so a reload or a dropped connection never loses it. Unsent
 * entries go again with the next entry, on reconnecting, and with the hand-in (`unsent`).
 */
export function useQuizLeaveLog(assignmentId: string, startedAt: string) {
  const api = useApi();
  const { mutateAsync } = useMutation(api.quizzes.log.mutationOptions());
  const key = `quiz-log:${assignmentId}:${startedAt}`;

  const flush = useCallback(() => {
    const sending = readUnsent(deviceStorage(), key).slice(0, QUIZ_LOG_LIMIT);
    if (sending.length === 0) return;
    const sent = new Set(sending.map((e) => e.id));
    // A failed send leaves the entries on the device for the next try; the server keeps each id once.
    mutateAsync({ assignmentId, events: sending }).then(
      () =>
        writeUnsent(
          deviceStorage(),
          key,
          readUnsent(deviceStorage(), key).filter((e) => !sent.has(e.id)),
        ),
      () => {},
    );
  }, [assignmentId, key, mutateAsync]);

  useEffect(() => {
    flush();
    window.addEventListener("online", flush);
    return () => window.removeEventListener("online", flush);
  }, [flush]);

  const note = useCallback(
    (kind: QuizLogEvent["kind"]) => {
      const event = { id: crypto.randomUUID(), kind, at: new Date().toISOString() };
      writeUnsent(deviceStorage(), key, [...readUnsent(deviceStorage(), key), event]);
      flush();
    },
    [key, flush],
  );
  return {
    note,
    unsent: () => readUnsent(deviceStorage(), key),
    /** After the hand-in: the server has every entry. */
    clear: () => writeUnsent(deviceStorage(), key, []),
  };
}

export function useSubmitQuiz() {
  const api = useApi();
  return useMutation(api.quizzes.submit.mutationOptions({ onSuccess: useRefresh() }));
}
