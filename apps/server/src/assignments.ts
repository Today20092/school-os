// Assignments (issue 128): teachers set work, students hand it in, teachers grade it on one screen.
// Each assignment is a gradebook line item and its grades are the gradebook's results (ADR 0005).
// The access rules are access.ts's (docs/privacy.md).
// Line items, results and categories belong to the gradebook (ADR 0005): every write goes through
// gradebook.ts. shortcut: list, queue, todo and toGrade still read those tables directly and both
// modules share one schema; move the reads behind gradebook.ts and split schemas when it pays.
import { ORPCError } from "@orpc/server";
import * as audit from "./audit.ts";
import {
  type Assignment,
  dueAtFor,
  heldResult,
  isScheduled,
  onTodoList,
  Person,
  type PersonId,
  type Submission,
  todoState,
  TURNED_IN,
} from "@school-os/contract";
import { and, asc, desc, eq, gte, inArray, lt, or, type SQL, sql } from "drizzle-orm";
import { can, inForceOn, ownStudentId, sectionIdsOf, authed, type SignedIn } from "./access.ts";
import { addDays, schoolNow } from "./clock.ts";
import { present, sectionOf, sectionsWhere, studentsOn, wasStudentOf } from "./core.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";
import {
  grade,
  lineItemFor,
  recordHandIn,
  resultOf,
  saveLineItem,
  setLineItemPosted,
  toLineItem,
  toResult,
} from "./gradebook.ts";

const os = authed;
/** The newest-due assignments a class list returns. */
export const ASSIGNMENT_LIMIT = 500;

type LineItemRow = typeof t.lineItem.$inferSelect;
export const toAssignment = ({
  attachments,
  submission,
  posted,
  ...li
}: LineItemRow): Assignment => ({
  lineItem: toLineItem(li),
  attachments,
  submission,
  posted,
});
const toSubmission = ({ schoolId: _s, ...s }: typeof t.submission.$inferSelect): Submission => s;

async function submissionOf(db: SchoolDb, lineItemId: string, studentId: PersonId) {
  const [row] = await db
    .select()
    .from(t.submission)
    .where(and(eq(t.submission.lineItemId, lineItemId), eq(t.submission.studentId, studentId)));
  return row ? toSubmission(row) : null;
}

/** Students' own due dates (issue 197), for dueAtFor. */
const dueDatesWhere = (db: SchoolDb, where: SQL | undefined) =>
  db
    .select({
      lineItemId: t.dueDate.lineItemId,
      studentId: t.dueDate.studentId,
      dueAt: t.dueDate.dueAt,
    })
    .from(t.dueDate)
    .where(where);
export const dueDatesOf = (db: SchoolDb, lineItemId: string, studentId?: PersonId) =>
  dueDatesWhere(
    db,
    and(
      eq(t.dueDate.lineItemId, lineItemId),
      studentId ? eq(t.dueDate.studentId, studentId) : undefined,
    ),
  );

/**
 * A student hands work in, now or at `submittedAt`: the newest hand-in replaces the one before, and
 * it is late after their own due date. Runs in the caller's transaction.
 */
export async function handIn(
  tx: SchoolDb,
  row: LineItemRow,
  studentId: PersonId,
  work: Pick<Submission, "text" | "attachments">,
  submittedAt?: string,
) {
  const at = submittedAt ?? (await schoolNow(tx));
  const dueAt = dueAtFor(row, studentId, await dueDatesOf(tx, row.id, studentId));
  const submission = {
    schoolId: row.schoolId,
    lineItemId: row.id,
    studentId,
    ...work,
    submittedAt: at,
  };
  await tx
    .insert(t.submission)
    .values(submission)
    .onConflictDoUpdate({
      target: [t.submission.lineItemId, t.submission.studentId],
      set: { ...work, submittedAt: at },
    });
  const result = await recordHandIn(tx, {
    schoolId: row.schoolId,
    lineItemId: row.id,
    studentId,
    submittedAt: at,
    dueAt,
  });
  return { submission: toSubmission(submission), result };
}

