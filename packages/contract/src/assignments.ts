// Assignments (issue 128): work a teacher sets, students hand in, and the teacher grades. Each
// assignment is a gradebook line item (ADR 0005); its results are the gradebook's results.
import * as z from "zod";
import { type DueDate, LineItem, Result, ResultStatus } from "./modules/gradebook.ts";
import { IsoDateTime } from "./record.ts";
import { Person, PersonId, SectionId, WorkKind } from "./schemas.ts";

const id = z.string().min(1);

/** A file in the school's file storage (POST /files gives the key), or a web link. */
export const WorkAttachment = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("file"),
    key: z.string().min(1).max(200),
    name: z.string().min(1).max(255),
    type: z.string().max(255),
  }),
  z.object({
    kind: z.literal("link"),
    url: z.url({ protocol: /^https?$/ }).max(2000),
  }),
]);

/**
 * How students hand the work in: online here, on paper in class, not at all, by taking a quiz here,
 * or by replying to a graded discussion (issue 196).
 */
export const SubmissionMode = z.enum(["online", "paper", "none", "quiz", "discussion"]);

export const Assignment = z.object({
  /** The line item's description holds the instructions. */
  lineItem: LineItem,
  attachments: z.array(WorkAttachment),
  submission: SubmissionMode,
  /** Held scores and comments stay hidden from students and parents until posted. */
  posted: z.boolean(),
});

export const Submission = z.object({
  lineItemId: id,
  studentId: PersonId.min(1),
  text: z.string(),
  attachments: z.array(WorkAttachment),
  submittedAt: IsoDateTime,
});

/** Create (no id) or edit an assignment. */
export const AssignmentDraft = z.object({
  id: id.optional(),
  sectionId: SectionId.min(1),
  categoryId: id,
  title: z.string().trim().min(1).max(200),
  kind: WorkKind,
  description: z.string().max(10_000),
  dueAt: IsoDateTime,
  pointsPossible: z.number().positive().max(10_000),
  submission: SubmissionMode,
  attachments: z.array(WorkAttachment).max(10),
  /**
   * The day students and parents first see the work (issue 198). Null shows it now; an edit keeps
   * a date already past.
   */
  assignedAt: IsoDateTime.nullable().default(null),
});

/**
 * Work its teacher scheduled for a later day: hidden from students and parents, and from their
 * to-do list, calendar and grades, until that day.
 */
export const isScheduled = (lineItem: { assignedAt: string }, today: string) =>
  lineItem.assignedAt.slice(0, 10) > today;

/** Give one student a date (null goes back to the class's); the class's teachers. */
export const DueDateInput = z.object({
  assignmentId: id,
  studentId: PersonId.min(1),
  dueAt: IsoDateTime.nullable(),
});

/**
 * Students' own due dates: a quiz accommodation's date (issue 201) first, then the teacher's date
 * for that student (issue 197). Pass the result to `dueAtFor`, `countedScore` and `weightedPercent`.
 */
export const ownDueDates = (
  dueDates: readonly DueDate[],
  quizzes: readonly {
    assignmentId: string;
    accommodations: readonly { studentId: PersonId; dueAt: string | null }[];
  }[],
): DueDate[] => [
  ...quizzes.flatMap((q) =>
    q.accommodations.flatMap((a) =>
      a.dueAt ? [{ lineItemId: q.assignmentId, studentId: a.studentId, dueAt: a.dueAt }] : [],
    ),
  ),
  ...dueDates,
];

/**
 * When work is due for one student: their own date (see `ownDueDates`), or the class's. Every read
 * of a due date that concerns one student (to-do, calendar, late marking, late penalty) goes
 * through here.
 */
export const dueAtFor = (
  lineItem: { id: string; dueAt: string },
  studentId: PersonId,
  dueDates: readonly DueDate[],
): string =>
  dueDates.find((d) => d.lineItemId === lineItem.id && d.studentId === studentId)?.dueAt ??
  lineItem.dueAt;

/**
 * A work event on these students' calendar, on each one's own due date (issues 197, 309): one copy
 * per date, with the students it is for, so siblings in one class each see their own day. With no
 * students (staff), the class's event, for everyone. `classToo` keeps the class's own date as well,
 * for a teacher whose child is in the class. The class-date copy keeps the event's id, or else the
 * earliest copy does. Only copies of a split event list their students; without the list, a copy
 * is for everyone it reaches.
 */
