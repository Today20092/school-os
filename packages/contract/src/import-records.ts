// Staff, sections, enrolment and grades CSV imports (#22), used by the server.
// `planRecords` reads a file and says what a run will do; each server only carries out the ops,
// in one transaction, so both servers import the same way.
import {
  type ColumnMapping,
  type ImportFlag,
  type ImportProblem,
  type ImportReason,
  type ImportRef,
  normalizeEmail,
  normalizePhone,
  parseCsv,
  type SkippedRow,
} from "./import.ts";
import type { Category, LineItem, Result } from "./modules/gradebook.ts";
import {
  type Enrolment,
  hasRole,
  type Person,
  type PersonId,
  type Section,
  type SectionId,
} from "./schemas.ts";

/** One template per kind: required columns, then optional ones. */
export const RECORD_TEMPLATES = {
  staff: {
    required: ["staff_id", "given_name", "family_name", "email"],
    optional: ["phone", "title"],
  },
  sections: {
    required: [
      "section_id",
      "course_name",
      "subject",
      "grade_level",
      "room",
      "days",
      "starts_at",
      "ends_at",
    ],
    optional: ["teacher_email"],
  },
  enrolment: { required: ["section_id", "student_id"], optional: ["starts_on"] },
  grades: {
    required: [
      "section_id",
      "student_id",
      "assignment_id",
      "assignment_title",
      "category",
      "points_possible",
      "due_date",
    ],
    optional: ["score", "comment"],
  },
} as const;

export type RecordKind = keyof typeof RECORD_TEMPLATES;

export type RecordChange = {
  line: number;
  record: "staff" | "section" | "enrolment" | "lineItem" | "result" | "student";
  action: "create" | "update" | "skip";
  name: string;
  reason?: ImportReason | undefined;
  flag?: ImportFlag | undefined;
};

type StaffFields = {
  givenName: string;
  familyName: string;
  email: string;
  phone?: string | undefined;
  title?: string | undefined;
};
type SectionFields = Pick<
  Section,
  "courseName" | "subject" | "gradeLevel" | "room" | "days" | "startsAt" | "endsAt"
>;

/** What a run does, in order. A grade names its line item by source ID: the item may be new in this run. */
export type RecordOp =
  | { op: "createStaff"; sourceId: string; person: StaffFields }
  | {
      op: "updateStaff";
      id: PersonId;
      set: Partial<StaffFields>;
      /** Someone already here by email: remember where they came from. Roles come only from the Permissions page (issue 284). */
      link?: { sourceId: string } | undefined;
    }
  | { op: "createSection"; sourceId: string; section: SectionFields; teacherId?: PersonId }
  | { op: "updateSection"; id: SectionId; set: Partial<SectionFields>; teacherId?: PersonId }
  | { op: "enrol"; sectionId: SectionId; studentId: PersonId; startsOn: string }
  /** A Classroom student the teacher chose to add (#22); the ID is made from their Classroom ID. */
  | {
      op: "createStudent";
      id: PersonId;
      sourceId: string;
      person: { givenName: string; familyName: string; email?: string; gradeLevel: number };
    }
  | {
      op: "saveLineItem";
      id?: string;
      sourceId: string;
      item: Pick<LineItem, "sectionId" | "categoryId" | "title" | "pointsPossible" | "dueAt">;
    }
  | {
      op: "grade";
      lineItemSourceId: string;
      studentId: PersonId;
      score: number;
      comment?: string;
      /** Its grading period has ended: teachers can't change it (#22). */
      readOnly?: true;
    };

export type RecordsState = {
  today: string;
  gradingPeriods: { id: string; startsOn: string; endsOn: string }[];
  people: Person[];
  refs: ImportRef[];
  sections: Section[];
  enrolments: Pick<Enrolment, "sectionId" | "studentId">[];
  categories: Category[];
  lineItems: LineItem[];
  results: Result[];
  /** People edited in school-os since their last import: their updates are flagged. */
  edited?: readonly string[];
};

