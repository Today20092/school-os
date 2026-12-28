// The only file in this module that talks to the API (ADR 0002).
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import {
  AttendanceStatus,
  DEFAULT_ABSENCE_REASONS,
  holds,
  SectionId,
  type AttendanceRecord,
  type MyAbsence,
  type Person,
  type PersonId,
} from "@school-os/contract";
import { useTranslation } from "react-i18next";
import {
  useApi,
  useChangesKept,
  usePendingChanges,
  type ApiCache,
} from "@school-os/contract/react";
import { z } from "zod";

/** A class's register, or a group's (issue 511). */
export type RegisterOf = { sectionId: string } | { groupId: string };

/** Whether this person keeps the school's register, so their marks can replace a teacher's. */
export function useKeepsRegister() {
  const api = useApi();
  return holds(useSuspenseQuery(api.core.me.queryOptions()).data.person, "keepRegister");
}

/** Today's register; a group's also says its name and whether it meets today. */
export function useRegister(of: RegisterOf, enabled = true) {
  const api = useApi();
  return useQuery<{
    date: string;
    taken: boolean;
    codes: AttendanceStatus[];
    entries: {
      student: Person;
      status: AttendanceStatus | null;
      ownChild?: true | undefined;
      officeMarks?: true | undefined;
      officeSet?: AttendanceStatus | undefined;
      /**
       * Shown from a save here, not known to be the server's: a default gives way to someone else's
       * mark, and a queued save may be refused. "saving" while that save and its reload run;
       * "unchecked" once another save went out before any reload worked. A reload clears it.
       */
      unconfirmed?: "saving" | "unchecked" | undefined;
    }[];
    name?: string;
    meets?: boolean | undefined;
    noSchool?: boolean | undefined;
  }>({
    ...("groupId" in of
      ? api.attendance.groupToday.queryOptions({ input: of })
      : api.attendance.sectionToday.queryOptions({ input: of })),
    enabled,
  });
}

/** Starts the register's fetch when a link to it is hovered or tapped; Query skips it while fresh. */
export function preloadAttendance({ api, queryClient }: ApiCache, sectionId: string) {
  void queryClient.prefetchQuery(
    api.attendance.sectionToday.queryOptions({ input: { sectionId } }),
  );
}

const isUnconfirmed = (row: object) => "unconfirmed" in row && row.unconfirmed !== undefined;

type Marks = Record<string, AttendanceStatus>;
/** A mark to save, as the contract's `take` and `takeGroup` read it. */
export type NewMark = {
  studentId: PersonId;
  status: AttendanceStatus;
  byDefault?: true;
  seen?: AttendanceStatus[] | undefined;
};
/**
 * Shows the register as taken the moment it is saved; `onSaving` runs in the same update, so the
 * screen never shows the old marks in between. A refused save puts the register back and hands its
 * chosen marks to `onError`, so the screen can keep them. `onSuccess` says how it ended: "queued" is
 * stored on this device, to be sent when the connection returns (ADR 0003), "notKept" is only in this
 * page, and "unchecked" is saved, but the reload failed, so nobody knows what became of the defaults.
 */