export const onOwnDueDates = <E extends { id: string; startsAt: string; endsAt: string }>(
  event: E,
  lineItem: { id: string; dueAt: string },
  studentIds: readonly PersonId[],
  dueDates: readonly DueDate[],
  classToo = false,
): { event: E; studentIds?: PersonId[] }[] => {
  if (!studentIds.length) return [{ event }];
  const classDay = lineItem.dueAt.slice(0, 10);
  const byDay = new Map<string, PersonId[]>(classToo ? [[classDay, []]] : []);
  for (const s of studentIds) {
    const day = dueAtFor(lineItem, s, dueDates).slice(0, 10);
    byDay.set(day, [...(byDay.get(day) ?? []), s]);
  }
  const days = [...byDay].sort(([a], [b]) => a.localeCompare(b));
  const keep = byDay.has(classDay) ? classDay : days[0]?.[0];
  return days.map(([day, ids]) => ({
    event: {
      ...event,
      id: day === keep ? event.id : `${event.id}:${day}`,
      startsAt: day + event.startsAt.slice(10),
      endsAt: day + event.endsAt.slice(10),
    },
    // One copy is for everyone it reaches, so only a split names its students. The class-date
    // copy a teacher keeps (`classToo`) can name none.
    ...(days.length > 1 && { studentIds: ids }),
  }));
};

export const SubmissionDraft = z.object({
  assignmentId: id,
  text: z.string().max(50_000),
  attachments: z.array(WorkAttachment).max(10),
});

export const GradeInput = z.object({
  assignmentId: id,
  studentId: PersonId.min(1),
  score: z.number().min(0).nullable(),
  /** Late, missing or excused; left out, a score marks the work graded. */
  status: ResultStatus.optional(),
  comment: z.string().max(5000).optional(),
});

/** One student in the grading queue. */
export const QueueEntry = z.object({
  student: Person,
  /** When this student's work is due: their own date if the teacher gave one, else the class's. */
  dueAt: IsoDateTime,
  submission: Submission.nullable(),
  result: Result.nullable(),
});

/** What students and parents see of a result while it is held: no score, no comment. */
export const heldResult = (r: z.infer<typeof Result>): z.infer<typeof Result> => {
  const { comment: _comment, ...rest } = r;
  return { ...rest, score: null, status: r.status === "graded" ? "submitted" : r.status };
};

/** Students hand in work online from grade 6 (issue 128); younger students' work comes in on paper. */
export const HANDS_IN_FROM_GRADE = 6;
export const handsInOnline = (student: { gradeLevel?: number | null | undefined }) =>
  (student.gradeLevel ?? 0) >= HANDS_IN_FROM_GRADE;

/**
 * A result after a teacher's edit, the same in the gradebook grid and the grading queue: a score
 * marks the work graded unless a status is given; clearing the score keeps the status; a new score
 * or status stamps `gradedAt`; a comment left out stays as it was, and an empty one clears it.
 */
export function gradeChange(
  before: Pick<z.infer<typeof Result>, "status" | "gradedAt" | "comment"> | null,
  edit: {
    score: number | null;
    status?: z.infer<typeof ResultStatus> | undefined;
    comment?: string | undefined;
  },
  now: string,
) {
  return {
    score: edit.score,
    status: edit.status ?? (edit.score === null ? (before?.status ?? "notSubmitted") : "graded"),
    gradedAt: edit.score !== null || edit.status ? now : (before?.gradedAt ?? null),
    comment: edit.comment === undefined ? (before?.comment ?? null) : edit.comment || null,
  };
}

export type WorkAttachment = z.infer<typeof WorkAttachment>;
export type SubmissionMode = z.infer<typeof SubmissionMode>;
export type Assignment = z.infer<typeof Assignment>;
export type Submission = z.infer<typeof Submission>;
export type AssignmentDraft = z.infer<typeof AssignmentDraft>;
export type SubmissionDraft = z.infer<typeof SubmissionDraft>;
export type GradeInput = z.infer<typeof GradeInput>;
export type QueueEntry = z.infer<typeof QueueEntry>;