/** A student's due and overdue work, soonest first (assignments.todo, home.student). */
export async function todoFor(context: SignedIn, input: { studentId: PersonId }) {
  const { db } = context;
  const view = await can.studentWork(context, input.studentId);
  const today = context.today;
  const horizon = addDays(today, 14);
  const own = await dueDatesWhere(db, eq(t.dueDate.studentId, input.studentId));
  // From the work itself: a student has no result row until they hand in or are graded.
  const rows = await db
    .select({ result: t.result, item: t.lineItem })
    .from(t.lineItem)
    .leftJoin(
      t.result,
      and(eq(t.result.lineItemId, t.lineItem.id), eq(t.result.studentId, input.studentId)),
    )
    .where(
      and(
        inArray(t.lineItem.sectionId, view.sectionIds),
        // Work scheduled for a later day stays off the to-do list until then (issue 198).
        view.seesHeld ? undefined : lt(t.lineItem.assignedAt, addDays(today, 1)),
        // Only work the filter below can keep: due in the window, or overdue and marked missing.
        or(
          and(gte(t.lineItem.dueAt, today), lt(t.lineItem.dueAt, addDays(horizon, 1))),
          and(lt(t.lineItem.dueAt, today), eq(t.result.status, "missing")),
          // Work this student has their own date for; the filter below reads that date.
          own.length
            ? inArray(
                t.lineItem.id,
                own.map((d) => d.lineItemId),
              )
            : undefined,
        ),
      ),
    );
  const items = rows
    .map(({ result: r, item: row }) => {
      const item = { ...row, dueAt: dueAtFor(row, input.studentId, own) };
      const due = item.dueAt.slice(0, 10);
      const result = r && toResult(r);
      const state = todoState(result, due, today);
      return {
        item,
        result: !result || view.seesHeld || item.posted ? result : heldResult(result),
        state,
        due,
      };
    })
    // Overdue work only when marked missing; otherwise what is due in the next two weeks.
    .filter((x) => onTodoList(x.state, x.result, x.due, today, horizon))
    .sort((a, b) => a.item.dueAt.localeCompare(b.item.dueAt) || a.item.id.localeCompare(b.item.id));
  if (!items.length) return [];
  const sections = new Map(
    (await sectionsWhere(db, [...new Set(items.map((x) => x.item.sectionId))])).map((s) => [
      s.id,
      s,
    ]),
  );
  return items.flatMap(({ item, result, state }) => {
    const section = sections.get(item.sectionId);
    return section ? [{ lineItem: toAssignment(item).lineItem, section, result, state }] : [];
  });
}

/** Work in the viewer's classes waiting to be graded (assignments.toGrade, home.teacher). */
export async function toGradeFor(context: SignedIn) {
  const { db } = context;
  const viewing = context.viewer;
  const today = context.today;
  const ids = await sectionIdsOf(db, viewing.id, "teacher", today);
  if (!ids.length) return [];
  const rows = await db
    .select({ item: t.lineItem, n: sql<number>`count(*)::int` })
    .from(t.lineItem)
    .innerJoin(t.result, eq(t.result.lineItemId, t.lineItem.id))
    .leftJoin(
      t.dueDate,
      and(eq(t.dueDate.lineItemId, t.lineItem.id), eq(t.dueDate.studentId, t.result.studentId)),
    )
    .where(
      and(
        inArray(t.lineItem.sectionId, ids),
        eq(t.result.status, "submitted"),
        // dueAtFor in SQL: each student's own date, or the class's (issue 197).
        sql`left(coalesce(${t.dueDate.dueAt}, ${t.lineItem.dueAt}), 10) <= ${today}`,
      ),
    )
    .groupBy(t.lineItem.id);
  const sections = new Map((await sectionsWhere(db, ids)).map((s) => [s.id, s]));
  return rows
    .sort((a, b) => a.item.dueAt.localeCompare(b.item.dueAt) || a.item.id.localeCompare(b.item.id))
    .flatMap(({ item, n }) => {
      const section = sections.get(item.sectionId);
      return section ? [{ lineItem: toAssignment(item).lineItem, section, waiting: n }] : [];
    });
}

