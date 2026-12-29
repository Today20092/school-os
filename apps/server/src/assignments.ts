// Assignments (issue 128): teachers set work, students hand it in, teachers grade it on one screen.
// Each assignment is a gradebook line item and its grades are the gradebook's results (ADR 0005).
// The access rules are access.ts's (docs/privacy.md).
// Line items, results and categories belong to the gradebook (ADR 0005): every write goes through
// gradebook.ts. list, queue, todo and toGrade read those tables in their own queries.
import { ORPCError } from "@orpc/server";
import * as audit from "./audit.ts";
import {
  type Assignment,
  dueAtFor,
  familyResult,
  holds,
  workView,
  isScheduled,
  onTodoList,
  Person,
  type PersonId,
  type SectionId,
  type Submission,
  todoState,
  TURNED_IN,
} from "@school-os/contract";
import { and, desc, eq, gte, inArray, isNull, lt, or, type SQL, sql } from "drizzle-orm";
import type { MaterialSearch } from "./search-materials.ts";
import { containsText } from "./search-query.ts";
import {
  can,
  factsOf,
  lockClosedAccess,
  ownStudentId,
  sectionIdsOf,
  authed,
  type SignedIn,
  atSchool,
  memberOn,
} from "./access.ts";
import { addDays, schoolNow } from "./clock.ts";
import {
  classesFor,
  departedFrom,
  present,
  sectionOf,
  sectionsWhere,
  studentsOn,
  wasStudentOf,
} from "./core.ts";
import { batched, byId, shared } from "./db/share.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";
import {
  categoryOrder,
  grade,
  countedFor,
  graderOf,
  lineItemFor,
  lockWork,
  lockWorkToChange,
  missingWork,
  recordHandIn,
  seenResultOf,
  resultsOf,
  saveLineItem,
  setLineItemPosted,
  toLineItem,
  toResult,
  workStatusSql,
} from "./gradebook.ts";
import { checkPickable, inOrder, standardsOn } from "./standard-tags.ts";
import { addWorkToUnit } from "./units.ts";
import { versionOf } from "./versions.ts";

const os = authed;
/** The newest-due assignments a class list returns. */
const ASSIGNMENT_LIMIT = 500;

type LineItemRow = typeof t.lineItem.$inferSelect;
const toAssignment = ({ attachments, submission, posted, ...li }: LineItemRow): Assignment => ({
  lineItem: toLineItem(li),
  attachments,
  submission,
  posted,
});
const toSubmission = ({ schoolId: _s, ...s }: typeof t.submission.$inferSelect): Submission => s;

const submissionRows = batched(async (db: SchoolDb, ids: PersonId[], lineItemId: string) =>
  byId(
    await db
      .select()
      .from(t.submission)
      .where(and(eq(t.submission.lineItemId, lineItemId), inArray(t.submission.studentId, ids))),
    (s) => s.studentId,
  ),
);

async function submissionOf(db: SchoolDb, lineItemId: string, studentId: PersonId) {
  const [row] = await submissionRows(db, studentId, lineItemId);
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
  studentId
    ? itemDueDates(db, studentId, lineItemId)
    : dueDatesWhere(db, eq(t.dueDate.lineItemId, lineItemId));

const itemDueDates = batched(async (db: SchoolDb, ids: PersonId[], lineItemId: string) =>
  byId(
    await dueDatesWhere(
      db,
      and(eq(t.dueDate.lineItemId, lineItemId), inArray(t.dueDate.studentId, ids)),
    ),
    (d) => d.studentId,
  ),
);

/** Every one of a student's own due dates. */
export const studentDueDates = batched(async (db: SchoolDb, ids: PersonId[]) =>
  byId(await dueDatesWhere(db, inArray(t.dueDate.studentId, ids)), (d) => d.studentId),
);

/**
 * A student hands work in, now or at `submittedAt`: the newest hand-in replaces the one before, and
 * it is late after their own due date. Runs in the caller's transaction.
 */
export async function handIn(
  tx: SchoolDb,
  found: LineItemRow,
  studentId: PersonId,
  work: Pick<Submission, "text" | "attachments">,
  submittedAt?: string,
) {
  const row = await lockWork(tx, found.id, null);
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
    gradingPeriodId: row.gradingPeriodId,
    studentId,
    submittedAt: at,
    dueAt,
  });
  return { submission: toSubmission(submission), result };
}

