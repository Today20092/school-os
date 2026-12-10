// Assignments (issue 128): work a teacher sets, students hand in, and the teacher grades. Each
// assignment is a gradebook line item (ADR 0005); its results are the gradebook's results.
import * as z from "zod";
import {
  LineItem,
  Person,
  PersonId,
  Result,
  ResultStatus,
  SectionId,
  WorkKind,
} from "./schemas.ts";

const id = z.string().min(1);
const IsoDateTime = z.string().describe("ISO 8601 date and time");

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

/** How students hand the work in: online here, on paper in class, or not at all. */
export const SubmissionMode = z.enum(["online", "paper", "none"]);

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
});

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
