import * as z from "zod";
import { SafePath } from "../endpoints.ts";
import { apiErrors } from "../errors.ts";
import { ClassroomDecisions } from "../classroom.ts";
import { DECISIONS, IMPORT_PROBLEMS, IMPORT_REASONS } from "../import.ts";
import { api } from "../procedure.ts";
import { SectionId } from "../schemas.ts";

/** The largest import file (owner, 2026-12-10), in UTF-8 bytes. */
export const MAX_IMPORT_BYTES = 20 * 1024 * 1024;
/** Why the preview points a change out: edited in school-os since the last import, or a closed period's grade. */
const Flag = z.enum(["editedSinceImport", "readOnly"]).optional();
const Decisions = z.record(z.string(), z.enum(DECISIONS));
const ImportInput = z.object({
  csv: z
    .string()
    .max(MAX_IMPORT_BYTES)
    .refine((s) => new TextEncoder().encode(s).length <= MAX_IMPORT_BYTES, "Over 20 MB."),
  /** For the audit log. The server never keeps the file itself. */
  fileName: z.string().max(255).optional(),
  /** Template field → the file's column, for files with other column names. */
  mapping: z.record(z.string().max(100), z.string().max(255)).optional(),
});
const Change = z.object({
  line: z.number(),
  record: z.enum(["student", "guardian", "family"]),
  action: z.enum(["create", "update", "skip"]),
  name: z.string(),
  reason: z.enum(IMPORT_REASONS).optional(),
  flag: Flag,
});
const SkippedRow = z.object({
  line: z.number(),
  code: z.enum(IMPORT_PROBLEMS),
  detail: z.string().optional(),
});
const Contact = z.string().optional();
export const ImportPreview = z.object({
  rows: z.array(
    z.object({
      line: z.number(),
      student: z.object({ givenName: z.string(), familyName: z.string(), gradeLevel: z.number() }),
      guardian: z.object({
        givenName: z.string(),
        familyName: z.string(),
        email: Contact,
        phone: Contact,
      }),
    }),
  ),
  problems: z.array(
    z.object({
      line: z.number(),
      level: z.enum(["error", "warning"]),
      code: z.enum(IMPORT_PROBLEMS),
      detail: z.string().optional(),
    }),
  ),
  families: z.array(
    z.object({ key: z.string(), rowLines: z.array(z.number()), matchedBy: z.array(z.string()) }),
  ),
  uncertain: z.array(
    z.object({
      id: z.string(),
      kind: z.enum([
        "sameSurnameNoContact",
        "sharedPhoneDifferentSurnames",
        "possibleDuplicate",
        "guardianOtherChildren",
      ]),
      lines: z.array(z.number()),
      familyKeys: z.array(z.string()),
      detail: z.string(),
    }),
  ),
  /** What the import will do, once every uncertain case has a decision; empty before. */
  changes: z.array(Change),
  rowsSkipped: z.array(SkippedRow),
});
export const ImportReport = z.object({
  studentsAdded: z.number(),
  studentsUpdated: z.number(),
  guardiansAdded: z.number(),
  familiesAdded: z.number(),
  rowsSkipped: z.array(SkippedRow),
});
const RecordsInput = ImportInput.extend({
  kind: z.enum(["staff", "sections", "enrolment", "grades"]),
});
export const RecordsPreview = z.object({
  /** A problem with the whole file, such as missing columns: nothing imports. */
  fileProblem: SkippedRow.optional(),
  changes: z.array(
    z.object({
      line: z.number(),
      record: z.enum(["staff", "section", "enrolment", "lineItem", "result", "student"]),
      action: z.enum(["create", "update", "skip"]),
      name: z.string(),
      reason: z.enum(IMPORT_REASONS).optional(),
      flag: Flag,
    }),
  ),
  rowsSkipped: z.array(SkippedRow),
});
export const RecordsReport = z.object({
  created: z.number(),
  updated: z.number(),
  rowsSkipped: z.array(SkippedRow),
});
/** Why Classroom can't be read (#22); the screen says which permission is missing and offers to reconnect. */
const ClassroomProblem = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("unavailable") }),
  z.object({ kind: z.literal("notConnected") }),
  z.object({ kind: z.literal("missingScopes"), missing: z.array(z.string()) }),
  z.object({ kind: z.literal("expired") }),
  z.object({ kind: z.literal("refused") }),
  z.object({ kind: z.literal("readFailed") }),
]);
const ClassroomFailed = z.object({ kind: z.literal("problem"), problem: ClassroomProblem });
const ClassroomInput = z.object({
  courseId: z.string().min(1).max(200),
  sectionId: SectionId,
  decisions: ClassroomDecisions.optional(),
});
export const ClassroomPreview = RecordsPreview.extend({
  /** False in a teacher's run: unmatched students are listed for the office, not created (issue 284). */
  createsPeople: z.boolean(),
  unmatchedStudents: z.array(
    z.object({ userId: z.string(), name: z.string(), email: z.string().optional() }),
  ),
  unmatchedCategories: z.array(z.object({ id: z.string(), name: z.string() })),
  sectionCategories: z.array(z.object({ id: z.string(), name: z.string() })),
  undecided: z.number(),
});
export type ClassroomPreview = z.infer<typeof ClassroomPreview>;
export type RecordsPreview = z.infer<typeof RecordsPreview>;
export type RecordsReport = z.infer<typeof RecordsReport>;
export type ImportPreview = z.infer<typeof ImportPreview>;
export type ImportReport = z.infer<typeof ImportReport>;

