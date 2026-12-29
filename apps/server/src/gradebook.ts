// The gradebook on PostgreSQL (issue 129): weighted categories, the school's score scale, grading
// periods, missing/late/excused flags and held vs posted work. The grading rules are the contract's
// (grading.ts), shared with the fake school; the access rules are access.ts's (docs/privacy.md).
import { randomUUID } from "node:crypto";
import { ORPCError } from "@orpc/server";
import {
  type Category,
  classGlance,
  type ClassRules,
  ClosedGrades,
  counts,
  daysLate,
  dueAtFor,
  familyResult,
  gradeChange,
  gradeMove,
  gradeTrend,
  gradeWorkings,
  type GradeInput,
  type GradingRules,
  type GradingSettings,
  handInStatus,
  handsInOnline,
  quizFor,
  type SubmissionMode,
  holds,
  isScheduled,
  keptScore,
  type LineItem,
  LineItem as LineItemSchema,
  letterFor,
  noRules,
  periodClosed,
  periodOn,
  type PersonId,
  recentGrades,
  sameCategoryName,
  type Result,
  scoreAsCounted,
  workStatus,
  type SectionId,
  type StandardCategories,
  weightedPercent,
} from "@school-os/contract";
import { and, arrayOverlaps, asc, eq, gte, inArray, isNotNull, lt, or, sql } from "drizzle-orm";
import {
  type SignedIn,
  type Viewing,
  authed,
  can,
  closedAccessLock,
  isAtSchool,
  lockClosedAccess,
  lockClosedAccessToChange,
  mustExist,
  namedInGroups,
  sectionIdsOf,
  staffGroupRows,
  viewingNow,
  withAccess,
  lastDayOf,
} from "./access.ts";
import * as audit from "./audit.ts";
import { addDays, school, schoolNow, todayIn } from "./clock.ts";
import {
  classesFor,
  peopleById,
  present,
  sectionOf,
  sectionsWhere,
  toPerson,
  wasStudentOf,
} from "./core.ts";
import { batched, both, byId, shared } from "./db/share.ts";
import { excluded, inBatches, schoolSchema as t, type SchoolDb } from "./db/index.ts";
import { lineItemForm, refuseStale, refuseStaleList } from "./versions.ts";

const os = authed;

// ---- Records: the gradebook owns line_item, result and category (ADR 0005). Assignments and
// imports write them only through the functions below.

type LineItemRow = typeof t.lineItem.$inferSelect;
type ResultRow = typeof t.result.$inferSelect;
export const toLineItem = ({
  attachments: _a,
  submission: _s,
  posted: _p,
  ...li
}: Omit<LineItemRow, "attachments" | "submission" | "posted"> &
  Partial<Pick<LineItemRow, "attachments" | "submission" | "posted">>): LineItem =>
  LineItemSchema.parse(present(li));

export const toResult = ({
  comment,
  commentBy: _by,
  importSource,
  importedScore,
  readOnly: _r,
  handedInSince,
  ...r
}: typeof t.result.$inferSelect): Result => ({
  ...r,
  ...(r.status === "missing" && handedInSince && { handedInSince }),
  ...(comment !== null && { comment }),
  ...(importSource &&
    importedScore !== null && {
      imported: { source: importSource, score: importedScore },
    }),
});

/** The contract's `workStatus`, for a query that counts results. */
export const workStatusSql = sql<
  Result["status"]
>`case when ${t.result.status} = 'missing' and ${t.result.handedInSince} then 'submitted' else ${t.result.status} end`;

// ---- Closed grading periods (issue 893). Every function here that writes a grade, or anything a grade is
// worked out from, takes the `Grader` and calls `guardClosed`, so no way to change one can miss it.
//
// Locks are taken in one order, so two writes can't wait for each other: a quiz taker's own lock or the
// import's, the school's choice (`lockClosedAccess`), the line items (`lockWork`), then everything else
// (categories, due dates, results).

/** Who is changing a class's grades, and whether the school lets them once a grading period has closed. */
export type Grader = {
  id: PersonId;
  // Both are asked in the write's own transaction, after its locks: before, the answer could change while it waits.
  /** Refuses whoever no longer grades this class. */
  stillGrades: (tx: SchoolDb, sectionId: SectionId) => Promise<void>;
  mayChangeClosed: (tx: SchoolDb, sectionId: SectionId) => Promise<boolean>;
};

/** Ask `can.gradeWork` first, with the student: this asks again only what can change while a write waits. */
export function graderOf(v: Viewing): Grader {
  let now: Promise<Viewing> | undefined;
  const fresh = (tx: SchoolDb) => (now ??= viewingNow(tx, v));
  return {
    id: v.viewer.id,
    stillGrades: async (tx, sectionId) => {
      // One read for a class's own teacher, who saves most grades; a role takes several.
      const teaches = await sectionIdsOf(tx, v.viewer.id, "teacher", v.today);
      if (!teaches.includes(sectionId)) await can.gradeWork(await fresh(tx), sectionId);
    },
    mayChangeClosed: async (tx, sectionId) =>
      (await can.mayChangeClosedGrades(await fresh(tx)))(sectionId),
  };
}

async function anyClosed(db: SchoolDb, periodIds: (string | undefined)[]) {
  const [{ timeZone }, periods] = await Promise.all([school(db), gradingPeriodRows(db)]);
  return periodIds.some((id) => periodClosed(periods, id, todayIn(timeZone)));
}

/** May this person save what a piece of work is graded by (its quiz or rubric), by its class and period? */
export async function savesGrading(
  v: Viewing,
  row: { sectionId: SectionId; gradingPeriodId: string },
) {
  if (!(await can.editsWork(v, row.sectionId))) return false;
  if (!(await anyClosed(v.db, [row.gradingPeriodId]))) return true;
  return (await can.mayChangeClosedGrades(v))(row.sectionId);
}

/** Refuses someone who no longer grades the class, or a change to a closed grading period the school doesn't let them make. Is one of them closed? */
export async function guardClosed(
  tx: SchoolDb,
  grader: Grader,
  sectionId: SectionId,
  ...periodIds: (string | undefined)[]
) {
  await grader.stillGrades(tx, sectionId);
  const closed = await anyClosed(tx, periodIds);
  if (closed && !(await grader.mayChangeClosed(tx, sectionId)))
    throw new ORPCError("FORBIDDEN", {
      message: "This grading period is closed.",
      data: { reason: "periodClosed" },
    });
  return closed;
}

/**
 * The first thing every grade write does in its transaction: line items as they are now, which stay so
 * until it ends. Read before, one could move to a closed grading period while the write waits. Grade
 * writes share the lock; a change to the line item itself (`change`) waits for them, and they for it. Staff
 * take `closedAccessLock` in the same query: PostgreSQL works that out before it reads, and so locks, a row.
 */
const lockItems = (tx: SchoolDb, ids: string[], by: "student" | "grader" | "change") =>
  tx
    .select()
    .from(t.lineItem)
    .where(
      and(
        inArray(t.lineItem.id, ids),
        by === "student" ? undefined : sql`(select ${closedAccessLock}) is not null`,
      ),
    )
    .orderBy(asc(t.lineItem.id))
    .for(by === "change" ? "update" : "share");

/** `lockItems` for one, refused to a `grader` who may not change its closed period. Null: a student handing in. */
export async function lockWork(tx: SchoolDb, id: string, grader: Grader | null) {
  const [row] = await lockItems(tx, [id], grader ? "grader" : "student");
  if (!row) throw new ORPCError("NOT_FOUND");
  if (grader) await guardClosed(tx, grader, row.sectionId, row.gradingPeriodId);
  return row;
}

/** A line item its staff are about to change: such changes take turns, and wait for grades being saved. */
export async function lockWorkToChange(tx: SchoolDb, id: string) {
  const [row] = await lockItems(tx, [id], "change");
  if (!row) throw new ORPCError("NOT_FOUND");
  return row;
}

/** What decides how a line item counts. */
const counting = (r: LineItemRow) => ({
  gradingPeriodId: r.gradingPeriodId,
  categoryId: r.categoryId,
  pointsPossible: r.pointsPossible,
  dueAt: r.dueAt,
  assignedAt: r.assignedAt,
  posted: r.posted,
});

/** After a change `guardClosed` let through: closed work leaves a trace, as its scores do. */
async function recordClosedWork(
  tx: SchoolDb,
  grader: Grader,
  was: LineItemRow | null,
  now: LineItemRow,
) {
  const before = was && counting(was);
  const after = counting(now);
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  await audit.record(tx, {
    schoolId: now.schoolId,
    actorId: grader.id,
    action: "closedWork.changed",
    subjectId: now.id,
    before,
    after,
  });
}

/** The order people put a class's categories in. */
export const categoryOrder = [asc(t.category.position), asc(t.category.id)];

