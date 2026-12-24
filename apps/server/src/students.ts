// The office's Students list and each student's page (issue 946). Only those who manage people.
import { createHash } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { GroupLeavingResult, holds, type PersonId, searchKey } from "@school-os/contract";
import {
  and,
  arrayContains,
  asc,
  eq,
  inArray,
  ne,
  notInArray,
  or,
  sql,
  TransactionRollbackError,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  authed,
  can,
  isAtSchool,
  keepsStaffNews,
  lastDayOf,
  sectionIdsOf,
  type Context,
} from "./access.ts";
import { addDays, schoolToday } from "./clock.ts";
import { peopleById, sectionsWhere } from "./core.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";
import { changeLeaving, changeLeavings } from "./leaving.ts";
import { recipients } from "./messaging.ts";
import { approved, personNameMatches } from "./search-names.ts";

const os = authed;
type PersonRow = typeof t.person.$inferSelect;

const name = (p: PersonRow) => ({
  id: p.id,
  givenName: p.givenName,
  familyName: p.familyName,
  ...(p.arabicName && { arabicName: p.arabicName }),
  ...(p.arabicGivenName && { arabicGivenName: p.arabicGivenName }),
});

const summary = (p: PersonRow, today: string) => {
  const here = isAtSchool(p, today);
  // An account disabled before its leaving date left on a day nobody recorded: give no date.
  const lastDay = p.leftOn && (here || p.leftOn <= today) ? lastDayOf(p.leftOn) : undefined;
  return {
    ...name(p),
    ...(p.gradeLevel !== null && { gradeLevel: p.gradeLevel }),
    ...(!here && { left: true as const }),
    ...(lastDay && { lastDay }),
  };
};

const isStudent = arrayContains(t.person.roles, ["student"]);
const byName = [asc(t.person.familyName), asc(t.person.givenName), asc(t.person.id)];

/**
 * Which of these students' parents stop getting news once they are gone, and which still do, for
 * other children who are still at the school on that day. Staff parents keep staff news, so are
 * not said to stop.
 */
async function families(db: SchoolDb, studentIds: PersonId[], day: string) {
  const g = t.guardianship;
  const parents = await db
    .select({ person: t.person })
    .from(g)
    .innerJoin(t.person, eq(t.person.id, g.guardianId))
    // Only those who get this child's notices can stop getting them.
    .where(
      and(
        inArray(g.studentId, studentIds),
        eq(g.receivesNotices, true),
        eq(t.person.disabled, false),
      ),
    )
    .orderBy(...byName);
  // A parent of two of them is one parent.
  const each = [...new Map(parents.map((p) => [p.person.id, p])).values()];
  const others = each.length
    ? await db
        .select({ parentId: g.guardianId, child: t.person })
        .from(g)
        .innerJoin(t.person, eq(t.person.id, g.studentId))
        .where(
          and(
            isStudent,
            // Brothers and sisters leaving in the same save don't count.
            notInArray(t.person.id, studentIds),
            eq(g.receivesNotices, true),
            inArray(
              g.guardianId,
              each.map((p) => p.person.id),
            ),
          ),
        )
        .orderBy(asc(t.person.gradeLevel), ...byName)
    : [];
  const stops: ReturnType<typeof name>[] = [];
  const stays = new Map<
    string,
    { parents: ReturnType<typeof name>[]; children: ReturnType<typeof name>[] }
  >();
  for (const { person } of each) {
    const children = others
      .filter((o) => o.parentId === person.id && isAtSchool(o.child, day))
      .map((o) => name(o.child));
    if (!children.length) {
      if (!keepsStaffNews(person)) stops.push(name(person));
      continue;
    }
    const key = children.map((c) => c.id).join();
    const group = stays.get(key) ?? { parents: [], children };
    group.parents.push(name(person));
    stays.set(key, group);
  }
  return { stops, stays: [...stays.values()] };
}

/** Runs the save itself, then rolls it back: what it says is what saving does. */
async function dryRun<T>(db: SchoolDb, run: (tx: SchoolDb) => Promise<T>) {
  const result: { value?: T } = {};
  await db
    .transaction(async (tx) => {
      result.value = await run(tx);
      tx.rollback();
    })
    .catch((error: unknown) => {
      if (!(error instanceof TransactionRollbackError)) throw error;
    });
  return result.value;
}

type Group = Awaited<ReturnType<typeof changeLeavings>>;