export const assignments = {
  list: os.assignments.list.handler(async ({ context, input }) => {
    const { db } = context;
    await sectionOf(db, input.sectionId);
    await can.readAssignments(context, input.sectionId);
    const today = context.today;
    const enrolled = and(
      eq(t.sectionMember.sectionId, input.sectionId),
      eq(t.sectionMember.kind, "student"),
      inForceOn(t.sectionMember.startsOn, t.sectionMember.endsOn, today),
    );
    const [categories, items, [students], counts] = await Promise.all([
      db
        .select()
        .from(t.category)
        .where(eq(t.category.sectionId, input.sectionId))
        .orderBy(asc(t.category.id)),
      db
        .select()
        .from(t.lineItem)
        .where(eq(t.lineItem.sectionId, input.sectionId))
        .orderBy(desc(t.lineItem.dueAt), desc(t.lineItem.id))
        // shortcut: a class's oldest work drops off past this; add paging if a class ever gets there.
        .limit(ASSIGNMENT_LIMIT),
      db
        .select({ n: sql<number>`count(*)::int` })
        .from(t.sectionMember)
        .where(enrolled),
      // Only students on today's register count, so "turned in" never exceeds the class size.
      db
        .select({ id: t.result.lineItemId, n: sql<number>`count(*)::int` })
        .from(t.result)
        .innerJoin(t.lineItem, eq(t.lineItem.id, t.result.lineItemId))
        .innerJoin(t.sectionMember, and(eq(t.sectionMember.personId, t.result.studentId), enrolled))
        .where(
          and(eq(t.lineItem.sectionId, input.sectionId), inArray(t.result.status, [...TURNED_IN])),
        )
        .groupBy(t.result.lineItemId),
    ]);
    const done = new Map(counts.map((c) => [c.id, c.n]));
    return {
      categories,
      students: students?.n ?? 0,
      assignments: items.map((row) => ({
        assignment: toAssignment(row),
        turnedIn: done.get(row.id) ?? 0,
      })),
    };
  }),

  get: os.assignments.get.handler(async ({ context, input }) => {
    const { db } = context;
    const viewing = context.viewer;
    const row = await lineItemFor(db, input.assignmentId);
    const section = await sectionOf(db, row.sectionId);
    const assignment = toAssignment(row);
    const studentId = input.studentId ?? ownStudentId(viewing);
    if (!studentId) {
      await can.readWork(context, section.id);
      return { assignment, section, submission: null, result: null };
    }
    const view = await can.studentWork(context, studentId);
    if (!(await wasStudentOf(db, section.id, studentId))) throw new ORPCError("NOT_FOUND");
    if (!view.sectionIds.includes(section.id)) throw new ORPCError("FORBIDDEN");
    // Work scheduled for a later day stays hidden from students and parents (issue 198).
    if (!view.seesHeld && isScheduled(row, context.today)) throw new ORPCError("NOT_FOUND");
    const result = await resultOf(db, row.id, studentId);
    const dueAt = dueAtFor(row, studentId, await dueDatesOf(db, row.id, studentId));
    return {
      assignment: { ...assignment, lineItem: { ...assignment.lineItem, dueAt } },
      section,
      submission: await submissionOf(db, row.id, studentId),
      result: result && !view.seesHeld && !assignment.posted ? heldResult(result) : result,
    };
  }),

  save: os.assignments.save.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    await sectionOf(db, input.sectionId);
    await can.gradeWork(context, input.sectionId);
    const { description, assignedAt: scheduled, ...fields } = input;
    // Null shows it now: a date already past stays, a later one becomes now.
    const existing = input.id && !scheduled ? await lineItemFor(db, input.id) : undefined;
    const assignedAt =
      scheduled ??
      (existing && !isScheduled(existing, context.today)
        ? existing.assignedAt
        : await schoolNow(db));
    const row = await saveLineItem(
      db,
      schoolId,
      { ...fields, description: description || null, assignedAt },
      // New work starts held, so the teacher posts scores when the whole class is graded.
      { assignedAt, source: "assignments", posted: false },
    );
    return toAssignment(row);
  }),

  submit: os.assignments.submit.handler(async ({ context, input }) => {
    const { db } = context;
    const viewing = context.viewer;
    const row = await lineItemFor(db, input.assignmentId);
    await can.handIn(context, row.sectionId);
    if (isScheduled(row, context.today)) throw new ORPCError("NOT_FOUND");
    if (row.submission !== "online")
      throw new ORPCError("BAD_REQUEST", { message: "This work is not handed in online." });
    const { submission, result } = await db.transaction((tx) =>
      handIn(tx, row, viewing.id, { text: input.text, attachments: input.attachments }),
    );
    return { submission, result: row.posted ? result : heldResult(result) };
  }),

  queue: os.assignments.queue.handler(async ({ context, input }) => {
    const { db } = context;
    const row = await lineItemFor(db, input.assignmentId);
    await can.readWork(context, row.sectionId);
    const section = await sectionOf(db, row.sectionId);
    const students = await studentsOn(db, section.id, context.today);
    const [results, submissions, dueDates] = await Promise.all([
      db.select().from(t.result).where(eq(t.result.lineItemId, row.id)),
      db.select().from(t.submission).where(eq(t.submission.lineItemId, row.id)),
      dueDatesOf(db, row.id),
    ]);
    const entries = students
      .map((s) => Person.parse(present(s)))
      .sort((a, b) => a.familyName.localeCompare(b.familyName))
      .map((student) => {
        const r = results.find((x) => x.studentId === student.id);
        const s = submissions.find((x) => x.studentId === student.id);
        return {
          student,
          dueAt: dueAtFor(row, student.id, dueDates),
          result: r ? toResult(r) : null,
          submission: s ? toSubmission(s) : null,
        };
      });
    return { assignment: toAssignment(row), section, entries };
  }),

  grade: os.assignments.grade.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    const viewing = context.viewer;
    const row = await lineItemFor(db, input.assignmentId);
    await can.gradeWork(context, row.sectionId, input.studentId);
    if (!(await wasStudentOf(db, row.sectionId, input.studentId))) throw new ORPCError("NOT_FOUND");
    const { assignmentId: _a, studentId, ...edit } = input;
    return grade(db, { schoolId, actorId: viewing.id, lineItemId: row.id, studentId, edit });
  }),

  todo: os.assignments.todo.handler(({ context, input }) => todoFor(context, input)),

  toGrade: os.assignments.toGrade.handler(({ context }) => toGradeFor(context)),

  setDueDate: os.assignments.setDueDate.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    const row = await lineItemFor(db, input.assignmentId);
    await can.gradeWork(context, row.sectionId, input.studentId);
    if (!(await wasStudentOf(db, row.sectionId, input.studentId))) throw new ORPCError("NOT_FOUND");
    const { studentId, dueAt } = input;
    const key = and(eq(t.dueDate.lineItemId, row.id), eq(t.dueDate.studentId, studentId));
    return audit.change(db, async (tx) => {
      // Changes to one student's date take turns, even before a row exists, so `before` is never stale.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`due:${row.id}:${studentId}`}))`,
      );
      const [prev] = await tx.select().from(t.dueDate).where(key);
      const before = prev?.dueAt ?? null;
      const result = { dueAt: dueAt ?? row.dueAt };
      if (before === dueAt) return { result, audit: null };
      if (dueAt === null) await tx.delete(t.dueDate).where(key);
      else
        await tx
          .insert(t.dueDate)
          .values({ schoolId, lineItemId: row.id, studentId, dueAt })
          .onConflictDoUpdate({
            target: [t.dueDate.lineItemId, t.dueDate.studentId],
            set: { dueAt },
          });
      return {
        result,
        audit: {
          schoolId,
          actorId: context.viewer.id,
          action: "dueDate.changed",
          subjectId: studentId,
          assignmentId: row.id,
          before,
          after: dueAt,
        },
      };
    });
  }),

  setPosted: os.assignments.setPosted.handler(async ({ context, input }) => {
    const { db } = context;
    const row = await lineItemFor(db, input.assignmentId);
    await can.gradeWork(context, row.sectionId);
    return toAssignment(await setLineItemPosted(db, row.id, input.posted));
  }),

  copy: os.assignments.copy.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    const row = await lineItemFor(db, input.assignmentId);
    // Only from a class the viewer teaches, or any for the principal; the office only reads (issue 198).
    await can.gradeWork(context, row.sectionId);
    await sectionOf(db, input.sectionId);
    await can.gradeWork(context, input.sectionId);
    if (row.submission === "quiz" || row.submission === "discussion")
      throw new ORPCError("BAD_REQUEST", { message: "Quizzes and discussions can't be copied." });
    // The class's category of the same name, else its first.
    const [[from], categories] = await Promise.all([
      db.select().from(t.category).where(eq(t.category.id, row.categoryId)),
      db
        .select()
        .from(t.category)
        .where(eq(t.category.sectionId, input.sectionId))
        .orderBy(asc(t.category.id)),
    ]);
    const category = categories.find((c) => c.name === from?.name) ?? categories[0];
    if (!category) throw new ORPCError("BAD_REQUEST", { message: "That class has no categories." });
    const assignedAt = isScheduled(row, context.today) ? row.assignedAt : await schoolNow(db);
    // Held like new work; students' own due dates stay with the original.
    const copy = await saveLineItem(
      db,
      schoolId,
      {
        sectionId: input.sectionId,
        categoryId: category.id,
        title: row.title,
        kind: row.kind,
        description: row.description,
        dueAt: row.dueAt,
        pointsPossible: row.pointsPossible,
        submission: row.submission,
        attachments: row.attachments,
      },
      { assignedAt, source: "assignments", posted: false },
    );
    return toAssignment(copy);
  }),
};