/** Gives new classes a copy of the school's standard categories (issue 861), in the caller's transaction. */
export async function addStandardCategories(
  tx: SchoolDb,
  schoolId: string,
  sectionIds: SectionId[],
) {
  const [row] = await tx.select({ list: t.school.gradeCategories }).from(t.school);
  const list = mustExist(row).list;
  await inBatches(
    sectionIds.flatMap((sectionId) =>
      list.map(({ name, weight }, position) => ({
        id: `category-${randomUUID()}`,
        schoolId,
        sectionId,
        name,
        weight,
        position,
      })),
    ),
    (batch) => tx.insert(t.category).values(batch),
  );
  return list.length;
}

/** The standard list as its version; the columns are named, since jsonb keeps its own order of keys. */
const listVersion = (list: StandardCategories) =>
  JSON.stringify(list.map((c) => [c.name, c.weight]));

/** A class's late and missing rules and its categories, as the Grading rules editor saves them. */
async function rulesOf(db: SchoolDb, sectionId: SectionId): Promise<ClassRules> {
  const [categories, [row]] = await Promise.all([
    db
      .select({
        id: t.category.id,
        name: t.category.name,
        weight: t.category.weight,
        dropLowest: t.category.dropLowest,
      })
      .from(t.category)
      .where(eq(t.category.sectionId, sectionId))
      .orderBy(...categoryOrder),
    db.select().from(t.gradingRules).where(eq(t.gradingRules.sectionId, sectionId)),
  ]);
  const { latePercentPerDay, missingPercent } = row ?? noRules;
  return { latePercentPerDay, missingPercent, categories };
}

/**
 * A class's rules, locked until the transaction ends: one change at a time. The periods' dates are
 * locked first, as setup does, so a period can't open again while a change keeps its rules.
 */