/** What the first send of a save answered, less the Undo of anyone changed since. */
async function sinceThen(db: SchoolDb, first: GroupLeavingResult): Promise<GroupLeavingResult> {
  const ids = first.saved.map((s) => s.studentId);
  if (!ids.length) return first;
  const records = await db
    .select({ studentId: t.studentLeaving.studentId, undo: t.studentLeaving.undo })
    .from(t.studentLeaving)
    .where(inArray(t.studentLeaving.studentId, ids));
  const saved = first.saved.filter(
    (s) => records.find((x) => x.studentId === s.studentId)?.undo?.id === s.saveId,
  );
  const changed = ids.filter((id) => !saved.some((s) => s.studentId === id));
  const people = changed.length
    ? await db
        .select()
        .from(t.person)
        .where(inArray(t.person.id, changed))
        .orderBy(...byName)
    : [];
  return { ...first, saved, changedSince: people.map(name) };
}

/** Each booking with whose it is, students by name, for the screen. */
function groupChanges({ students }: Group) {
  const sorted = students.toSorted(
    (a, b) =>
      a.student.familyName.localeCompare(b.student.familyName) ||
      a.student.givenName.localeCompare(b.student.givenName),
  );
  const of = (key: "cancelled" | "restored" | "lost") =>
    sorted.flatMap((s) => s[key].map((booking) => ({ student: name(s.student), booking })));
  return { cancelled: of("cancelled"), restored: of("restored"), lost: of("lost") };
}

/** One change to a student's last day, its notices stored with it. */
async function save(
  context: Context & { db: SchoolDb },
  input: Parameters<typeof changeLeaving>[1],
) {
  return context.db.transaction(async (tx) => {
    const done = await changeLeaving(tx, input);
    if (!done) throw new ORPCError("NOT_FOUND");
    if (done === "changed") throw new ORPCError("CONFLICT");
    const { notices, ...result } = done;
    if (notices.length) await context.storeNotices?.(tx, notices);
    return result;
  });
}

function groupBy<T>(rows: T[], keyOf: (row: T) => string) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return groups;
}

