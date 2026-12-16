// Importing a teacher's own Google Classroom class into a section (issues 22 and 132). One adapter per outside
// system: each server reads Classroom through a `ClassroomSource` (Google's API, or generated data in
// development and tests) and plans the run here, so both servers import the same way. A run only
// writes `RecordOp`s, the same ones the CSV grades import uses.
import * as z from "zod";
import { type ImportProblem, normalizeEmail } from "./import.ts";
import {
  gradeWindow,
  keptScore,
  type RecordOp,
  type RecordsPlan,
  type RecordsState,
} from "./import-records.ts";
import { hasRole, PersonId, type SectionId } from "./schemas.ts";

/** Read-only access: the class, its roster with emails, and its coursework with grades. */
export const CLASSROOM_SCOPES = [
  "https://www.googleapis.com/auth/classroom.courses.readonly",
  "https://www.googleapis.com/auth/classroom.rosters.readonly",
  "https://www.googleapis.com/auth/classroom.profile.emails",
  "https://www.googleapis.com/auth/classroom.coursework.students.readonly",
] as const;

export type ClassroomCourse = { id: string; name: string; section?: string | undefined };

/** Everything one import reads from a class, read whole before anything is planned. */
export type ClassroomClass = {
  course: ClassroomCourse;
  students: { userId: string; givenName: string; familyName: string; email?: string | undefined }[];
  categories: { id: string; name: string }[];
  gradingPeriods: { id: string; startsOn: string; endsOn: string }[];
  coursework: {
    id: string;
    title: string;
    /** Absent for ungraded work. */
    maxPoints?: number | undefined;
    dueOn?: string | undefined;
    createdOn: string;
    categoryId?: string | undefined;
    gradingPeriodId?: string | undefined;
  }[];
  /** A student's draft and returned grade on one piece of work. */
  grades: {
    courseworkId: string;
    userId: string;
    draft?: number | undefined;
    returned?: number | undefined;
  }[];
};

/** Why Classroom can't be read. A failed or partial read never imports. */
export type ClassroomProblem =
  | { kind: "unavailable" }
  | { kind: "notConnected" }
  | { kind: "missingScopes"; missing: string[] }
  | { kind: "expired" }
  | { kind: "refused" }
  | { kind: "readFailed" };

export class ClassroomError extends Error {
  readonly problem: ClassroomProblem;
  constructor(problem: ClassroomProblem) {
    super(`Classroom: ${problem.kind}`);
    this.problem = problem;
  }
}

/** One adapter per outside system. Each method reads everything or throws a `ClassroomError`. */
export type ClassroomSource = {
  /** The classes the signed-in person teaches in Classroom. */
  courses(): Promise<ClassroomCourse[]>;
  read(courseId: string): Promise<ClassroomClass>;
};

/**
 * The teacher's answers about what school-os doesn't know: add or leave out a Classroom student, and
 * file a Classroom category (`categoryId` "none" for work without one) under a class category or leave its work out.
 */
export const ClassroomDecision = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("student"),
    userId: z.string().max(300),
    choice: z.enum(["create", "skip"]),
  }),
  z.object({ kind: z.literal("skipCategory"), categoryId: z.string().max(300) }),
  z.object({
    kind: z.literal("mapCategory"),
    categoryId: z.string().max(300),
    to: z.string().max(300),
  }),
]);
export type ClassroomDecision = z.infer<typeof ClassroomDecision>;
export const ClassroomDecisions = z.array(ClassroomDecision).max(2000);
export type ClassroomDecisions = z.infer<typeof ClassroomDecisions>;

export type ClassroomPlan = RecordsPlan & {
  /** Only the office or a principal creates people; a teacher's run lists unmatched students for the office (issue 284). */
  createsPeople: boolean;
  unmatchedStudents: { userId: string; name: string; email?: string | undefined }[];
  unmatchedCategories: { id: string; name: string }[];
  /** The section's own categories, to choose from for an unmatched one. */
  sectionCategories: { id: string; name: string }[];
  /** Students and categories still waiting for a decision; the import refuses until it's 0. */
  undecided: number;
};

const NONE = "none";