export async function lockedRules(tx: SchoolDb, sectionId: SectionId) {
  await tx.select({ id: t.gradingPeriod.id }).from(t.gradingPeriod).for("share");
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`rules:${sectionId}`}))`);
  return rulesOf(tx, sectionId);
}

/**
 * Every change to a class's rules calls this first, with `lockedRules`: each closed grading period with
 * work in the class keeps the rules it had, unless it already keeps older ones (issue 897). Without work
 * it has no grade to protect, and a class set up mid-year can still bring in its earlier work.
 * In a school that lets closed periods change (issue 893), they drop what they kept and follow the change.
 */
export async function settleClosedRules(
  tx: SchoolDb,
  schoolId: string,
  sectionId: SectionId,
  rules: ClassRules,
) {
  if ((await school(tx)).closedGrades.rules === "change") {
    await tx.delete(t.closedGradingRules).where(eq(t.closedGradingRules.sectionId, sectionId));
    return;
  }
  const closed = await tx
    .selectDistinct({ gradingPeriodId: t.gradingPeriod.id })
    .from(t.gradingPeriod)
    .innerJoin(t.lineItem, eq(t.lineItem.gradingPeriodId, t.gradingPeriod.id))
    .where(
      and(
        eq(t.lineItem.sectionId, sectionId),
        lt(t.gradingPeriod.endsOn, todayIn((await school(tx)).timeZone)),
      ),
    );
  if (closed.length)
    await tx
      .insert(t.closedGradingRules)
      .values(closed.map((c) => ({ ...c, schoolId, sectionId, rules })))
      .onConflictDoNothing();
}

/** After the periods' dates change: one that is open again counts by the class's current rules, for good. */
export async function dropReopenedRules(tx: SchoolDb) {
  const open = tx
    .select({ id: t.gradingPeriod.id })
    .from(t.gradingPeriod)
    .where(gte(t.gradingPeriod.endsOn, todayIn((await school(tx)).timeZone)));
  await tx.delete(t.closedGradingRules).where(inArray(t.closedGradingRules.gradingPeriodId, open));
}

/** Every category, line item and result, for an import to compare a file with (ADR 0005: through this module). */
export async function gradebookRecords(db: Pick<SchoolDb, "select">) {
  const [categories, lineItems, results] = await Promise.all([
    db
      .select()
      .from(t.category)
      .orderBy(...categoryOrder),
    db.select().from(t.lineItem),
    db.select().from(t.result),
  ]);
  return { categories, lineItems: lineItems.map(toLineItem), results: results.map(toResult) };
}

const lineItemRows = shared((db: SchoolDb, id: string) =>
  db.select().from(t.lineItem).where(eq(t.lineItem.id, id)),
);

export async function lineItemFor(db: SchoolDb, id: string) {
  const [row] = await lineItemRows(db, id);
  if (!row) throw new ORPCError("NOT_FOUND");
  return row;
}

export async function resultOf(db: SchoolDb, lineItemId: string, studentId: PersonId) {
  return (await seenResultOf(db, lineItemId, studentId))?.result ?? null;
}

/**
 * A result with its line item's posted flag, read in one statement: read apart, a teacher who holds
 * the work and changes the score in between would have the new score shown as posted.
 */
export async function seenResultOf(db: SchoolDb, lineItemId: string, studentId: PersonId) {
  const [found] = await resultRows(db, studentId, [lineItemId]);
  return found ? { result: toResult(found.row), posted: found.posted } : null;
}

/**
 * The line items a student's results mark as missing.
 */
export const missingWork = batched(async (db: SchoolDb, ids: PersonId[]) =>
  byId(
    await db
      .select({
        lineItemId: t.result.lineItemId,
        studentId: t.result.studentId,
      })
      .from(t.result)
      .where(and(inArray(t.result.studentId, ids), eq(t.result.status, "missing"))),
    (r) => r.studentId,
  ),
);

/** One student's result rows for these line items, by line item. */
export async function resultsOf(db: SchoolDb, studentId: PersonId, itemIds: string[]) {
  const rows = await resultRows(db, studentId, itemIds);
  return new Map(rows.map((r) => [r.row.lineItemId, r]));
}

/** Each student's rows for these line items, each with whether its work is posted. */
const resultRows = batched(async (db: SchoolDb, ids: PersonId[], itemIds: string[]) =>
  byId(
    await db
      .select({ row: t.result, posted: t.lineItem.posted })
      .from(t.result)
      .innerJoin(t.lineItem, eq(t.lineItem.id, t.result.lineItemId))
      .where(and(inArray(t.result.lineItemId, itemIds), inArray(t.result.studentId, ids))),
    (r) => r.row.studentId,
  ),
);

type CellId = { lineItemId: string; studentId: PersonId };
const cellOf = (c: CellId) => `${c.lineItemId}:${c.studentId}`;

/**
 * Writes to one student's result for one line item take turns until the transaction ends, so an audit
 * `before` is never stale. A missing result is added first, since only a row can be locked; the caller
 * always writes it. Row locks, because PostgreSQL has room for only some thousands of advisory ones and
 * a big import needs one per grade. Several cells at once: only under the import's own lock, so two
 * callers can't wait for each other. Returns the results that were already there, by `cellOf`.
 */
async function lockResults(tx: SchoolDb, schoolId: string, cells: CellId[]) {
  const added = new Set<string>();
  await inBatches([...new Map(cells.map((c) => [cellOf(c), c])).values()], async (batch) => {
    const rows = await tx
      .insert(t.result)
      .values(
        batch.map(({ lineItemId, studentId }) => ({
          id: `${lineItemId}-${studentId}`,
          schoolId,
          lineItemId,
          studentId,
          status: "submitted" as const,
        })),
      )
      .onConflictDoNothing()
      .returning({ lineItemId: t.result.lineItemId, studentId: t.result.studentId });
    for (const row of rows) added.add(cellOf(row));
  });
  const rows = await tx
    .select()
    .from(t.result)
    .where(
      and(
        inArray(t.result.lineItemId, [...new Set(cells.map((c) => c.lineItemId))]),
        inArray(t.result.studentId, [...new Set(cells.map((c) => c.studentId))]),
      ),
    )
    .for("update");
  return new Map(rows.filter((r) => !added.has(cellOf(r))).map((r) => [cellOf(r), r]));
}

/** Who wrote a result's comment after an edit: the editor only when the words changed. */
const commentBy = (
  before: { comment: string | null; commentBy: PersonId | null } | undefined,
  comment: string | null,
  editor: PersonId | null,
) => (comment === null ? null : comment === before?.comment ? before.commentBy : editor);

/** When the work a score is given for came in: its submission, or what the result has already. */
const submittedNow = ({ lineItemId, studentId }: CellId) =>
  sql`coalesce(
    (select s.submitted_at from ${t.submission} s
      where s.line_item_id = ${lineItemId} and s.student_id = ${studentId}),
    (select r.submitted_at from ${t.result} r
      where r.line_item_id = ${lineItemId} and r.student_id = ${studentId}))`;

/**
 * The cells whose work was due, for that student, on or after the day they left the school: no new
 * score or mark there (issue 947). Older scores stay open to correction.
 */
async function dueAfterLeaving(db: SchoolDb, cells: CellId[]) {
  const left = new Map(
    (
      await db
        .select({ id: t.person.id, leftOn: t.person.leftOn })
        .from(t.person)
        .where(
          and(
            inArray(t.person.id, [...new Set(cells.map((c) => c.studentId))]),
            isNotNull(t.person.leftOn),
          ),
        )
    ).map((p) => [p.id, p.leftOn]),
  );
  const theirs = cells.filter((c) => left.has(c.studentId));
  if (!theirs.length) return new Set<string>();
  const ids = [...new Set(theirs.map((c) => c.lineItemId))];
  const items = await db
    .select({ id: t.lineItem.id, dueAt: t.lineItem.dueAt })
    .from(t.lineItem)
    .where(inArray(t.lineItem.id, ids));
  const own = await dueDateRows(db, ids, [...new Set(theirs.map((c) => c.studentId))]);
  const classDue = new Map(items.map((i) => [i.id, i.dueAt]));
  return new Set(
    theirs
      .filter((c) => {
        const dueAt = classDue.get(c.lineItemId);
        const leftOn = left.get(c.studentId);
        return (
          dueAt !== undefined &&
          !!leftOn &&
          dueAtFor({ id: c.lineItemId, dueAt }, c.studentId, own).slice(0, 10) >= leftOn
        );
      })
      .map(cellOf),
  );
}

export async function refuseAfterLeaving(db: SchoolDb, cell: CellId) {
  if ((await dueAfterLeaving(db, [cell])).size)
    throw new ORPCError("BAD_REQUEST", {
      message: "This work is due after the student's last day, so it takes no score.",
    });
}

/**
 * A teacher's grade edit, from the gradebook grid or the grading queue: one rule for status, gradedAt
 * and comment (the contract's gradeChange), and an audit entry for any change to score, status or
 * comment in the same transaction (ADR 0007), so every grade edit is traceable.
 */
export async function grade(
  db: SchoolDb,
  w: {
    grader: Grader;
    item: Pick<LineItemRow, "id" | "schoolId">;
    studentId: PersonId;
    edit: Omit<GradeInput, "assignmentId" | "studentId">;
    /** An import's score (#22): remembered with its source, so a teacher's later change keeps it. */
    importedFrom?: "csv" | "classroom" | undefined;
  },
) {
  const { schoolId, id: lineItemId } = w.item;
  const cell = { lineItemId, studentId: w.studentId };
  // An import skips these itself (gradeMany).
  await refuseAfterLeaving(db, cell);
  const now = await schoolNow(db);
  return audit.change(db, async (tx) => {
    await lockWork(tx, lineItemId, w.grader);
    const prev = (await lockResults(tx, schoolId, [cell])).get(cellOf(cell));
    const before = prev ? toResult(prev) : null;
    const change = gradeChange(before, w.edit, now);
    const values = {
      ...change,
      commentBy: commentBy(prev, change.comment, w.importedFrom ? null : w.grader.id),
      ...(w.importedFrom && { importSource: w.importedFrom, importedScore: w.edit.score }),
      // A new score is for the work as it is now, so its late penalty counts from that hand-in. A quiz has
      // no submission: a typed score keeps the time of the attempt it corrects.
      ...(w.edit.score !== null &&
        w.edit.score !== before?.score && { submittedAt: submittedNow(cell) }),
    };
    const [r] = await tx
      .insert(t.result)
      .values({
        id: `${lineItemId}-${w.studentId}`,
        schoolId,
        ...cell,
        ...values,
      })
      .onConflictDoUpdate({ target: [t.result.lineItemId, t.result.studentId], set: values })
      .returning();
    const after = toResult(mustExist(r));
    const timeChanged = after.submittedAt !== (before?.submittedAt ?? null);
    const old = {
      score: before?.score ?? null,
      status: before?.status ?? null,
      comment: before?.comment ?? null,
    };
    const statusChanged = old.status !== values.status;
    const commentChanged = old.comment !== values.comment;
    const changed = old.score !== values.score || statusChanged || commentChanged;
    return {
      result: after,
      audit: changed
        ? {
            schoolId,
            actorId: w.grader.id,
            action: "grade.changed",
            subjectId: w.studentId,
            assignmentId: lineItemId,
            before: old.score,
            after: values.score,
            ...(statusChanged && { status: { before: old.status, after: values.status } }),
            ...(commentChanged && { comment: { before: old.comment, after: values.comment } }),
            ...(timeChanged &&
              after.submittedAt && {
                submittedAt: { before: before?.submittedAt ?? null, after: after.submittedAt },
              }),
          }
        : null,
    };
  });
}

/** Why an import's grade was left alone, or undefined when it was saved. */
type ImportKept = ReturnType<typeof keptScore> | { reason: "studentLeft" };

/**
 * An import's grades, with `grade`'s rules and audit entries, in a few queries however many there are
 * (issue 554): one lock statement, one read, one upsert and one audit insert. Runs in the caller's
 * transaction. Grades apply in order, so a cell graded twice is audited as two changes.
 *
 * The import's plan left out the scores it must keep, but a teacher may have saved one, or moved work into a
 * closed grading period, before this got its locks. So `keptScore` is asked again here, and the answer
 * is each grade's reason to be left alone, or undefined when it was saved.
 */
export async function gradeMany(
  tx: SchoolDb,
  w: {
    schoolId: string;
    grader: Grader;
    importedFrom: "csv" | "classroom";
  },
  all: {
    lineItemId: string;
    studentId: PersonId;
    edit: { score: number; comment?: string };
  }[],
): Promise<ImportKept[]> {
  if (all.length === 0) return [];
  const items = await lockItems(tx, [...new Set(all.map((g) => g.lineItemId))], "grader");
  const [{ timeZone }, periods] = await both(tx, school(tx), gradingPeriodRows(tx));
  const locked = new Set<string>();
  /* oxlint-disable no-await-in-loop -- the import's grader answers from memory */
  for (const i of items)
    if (
      periodClosed(periods, i.gradingPeriodId, todayIn(timeZone)) &&
      !(await w.grader.mayChangeClosed(tx, i.sectionId))
    )
      locked.add(i.id);
  /* oxlint-enable no-await-in-loop */
  const now = await schoolNow(tx);
  // A score for work due after the student left is not kept (issue 947).
  const gone = await dueAfterLeaving(tx, all);
  const rows = await lockResults(
    tx,
    w.schoolId,
    all.filter((g) => !locked.has(g.lineItemId) && !gone.has(cellOf(g))),
  );
  const kept = all.map((g): ImportKept => {
    if (gone.has(cellOf(g))) return { reason: "studentLeft" };
    if (locked.has(g.lineItemId)) return { reason: "readOnly" };
    const row = rows.get(cellOf(g));
    return row && keptScore(toResult(row), g.edit, false);
  });
  const grades = all.filter((_, i) => !kept[i]);
  if (grades.length === 0) return kept;
  type Cell = Pick<Result, "score" | "status" | "gradedAt"> & {
    comment: string | null;
    commentBy: PersonId | null;
  };
  const cells = new Map<string, Cell>(
    [...rows].map(([key, r]) => [
      key,
      {
        score: r.score,
        status: r.status,
        gradedAt: r.gradedAt,
        comment: r.comment,
        commentBy: r.commentBy,
      },
    ]),
  );
  const entries: audit.NewAuditEntry[] = [];
  const saved = new Map<string, (typeof grades)[number] & { values: Cell }>();
  for (const g of grades) {
    const before = cells.get(cellOf(g));
    const change = gradeChange(
      before ? { ...before, comment: before.comment ?? undefined } : null,
      g.edit,
      now,
    );
    const values = {
      ...change,
      commentBy: commentBy(before, change.comment, null),
    };
    cells.set(cellOf(g), values);
    saved.set(cellOf(g), { ...g, values });
    const old = {
      score: before?.score ?? null,
      status: before?.status ?? null,
      comment: before?.comment ?? null,
    };
    const statusChanged = old.status !== values.status;
    const commentChanged = old.comment !== values.comment;
    if (old.score !== values.score || statusChanged || commentChanged)
      entries.push({
        schoolId: w.schoolId,
        actorId: w.grader.id,
        action: "grade.changed",
        subjectId: g.studentId,
        assignmentId: g.lineItemId,
        before: old.score,
        after: values.score,
        ...(statusChanged && { status: { before: old.status, after: values.status } }),
        ...(commentChanged && { comment: { before: old.comment, after: values.comment } }),
      });
  }
  const r = t.result;
  await inBatches([...saved.values()], (batch) =>
    tx
      .insert(r)
      .values(
        batch.map((g) => ({
          id: `${g.lineItemId}-${g.studentId}`,
          schoolId: w.schoolId,
          lineItemId: g.lineItemId,
          studentId: g.studentId,
          submittedAt: null,
          ...g.values,
          importSource: w.importedFrom,
          importedScore: g.edit.score,
        })),
      )
      .onConflictDoUpdate({
        target: [r.lineItemId, r.studentId],
        set: {
          score: excluded(r.score),
          status: excluded(r.status),
          gradedAt: excluded(r.gradedAt),
          comment: excluded(r.comment),
          commentBy: excluded(r.commentBy),
          importSource: excluded(r.importSource),
          importedScore: excluded(r.importedScore),
        },
      }),
  );
  await audit.record(tx, ...entries);
  return kept;
}

/**
 * What a hand-in changes on a result that counts already. A score keeps the hand-in it was given for, so work
 * handed in later never costs it a late penalty; the submission or the attempt says when that came in. Once
 * the grading period has closed (issue 893), missing work stays missing. Undefined: record it as ever.
 */
function countedHandIn(prev: ResultRow | undefined, submittedAt: string, closed: boolean) {
  if (!prev) return undefined;
  const { score, status } = prev;
  if (score !== null)
    return {
      submittedAt: prev.submittedAt,
      status: status === "missing" && !closed ? ("graded" as const) : status,
    };
  return closed && status === "missing" ? { submittedAt, status } : undefined;
}

/** A student handed work in, with the status handInStatus gives. In the caller's transaction, after `lockWork`. */
export async function recordHandIn(
  tx: SchoolDb,
  input: {
    schoolId: string;
    lineItemId: string;
    gradingPeriodId: string;
    studentId: PersonId;
    submittedAt: string;
    /** The student's own due time. */
    dueAt: string;
  },
) {
  // The result is locked, so this status is the one the upsert replaces.
  const prev = (await lockResults(tx, input.schoolId, [input])).get(cellOf(input));
  const status = handInStatus(prev?.status, input.submittedAt, input.dueAt);
  const closed = await anyClosed(tx, [input.gradingPeriodId]);
  const { submittedAt } = input;
  const set = {
    ...(countedHandIn(prev, submittedAt, closed) ?? { submittedAt, status }),
    handedInSince: true,
  };
  const [r] = await tx
    .insert(t.result)
    .values({
      id: `${input.lineItemId}-${input.studentId}`,
      schoolId: input.schoolId,
      lineItemId: input.lineItemId,
      studentId: input.studentId,
      status,
      score: null,
      submittedAt,
      gradedAt: null,
    })
    .onConflictDoUpdate({
      target: [t.result.lineItemId, t.result.studentId],
      set,
    })
    .returning();
  if (!r) throw new ORPCError("INTERNAL_SERVER_ERROR");
  return toResult(r);
}

/**
 * A quiz's best marked attempt on one result (issues 194, 307), in the caller's transaction after
 * `lockWork`, which checked that `grader` may change a closed grading period. Excused stays excused. A
 * score other than `placed` (the one the quiz put there last) was typed in the gradebook, and stays as it is,
 * with the time of the attempt it corrected: another attempt's lateness isn't its own. Without a score
 * yet the result is handed in. Once the grading period has closed, a student's own hand-in never puts a
 * score there or moves one; a teacher the school lets change it (`grader`) does, once the attempt they
 * mark has its score: points for part of it change nothing. Null when nothing changes; `placed` is the
 * quiz's score on the result after.
 */
export async function recordQuizScore(
  tx: SchoolDb,
  input: {
    schoolId: string;
    lineItemId: string;
    studentId: PersonId;
    submittedAt: string;
    score: number | null;
    late: boolean;
    placed: number | null;
    gradingPeriodId: string;
    /** Who marked it; null when the student handed it in. */
    grader: Grader | null;
    /** Whether the attempt they marked has points for every answer, and so a score. */
    complete: boolean;
  },
) {
  const periodOver = await anyClosed(tx, [input.gradingPeriodId]);
  if (periodOver && input.grader && !input.complete) return null;
  const closed = periodOver && !input.grader;
  const prev = (await lockResults(tx, input.schoolId, [input])).get(cellOf(input));
  if (prev && !input.grader)
    await tx
      .update(t.result)
      // Excused stays excused below, so the time is kept here: it says the quiz was taken. A score keeps
      // the time of the attempt it was given for.
      .set({
        handedInSince: true,
        ...(prev.status === "excused" && prev.score === null && { submittedAt: input.submittedAt }),
      })
      .where(eq(t.result.id, prev.id));
  const typed = prev && prev.score !== null && prev.score !== input.placed;
  if (typed || prev?.status === "excused") return null;
  const { submittedAt } = input;
  const place = !closed && input.score !== null;
  const set =
    (closed ? countedHandIn(prev, submittedAt, closed) : undefined) ??
    (place
      ? {
          submittedAt,
          score: input.score,
          status: input.late ? ("late" as const) : ("graded" as const),
          gradedAt: await schoolNow(tx),
        }
      : { submittedAt, status: "submitted" as const });
  const [r] = await tx
    .insert(t.result)
    .values({
      id: `${input.lineItemId}-${input.studentId}`,
      schoolId: input.schoolId,
      lineItemId: input.lineItemId,
      studentId: input.studentId,
      score: null,
      gradedAt: null,
      ...set,
    })
    .onConflictDoUpdate({ target: [t.result.lineItemId, t.result.studentId], set })
    .returning();
  return {
    before: prev ? toResult(prev) : null,
    after: toResult(mustExist(r)),
    placed: place ? input.score : input.placed,
  };
}

type NewLineItem = typeof t.lineItem.$inferInsert;
type Created = "assignedAt" | "source" | "posted";

/** Add or change one line item, filed in the grading period its due date falls in. */
export async function saveLineItem(
  db: SchoolDb,
  schoolId: string,
  grader: Grader,
  input: Omit<NewLineItem, "id" | "schoolId" | "gradingPeriodId" | Created> & {
    id?: string | undefined;
    /** A new day students first see it (issue 198). */
    assignedAt?: string | undefined;
  },
  /** Set only when the line item is new. */
  created: Pick<NewLineItem, Created>,
  /** An edit is refused if the line item changed since this version. */
  version?: string,
) {
  // One transaction, so the category and grading period checked are the ones the row is saved with.
  return db.transaction(async (tx) =>
    saveLineItemIn(tx, schoolId, grader, input, created, version),
  );
}

async function saveLineItemIn(
  db: SchoolDb,
  schoolId: string,
  grader: Grader,
  input: Parameters<typeof saveLineItem>[3],
  created: Pick<NewLineItem, Created>,
  version: string | undefined,
) {
  const { id, ...fields } = input;
  const [existing] = id ? await lockItems(db, [id], "change") : [];
  if (!id) await lockClosedAccess(db);
  if (id && existing?.sectionId !== input.sectionId) throw new ORPCError("NOT_FOUND");
  const [category] = await db
    .select()
    .from(t.category)
    .where(and(eq(t.category.id, input.categoryId), eq(t.category.sectionId, input.sectionId)))
    // Someone removing the category waits for this save, or this finds it gone (setGradingRules).
    .for("key share");
  if (!category)
    throw new ORPCError("BAD_REQUEST", { message: "Pick one of the class's categories." });
  const due = input.dueAt.slice(0, 10);
  const periods = await db.select().from(t.gradingPeriod).orderBy(asc(t.gradingPeriod.startsOn));
  const period = periodOn(periods, due);
  if (!period) throw new ORPCError("INTERNAL_SERVER_ERROR", { message: "No grading periods." });
  const values = { ...fields, gradingPeriodId: period.id };
  const today = todayIn((await school(db)).timeZone);
  // Its title, instructions and files stay the teacher's to change. Work not shown yet counts for no family.
  const next = existing && { ...counting(existing), ...values };
  const moves =
    !existing ||
    !next ||
    next.gradingPeriodId !== existing.gradingPeriodId ||
    next.categoryId !== existing.categoryId ||
    next.pointsPossible !== existing.pointsPossible ||
    next.dueAt !== existing.dueAt ||
    isScheduled({ assignedAt: next.assignedAt ?? existing.assignedAt }, today) !==
      isScheduled(existing, today);
  if (!moves) await grader.stillGrades(db, input.sectionId);
  const closed =
    moves && (await guardClosed(db, grader, input.sectionId, period.id, existing?.gradingPeriodId));
  // After the guard: someone who may not change the period is told that, not what changed in it.
  if (id && version !== undefined)
    await refuseStale(db, t.lineItem, lineItemForm, id, input, version);
  if (period.endsOn < today) {
    // A category added after the period closed has no share of its grade, so the score would not count.
    const c = t.closedGradingRules;
    const [kept] = await db
      .select({ rules: c.rules })
      .from(c)
      .where(and(eq(c.sectionId, input.sectionId), eq(c.gradingPeriodId, period.id)));
    if (kept && !kept.rules.categories.some((k) => k.id === category.id))
      throw new ORPCError("BAD_REQUEST", {
        message: "This grading period closed before the class had this category.",
        data: { reason: "categoryNotInPeriod" },
      });
  }
  const [row] = existing
    ? await db.update(t.lineItem).set(values).where(eq(t.lineItem.id, existing.id)).returning()
    : await db
        .insert(t.lineItem)
        .values({ ...values, ...created, id: `assignment-${crypto.randomUUID()}`, schoolId })
        .returning();
  if (!row) throw new ORPCError("INTERNAL_SERVER_ERROR");
  if (closed) await recordClosedWork(db, grader, existing ?? null, row);
  return row;
}

/** Changes one of a line item's columns that a grade is worked out from. `row` is read in `tx`. */
async function changeLineItem(
  tx: SchoolDb,
  grader: Grader,
  row: LineItemRow,
  set: { pointsPossible: number } | { posted: boolean },
) {
  const closed = await guardClosed(tx, grader, row.sectionId, row.gradingPeriodId);
  const [now] = await tx.update(t.lineItem).set(set).where(eq(t.lineItem.id, row.id)).returning();
  if (!now) throw new ORPCError("NOT_FOUND");
  if (closed) await recordClosedWork(tx, grader, row, now);
  return now;
}

/** New points for a line item (a rubric's total). A closed grading period refuses it even with the same points. */
export const setLineItemPoints = (
  tx: SchoolDb,
  grader: Grader,
  row: LineItemRow,
  pointsPossible: number,
) => changeLineItem(tx, grader, row, { pointsPossible });

/** Post or hold a line item's scores, which moves the averages families see. */
export const setLineItemPosted = (db: SchoolDb, grader: Grader, id: string, posted: boolean) =>
  db.transaction(async (tx) =>
    changeLineItem(tx, grader, await lockWorkToChange(tx, id), { posted }),
  );

// ---- Loading: what the procedures read. The grade calculations are the contract's (grading.ts).

const gradingPeriodRows = shared((db: SchoolDb) =>
  db.select().from(t.gradingPeriod).orderBy(asc(t.gradingPeriod.startsOn)),
);

async function scaleAndPeriod(db: SchoolDb, gradingPeriodId?: string) {
  const [{ scoreScale, timeZone }, periods] = await Promise.all([
    school(db),
    gradingPeriodRows(db),
  ]);
  if (gradingPeriodId && !periods.some((p) => p.id === gradingPeriodId))
    throw new ORPCError("NOT_FOUND", { message: "No such grading period." });
  const today = todayIn(timeZone);
  const period = gradingPeriodId
    ? periods.find((p) => p.id === gradingPeriodId)
    : periodOn(periods, today);
  const past = !!period && period.endsOn < today;
  return {
    scale: scoreScale,
    periodId: period?.id ?? "",
    closed: periodClosed(periods, period?.id, today),
    startsOn: period?.startsOn,
    today,
    // Whom this period's gradebook lists (issue 947): for a past one, anyone there for any part of
    // it, disabled since or not; else those at the school today.
    lists: (p: { disabled: boolean; leftOn: string | null }) =>
      past ? p.leftOn === null || p.leftOn > period.startsOn : isAtSchool(p, today),
  };
}

/** A grading period, and whether it has ended: a closed one may keep older rules (issue 897). */
type Period = { periodId: string; closed: boolean };

const classBook = shared(
  async (db: SchoolDb, sectionIds: SectionId[], { periodId, closed }: Period, shownOn?: string) => {
    const [[categories, rules], items] = await both(
      db,
      both(
        db,
        db
          .select()
          .from(t.category)
          .where(inArray(t.category.sectionId, sectionIds))
          .orderBy(...categoryOrder),
        db.select().from(t.gradingRules).where(inArray(t.gradingRules.sectionId, sectionIds)),
      ),
      db
        .select()
        .from(t.lineItem)
        .where(
          and(
            inArray(t.lineItem.sectionId, sectionIds),
            eq(t.lineItem.gradingPeriodId, periodId),
            shownOn ? lt(t.lineItem.assignedAt, addDays(shownOn, 1)) : undefined,
          ),
        ),
    );
    items.sort((a, b) => a.dueAt.localeCompare(b.dueAt) || a.id.localeCompare(b.id));
    // Read last: a change that commits in between is then seen with the rules it kept.
    const c = t.closedGradingRules;
    const kept = closed
      ? await db
          .select()
          .from(c)
          .where(and(inArray(c.sectionId, sectionIds), eq(c.gradingPeriodId, periodId)))
      : [];
    return [categories, rules, items, kept] as const;
  },
);

const dueDateRows = (db: SchoolDb, itemIds: string[], studentIds?: PersonId[]) =>
  db
    .select({
      lineItemId: t.dueDate.lineItemId,
      studentId: t.dueDate.studentId,
      dueAt: t.dueDate.dueAt,
    })
    .from(t.dueDate)
    .where(
      and(
        inArray(t.dueDate.lineItemId, itemIds),
        studentIds ? inArray(t.dueDate.studentId, studentIds) : undefined,
      ),
    );
const bookDueDates = batched(async (db: SchoolDb, ids: PersonId[], itemIds: string[]) =>
  byId(await dueDateRows(db, itemIds, ids), (d) => d.studentId),
);

/** The category as a closed period names and counts it, by the rules it keeps: one added since has no weight. */
const asKept = (category: Category, kept: ClassRules): Category => ({
  ...category,
  ...(kept.categories.find((k) => k.id === category.id) ?? { weight: 0, dropLowest: 0 }),
});

/**
 * Every average and counted score starts here, so a closed period counts by the rules it keeps.
 * Categories, late and missing rules, one grading period's work (due first, as the fake school orders it) and its results.
 * For a student or parent, `shownOn` leaves out work scheduled after that day (issue 198).
 */
async function bookOf(
  db: SchoolDb,
  sectionIds: SectionId[],
  { periodId, closed }: Period,
  studentId?: PersonId,
  shownOn?: string,
) {
  const [categories, rules, items, keptRows] = await classBook(
    db,
    sectionIds,
    { periodId, closed },
    shownOn,
  );
  const kept = new Map(keptRows.map((k) => [k.sectionId, k.rules]));
  const itemIds = items.map((i) => i.id);
  const [found, dueDates] = items.length
    ? await Promise.all([
        studentId
          ? resultRows(db, studentId, itemIds)
          : db
              .select()
              .from(t.result)
              .where(inArray(t.result.lineItemId, itemIds))
              .then((rows) => rows.map((row) => ({ row, posted: undefined }))),
        // Students' own due dates (issue 197), which the late penalty counts from (issue 265).
        // shortcut: a quiz accommodation's due date (ownDueDates) isn't added here, nor in assignments'
        // to-do or the calendar; read it through quizzes.ts once those reads leave this module.
        studentId ? bookDueDates(db, studentId, itemIds) : dueDateRows(db, itemIds),
      ])
    : [[], []];
  const order = new Map(items.map((li, i) => [li.id, i]));
  // A student's book takes each posted flag from the read that brought the result (seenResultOf).
  const posted = new Set(
    studentId
      ? found.filter((r) => r.posted).map((r) => r.row.lineItemId)
      : items.filter((i) => i.posted).map((i) => i.id),
  );
  const results = found.map((r) => r.row);
  results.sort(
    (a, b) =>
      (order.get(a.lineItemId) ?? 0) - (order.get(b.lineItemId) ?? 0) ||
      a.studentId.localeCompare(b.studentId),
  );
  // A closed period adds its categories in the order it keeps, then any added since: on a rounding boundary
  // the order decides the last digit.
  const place = (c: Category) => {
    const ids = kept.get(c.sectionId)?.categories.map((k) => k.id) ?? [];
    return ids.includes(c.id) ? ids.indexOf(c.id) : ids.length;
  };
  return {
    categories: categories
      .toSorted((a, b) => place(a) - place(b))
      .map((c) => {
        const old = kept.get(c.sectionId);
        return old ? asKept(c, old) : c;
      }),
    rules: new Map<string, GradingRules>(
      [...rules, ...keptRows.map((k) => ({ ...k.rules, sectionId: k.sectionId }))].map((r) => [
        r.sectionId,
        { latePercentPerDay: r.latePercentPerDay, missingPercent: r.missingPercent },
      ]),
    ),
    kept,
    lineItems: items.map((row) => toLineItem(row)),
    results: results.map(toResult),
    dueDates,
    posted,
  };
}

const finalRows = (
  db: SchoolDb,
  sectionIds: SectionId[],
  periodId: string,
  studentIds?: PersonId[],
) =>
  db
    .select()
    .from(t.finalGrade)
    .where(
      and(
        inArray(t.finalGrade.sectionId, sectionIds),
        eq(t.finalGrade.gradingPeriodId, periodId),
        studentIds ? inArray(t.finalGrade.studentId, studentIds) : undefined,
      ),
    );
const studentFinals = batched(
  async (db: SchoolDb, ids: PersonId[], sectionIds: SectionId[], periodId: string) =>
    byId(await finalRows(db, sectionIds, periodId, ids), (r) => r.studentId),
);

/** Teachers' final grades for one grading period, looked up by class and student (issue 203). */
async function finalGradesOf(
  db: SchoolDb,
  sectionIds: SectionId[],
  periodId: string,
  studentId?: PersonId,
) {
  const rows = studentId
    ? await studentFinals(db, studentId, sectionIds, periodId)
    : await finalRows(db, sectionIds, periodId);
  const percents = new Map(rows.map((r) => [`${r.sectionId}:${r.studentId}`, r.percent]));
  return (section: string, student: string) => percents.get(`${section}:${student}`);
}

/** The rules a closed period keeps, if they count otherwise than today's, with the names of that time. */
function keptSince(kept: ClassRules, now: ClassRules): ClassRules | null {
  const counted = (r: ClassRules) =>
    JSON.stringify([
      r.latePercentPerDay,
      r.missingPercent,
      r.categories
        .toSorted((a, b) => a.id.localeCompare(b.id))
        .map((c) => [c.id, c.weight, c.dropLowest]),
    ]);
  return counted(kept) === counted(now) ? null : kept;
}

/** One result's score as the average counts it, for a reader who may see `result`. */
export async function countedFor(
  db: SchoolDb,
  row: Pick<LineItemRow, "sectionId" | "gradingPeriodId">,
  item: LineItem,
  result: Result,
) {
  // The item's date is this student's own already. Without a penalty the rules change nothing, so read none.
  const given = scoreAsCounted(result, item, noRules, []);
  if (result.score === null || !daysLate(result, item.dueAt)) return given;
  const c = t.closedGradingRules;
  const [closed, [kept], [rules]] = await Promise.all([
    anyClosed(db, [row.gradingPeriodId]),
    db
      .select({ rules: c.rules })
      .from(c)
      .where(and(eq(c.sectionId, row.sectionId), eq(c.gradingPeriodId, row.gradingPeriodId))),
    db.select().from(t.gradingRules).where(eq(t.gradingRules.sectionId, row.sectionId)),
  ]);
  return scoreAsCounted(result, item, (closed ? kept?.rules : undefined) ?? rules ?? noRules, []);
}

const rulesVersion = (rules: ClassRules) => JSON.stringify(rules);

type Book = Awaited<ReturnType<typeof bookOf>>;
const forSection = (book: Book, sectionId: string) => {
  const lineItems = book.lineItems.filter((li) => li.sectionId === sectionId);
  const ids = new Set(lineItems.map((li) => li.id));
  return {
    categories: book.categories.filter((c) => c.sectionId === sectionId),
    rules: book.rules.get(sectionId) ?? noRules,
    lineItems,
    results: book.results.filter((r) => ids.has(r.lineItemId)),
    dueDates: book.dueDates.filter((d) => ids.has(d.lineItemId)),
  };
};

const byName = (a: { familyName: string; givenName: string; id: string }, b: typeof a) =>
  a.familyName.localeCompare(b.familyName) ||
  a.givenName.localeCompare(b.givenName) ||
  a.id.localeCompare(b.id);

/**
 * Every student who was ever in the class, so past students keep their results, as the period
 * lists them (issue 947). `left` are those who left the school during the running period: off its
 * lists, and still owed a final grade: by their date, or their account disabled. `lastDays` is for
 * everyone among them with a last day, ahead or past.
 */
async function studentsOf(
  db: SchoolDb,
  studentIds: PersonId[],
  period: Pick<Awaited<ReturnType<typeof scaleAndPeriod>>, "today" | "startsOn" | "lists">,
) {
  const rows = studentIds.length
    ? await db.select().from(t.person).where(inArray(t.person.id, studentIds))
    : [];
  const { today, startsOn } = period;
  const goneDuring = (p: (typeof rows)[number]) =>
    !period.lists(p) &&
    !!startsOn &&
    startsOn <= today &&
    (p.leftOn && p.leftOn <= today ? p.leftOn > startsOn : p.disabled);
  const people = (keep: (p: (typeof rows)[number]) => boolean) =>
    rows.filter(keep).map(toPerson).sort(byName);
  return {
    students: people(period.lists),
    left: people(goneDuring),
    lastDays: Object.fromEntries(
      // A date still ahead locks the same cells; one an account was disabled before is no last day.
      rows.flatMap((p) =>
        p.leftOn && !(p.disabled && p.leftOn > today) ? [[p.id, lastDayOf(p.leftOn)]] : [],
      ),
    ),
  };
}

// ---- Guards

async function readableSection(context: SignedIn, sectionId: SectionId) {
  const section = await sectionOf(context.db, sectionId);
  await can.readWork(context, sectionId);
  return section;
}

// ---- Procedures

/**
 * Which of this work the student can still hand in here, late or not. For the rest, such as paper work, a
 * class they left or a quiz with no attempts left, they ask the teacher.
 */
export async function comesInHere(
  db: SchoolDb,
  student: { id: PersonId; gradeLevel: number | null },
  today: string,
  work: { id: string; sectionId: SectionId; submission: SubmissionMode }[],
): Promise<Set<string>> {
  if (!work.length || !handsInOnline(student)) return new Set();
  const classes = await sectionIdsOf(db, student.id, "student", today);
  const here = work.filter((w) => classes.includes(w.sectionId));
  const quizIds = here.filter((w) => w.submission === "quiz").map((w) => w.id);
  const [quizzes, taken] = quizIds.length
    ? await Promise.all([
        db.select().from(t.quiz).where(inArray(t.quiz.lineItemId, quizIds)),
        db
          .select({ id: t.quizAttempt.lineItemId })
          .from(t.quizAttempt)
          .where(
            and(
              inArray(t.quizAttempt.lineItemId, quizIds),
              eq(t.quizAttempt.studentId, student.id),
              isNotNull(t.quizAttempt.submittedAt),
            ),
          ),
      ])
    : [[], []];
  const openQuizzes = new Set(
    quizzes
      .filter(
        (q) =>
          taken.filter((a) => a.id === q.lineItemId).length <
          quizFor({ ...q, assignmentId: q.lineItemId }, student.id).attempts,
      )
      .map((q) => q.lineItemId),
  );
  return new Set(
    here
      .filter(
        ({ id, submission }) =>
          submission === "online" ||
          submission === "discussion" ||
          (submission === "quiz" && openQuizzes.has(id)),
      )
      .map((w) => w.id),
  );
}

/** A student's grade in each class (gradebook.studentGrades, home.student). */
export async function studentGradesFor(
  context: SignedIn,
  input: { studentId: PersonId; gradingPeriodId?: string | undefined },
) {
  const { db } = context;
  const view = await can.studentWork(context, input.studentId);
  if (!view.sectionIds.length) return [];
  const [sections, { scale, ...period }] = await Promise.all([
    sectionsWhere(db, view.sectionIds),
    scaleAndPeriod(db, input.gradingPeriodId),
  ]);
  const sectionIds = sections.map((s) => s.id);
  const [book, finals] = await Promise.all([
    bookOf(db, sectionIds, period, input.studentId, view.seesHeld ? undefined : context.today),
    finalGradesOf(db, sectionIds, period.periodId, input.studentId),
  ]);
  const teacherIds = [...new Set(sections.flatMap((s) => s.teacherIds))];
  const teachers = await peopleById(db, teacherIds);
  const nameOf = (id: PersonId) => {
    const p = teachers.get(id);
    return p ? `${p.givenName} ${p.familyName}` : "";
  };
  return (await classesFor(context, sections, input.studentId)).map((section) => {
    const { categories, rules, lineItems, results, dueDates } = forSection(book, section.id);
    // Students and parents see held work only once the teacher posts it; missing work still shows.
    const shown = view.seesHeld ? results : results.filter((r) => book.posted.has(r.lineItemId));
    // A teacher's final grade replaces the calculated one, with no sign that it did.
    const percent =
      finals(section.id, input.studentId) ??
      weightedPercent(categories, lineItems, shown, rules, dueDates);
    return {
      section,
      teacherNames: section.teacherIds.map(nameOf),
      percent,
      letter: letterFor(percent, scale),
      missingCount: results.filter((r) => r.status === "missing").length,
      rules,
      dueDates,
      recent: recentGrades(
        view.seesHeld ? shown : shown.map((r) => familyResult(r, true)),
        lineItems,
      ),
    };
  });
}

export const gradebook = {
  studentGrades: os.gradebook.studentGrades.handler(({ context, input }) =>
    studentGradesFor(context, input),
  ),

  classPage: os.gradebook.classPage.handler(async ({ context, input }) => {
    const { db } = context;
    const { studentId, sectionId } = input;
    const view = await can.studentWork(context, studentId);
    // A class the student isn't in and a class that doesn't exist answer the same.
    if (!view.sectionIds.includes(sectionId)) throw new ORPCError("NOT_FOUND");
    const [section, { scale, ...period }] = await Promise.all([
      sectionOf(db, sectionId),
      scaleAndPeriod(db),
    ]);
    const [book, finals, people] = await Promise.all([
      bookOf(db, [sectionId], period, studentId, view.seesHeld ? undefined : context.today),
      finalGradesOf(db, [sectionId], period.periodId, studentId),
      peopleById(db, [studentId, ...section.teacherIds]),
    ]);
    const { categories, rules, lineItems, results, dueDates } = forSection(book, sectionId);
    const isPosted = (r: Result) => view.seesHeld || book.posted.has(r.lineItemId);
    const shown = results.filter(isPosted);
    const final = finals(sectionId, studentId);
    const workings = gradeWorkings(categories, lineItems, shown, rules, dueDates);
    const percent = final ?? workings.percent;
    // The work staff count and the family can't see yet: not posted, or shown from a later day.
    const hidden = new Set(
      lineItems
        .filter((li) => !book.posted.has(li.id) || isScheduled(li, context.today))
        .map((li) => li.id),
    );
    const resultOfItem = new Map(results.map((r) => [r.lineItemId, r]));
    const work = lineItems.flatMap((li) => {
      const result = resultOfItem.get(li.id);
      const lineItem = { ...li, dueAt: dueAtFor(li, studentId, dueDates) };
      return result ? [{ lineItem, result }] : [];
    });
    const missingIds = work.filter((w) => w.result.status === "missing").map((w) => w.lineItem.id);
    const open = await comesInHere(
      db,
      mustExist(people.get(studentId)),
      context.today,
      missingIds.length
        ? await db
            .select({
              id: t.lineItem.id,
              sectionId: t.lineItem.sectionId,
              submission: t.lineItem.submission,
            })
            .from(t.lineItem)
            .where(inArray(t.lineItem.id, missingIds))
        : [],
    );
    const commented = shown.filter((r) => r.comment).map((r) => r.lineItemId);
    const authors = new Map(
      commented.length
        ? (
            await db
              .select({ id: t.result.lineItemId, person: t.person })
              .from(t.result)
              .innerJoin(t.person, eq(t.person.id, t.result.commentBy))
              .where(
                and(eq(t.result.studentId, studentId), inArray(t.result.lineItemId, commented)),
              )
          ).map((r) => [r.id, `${r.person.givenName} ${r.person.familyName}`])
        : [],
    );
    const commentOf = (r: Result) =>
      isPosted(r) && r.comment ? { text: r.comment, by: authors.get(r.lineItemId) ?? null } : null;
    const who = mustExist(people.get(studentId));
    return {
      section: { id: section.id, courseName: section.courseName },
      ...(view.seesHeld && {
        student: {
          name: `${who.givenName} ${who.familyName}`,
          ...(who.leftOn && who.leftOn <= context.today && { lastDay: lastDayOf(who.leftOn) }),
          heldScores:
            final === undefined
              ? shown.filter((r) => hidden.has(r.lineItemId) && counts(r)).length
              : 0,
        },
      }),
      teacherNames: section.teacherIds.flatMap((id) => {
        const p = people.get(id);
        return p ? [`${p.givenName} ${p.familyName}`] : [];
      }),
      percent,
      letter: letterFor(percent, scale),
      change: gradeMove(forSection(book, sectionId), shown, final, context.today),
      // A family isn't told that the teacher's grade replaced the calculated one (issue 203).
      workings: view.seesHeld || percent === workings.percent ? workings : null,
      missing: work
        .filter((w) => w.result.status === "missing")
        .map(({ lineItem, result }) => {
          return {
            lineItem,
            turnIn:
              workStatus(result) !== "missing"
                ? ("handedIn" as const)
                : open.has(lineItem.id)
                  ? ("online" as const)
                  : ("teacher" as const),
            comment: commentOf(result),
          };
        }),
      scores: work
        .filter(
          ({ result: r }) =>
            r.status !== "missing" && isPosted(r) && (r.score !== null || r.status === "excused"),
        )
        .reverse()
        .map(({ lineItem, result }) => ({
          lineItem,
          ...scoreAsCounted(result, lineItem, rules, dueDates),
          comment: commentOf(result),
        })),
    };
  }),

  section: os.gradebook.section.handler(async ({ context, input }) => {
    const { db } = context;
    const section = await readableSection(context, input.sectionId);
    const period = await scaleAndPeriod(db, input.gradingPeriodId);
    const [book, { students, left, lastDays }, finals] = await Promise.all([
      bookOf(db, [section.id], period),
      studentsOf(db, section.studentIds, period),
      finalGradesOf(db, [section.id], period.periodId),
    ]);
    const kept = book.kept.get(section.id);
    const { categories, rules, lineItems, results, dueDates } = forSection(book, section.id);
    const everyone = [...students, ...left];
    const averages = Object.fromEntries(
      everyone.map((s) => [
        s.id,
        weightedPercent(
          categories,
          lineItems,
          results.filter((r) => r.studentId === s.id),
          rules,
          dueDates,
        ),
      ]),
    );
    const overrides = Object.fromEntries(
      everyone.flatMap((s) => {
        const percent = finals(section.id, s.id);
        return percent === undefined ? [] : [[s.id, percent]];
      }),
    );
    return {
      section,
      categories,
      rules,
      keptRules: kept ? keptSince(kept, await rulesOf(db, section.id)) : null,
      lineItems,
      held: lineItems.filter((li) => !book.posted.has(li.id)).map((li) => li.id),
      students,
      // Left out when nobody has gone.
      ...(left.length && { left }),
      ...(Object.keys(lastDays).length && { lastDays }),
      results,
      dueDates,
      averages,
      overrides,
    };
  }),

  gradingRules: os.gradebook.gradingRules.handler(async ({ context, input: { sectionId } }) => {
    const { db } = context;
    await can.gradeWork(context, sectionId);
    await sectionOf(db, sectionId);
    const [rules, { closedGrades }, work, mayChangeCategories] = await Promise.all([
      rulesOf(db, sectionId),
      school(db),
      db
        .select({ id: t.lineItem.categoryId, n: sql<number>`count(*)::int` })
        .from(t.lineItem)
        .where(eq(t.lineItem.sectionId, sectionId))
        .groupBy(t.lineItem.categoryId),
      can.mayChangeCategories(context, sectionId),
    ]);
    const workIn = new Map(work.map((w) => [w.id, w.n]));
    return {
      ...rules,
      categories: rules.categories.map((c) => ({ ...c, work: workIn.get(c.id) ?? 0 })),
      mayChangeCategories,
      closedRules: closedGrades.rules,
      version: rulesVersion(rules),
    };
  }),

  setGradingRules: os.gradebook.setGradingRules.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    const { sectionId, version, closedRules, categories, ...rules } = input;
    await can.gradeWork(context, sectionId);
    await sectionOf(db, sectionId);
    return audit.change(db, async (tx) => {
      await lockClosedAccess(tx);
      // The school's choices stay as they are until this ends, and so do this person's roles.
      const [row] = await tx.select().from(t.school).for("share");
      const now = await viewingNow(tx, context);
      await can.gradeWork(now, sectionId);
      const mayChangeCategories = await can.mayChangeCategories(now, sectionId);
      const before = await lockedRules(tx, sectionId);
      // A new category is sent without an ID and its reply can be lost, so it takes the one in its place.
      const contents = (r: GradingRules, list: typeof categories) => [
        r.latePercentPerDay,
        r.missingPercent,
        list.map((c, i) => [c.id ?? before.categories[i]?.id, c.name, c.weight, c.dropLowest]),
      ];
      refuseStaleList(
        { version: rulesVersion(before), contents: contents(before, before.categories) },
        contents(rules, categories),
        // The editor said what happens to closed quarters: never save the other thing (issue 893).
        closedRules === mustExist(row).closedGrades.rules ? version : "",
      );
      // Each category sent is the class's own with its ID, else with its name, else a new one.
      const left = new Map(before.categories.map((c) => [c.id, c]));
      const known = categories.map(({ id }) => (id && left.delete(id) ? id : undefined));
      const next = categories.map((c, i) => {
        const id = known[i] ?? [...left.values()].find((k) => sameCategoryName(k.name, c.name))?.id;
        if (id) left.delete(id);
        return { ...c, id: id ?? `category-${randomUUID()}` };
      });
      const shares = (list: typeof next) =>
        list.map(({ id, name, weight }) => ({ id, name, weight }));
      if (
        !mayChangeCategories &&
        JSON.stringify(shares(next)) !== JSON.stringify(shares(before.categories))
      )
        throw new ORPCError("FORBIDDEN", {
          message: "The school keeps grade categories from teachers.",
        });
      const settings = (r: GradingRules, list: typeof next): GradingSettings => ({
        latePercentPerDay: r.latePercentPerDay,
        missingPercent: r.missingPercent,
        dropLowest: Object.fromEntries(list.map((c) => [c.id, c.dropLowest])),
        categories: shares(list),
      });
      const was = settings(before, before.categories);
      const after = settings(rules, next);
      const changed = JSON.stringify(was) !== JSON.stringify(after);
      if (changed) await settleClosedRules(tx, schoolId, sectionId, before);
      const removed = [...left.keys()];
      if (removed.length) {
        // Waits for work being saved in them (saveLineItemIn), and makes new work wait for this.
        await tx.select().from(t.category).where(inArray(t.category.id, removed)).for("update");
        const used = await tx
          .selectDistinct({ id: t.lineItem.categoryId })
          .from(t.lineItem)
          .where(inArray(t.lineItem.categoryId, removed));
        if (used.length)
          throw new ORPCError("BAD_REQUEST", {
            message: "Move a category's assignments to another one before you remove it.",
            data: { reason: "categoryInUse", ids: used.map((u) => u.id) },
          });
        await tx.delete(t.category).where(inArray(t.category.id, removed));
      }
      const k = t.category;
      await tx
        .insert(k)
        .values(next.map((c, position) => ({ ...c, position, schoolId, sectionId })))
        .onConflictDoUpdate({
          target: k.id,
          set: {
            name: excluded(k.name),
            weight: excluded(k.weight),
            dropLowest: excluded(k.dropLowest),
            position: excluded(k.position),
          },
        });
      await tx
        .insert(t.gradingRules)
        .values({ schoolId, sectionId, ...rules })
        .onConflictDoUpdate({ target: t.gradingRules.sectionId, set: rules });
      return {
        result: undefined,
        audit: !changed
          ? null
          : {
              schoolId,
              actorId: context.viewer.id,
              action: "gradingRules.changed",
              subjectId: sectionId,
              before: was,
              after,
            },
      };
    });
  }),

  standardCategories: os.gradebook.standardCategories.handler(async ({ context }) => {
    can.changeSchoolSettings(context.viewer);
    const { gradeCategories, teachersChangeCategories } = await school(context.db);
    return {
      categories: gradeCategories,
      teachersMayChange: teachersChangeCategories,
      version: listVersion(gradeCategories),
    };
  }),

  setStandardCategories: os.gradebook.setStandardCategories.handler(async ({ context, input }) => {
    can.changeSchoolSettings(context.viewer);
    return context.db.transaction(async (tx) => {
      const [row] = await tx.select().from(t.school).for("no key update");
      const stored = listVersion(mustExist(row).gradeCategories);
      const sent = listVersion(input.categories);
      refuseStaleList({ version: stored, contents: stored }, sent, input.version);
      await tx.update(t.school).set({ gradeCategories: input.categories });
      return { version: sent };
    });
  }),

  setTeachersChangeCategories: os.gradebook.setTeachersChangeCategories.handler(
    async ({ context, input }) => {
      can.changeSchoolSettings(context.viewer);
      await context.db.update(t.school).set({ teachersChangeCategories: input.on });
    },
  ),

  closedGrades: os.gradebook.closedGrades.handler(async ({ context }) => {
    can.changeSchoolSettings(context.viewer);
    return (await school(context.db)).closedGrades;
  }),

  setClosedGrades: os.gradebook.setClosedGrades.handler(async ({ context, input }) => {
    const { db, schoolId, viewer } = context;
    can.changeSchoolSettings(viewer);
    return audit.change(db, async (tx) => {
      await lockClosedAccessToChange(tx);
      can.changeSchoolSettings((await viewingNow(tx, context)).viewer);
      const [row] = await tx.select().from(t.school).for("no key update");
      const before = mustExist(row).closedGrades;
      const after = ClosedGrades.parse({ ...before, ...input });
      if (before.rules === after.rules && before.scores === after.scores)
        return { result: after, audit: null };
      await tx.update(t.school).set({ closedGrades: after });
      return {
        result: after,
        audit: {
          schoolId,
          actorId: viewer.id,
          subjectId: schoolId,
          action: "closedGrades.changed",
          before,
          after,
        },
      };
    });
  }),

  closedAccess: os.gradebook.closedAccess.handler(async ({ context, input: { sectionId } }) => {
    const { db } = context;
    const { teacherIds } = await readableSection(context, sectionId);
    const [{ closedGrades }, mayChange, groups] = await Promise.all([
      school(db),
      can.mayChangeClosedGrades(context),
      staffGroupRows(db),
    ]);
    if (closedGrades.scores === "noOne") return { mayChange: false, names: [] };
    const staff = await db
      .select()
      .from(t.person)
      .where(
        and(
          eq(t.person.disabled, false),
          or(
            arrayOverlaps(t.person.roles, ["admin", "teacher"]),
            inArray(t.person.id, namedInGroups(groups)),
          ),
        ),
      );
    const allowed = (await withAccess(db, staff)).filter(
      (p) =>
        holds(p, "changeClosedGrades", sectionId) ||
        (closedGrades.scores === "teachers" && teacherIds.includes(p.id)),
    );
    return {
      mayChange: mayChange(sectionId),
      names: allowed.sort(byName).map((p) => `${p.givenName} ${p.familyName}`),
    };
  }),

  setFinalGrade: os.gradebook.setFinalGrade.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    const { sectionId, studentId, percent } = input;
    await can.gradeWork(context, sectionId, studentId);
    if (!(await wasStudentOf(db, sectionId, studentId))) throw new ORPCError("NOT_FOUND");
    const { periodId, startsOn } = await scaleAndPeriod(db, input.gradingPeriodId);
    if (!periodId || !startsOn) throw new ORPCError("NOT_FOUND");
    const grader = graderOf(context);
    // A period that began after they left has no grade to give (issue 947).
    const [student] = await db.select().from(t.person).where(eq(t.person.id, studentId));
    if (student?.leftOn && startsOn >= student.leftOn)
      throw new ORPCError("BAD_REQUEST", { message: "The student had left the school by then." });
    const key = and(
      eq(t.finalGrade.sectionId, sectionId),
      eq(t.finalGrade.studentId, studentId),
      eq(t.finalGrade.gradingPeriodId, periodId),
    );
    return audit.change(db, async (tx) => {
      await lockClosedAccess(tx);
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`final:${sectionId}:${studentId}:${periodId}`}))`,
      );
      await guardClosed(tx, grader, sectionId, periodId);
      const [prev] = await tx.select().from(t.finalGrade).where(key);
      const before = prev?.percent ?? null;
      if (before === percent) return { result: { percent }, audit: null };
      if (percent === null) await tx.delete(t.finalGrade).where(key);
      else
        await tx
          .insert(t.finalGrade)
          .values({ schoolId, sectionId, studentId, gradingPeriodId: periodId, percent })
          .onConflictDoUpdate({
            target: [t.finalGrade.sectionId, t.finalGrade.studentId, t.finalGrade.gradingPeriodId],
            set: { percent },
          });
      return {
        result: { percent },
        audit: {
          schoolId,
          actorId: context.viewer.id,
          action: "grade.overridden",
          subjectId: studentId,
          sectionId,
          gradingPeriodId: periodId,
          before,
          after: percent,
        },
      };
    });
  }),

  setResult: os.gradebook.setResult.handler(async ({ context, input }) => {
    const { db } = context;
    const item = await lineItemFor(db, input.lineItemId);
    await can.gradeWork(context, item.sectionId, input.studentId);
    if (!(await wasStudentOf(db, item.sectionId, input.studentId)))
      throw new ORPCError("NOT_FOUND");
    const { lineItemId: _l, studentId, ...edit } = input;
    return grade(db, { grader: graderOf(context), item, studentId, edit });
  }),

  trend: os.gradebook.trend.handler(async ({ context, input }) => {
    const { db } = context;
    const view = await can.studentWork(context, input.studentId);
    const { sectionIds } = view;
    if (!sectionIds.length) return [];
    const period = await scaleAndPeriod(db);
    const [book, finals] = await Promise.all([
      bookOf(db, sectionIds, period, input.studentId, view.seesHeld ? undefined : context.today),
      finalGradesOf(db, sectionIds, period.periodId, input.studentId),
    ]);
    return sectionIds.map((sectionId) => {
      const sectionBook = forSection(book, sectionId);
      const own = sectionBook.results.filter((r) => view.seesHeld || book.posted.has(r.lineItemId));
      const final = finals(sectionId, input.studentId);
      return {
        sectionId,
        points: gradeTrend(sectionBook, own, final, context.today),
        change: gradeMove(sectionBook, own, final, context.today),
      };
    });
  }),

  glance: os.gradebook.glance.handler(async ({ context, input }) => {
    const { db } = context;
    const section = await readableSection(context, input.sectionId);
    const { scale, ...period } = await scaleAndPeriod(db);
    const [book, finals] = await Promise.all([
      bookOf(db, [section.id], period),
      finalGradesOf(db, [section.id], period.periodId),
    ]);
    const { students } = await studentsOf(db, section.studentIds, period);
    const glance = classGlance(forSection(book, section.id), students, scale, (id) =>
      finals(section.id, id),
    );
    return { section, ...glance };
  }),
};