export type RecordsPlan = {
  changes: RecordChange[];
  rowsSkipped: SkippedRow[];
  ops: RecordOp[];
  /** A problem with the whole file (missing columns, empty): nothing imports. */
  fileProblem?: SkippedRow | undefined;
};

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
/** "Mon Wed Fri", "M/W/F"-free spellings: day names or 1 (Monday) to 7. Undefined if any part isn't a day. */
export function parseDays(text: string): number[] | undefined {
  const parts = text
    .toLowerCase()
    .split(/[\s;/,]+/)
    .filter(Boolean);
  const days = parts.map((p) =>
    /^[1-7]$/.test(p) ? Number(p) : DAYS.findIndex((d) => p.startsWith(d)) + 1,
  );
  return days.length && days.every((d) => d > 0)
    ? [...new Set(days)].sort((a, b) => a - b)
    : undefined;
}
/** "08:30" or "8:30" to minutes after midnight. */
export function parseTime(text: string): number | undefined {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!m) return undefined;
  const minutes = Number(m[1]) * 60 + Number(m[2]);
  return Number(m[1]) < 24 && Number(m[2]) < 60 ? minutes : undefined;
}
const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));

/** Rows read through the mapping: `get(field)` is the trimmed cell, "" if absent. */
function readTable(text: string, kind: RecordKind, mapping: ColumnMapping) {
  const [header, ...body] = parseCsv(text);
  if (!header) return { fileProblem: { line: 1, code: "empty" as const }, rows: [] };
  const headers = Object.fromEntries(header.map((h, i) => [h.trim().toLowerCase(), i]));
  const at = (field: string) => headers[(mapping[field] ?? field).trim().toLowerCase()];
  const missing = RECORD_TEMPLATES[kind].required.filter((c) => at(c) === undefined);
  if (missing.length)
    return {
      fileProblem: { line: 1, code: "missingColumns" as const, detail: missing.join(", ") },
      rows: [],
    };
  const rows = body.map((cells, i) => ({
    line: i + 2,
    get: (field: string) => {
      const col = at(field);
      return col === undefined ? "" : (cells[col] ?? "").trim();
    },
  }));
  return { fileProblem: undefined, rows };
}

const fullName = (p: { givenName: string; familyName: string }) =>
  `${p.givenName} ${p.familyName}`.trim();

/** Fields that differ, leaving out empty ones: an update never blanks a field (#22). */
function changed<T extends object>(
  before: { [K in keyof T]?: T[K] | undefined },
  after: Partial<T>,
): Partial<T> {
  const out: Partial<T> = {};
  for (const key in after) {
    const v = after[key];
    if (v === undefined || v === "") continue;
    if (JSON.stringify(before[key]) !== JSON.stringify(v)) out[key] = v;
  }
  return out;
}

/** A score a teacher typed here, or changed after it was imported: a re-run keeps it. */
export const editedHere = (r: Result | undefined) =>
  r?.score !== null && r?.score !== undefined && (!r.imported || r.score !== r.imported.score);

/**
 * Where a grade due on `due` lands. The school has no school-year record, so the year is 1 August to
 * 31 July (a US school year), and only grading periods that overlap the year holding today count.
 * "outsideYear" when no such period holds the day; otherwise whether that period has ended (closed).
 */
export function gradeWindow(
  state: Pick<RecordsState, "today" | "gradingPeriods">,
  due: string,
): "outsideYear" | { closed: boolean } {
  const y = Number(state.today.slice(0, 4)) - (state.today.slice(5) < "08-01" ? 1 : 0);
  const [start, end] = [`${y}-08-01`, `${y + 1}-07-31`];
  const period = state.gradingPeriods.find(
    (p) => p.startsOn <= end && p.endsOn >= start && p.startsOn <= due && due <= p.endsOn,
  );
  return period ? { closed: period.endsOn < state.today } : "outsideYear";
}