export const importsProcedures = {
  preview: api
    .route({
      method: "POST",
      path: "/imports/preview",
      summary:
        "Read a students-and-families CSV, propose families and, with every decision made, list what the import will create, update and skip. Changes nothing",
    })
    .errors({ FORBIDDEN: {} })
    .input(ImportInput.extend({ decisions: Decisions.optional() }))
    .output(ImportPreview),
  commit: api
    .route({
      method: "POST",
      path: "/imports",
      summary:
        "Add the students and families, or update those a re-run finds by student_id, all or nothing. Refuses while any uncertain case has no decision. Sends no messages",
    })
    .errors({ FORBIDDEN: {}, BAD_REQUEST: apiErrors.BAD_REQUEST })
    .input(ImportInput.extend({ decisions: Decisions }))
    .output(ImportReport),
  previewRecords: api
    .route({
      method: "POST",
      path: "/imports/records/preview",
      summary:
        "Read a staff, sections, enrolment or grades CSV and list what the import will create, update and skip. Changes nothing. Grades: principal only",
    })
    .errors({ FORBIDDEN: {} })
    .input(RecordsInput)
    .output(RecordsPreview),
  commitRecords: api
    .route({
      method: "POST",
      path: "/imports/records",
      summary:
        "Import a staff, sections, enrolment or grades CSV, all or nothing. A re-run updates records it finds by source ID. Sends no messages. Grades: principal only",
    })
    .errors({ FORBIDDEN: {}, BAD_REQUEST: apiErrors.BAD_REQUEST })
    .input(RecordsInput)
    .output(RecordsReport),
  classroomCourses: api
    .route({
      method: "GET",
      path: "/imports/classroom/courses",
      summary:
        "The Google Classroom classes the signed-in person teaches, or why Classroom can't be read. The principal or a teacher with a class",
    })
    .errors({ FORBIDDEN: {} })
    .output(
      z.discriminatedUnion("kind", [
        z.object({
          kind: z.literal("ok"),
          courses: z.array(
            z.object({ id: z.string(), name: z.string(), section: z.string().optional() }),
          ),
        }),
        ClassroomFailed,
      ]),
    ),
  classroomConnect: api
    .route({
      method: "POST",
      path: "/imports/classroom/connect",
      summary:
        "Where to send the browser so the signed-in person gives school-os read-only access to their Classroom classes",
    })
    .errors({ BAD_REQUEST: apiErrors.BAD_REQUEST })
    .input(
      z.object({
        returnTo: SafePath,
      }),
    )
    .output(z.object({ url: z.string() })),
  previewClassroom: api
    .route({
      method: "POST",
      path: "/imports/classroom/preview",
      summary:
        "Read a Classroom class whole and list what importing it into the section will create, update and skip. Changes nothing. The section's teacher or the principal",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(ClassroomInput)
    .output(
      z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("ok"), preview: ClassroomPreview }),
        ClassroomFailed,
      ]),
    ),
  commitClassroom: api
    .route({
      method: "POST",
      path: "/imports/classroom",
      summary:
        "Import a Classroom class's work and grades into the section, all or nothing. Refuses while a student or category has no decision. Sends no messages",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {}, BAD_REQUEST: apiErrors.BAD_REQUEST })
    .input(ClassroomInput)
    .output(
      z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("ok"), report: RecordsReport }),
        ClassroomFailed,
      ]),
    ),
};