export const students = {
  list: os.students.list.handler(async ({ context, input }) => {
    const { db, today } = context;
    can.manageStudents(context.viewer);
    // Punctuation alone has nothing to match.
    const text = searchKey(input.query ?? "") ? (input.query ?? "").trim() : "";
    const guardian = alias(t.person, "guardian");
    const nicknamed = text
      ? (await approved(context, { text, intent: "find" }, true)).ids("person")
      : [];
    const rows = await db
      .select()
      .from(t.person)
      .where(
        and(
          isStudent,
          text
            ? or(
                personNameMatches(t.person, text, true).where,
                inArray(sql`${t.person.id}`, nicknamed),
                inArray(
                  t.person.id,
                  db
                    .select({ id: t.guardianship.studentId })
                    .from(t.guardianship)
                    .innerJoin(guardian, eq(guardian.id, t.guardianship.guardianId))
                    .where(personNameMatches(guardian, text, true).where),
                ),
              )
            : undefined,
        ),
      )
      .orderBy(...byName);
    const links = rows.length
      ? await db
          .select({ studentId: t.guardianship.studentId, person: t.person })
          .from(t.guardianship)
          .innerJoin(t.person, eq(t.person.id, t.guardianship.guardianId))
          .where(
            inArray(
              t.guardianship.studentId,
              rows.map((r) => r.id),
            ),
          )
          .orderBy(...byName)
      : [];
    const parents = groupBy(links, (l) => l.studentId);
    const leaving = rows.filter((r) => r.leftOn).map((r) => r.id);
    const reasons = leaving.length
      ? await db
          .select({ studentId: t.studentLeaving.studentId, reason: t.studentLeaving.reason })
          .from(t.studentLeaving)
          .where(inArray(t.studentLeaving.studentId, leaving))
      : [];
    const why = new Map(reasons.map((r) => [r.studentId, r.reason]));
    return rows.map((r) => {
      const reason = why.get(r.id);
      return {
        ...summary(r, today),
        ...(reason && { reason }),
        parents: (parents.get(r.id) ?? []).map((l) => name(l.person)),
      };
    });
  }),

  leavingPreview: os.students.leavingPreview.handler(async ({ context, input }) => {
    const { db, viewer } = context;
    can.manageStudents(viewer);
    const { studentId } = input;
    const leftOn = addDays(input.lastDay, 1);
    const done = await dryRun(db, (tx) =>
      changeLeaving(tx, { actorId: viewer.id, studentId, leftOn }),
    );
    if (!done || done === "changed") throw new ORPCError("NOT_FOUND");
    const today = await schoolToday(db);
    const { cancelled, restored, lost, familyTold } = done;
    return {
      familyTold,
      ...(await families(db, [studentId], leftOn > today ? leftOn : today)),
      cancelled,
      restored,
      lost,
    };
  }),

  setLeaving: os.students.setLeaving.handler(({ context, input }) => {
    can.manageStudents(context.viewer);
    const { studentId, lastDay, reason, seen } = input;
    return save(context, {
      actorId: context.viewer.id,
      studentId,
      leftOn: lastDay && addDays(lastDay, 1),
      reason,
      seen: seen && { leftOn: seen.lastDay && addDays(seen.lastDay, 1), reason: seen.reason },
    });
  }),

  undoLeaving: os.students.undoLeaving.handler(({ context, input }) => {
    can.manageStudents(context.viewer);
    return save(context, {
      actorId: context.viewer.id,
      studentId: input.studentId,
      undoOf: input.saveId,
    });
  }),

  leavingGroupPreview: os.students.leavingGroupPreview.handler(async ({ context, input }) => {
    const { db, viewer } = context;
    can.manageStudents(viewer);
    const ids = [...new Set(input.studentIds)];
    const leftOn = addDays(input.lastDay, 1);
    const done = await dryRun(db, (tx) =>
      changeLeavings(
        tx,
        viewer.id,
        ids.map((studentId) => ({ studentId, leftOn })),
      ),
    );
    if (!done || done.refused.size) throw new ORPCError("NOT_FOUND");
    const today = await schoolToday(db);
    return {
      familyTold: done.students.some((s) => s.familyTold),
      ...(await families(db, ids, leftOn > today ? leftOn : today)),
      ...groupChanges(done),
    };
  }),

  setLeavingGroup: os.students.setLeavingGroup.handler(({ context, input }) => {
    const { viewer } = context;
    can.manageStudents(viewer);
    const { lastDay, reason, saveId } = input;
    const inputs = [...new Map(input.students.map((s) => [s.studentId, s])).values()].map(
      ({ studentId, seen }) => ({
        studentId,
        leftOn: addDays(lastDay, 1),
        reason,
        seen: { leftOn: seen.lastDay && addDays(seen.lastDay, 1), reason: seen.reason },
      }),
    );
    // The same record a resent Idempotency-Key gets (app.ts), kept with the change it answers for.
    const r = t.idempotentRequest;
    const key = `students.setLeavingGroup ${saveId}`;
    const mine = and(eq(r.personId, viewer.id), eq(r.key, key));
    const requestHash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    // Everyone or nobody: a refusal rolls all of it back, the record of the ID too.
    return context.db.transaction(async (tx) => {
      // A second send of this ID waits here until the first has committed or rolled back.
      const claimed = await tx
        .insert(r)
        .values({ personId: viewer.id, key, requestHash })
        .onConflictDoNothing()
        .returning({ key: r.key });
      if (!claimed.length) {
        const [first] = await tx.select().from(r).where(mine);
        if (first?.requestHash !== requestHash || !first.body) throw new ORPCError("BAD_REQUEST");
        return sinceThen(tx, GroupLeavingResult.parse(JSON.parse(first.body)));
      }
      // Nor an ID someone else used, or one a single save gave for its Undo.
      const [others] = await tx.select({ key: r.key }).from(r).where(eq(r.key, key)).offset(1);
      const [single] = await tx
        .select({ id: t.studentLeaving.studentId })
        .from(t.studentLeaving)
        .where(sql`${t.studentLeaving.undo}->>'id' = ${saveId}`)
        .limit(1);
      if (others || single) throw new ORPCError("BAD_REQUEST");
      const done = await changeLeavings(tx, viewer.id, inputs);
      const why = [...done.refused.values()];
      if (why.includes("missing")) throw new ORPCError("NOT_FOUND");
      if (why.length) throw new ORPCError("CONFLICT");
      if (done.notices.length) await context.storeNotices?.(tx, done.notices);
      const result = {
        saved: done.students.flatMap((s) =>
          s.saveId ? [{ studentId: s.student.id, saveId: s.saveId }] : [],
        ),
        changedSince: [],
        ...groupChanges(done),
      };
      await tx
        .update(r)
        .set({ status: 200, body: JSON.stringify(result) })
        .where(mine);
      return result;
    });
  }),

  undoLeavingGroup: os.students.undoLeavingGroup.handler(({ context, input }) => {
    can.manageStudents(context.viewer);
    const inputs = [...new Map(input.saved.map((s) => [s.studentId, s])).values()].map(
      ({ studentId, saveId }) => ({ studentId, undoOf: saveId }),
    );
    return context.db.transaction(async (tx) => {
      const done = await changeLeavings(tx, context.viewer.id, inputs);
      if ([...done.refused.values()].includes("missing")) throw new ORPCError("NOT_FOUND");
      if (done.notices.length) await context.storeNotices?.(tx, done.notices);
      // Those changed since keep their later change; the screen names them.
      const skipped = done.refused.size
        ? await tx
            .select()
            .from(t.person)
            .where(inArray(t.person.id, [...done.refused.keys()]))
            .orderBy(...byName)
        : [];
      return { undone: done.students.length, skipped: skipped.map(name), ...groupChanges(done) };
    });
  }),

  get: os.students.get.handler(async ({ context, input }) => {
    const { db, today, viewer } = context;
    can.manageStudents(viewer);
    const id: PersonId = input.studentId;
    const [student] = await db
      .select()
      .from(t.person)
      .where(and(eq(t.person.id, id), isStudent));
    if (!student) throw new ORPCError("NOT_FOUND");
    const here = isAtSchool(student, today);

    const links = await db
      .select({ separate: t.guardianship.separateHousehold, person: t.person })
      .from(t.guardianship)
      .innerJoin(t.person, eq(t.person.id, t.guardianship.guardianId))
      .where(eq(t.guardianship.studentId, id))
      .orderBy(...byName);
    const guardianIds = links.map((l) => l.person.id);
    const studentFamilies = db
      .select({ id: t.familyMember.familyId })
      .from(t.familyMember)
      .where(and(eq(t.familyMember.personId, id), eq(t.familyMember.kind, "student")));
    const members = await db
      .select()
      .from(t.familyMember)
      .where(
        and(eq(t.familyMember.kind, "guardian"), inArray(t.familyMember.familyId, studentFamilies)),
      );
    // A parent marked as living apart is always alone, whatever the family records say.
    const households = groupBy(links, (l) =>
      l.separate
        ? l.person.id
        : (members.find((m) => m.personId === l.person.id)?.familyId ?? l.person.id),
    );
    // Contacts go to those who see them today, on the office's absence list, and only while both
    // are at the school: a former student keeps only permanent-record fields (docs/privacy.md).
    const contacts = here && holds(viewer, "keepRegister");

    const siblings = guardianIds.length
      ? await db
          .select()
          .from(t.person)
          .where(
            and(
              isStudent,
              ne(t.person.id, id),
              inArray(
                t.person.id,
                db
                  .select({ id: t.guardianship.studentId })
                  .from(t.guardianship)
                  .where(inArray(t.guardianship.guardianId, guardianIds)),
              ),
            ),
          )
          .orderBy(asc(t.person.gradeLevel), ...byName)
      : [];

    // Every class they were ever in: `recipients` keeps those still open to the viewer (issue 947).
    const everIn = await sectionIdsOf(db, id, "student");
    const about = summary(student, today);
    const day = (!here && about.lastDay) || today;
    // The classes they had that day, left or disabled since or not (issue 947).
    const sections = everIn.length
      ? (await sectionsWhere(db, everIn, day, true)).filter((s) => s.studentIds.includes(id))
      : [];
    const teachers = await peopleById(
      db,
      sections.flatMap((s) => s.teacherIds),
    );
    // Exactly who the New message screen offers, so the button never leads to a dead end.
    const writable = await recipients(db, viewer, today, everIn);
    const messageSectionId = writable.find((r) => r.students.some((s) => s.student.id === id))
      ?.section.id;

    const [kept] = await db
      .select({ reason: t.studentLeaving.reason })
      .from(t.studentLeaving)
      .where(eq(t.studentLeaving.studentId, id));

    return {
      ...about,
      ...(student.leftOn && {
        leaving: {
          lastDay: lastDayOf(student.leftOn),
          ...(kept?.reason && { reason: kept.reason }),
        },
      }),
      ...(student.disabled && { locked: true as const }),
      households: [...households.values()].map((household) =>
        household.map(({ person }) => ({
          ...name(person),
          ...(contacts &&
            !person.disabled && {
              ...(person.phone && { phone: person.phone }),
              ...(person.email && { email: person.email }),
            }),
        })),
      ),
      siblings: siblings.filter((s) => isAtSchool(s, today)).map((s) => summary(s, today)),
      classes: sections.map((s) => ({
        id: s.id,
        courseName: s.courseName,
        teachers: s.teacherIds.flatMap((teacher) => {
          const row = teachers.get(teacher);
          return row ? [name(row)] : [];
        }),
      })),
      ...(messageSectionId && { messageSectionId }),
    };
  }),
};