export function useTakeAttendance(
  of: RegisterOf,
  options: {
    onSaving: () => void;
    onSuccess: (outcome: "saved" | "changed" | "unchecked" | "queued" | "notKept") => void;
    /** Chosen marks that weren't saved, as someone else had changed those students' marks meanwhile. */
    onChanged: (marks: Marks) => void;
    onError: (marks: Marks) => void;
  },
) {
  const api = useApi();
  const queryClient = useQueryClient();
  const kept = useChangesKept();
  const queryKey =
    "groupId" in of
      ? api.attendance.groupToday.queryKey({ input: of })
      : api.attendance.sectionToday.queryKey({ input: of });
  return useMutation({
    // Both go through the offline queue (ADR 0003); a queued save resolves to undefined.
    mutationFn: ({ date, entries }: { date: string; entries: NewMark[] }) =>
      "groupId" in of
        ? api.attendance.takeGroup.call({ ...of, date, entries })
        : api.attendance.take.call({ ...of, date, entries }),
    onMutate: async ({ date, entries }) => {
      await queryClient.cancelQueries({ queryKey });
      const cached = queryClient.getQueryData(queryKey);
      const before = cached && {
        ...cached,
        entries: cached.entries.map((e) =>
          isUnconfirmed(e) ? { ...e, unconfirmed: "unchecked" as const } : e,
        ),
      };
      if (before?.date === date)
        queryClient.setQueryData(queryKey, {
          ...before,
          taken: true,
          entries: before.entries.map((e) => {
            const mark = entries.find((x) => x.studentId === e.student.id);
            return mark ? { ...e, status: mark.status, unconfirmed: "saving" as const } : e;
          }),
        });
      options.onSaving();
      // A default isn't kept as a choice, or saving again would replace someone else's mark.
      const chosen: Marks = Object.fromEntries(
        entries.flatMap((e) => (e.byDefault ? [] : [[e.studentId, e.status]])),
      );
      return { queryKey, before, chosen };
    },
    onError: (_error, _input, context) => {
      if (context) queryClient.setQueryData(context.queryKey, context.before);
      options.onError(context?.chosen ?? {});
    },
    onSuccess: async (result, { date, entries }) => {
      if (!result) {
        options.onSuccess(kept() ? "queued" : "notKept");
        return;
      }
      const changed = entries.filter((e) => result.changed?.includes(e.studentId));
      if (changed.length)
        options.onChanged(Object.fromEntries(changed.map((e) => [e.studentId, e.status])));
      // The server took every other chosen mark; a default may have given way.
      const chosen = new Set(
        entries.flatMap((e) => (e.byDefault || changed.includes(e) ? [] : [e.studentId])),
      );
      queryClient.setQueryData(queryKey, (now) =>
        now?.date === date
          ? {
              ...now,
              entries: now.entries.map((e) =>
                chosen.has(e.student.id) ? { ...e, unconfirmed: undefined } : e,
              ),
            }
          : now,
      );
      await queryClient.invalidateQueries({ queryKey: api.attendance.key() });
      // A register no longer on screen reloads when it is opened again.
      const query = queryClient.getQueryCache().find({ queryKey });
      const unchecked =
        query?.isActive() && queryClient.getQueryData(queryKey)?.entries.some(isUnconfirmed);
      options.onSuccess(changed.length ? "changed" : unchecked ? "unchecked" : "saved");
    },
  });
}

const PendingTake = z.object({
  sectionId: SectionId.optional(),
  groupId: z.string().optional(),
  date: z.string(),
  entries: z.array(
    z.object({
      studentId: z.string(),
      status: AttendanceStatus,
      byDefault: z.literal(true).optional(),
      seen: z.array(AttendanceStatus).optional(),
    }),
  ),
});
type PendingMark = z.infer<typeof PendingTake>["entries"][number];
/** Marks for a register's day saved on this device and not sent yet, by student; the latest wins. */
export function usePendingMarks(
  of: RegisterOf,
  date: string | undefined,
): Record<string, PendingMark> {
  const marks: Record<string, PendingMark> = {};
  const group = "groupId" in of;
  for (const input of usePendingChanges(group ? "attendance.takeGroup" : "attendance.take")) {
    const take = PendingTake.safeParse(input);
    if (!take.success || take.data.date !== date) continue;
    if ((group ? take.data.groupId : take.data.sectionId) !== (group ? of.groupId : of.sectionId))
      continue;
    for (const e of take.data.entries) marks[e.studentId] = e;
  }
  return marks;
}

/**
 * A save sent late from this device whose marks (`input`, unknown data from storage) stayed as
 * someone else had changed them: which register and day, and whom it was about.
 */
