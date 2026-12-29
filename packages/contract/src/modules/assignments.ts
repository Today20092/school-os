import * as z from "zod";
import {
  Assignment,
  AssignmentDraft,
  DueDateInput,
  GradeInput,
  QueueEntry,
  Submission,
  SubmissionDraft,
  SubmissionMode,
} from "../assignments.ts";
import { apiErrors } from "../errors.ts";
import { IsoDateTime } from "../record.ts";
import { BySection, ByStudent, api, id } from "../procedure.ts";
import { Category, LineItem, Result, ScoreAsCounted } from "./gradebook.ts";
import { TaggedStandard } from "./standards.ts";
import { PersonId, Section, SectionId } from "../schemas.ts";

/** One piece of a student's work, with where it stands. */
export const TodoItem = z.object({
  lineItem: LineItem,
  section: Section,
  result: Result.nullable(),
  submission: SubmissionMode,
  /** "overdue" is past due and not turned in. */
  state: z.enum(["overdue", "dueToday", "upcoming", "done"]),
});

export type TodoItem = z.infer<typeof TodoItem>;

export const assignmentsProcedures = {
  todo: api
    .route({
      method: "GET",
      path: "/students/{studentId}/todo",
      summary: "A student's due and overdue work, soonest first",
    })
    .errors({ FORBIDDEN: {} })
    .input(ByStudent)
    .output(z.array(TodoItem)),
  toGrade: api
    .route({
      method: "GET",
      path: "/me/to-grade",
      summary: "Work in the signed-in teacher's classes waiting to be graded",
    })
    .output(z.array(z.object({ lineItem: LineItem, section: Section, waiting: z.number().int() }))),
  list: api
    .route({
      method: "GET",
      path: "/sections/{sectionId}/assignments",
      summary:
        "A class's assignments, newest due first, with how many students turned each in and how many still wait for a score",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(BySection)
    .output(
      z.object({
        categories: z.array(Category),
        students: z.number().int(),
        assignments: z.array(
          z.object({
            assignment: Assignment,
            turnedIn: z.number().int(),
            /** Turned in and due, with no score yet. */
            waiting: z.number().int(),
          }),
        ),
      }),
    ),
  get: api
    .route({
      method: "GET",
      path: "/assignments/{assignmentId}",
      summary:
        "One assignment, with a student's submission and result (the signed-in student by default)",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(z.object({ assignmentId: id, studentId: PersonId.min(1).optional() }))
    .output(
      z.object({
        assignment: Assignment,
        section: Section,
        submission: Submission.nullable(),
        result: Result.nullable(),
        /** The result's score as the average counts it; null without a score to show. */
        counted: ScoreAsCounted.nullable(),
        standards: z.array(TaggedStandard),
      }),
    ),
  save: api
    .route({
      method: "POST",
      path: "/assignments",
      summary: "Create or edit an assignment and its gradebook line item; the class's teachers",
    })
    .errors({ FORBIDDEN: apiErrors.FORBIDDEN, NOT_FOUND: {}, BAD_REQUEST: apiErrors.BAD_REQUEST })
    .input(AssignmentDraft)
    /** With the version it made, for a form that stays open. */
    .output(Assignment.extend({ version: z.string() })),
  submit: api
    .route({
      method: "PUT",
      path: "/assignments/{assignmentId}/submission",
      summary: "Hand in work: the signed-in student, for work handed in online",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {}, BAD_REQUEST: apiErrors.BAD_REQUEST })
    .input(SubmissionDraft)
    .output(z.object({ submission: Submission, result: Result })),
  queue: api
    .route({
      method: "GET",
      path: "/assignments/{assignmentId}/queue",
      summary: "Every student's submission and result, for grading on one screen",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(z.object({ assignmentId: id }))
    .output(
      z.object({
        assignment: Assignment,
        /** Changes with anything the assignment form saves; for the class's staff only. */
        version: z.string(),
        section: Section,
        entries: z.array(QueueEntry),
        standards: z.array(TaggedStandard),
      }),
    ),
  grade: api
    .route({
      method: "PUT",
      path: "/assignments/{assignmentId}/results/{studentId}",
      summary: "Score, comment and status for one student; writes the gradebook result",
    })
    .errors({ FORBIDDEN: apiErrors.FORBIDDEN, NOT_FOUND: {} })
    .input(GradeInput)
    .output(Result),
  setDueDate: api
    .route({
      method: "PUT",
      path: "/assignments/{assignmentId}/due-dates/{studentId}",
      summary:
        "Give one student a different due date, or null for the class's; the class's teachers",
    })
    .errors({ FORBIDDEN: apiErrors.FORBIDDEN, NOT_FOUND: {} })
    .input(DueDateInput)
    .output(z.object({ dueAt: IsoDateTime })),
  setPosted: api
    .route({
      method: "PUT",
      path: "/assignments/{assignmentId}/posted",
      summary: "Post scores and comments to students and parents, or hold them",
    })
    .errors({ FORBIDDEN: apiErrors.FORBIDDEN, NOT_FOUND: {} })
    .input(z.object({ assignmentId: id, posted: z.boolean() }))
    .output(Assignment),
  copy: api
    .route({
      method: "POST",
      path: "/assignments/{assignmentId}/copy",
      summary:
        "Copy an assignment into another class the signed-in teacher teaches, held, without students' own due dates",
    })
    .errors({ FORBIDDEN: apiErrors.FORBIDDEN, NOT_FOUND: {}, BAD_REQUEST: apiErrors.BAD_REQUEST })
    .input(z.object({ assignmentId: id, sectionId: SectionId.min(1) }))
    .output(Assignment),
};