/** Work in these classes that students may see yet (issue 198). */
const visibleWork = (sectionIds: SectionId[], assignedBefore: string | undefined) =>
  and(
    inArray(t.lineItem.sectionId, sectionIds),
    assignedBefore ? lt(t.lineItem.assignedAt, assignedBefore) : undefined,
  );

/** The classes' work due from `from` to before `dueBefore`: the same for everyone in them. */
const dueWork = shared(
  (
    db: SchoolDb,
    sectionIds: SectionId[],
    from: string,
    dueBefore: string,
    assignedBefore: string | undefined,
  ) =>
    db
      .select()
      .from(t.lineItem)
      .where(
        and(
          visibleWork(sectionIds, assignedBefore),
          gte(t.lineItem.dueAt, from),
          lt(t.lineItem.dueAt, dueBefore),
        ),
      ),
);

/** These line items, where they are in these classes. */
const listedWork = shared(
  (db: SchoolDb, sectionIds: SectionId[], ids: string[], assignedBefore: string | undefined) =>
    db
      .select()
      .from(t.lineItem)
      .where(and(visibleWork(sectionIds, assignedBefore), inArray(t.lineItem.id, ids))),
);

/** A student's due and overdue work, soonest first (assignments.todo, home.student). */
export async function todoFor(context: SignedIn, input: { studentId: PersonId }) {
  const { db } = context;
  const view = await can.studentWork(context, input.studentId);
  const today = context.today;
  const horizon = addDays(today, 14);
  const [own, missing] = await Promise.all([
    studentDueDates(db, input.studentId),
    missingWork(db, input.studentId),
  ]);
  const sectionIds = [...view.sectionIds].sort();
  const assignedBefore = view.seesHeld ? undefined : addDays(today, 1);
  // From the work itself: a student has no result row until they hand in or are graded. Only what
  // can stay on the list: due in the window, marked missing, or with this student's own date.
  const window = await dueWork(db, sectionIds, today, addDays(horizon, 1), assignedBefore);
  const inWindow = new Set(window.map((li) => li.id));
  const moved = [...new Set([...own.map((d) => d.lineItemId), ...missing.map((m) => m.lineItemId)])]
    .filter((id) => !inWindow.has(id))
    .sort();
  const work = moved.length
    ? [...window, ...(await listedWork(db, sectionIds, moved, assignedBefore))]
    : window;
  const results = work.length
    ? await resultsOf(
        db,
        input.studentId,
        work.map((li) => li.id),
      )
    : new Map<string, never>();
  const rows = work.map((item) => ({ item, result: results.get(item.id) ?? null }));
  const found = rows.map(({ result: r, item: row }) => {
    const item = { ...row, dueAt: dueAtFor(row, input.studentId, own) };
    const due = item.dueAt.slice(0, 10);
    const result = r && toResult(r.row);
    const state = todoState(result, due, today);
    const shown = !result || view.seesHeld ? result : familyResult(result, r?.posted ?? false);
    return { item, result: shown, state, due };
  });
  const items = found
    // Overdue work only when marked missing; otherwise what is due in the next two weeks.
    .filter((x) => onTodoList(x.state, x.result, x.due, today, horizon))
    .sort((a, b) => a.item.dueAt.localeCompare(b.item.dueAt) || a.item.id.localeCompare(b.item.id));
  if (!items.length) return [];
  const classes = await sectionsWhere(db, [...new Set(items.map((x) => x.item.sectionId))]);
  const sections = new Map(
    (await classesFor(context, classes, input.studentId)).map((s) => [s.id, s]),
  );
  return items.flatMap(({ item, result, state }) => {
    const section = sections.get(item.sectionId);
    return section
      ? [
          {
            lineItem: toAssignment(item).lineItem,
            section,
            result,
            submission: item.submission,
            state,
          },
        ]
      : [];
  });
}