export function useMarksLeft(input: unknown) {
  const api = useApi();
  const take = PendingTake.safeParse(input).data;
  const { sectionId, groupId } = take ?? {};
  const of = groupId ? { groupId } : { sectionId: sectionId ?? "" };
  const register = useRegister(of, Boolean(groupId ?? sectionId)).data;
  const sections = useQuery({
    ...api.core.sections.queryOptions({ input: {} }),
    enabled: Boolean(sectionId),
  });
  if (!take) return undefined;
  return {
    sectionId,
    groupId,
    date: take.date,
    name: register?.name ?? sections.data?.find((s) => s.id === sectionId)?.courseName,
    /** The register opens on today only. */
    opens: register?.date === take.date,
    marks: take.entries.map((e) => ({
      ...e,
      student: register?.entries.find((x) => x.student.id === e.studentId)?.student,
    })),
  };
}

/** Records the reason for a mark, or changes it, never the mark itself; the server audits it. */
export function useSaveReason(options: {
  /** Gets the mark as it is now, which someone may have changed since the page loaded. */
  onSuccess: (now: AttendanceRecord) => void;
  onError: () => void;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.attendance.correct.mutationOptions({
      ...options,
      onSuccess: async (now) => {
        await queryClient.invalidateQueries({ queryKey: api.attendance.key() });
        options.onSuccess(now);
      },
    }),
  );
}

/** Each of these children's absence today, in their order: a member of staff's own. */
export function useMyAbsences(studentIds: string[]) {
  const api = useApi();
  return useQueries({
    queries: studentIds.map((studentId) =>
      api.attendance.myAbsence.queryOptions({ input: { studentId } }),
    ),
  });
}

/** Tells the office why. Nothing shows as sent before the server has it; it isn't queued offline. */
export function useGiveReason() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.attendance.giveReason.mutationOptions({
      // The form says so itself; the general toast would cover its Send button on a phone.
      meta: { reportsItself: true },
      onSuccess: (_, { studentId, date, reason }) => {
        const told = (now: MyAbsence | undefined) =>
          now?.date === date ? { ...now, mine: reason } : now;
        queryClient.setQueryData(api.attendance.myAbsence.queryKey({ input: { studentId } }), told);
        queryClient.setQueryData(
          api.home.parent.queryKey(),
          (home) =>
            home && {
              ...home,
              children: home.children.map((c) =>
                c.studentId === studentId ? { ...c, absence: told(c.absence) } : c,
              ),
            },
        );
        return Promise.all([
          queryClient.invalidateQueries({ queryKey: api.attendance.key() }),
          queryClient.invalidateQueries({ queryKey: api.home.key() }),
        ]);
      },
    }),
  );
}

export function useReasonChoices() {
  const api = useApi();
  return useQuery(api.attendance.reasonChoices.queryOptions());
}

export function useSetReasonChoices() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.attendance.setReasonChoices.mutationOptions({
      onSuccess: (saved) => {
        queryClient.setQueryData(api.attendance.reasonChoices.queryKey(), saved);
        return queryClient.invalidateQueries({ queryKey: api.attendance.key() });
      },
    }),
  );
}

/**
 * A reason in the reader's language: one the school started with is translated, anything else stays as
 * written. `stored` goes back, so the same reason is saved whatever language it was picked in.
 */
export function useReasonWords() {
  const { t } = useTranslation();
  const shown = (reason: string) => {
    const starter = DEFAULT_ABSENCE_REASONS.find((d) => d === reason);
    return starter ? t(`attendance.reasons.${starter}`) : reason;
  };
  return {
    shown,
    stored: (typed: string) => DEFAULT_ABSENCE_REASONS.find((d) => shown(d) === typed) ?? typed,
  };
}

/** Fetches the daily register between two dates, for the office's export. */
export function useFetchRegister() {
  const api = useApi();
  const queryClient = useQueryClient();
  return (from: string, to: string) =>
    queryClient.fetchQuery(api.attendance.register.queryOptions({ input: { from, to } }));
}