/** Works out what importing this class into the section will do, changing nothing. */
export function planClassroom(
  cls: ClassroomClass,
  sectionId: SectionId,
  state: RecordsState,
  decisions: ClassroomDecisions,
  by: { createsPeople: boolean },
): ClassroomPlan {
  const { createsPeople } = by;
  const plan: ClassroomPlan = {
    createsPeople,
    changes: [],
    rowsSkipped: [],
    ops: [],
    unmatchedStudents: [],
    unmatchedCategories: [],
    sectionCategories: [],
    undecided: 0,
  };
  const section = state.sections.find((s) => s.id === sectionId);
  if (!section) return { ...plan, fileProblem: { line: 0, code: "unknownSection" } };
  const refOf = (kind: "person" | "lineItem", sourceId: string) =>
    state.refs.find((r) => r.kind === kind && r.source === "classroom" && r.sourceId === sourceId)
      ?.recordId;
  const skip = (code: ImportProblem, detail: string) =>
    plan.rowsSkipped.push({ line: 0, code, detail });
  const change = (c: Omit<RecordsPlan["changes"][number], "line">) =>
    plan.changes.push({ line: 0, ...c });
  const studentChoice = new Map<string, "create" | "skip">();
  /** A section category ID, or "skip". */
  const categoryChoice = new Map<string, string>();
  for (const d of decisions) {
    switch (d.kind) {
      case "student":
        studentChoice.set(d.userId, d.choice);
        break;
      case "skipCategory":
        categoryChoice.set(d.categoryId, "skip");
        break;
      case "mapCategory":
        categoryChoice.set(d.categoryId, d.to);
        break;
    }
  }

  // Students: an earlier run's, then by Google email; the rest wait for "create" or "skip", or, in a
  // teacher's run, are left for the office to add.
  const studentIds = new Map<string, PersonId>();
  for (const s of cls.students) {
    const name = `${s.givenName} ${s.familyName}`.trim();
    const email = normalizeEmail(s.email);
    const known =
      state.people.find((p) => p.id === refOf("person", s.userId)) ??
      (email
        ? state.people.find((p) => hasRole(p, "student") && normalizeEmail(p.email) === email)
        : undefined);
    let id = known?.id;
    if (!known) {
      const decision = studentChoice.get(s.userId);
      plan.unmatchedStudents.push({ userId: s.userId, name, ...(email ? { email } : {}) });
      if (!createsPeople) {
        change({ record: "student", action: "skip", name, reason: "askOffice" });
        continue;
      }
      if (decision !== "create") {
        if (decision === "skip")
          change({ record: "student", action: "skip", name, reason: "notInSchool" });
        else plan.undecided++;
        continue;
      }
      id = PersonId.parse(`p-gc-${s.userId}`);
      plan.ops.push({
        op: "createStudent",
        id,
        sourceId: s.userId,
        person: {
          givenName: s.givenName,
          familyName: s.familyName,
          ...(email ? { email } : {}),
          gradeLevel: section.gradeLevel,
        },
      });
      change({ record: "student", action: "create", name });
    }
    if (!id) continue;
    studentIds.set(s.userId, id);
    const enrolled = state.enrolments.some((e) => e.sectionId === section.id && e.studentId === id);
    if (!enrolled) {
      plan.ops.push({ op: "enrol", sectionId: section.id, studentId: id, startsOn: state.today });
      change({ record: "enrolment", action: "create", name: `${name} · ${section.courseName}` });
    }
  }

  // Categories: by name in this class, else as the teacher chose.
  const sectionCategories = state.categories.filter((c) => c.sectionId === section.id);
  plan.sectionCategories = sectionCategories.map((c) => ({ id: c.id, name: c.name }));
  // A category ID, or "skip".
  const categoryOf = new Map<string, string>();
  const used = new Set(cls.coursework.filter((w) => w.maxPoints).map((w) => w.categoryId ?? NONE));
  for (const key of used) {
    const name = cls.categories.find((c) => c.id === key)?.name;
    const match =
      name && sectionCategories.find((c) => c.name.toLowerCase() === name.toLowerCase());
    if (match) {
      categoryOf.set(key, match.id);
      continue;
    }
    plan.unmatchedCategories.push({ id: key, name: name ?? "" });
    const decision = categoryChoice.get(key);
    if (decision === "skip" || sectionCategories.some((c) => c.id === decision))
      categoryOf.set(key, decision ?? "skip");
    else plan.undecided++;
  }

  for (const w of cls.coursework) {
    if (!w.maxPoints) {
      skip("ungraded", w.title);
      continue;
    }
    const categoryId = categoryOf.get(w.categoryId ?? NONE);
    if (categoryId === undefined) continue;
    if (categoryId === "skip") {
      skip("categorySkipped", w.title);
      continue;
    }
    // Work without a due date falls in its Classroom grading period, else on the day it was set.
    const period = cls.gradingPeriods.find((p) => p.id === w.gradingPeriodId);
    const due = w.dueOn ?? period?.endsOn ?? w.createdOn;
    // Only the current school year imports for the pilot (#22).
    const window = gradeWindow(state, due);
    if (window === "outsideYear") {
      skip("outsideYear", w.title);
      continue;
    }
    // A period that has ended is closed: its grades import read-only (#22).
    const { closed } = window;
    const sourceId = `${cls.course.id}/${w.id}`;
    const item = {
      sectionId: section.id,
      categoryId,
      title: w.title,
      pointsPossible: w.maxPoints,
      dueAt: `${due}T23:59:00`,
    };
    const itemId = refOf("lineItem", sourceId);
    const known = state.lineItems.find((li) => li.id === itemId);
    // A closed period's points possible stay: changing them would change its read-only grades.
    if (known && closed) item.pointsPossible = known.pointsPossible;
    const differs =
      !known ||
      known.sectionId !== item.sectionId ||
      known.categoryId !== item.categoryId ||
      known.title !== item.title ||
      known.pointsPossible !== item.pointsPossible ||
      known.dueAt !== item.dueAt;
    if (differs) {
      plan.ops.push({ op: "saveLineItem", ...(known ? { id: known.id } : {}), sourceId, item });
      change({ record: "lineItem", action: known ? "update" : "create", name: w.title });
    } else change({ record: "lineItem", action: "skip", name: w.title, reason: "unchanged" });

    for (const g of cls.grades.filter((x) => x.courseworkId === w.id)) {
      const score = g.returned ?? g.draft;
      const studentId = studentIds.get(g.userId);
      if (score === undefined || !studentId) continue;
      const who = cls.students.find((s) => s.userId === g.userId);
      const name = `${who ? `${who.givenName} ${who.familyName}` : g.userId} · ${w.title}`;
      const before = state.results.find(
        (r) => r.lineItemId === itemId && r.studentId === studentId,
      );
      const kept = keptScore(before, { score }, closed);
      if (kept?.reason === "readOnly") {
        skip("readOnly", name);
        continue;
      }
      if (kept) {
        change({ record: "result", action: "skip", name, ...kept });
        continue;
      }
      plan.ops.push({
        op: "grade",
        lineItemSourceId: sourceId,
        studentId,
        score,
        ...(closed ? { readOnly: true as const } : {}),
      } satisfies RecordOp);
      change({
        record: "result",
        action: before ? "update" : "create",
        name,
        ...(closed ? { flag: "readOnly" as const } : {}),
      });
    }
  }
  return plan;
}