/** `dueAtFor` in SQL, as a day: each student's own date, or the class's (issue 197). */
const dueDaySql = sql`left(coalesce(${t.dueDate.dueAt}, ${t.lineItem.dueAt}), 10)`;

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
        eq(workStatusSql, "submitted"),
        isNull(t.result.score),
        // Nobody waits on work from a student who left (issue 947).
        sql`exists (select 1 from ${t.person} where ${t.person.id} = ${t.result.studentId} and ${atSchool(today)})`,
        sql`${dueDaySql} <= ${today}`,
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
      memberOn(today),
    );
    const [categories, items, [students], counts] = await Promise.all([
      db
        .select()
        .from(t.category)
        .where(eq(t.category.sectionId, input.sectionId))
        .orderBy(...categoryOrder),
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
        .select({
          id: t.result.lineItemId,
          turnedIn: sql<number>`count(*)::int`,
          waiting: sql<number>`(count(*) filter (where ${t.result.score} is null and ${dueDaySql} <= ${today}))::int`,
        })
        .from(t.result)
        .innerJoin(t.lineItem, eq(t.lineItem.id, t.result.lineItemId))
        .innerJoin(t.sectionMember, and(eq(t.sectionMember.personId, t.result.studentId), enrolled))
        .leftJoin(
          t.dueDate,
          and(eq(t.dueDate.lineItemId, t.lineItem.id), eq(t.dueDate.studentId, t.result.studentId)),
        )
        .where(
          and(eq(t.lineItem.sectionId, input.sectionId), inArray(workStatusSql, [...TURNED_IN])),
        )
        .groupBy(t.result.lineItemId),
    ]);
    const done = new Map(counts.map((c) => [c.id, c]));
    return {
      categories,
      students: students?.n ?? 0,
      assignments: items.map((row) => ({
        assignment: toAssignment(row),
        turnedIn: done.get(row.id)?.turnedIn ?? 0,
        waiting: done.get(row.id)?.waiting ?? 0,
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
      return {
        assignment,
        section,
        submission: null,
        result: null,
        counted: null,
        standards: (await standardsOn(db, [row]))(row),
      };
    }
    const view = await can.studentWork(context, studentId);
    if (!(await wasStudentOf(db, section.id, studentId))) throw new ORPCError("NOT_FOUND");
    if (!view.sectionIds.includes(section.id)) throw new ORPCError("FORBIDDEN");
    // Work scheduled for a later day stays hidden from students and parents (issue 198).
    if (!view.seesHeld && isScheduled(row, context.today)) throw new ORPCError("NOT_FOUND");
    const seen = await seenResultOf(db, row.id, studentId);
    const result = seen?.result ?? null;
    const dueAt = dueAtFor(row, studentId, await dueDatesOf(db, row.id, studentId));
    const [shownClass = section] = await classesFor(context, [section], studentId);
    const shown = result && !view.seesHeld ? familyResult(result, seen?.posted ?? false) : result;
    const lineItem = { ...assignment.lineItem, dueAt };
    return {
      assignment: { ...assignment, lineItem },
      section: shownClass,
      submission: await submissionOf(db, row.id, studentId),
      result: shown,
      counted: shown?.score == null ? null : await countedFor(db, row, lineItem, shown),
      standards: (await standardsOn(db, [row]))(row),
    };
  }),

  save: os.assignments.save.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    await sectionOf(db, input.sectionId);
    await can.gradeWork(context, input.sectionId);
    const { description, assignedAt: scheduled, version, unitId, ...fields } = input;
    if (input.id && unitId)
      throw new ORPCError("BAD_REQUEST", { message: "Only new work can start in a unit." });
    const standardIds = input.standardIds && inOrder(input.standardIds);
    const grader = graderOf(context);
    return db.transaction(async (tx) => {
      // Locked before its date is read, so the date kept is the one the version is checked against.
      if (input.id && version !== undefined) await lockWorkToChange(tx, input.id);
      // Null shows it now: a date already past stays, a later one becomes now.
      const existing = input.id ? await lineItemFor(tx, input.id) : undefined;
      const assignedAt =
        scheduled ??
        (existing && !isScheduled(existing, context.today)
          ? existing.assignedAt
          : await schoolNow(tx));
      const row = await saveLineItem(
        tx,
        schoolId,
        grader,
        { ...fields, standardIds, description: description || null, assignedAt },
        // New work starts held, so the teacher posts scores when the whole class is graded.
        { assignedAt, source: "assignments", posted: false },
        version,
      );
      // After the version, which decides whether this person's list still counts.
      await checkPickable(tx, standardIds, existing?.standardIds);
      if (unitId) await addWorkToUnit(tx, input.sectionId, unitId, row.id);
      return { ...toAssignment(row), version: versionOf(row) };
    });
  }),

  submit: os.assignments.submit.handler(async ({ context, input }) => {
    const { db } = context;
    const viewing = context.viewer;
    const row = await lineItemFor(db, input.assignmentId);
    await can.handIn(context, row.sectionId);
    if (isScheduled(row, context.today)) throw new ORPCError("NOT_FOUND");
    if (row.submission !== "online")
      throw new ORPCError("BAD_REQUEST", { message: "This work is not handed in online." });
    const { submission } = await db.transaction((tx) =>
      handIn(tx, row, viewing.id, { text: input.text, attachments: input.attachments }),
    );
    const seen = await seenResultOf(db, row.id, viewing.id);
    if (!seen) throw new ORPCError("INTERNAL_SERVER_ERROR");
    return { submission, result: familyResult(seen.result, seen.posted) };
  }),

  queue: os.assignments.queue.handler(async ({ context, input }) => {
    const { db } = context;
    const row = await lineItemFor(db, input.assignmentId);
    await can.readWork(context, row.sectionId);
    const section = await sectionOf(db, row.sectionId);
    const [here, departed, results, submissions, dueDates, standards] = await Promise.all([
      studentsOn(db, section.id, context.today),
      departedFrom(db, section.id, context.today),
      db.select().from(t.result).where(eq(t.result.lineItemId, row.id)),
      db.select().from(t.submission).where(eq(t.submission.lineItemId, row.id)),
      dueDatesOf(db, row.id),
      standardsOn(db, [row]),
    ]);
    // Work due while they were still here stays correctable, marked as left (issue 947).
    const gone = departed.filter(
      (p) => p.leftOn && dueAtFor(row, p.id, dueDates).slice(0, 10) < p.leftOn,
    );
    const left = new Set(gone.map((p) => p.id));
    const entries = [...here, ...gone]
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
          ...(left.has(student.id) && { left: true as const }),
        };
      });
    return {
      assignment: toAssignment(row),
      version: versionOf(row),
      section,
      entries,
      standards: standards(row),
    };
  }),

  grade: os.assignments.grade.handler(async ({ context, input }) => {
    const { db } = context;
    const row = await lineItemFor(db, input.assignmentId);
    await can.gradeWork(context, row.sectionId, input.studentId);
    if (!(await wasStudentOf(db, row.sectionId, input.studentId))) throw new ORPCError("NOT_FOUND");
    const { assignmentId: _a, studentId, ...edit } = input;
    const grader = graderOf(context);
    return grade(db, { grader, item: row, studentId, edit });
  }),

  todo: os.assignments.todo.handler(({ context, input }) => todoFor(context, input)),

  toGrade: os.assignments.toGrade.handler(({ context }) => toGradeFor(context)),

  setDueDate: os.assignments.setDueDate.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    const row = await lineItemFor(db, input.assignmentId);
    await can.gradeWork(context, row.sectionId, input.studentId);
    if (!(await wasStudentOf(db, row.sectionId, input.studentId))) throw new ORPCError("NOT_FOUND");
    const grader = graderOf(context);
    const { studentId, dueAt } = input;
    const key = and(eq(t.dueDate.lineItemId, row.id), eq(t.dueDate.studentId, studentId));
    return audit.change(db, async (tx) => {
      // It moves the late penalty, and so a closed grading period's average.
      await lockWork(tx, row.id, grader);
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
    const grader = graderOf(context);
    return toAssignment(await setLineItemPosted(db, grader, row.id, input.posted));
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
        .orderBy(...categoryOrder),
    ]);
    const category = categories.find((c) => c.name === from?.name) ?? categories[0];
    if (!category) throw new ORPCError("BAD_REQUEST", { message: "That class has no categories." });
    const assignedAt = isScheduled(row, context.today) ? row.assignedAt : await schoolNow(db);
    // Held like new work; students' own due dates stay with the original.
    const grader = graderOf(context);
    const copy = await db.transaction(async (tx) => {
      // Asked again after the wait, like the class it goes to (saveLineItem).
      await lockClosedAccess(tx);
      await grader.stillGrades(tx, row.sectionId);
      return saveLineItem(
        tx,
        schoolId,
        grader,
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
          standardIds: row.standardIds,
        },
        { assignedAt, source: "assignments", posted: false },
      );
    });
    return toAssignment(copy);
  }),
};