/**
 * Why a re-run leaves a score already here alone, if it does: the same score; a closed period's grade,
 * which stays read-only; or a teacher's own score, flagged so the preview points it out.
 */
export function keptScore(
  before: Result | undefined,
  next: { score: number; comment?: string | undefined },
  closed: boolean,
): { reason: "readOnly" } | { reason: "unchanged" | "editedHere"; flag?: ImportFlag } | undefined {
  if (before?.score === next.score && (!next.comment || before.comment === next.comment))
    return { reason: "unchanged" };
  if (before && (before.readOnly || closed)) return { reason: "readOnly" };
  if (editedHere(before)) return { reason: "editedHere", flag: "editedSinceImport" };
  return undefined;
}

/** Reads the file and works out what importing it will do, changing nothing. */
export function planRecords(
  kind: RecordKind,
  text: string,
  state: RecordsState,
  mapping: ColumnMapping = {},
): RecordsPlan {
  const plan: RecordsPlan = { changes: [], rowsSkipped: [], ops: [] };
  const { fileProblem, rows } = readTable(text, kind, mapping);
  if (fileProblem) return { ...plan, fileProblem };
  const skip = (line: number, code: ImportProblem, detail?: string) =>
    plan.rowsSkipped.push({ line, code, ...(detail ? { detail } : {}) });
  const refOf = (refKind: ImportRef["kind"], sourceId: string) =>
    state.refs.find((r) => r.kind === refKind && r.source === "csv" && r.sourceId === sourceId)
      ?.recordId;
  const personOf = (sourceId: string) =>
    state.people.find((p) => p.id === refOf("person", sourceId));
  // A class made in school-os has no source ID: its own ID works too.
  const sectionOf = (sourceId: string) =>
    state.sections.find((s) => s.id === (refOf("section", sourceId) ?? sourceId));
  const required = RECORD_TEMPLATES[kind].required;
  const assignments = new Set<string>();
  /** One person per email: a second staff row with the same address waits for a person. */
  const emails = new Set<string>();

  for (const row of rows) {
    const { line, get } = row;
    const blank = required.find((f) => !get(f));
    if (blank) {
      skip(line, "required", blank);
      continue;
    }
    switch (kind) {
      case "staff": {
        const email = normalizeEmail(get("email")) ?? "";
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          skip(line, "badEmail", get("email"));
          continue;
        }
        const fields: StaffFields = {
          givenName: get("given_name"),
          familyName: get("family_name"),
          email,
          ...(normalizePhone(get("phone")) ? { phone: normalizePhone(get("phone")) } : {}),
          ...(get("title") ? { title: get("title") } : {}),
        };
        const name = fullName(fields);
        const sourceId = get("staff_id");
        if (emails.has(email)) {
          skip(line, "emailTaken", email);
          continue;
        }
        emails.add(email);
        const byEmail = state.people.find((p) => normalizeEmail(p.email) === email);
        const known = personOf(sourceId);
        // Someone already here with this email and first name is the same person (a teacher who is
        // also a parent); with another name, it's a typo or a shared address, so a person decides.
        const same =
          known ??
          (byEmail && byEmail.givenName.toLowerCase() === fields.givenName.toLowerCase()
            ? byEmail
            : undefined);
        if (byEmail && byEmail !== same) {
          skip(line, "emailTaken", email);
          continue;
        }
        if (!same) {
          plan.ops.push({ op: "createStaff", sourceId, person: fields });
          plan.changes.push({ line, record: "staff", action: "create", name });
          continue;
        }
        const set = changed<StaffFields>(
          {
            givenName: same.givenName,
            familyName: same.familyName,
            email: normalizeEmail(same.email),
            phone: normalizePhone(same.phone),
            title: same.title,
          },
          fields,
        );
        const link = known ? undefined : { sourceId };
        if (!Object.keys(set).length && !link) {
          plan.changes.push({ line, record: "staff", action: "skip", name, reason: "unchanged" });
          continue;
        }
        plan.ops.push({ op: "updateStaff", id: same.id, set, ...(link ? { link } : {}) });
        plan.changes.push({
          line,
          record: "staff",
          action: "update",
          name,
          ...(state.edited?.includes(same.id) ? { flag: "editedSinceImport" as const } : {}),
        });
        continue;
      }
      case "sections": {
        const days = parseDays(get("days"));
        const startsAt = parseTime(get("starts_at"));
        const endsAt = parseTime(get("ends_at"));
        const grade = get("grade_level").toUpperCase();
        const gradeLevel = grade === "K" ? 0 : Number(grade);
        if (!Number.isInteger(gradeLevel) || gradeLevel < 0 || gradeLevel > 12) {
          skip(line, "badGrade", get("grade_level"));
          continue;
        }
        if (!days) {
          skip(line, "badDays", get("days"));
          continue;
        }
        if (startsAt === undefined || endsAt === undefined || endsAt <= startsAt) {
          skip(line, "badTime", `${get("starts_at")}–${get("ends_at")}`);
          continue;
        }
        let teacherId: PersonId | undefined;
        if (get("teacher_email")) {
          const teacher = state.people.find(
            (p) => normalizeEmail(p.email) === normalizeEmail(get("teacher_email")),
          );
          if (!teacher) {
            skip(line, "unknownTeacher", get("teacher_email"));
            continue;
          }
          // Staff an import added have no role until the principal gives them the teacher role (issue 284).
          if (!hasRole(teacher, "teacher")) {
            skip(line, "noTeacherRole", get("teacher_email"));
            continue;
          }
          teacherId = teacher.id;
        }
        const section: SectionFields = {
          courseName: get("course_name"),
          subject: get("subject"),
          gradeLevel,
          room: get("room"),
          days,
          startsAt,
          endsAt,
        };
        const sourceId = get("section_id");
        const known = state.sections.find((s) => s.id === refOf("section", sourceId));
        if (!known) {
          plan.ops.push({
            op: "createSection",
            sourceId,
            section,
            ...(teacherId ? { teacherId } : {}),
          });
          plan.changes.push({
            line,
            record: "section",
            action: "create",
            name: section.courseName,
          });
          continue;
        }
        const set = changed<SectionFields>(known, section);
        const newTeacher =
          teacherId && !known.teacherIds.includes(teacherId) ? teacherId : undefined;
        if (!Object.keys(set).length && !newTeacher) {
          plan.changes.push({
            line,
            record: "section",
            action: "skip",
            name: section.courseName,
            reason: "unchanged",
          });
          continue;
        }
        plan.ops.push({
          op: "updateSection",
          id: known.id,
          set,
          ...(newTeacher ? { teacherId: newTeacher } : {}),
        });
        plan.changes.push({ line, record: "section", action: "update", name: section.courseName });
        continue;
      }
      case "enrolment": {
        const section = sectionOf(get("section_id"));
        const student = personOf(get("student_id"));
        if (!section) {
          skip(line, "unknownSection", get("section_id"));
          continue;
        }
        if (!student || !hasRole(student, "student")) {
          skip(line, "unknownStudent", get("student_id"));
          continue;
        }
        const startsOn = get("starts_on") || state.today;
        if (!isDate(startsOn)) {
          skip(line, "badDate", startsOn);
          continue;
        }
        const name = `${fullName(student)} · ${section.courseName}`;
        const already =
          state.enrolments.some((e) => e.sectionId === section.id && e.studentId === student.id) ||
          plan.ops.some(
            (o) => o.op === "enrol" && o.sectionId === section.id && o.studentId === student.id,
          );
        if (already) {
          plan.changes.push({
            line,
            record: "enrolment",
            action: "skip",
            name,
            reason: "alreadyEnrolled",
          });
          continue;
        }
        plan.ops.push({ op: "enrol", sectionId: section.id, studentId: student.id, startsOn });
        plan.changes.push({ line, record: "enrolment", action: "create", name });
        continue;
      }
      case "grades": {
        const section = sectionOf(get("section_id"));
        const student = personOf(get("student_id"));
        if (!section) {
          skip(line, "unknownSection", get("section_id"));
          continue;
        }
        if (!student || !hasRole(student, "student")) {
          skip(line, "unknownStudent", get("student_id"));
          continue;
        }
        const category = state.categories.find(
          (c) =>
            c.sectionId === section.id && c.name.toLowerCase() === get("category").toLowerCase(),
        );
        if (!category) {
          skip(line, "noCategory", get("category"));
          continue;
        }
        const pointsPossible = Number(get("points_possible"));
        // "Infinity" parses as a number, and JSON would send it back as null.
        if (!(Number.isFinite(pointsPossible) && pointsPossible > 0)) {
          skip(line, "badPoints", get("points_possible"));
          continue;
        }
        const due = get("due_date");
        if (!isDate(due)) {
          skip(line, "badDate", due);
          continue;
        }
        // Only the current school year imports for the pilot (#22).
        const window = gradeWindow(state, due);
        if (window === "outsideYear") {
          skip(line, "outsideYear", due);
          continue;
        }
        const score = get("score") === "" ? undefined : Number(get("score"));
        if (score !== undefined && !(Number.isFinite(score) && score >= 0)) {
          skip(line, "badScore", get("score"));
          continue;
        }
        const sourceId = `${get("section_id")}/${get("assignment_id")}`;
        const title = get("assignment_title");
        const item = {
          sectionId: section.id,
          categoryId: category.id,
          title,
          pointsPossible,
          dueAt: `${due}T23:59:00`,
        };
        // One line item per assignment: its first row decides, later rows only add scores.
        if (!assignments.has(sourceId)) {
          assignments.add(sourceId);
          const known = state.lineItems.find((li) => li.id === refOf("lineItem", sourceId));
          // A closed period's points possible stay: changing them would change its read-only grades.
          if (known && window.closed) item.pointsPossible = known.pointsPossible;
          const set = known ? changed<typeof item>(known, item) : item;
          if (known && !Object.keys(set).length)
            plan.changes.push({
              line,
              record: "lineItem",
              action: "skip",
              name: title,
              reason: "unchanged",
            });
          else {
            plan.ops.push({
              op: "saveLineItem",
              ...(known ? { id: known.id } : {}),
              sourceId,
              item,
            });
            plan.changes.push({
              line,
              record: "lineItem",
              action: known ? "update" : "create",
              name: title,
            });
          }
        }
        // An empty score leaves any score already here alone.
        if (score === undefined) continue;
        const itemId = refOf("lineItem", sourceId);
        const before = state.results.find(
          (r) => r.lineItemId === itemId && r.studentId === student.id,
        );
        const name = `${fullName(student)} · ${title}`;
        const kept = keptScore(before, { score, comment: get("comment") }, window.closed);
        if (kept?.reason === "readOnly") {
          skip(line, "readOnly", name);
          continue;
        }
        if (kept) {
          plan.changes.push({ line, record: "result", action: "skip", name, ...kept });
          continue;
        }
        // A period that has ended is closed: its grades import read-only (#22).
        const { closed } = window;
        plan.ops.push({
          op: "grade",
          lineItemSourceId: sourceId,
          studentId: student.id,
          score,
          ...(get("comment") ? { comment: get("comment") } : {}),
          ...(closed ? { readOnly: true as const } : {}),
        });
        plan.changes.push({
          line,
          record: "result",
          action: before ? "update" : "create",
          name,
          ...(closed ? { flag: "readOnly" as const } : {}),
        });
        continue;
      }
    }
  }
  return plan;
}