/** Read instructions and linked files under the same rules as assignments.get. */
export async function searchWork(
  c: SignedIn,
  { visible, students, text, only, keys, matchesFile, matchingText, add, collect }: MaterialSearch,
) {
  const { db, viewer, today } = c;
  const facts = await factsOf(c);
  const w = t.lineItem;
  const opened = only?.flatMap((id) => (id.startsWith("work:") ? [id.slice(5)] : []));
  if (opened && !opened.length && !keys.length) return;
  const files = (column: typeof w.attachments | typeof t.submission.attachments) =>
    only
      ? keys.length
        ? or(...keys.map((key) => sql`${column} @> ${JSON.stringify([{ key }])}::jsonb`))
        : sql`false`
      : text
        ? sql`exists(select 1 from jsonb_array_elements(${column}) as file where ${matchesFile(sql`file`)})`
        : sql`jsonb_array_length(${column})>0`;
  const work = await db
    .select({
      id: w.id,
      sectionId: w.sectionId,
      title: w.title,
      description: w.description,
      attachments: w.attachments,
      assignedAt: w.assignedAt,
    })
    .from(w)
    .where(
      and(
        inArray(w.sectionId, visible),
        opened
          ? or(inArray(w.id, opened), files(w.attachments))
          : text
            ? or(
                containsText(w.title, text),
                containsText(w.description, text),
                files(w.attachments),
              )
            : undefined,
      ),
    )
    .orderBy(w.id);
  for (const row of work) {
    const { id, sectionId } = row;
    const student = students.get(sectionId);
    const staffWork = facts.teaches.has(sectionId) || holds(viewer, "viewWork", sectionId);
    const view = student && workView(facts, student, [sectionId]);
    if (!staffWork && !(view && !isScheduled(row, today))) continue;
    const href =
      "/work/" +
      encodeURIComponent(id) +
      (student && !staffWork ? "?student=" + encodeURIComponent(student) : "");
    add("work:" + id, row.title, href, row.description ?? "");
    for (const file of row.attachments) collect(file, href);
  }
  const sub = t.submission;
  if (!only || keys.length) {
    // Unify the indexed filename and content matches once, before joining the
    // roster. With UNION ALL a fresh school can rescan both sets per hand-in.
    const submittedFiles =
      only || !text
        ? files(sub.attachments)
        : sql`
      (${sub.lineItemId}, ${sub.studentId}) in (
        select ${sub.lineItemId}, ${sub.studentId} from ${sub}
        where jsonb_array_length(${sub.attachments})>0
          and ${containsText(sql`attachment_names(${sub.attachments})`, text)}
        union
        select ${sub.lineItemId}, ${sub.studentId} from ${sub}, jsonb_array_elements(${sub.attachments}) file
        where file->>'key' in (${matchingText})
      )`;
    const rows = await db
      .select({
        student: sub.studentId,
        id: sub.lineItemId,
        attachments: sub.attachments,
        section: w.sectionId,
        assignedAt: w.assignedAt,
      })
      .from(sub)
      .innerJoin(w, eq(w.id, sub.lineItemId))
      .innerJoin(
        t.sectionMember,
        and(
          eq(t.sectionMember.sectionId, w.sectionId),
          eq(t.sectionMember.personId, sub.studentId),
          eq(t.sectionMember.kind, "student"),
        ),
      )
      .where(and(inArray(w.sectionId, visible), submittedFiles));
    for (const row of rows) {
      const view = workView(facts, row.student, [row.section]);
      if (!view || (!view.seesHeld && isScheduled(row, today))) continue;
      const href =
        "/work/" + encodeURIComponent(row.id) + "?student=" + encodeURIComponent(row.student);
      for (const file of row.attachments) collect(file, href);
    }
  }
}
