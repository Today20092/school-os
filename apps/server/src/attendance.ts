// The legal daily register on PostgreSQL (issue 130, docs/features.md). Teachers and covering
// substitutes mark a class on the day they take it (sent later from the offline queue, it keeps that
// day); the first class to mark a student sets their daily row, which the
// office can correct on any day so far, with a reason and an audit entry. Absent and tardy marks
// tell the guardians who receive notices. A group that takes attendance (issue 511) keeps its own
// register, by `group_id`, apart from the daily one, and sends no notices. Staff never mark their own
// child: the office marks a child whom everyone who runs the class or group is a parent of.
import { ORPCError } from "@orpc/server";
import {
  holds,
  meetsOn,
  periodOn,
  runsGroup,
  StudentGroup,
  TAKE_WINDOW_DAYS,
  TAKE_WINDOW_MESSAGE,
  type ErrorData,
  type AttendanceRecord,
  type AttendanceStatus,
  type PersonId,
  type SectionId,
} from "@school-os/contract";
import { and, asc, eq, gte, inArray, isNull, lte, sql, type SQL } from "drizzle-orm";
import {
  can,
  childrenAmong,
  inForceOn,
  isOwnChild,
  mustExist,
  atSchool,
  authed,
  type SignedIn,
  awayOn,
  holdsTeacherRole,
  memberOn,
  factsOf,
  stillStaff,
} from "./access.ts";
import { absenceReasons, awayMark, reasonsBetween } from "./absence-reasons.ts";
import * as audit from "./audit.ts";
import { addDays, noSchoolDays, school } from "./clock.ts";
import { toPerson } from "./core.ts";
import { excluded, schoolSchema as t, type SchoolDb } from "./db/index.ts";
import { callOffs, daysOff, leftToOffice, settingsOf, toGroup } from "./groups.ts";
import { noticeText } from "./notice-text.ts";
import { studentsOn as enrolledOn } from "./core.ts";
import { changedSince } from "./versions.ts";

const os = authed;
const m = t.attendanceMark;
type MarkRow = typeof m.$inferSelect;
type PersonRow = typeof t.person.$inferSelect;

const markId = (studentId: string, sectionOrGroupId: string | null, date: string) =>
  `${studentId}:${sectionOrGroupId ?? "day"}:${date}`;
/** The daily register's rows: neither a class's nor a group's. */
const daily = () => and(isNull(m.sectionId), isNull(m.groupId));
const toRecord = (row: MarkRow): AttendanceRecord => ({
  id: row.id,
  schoolId: row.schoolId,
  studentId: row.studentId,
  date: row.date,
  sectionId: row.sectionId,
  status: row.status,
  ...(row.reason !== null && { reason: row.reason }),
});

async function sectionOr404(db: SchoolDb, sectionId: SectionId) {
  const [section] = await db
    .select({ id: t.section.id })
    .from(t.section)
    .where(eq(t.section.id, sectionId));
  if (!section) throw new ORPCError("NOT_FOUND");
  return section;
}

/** A register's rows, saying which of them this viewer may not mark: their own child (issue 119). */
const entriesOf = (context: SignedIn, students: PersonRow[], marks: MarkRow[]) =>
  Promise.all(
    students.map(async (s) => ({
      student: toPerson(s),
      status: marks.find((x) => x.studentId === s.id)?.status ?? null,
      ...((await isOwnChild(context, s.id)) && { ownChild: true as const }),
    })),
  );

/** Students enrolled in the class on `day`, by family name. */
const studentsOn = async (db: SchoolDb, sectionId: SectionId, day: string, today = day) =>
  (await enrolledOn(db, sectionId, day, today)).sort((a, b) =>
    a.familyName.localeCompare(b.familyName),
  );

const codesOf = async (db: SchoolDb) => (await school(db)).attendanceCodes;

const alerting = (s: AttendanceStatus | undefined) => s === "absent" || s === "tardy";

/**
 * The entries to save, given the register's marks read under its lock: a default (`byDefault`) goes
 * only to a student who still has none, so it never replaces a mark someone made. A mark sent with the
 * ones its screen had `seen` replaces only those: someone's newer one stays, and is named in `changed`.
 */
function toSave<
  E extends {
    studentId: PersonId;
    status: AttendanceStatus;
    byDefault?: true | undefined;
    seen?: AttendanceStatus[] | undefined;
  },
>(all: E[], marks: MarkRow[]) {
  const now = new Map(marks.map((x) => [x.studentId, x.status]));
  const isNewer = ({ studentId, status, seen }: E) => {
    const mark = now.get(studentId);
    return Boolean(mark && seen && mark !== status && !seen.includes(mark));
  };
  const chosen = all.filter((e) => !(e.byDefault && now.has(e.studentId)));
  const entries = chosen.filter((e) => !isNewer(e));
  const changed = chosen.filter(isNewer).map((e) => e.studentId);
  return { entries, taken: { saved: entries.length, ...(changed.length && { changed }) } };
}

/** Refuses a day outside the take window, a student marked twice, or a mark the school doesn't use. */
async function checkMarks(
  db: SchoolDb,
  today: string,
  day: string,
  entries: { studentId: PersonId; status: AttendanceStatus }[],
) {
  if (day > today || day < addDays(today, -TAKE_WINDOW_DAYS))
    throw new ORPCError("BAD_REQUEST", {
      message: TAKE_WINDOW_MESSAGE,
      data: { reason: "takeWindowClosed" } satisfies ErrorData,
    });
  if (new Set(entries.map((e) => e.studentId)).size !== entries.length)
    throw new ORPCError("BAD_REQUEST", { message: "Each student can have only one mark." });
  const codes = await codesOf(db);
  if (entries.some((e) => !codes.includes(e.status)))
    throw new ORPCError("BAD_REQUEST", { message: "The school doesn't use that mark." });
}

/**
 * A group's register, for the staff who run it (issue 511), or for the office with only the students
 * nobody who runs it may mark (`office`, issue 815). Not found unless the school lets groups take
 * attendance and this group does; anyone else is refused either way. `lock`: in a transaction, an
 * edit of the group waits until it ends, or this waits for the edit and reads what it saved.
 */
async function groupRegister(
  context: SignedIn,
  groupId: string,
  lock = false,
  day = context.today,
) {
  const { db, schoolId } = context;
  const read = db.select().from(t.studentGroup).where(eq(t.studentGroup.id, groupId));
  const [row] = await (lock ? read.for("update") : read);
  if (!row) throw new ORPCError("NOT_FOUND");
  const group = toGroup(row);
  const away = await awayOn(db, day, context.today);
  group.studentIds = group.studentIds.filter((id) => !away.has(id));
  const left = (await leftToOffice(db, [group])).get(group.id) ?? [];
  const facts = await factsOf(context);
  can.takeGroupRegister(facts, group, left);
  const office = !runsGroup(facts, group);
  if (office) group.studentIds = left;
  if (!group.takesAttendance || !(await settingsOf(db, schoolId)).attendance)
    throw new ORPCError("NOT_FOUND");
  return { group, left, office };
}

/** A group's students, by family name. */
const groupStudents = async (db: SchoolDb, group: StudentGroup) =>
  group.studentIds.length
    ? (await db.select().from(t.person).where(inArray(t.person.id, group.studentIds))).sort(
        (a, b) => a.familyName.localeCompare(b.familyName),
      )
    : [];

/**
 * The one meaning of a class register being taken on `day` (issues 764, 804): every student has a
 * mark in it, except the children of that class's teachers or substitutes, whom they may not mark.
 * For each of the classes `which` picks that has students: `taken`, and `ownChildren`, those
 * still unmarked who are left to the office.
 */
export async function registersOf(db: SchoolDb, day: string, which: SQL) {
  const enrolled = await db
    .select({ sectionId: t.section.id, studentId: t.sectionMember.personId, markId: m.id })
    .from(t.section)
    .innerJoin(
      t.sectionMember,
      and(
        eq(t.sectionMember.sectionId, t.section.id),
        eq(t.sectionMember.kind, "student"),
        memberOn(day),
      ),
    )
    .leftJoin(
      m,
      and(
        eq(m.sectionId, t.section.id),
        eq(m.studentId, t.sectionMember.personId),
        eq(m.date, day),
      ),
    )
    .where(which);
  const unmarked = enrolled.filter((r) => r.markId === null);
  const sectionIds = [...new Set(unmarked.map((r) => r.sectionId))];
  const staff = sectionIds.length
    ? [
        ...(await db
          .select({ sectionId: t.sectionMember.sectionId, staffId: t.sectionMember.personId })
          .from(t.sectionMember)
          .where(
            and(
              inArray(t.sectionMember.sectionId, sectionIds),
              eq(t.sectionMember.kind, "teacher"),
              memberOn(day),
            ),
          )),
        ...(await db
          .select({ sectionId: t.coverGrant.sectionId, staffId: t.coverGrant.teacherId })
          .from(t.coverGrant)
          .where(
            and(
              inArray(t.coverGrant.sectionId, sectionIds),
              holdsTeacherRole(t.coverGrant.teacherId),
              inForceOn(t.coverGrant.startsOn, t.coverGrant.endsOn, day),
            ),
          )),
      ]
    : [];
  const links = await childrenAmong(
    db,
    staff.map((s) => s.staffId),
    unmarked.map((r) => r.studentId),
  );
  const own = (sectionId: SectionId, studentId: PersonId) =>
    links.some(
      (l) =>
        l.studentId === studentId &&
        staff.some((s) => s.sectionId === sectionId && s.staffId === l.staffId),
    );
  return new Map(
    [...new Set(enrolled.map((r) => r.sectionId))].map((id) => {
      const left = unmarked.filter((r) => r.sectionId === id);
      const ownChildren = left.filter((r) => own(id, r.studentId)).map((r) => r.studentId);
      return [id, { taken: ownChildren.length === left.length, ownChildren }] as const;
    }),
  );
}

/**
 * The students only the office may mark (issue 815) who have no mark yet, in each group that takes
 * attendance and meets today. For whoever keeps the register: that needs `viewStudents`, so they see
 * who is in every group already, a private kind's too.
 */
async function groupsWaiting({ db, schoolId, today }: SignedIn) {
  if (!(await settingsOf(db, schoolId)).attendance) return [];
  const rows = await db
    .select()
    .from(t.studentGroup)
    .where(eq(t.studentGroup.takesAttendance, true));
  if (rows.length === 0) return [];
  const away = await awayOn(db, today);
  const closed = await noSchoolDays(db, today, today);
  const off = await callOffs(db, today);
  const marks = await db
    .select({ groupId: m.groupId, studentId: m.studentId })
    .from(m)
    .where(
      and(
        inArray(
          m.groupId,
          rows.map((r) => r.id),
        ),
        eq(m.date, today),
      ),
    );
  const groups = rows
    .map(toGroup)
    // Nothing is asked about a called-off meeting, even one whose register was started (issue 964).
    // Only while it has set days: with none, a call-off made before means nothing.
    .filter((g) => !g.schedule || !off.get(g.id)?.some((c) => c.date === today))
    // As the register: one already started stays open on a day closed afterwards.
    .filter((g) =>
      meetsOn(g.schedule, today, marks.some((x) => x.groupId === g.id) ? undefined : closed),
    )
    .map((g) => ({ ...g, studentIds: g.studentIds.filter((id) => !away.has(id)) }));
  const left = await leftToOffice(db, groups);
  const waiting = groups.flatMap((g) =>
    (left.get(g.id) ?? []).map((studentId) => ({
      kind: "group" as const,
      groupId: g.id,
      name: g.name,
      studentId,
    })),
  );
  return waiting.filter(
    (w) => !marks.some((x) => x.groupId === w.groupId && x.studentId === w.studentId),
  );
}

/**
 * The class registers expected today, how many aren't in (issue 764), and the children still waiting
 * for the office's mark, in a class register that is in or in a group. Only class registers fill the daily register
 * (`take`), so one is expected from each class that meets that weekday and has students, unless a
 * school-wide all-day holiday covers the day. A group's register is never one of those expected.
 */
async function registersToday(context: SignedIn) {
  const { db, today: day } = context;
  const closed = await noSchoolDays(db, day, day);
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay() || 7;
  const classes = closed.has(day)
    ? []
    : [...(await registersOf(db, day, sql`${weekday} = any(${t.section.days})`))];
  const waiting = [
    ...classes.flatMap(([sectionId, r]) =>
      r.taken
        ? r.ownChildren.map((studentId) => ({ kind: "class" as const, sectionId, studentId }))
        : [],
    ),
    ...(await groupsWaiting(context)),
  ];
  const people = waiting.length
    ? await db
        .select()
        .from(t.person)
        .where(
          inArray(
            t.person.id,
            waiting.map((w) => w.studentId),
          ),
        )
    : [];
  const needsMark = waiting
    .map(({ studentId, ...w }) => ({
      ...w,
      student: toPerson(mustExist(people.find((p) => p.id === studentId))),
    }))
    .sort((a, b) => a.student.familyName.localeCompare(b.student.familyName));
  return {
    registers: { expected: classes.length, missing: classes.filter(([, r]) => !r.taken).length },
    needsMark,
  };
}

/** Someone said why: the office, or a guardian (issue 769). */
const isExplained = (a: { record: AttendanceRecord; given: unknown[] }) =>
  Boolean(a.record.reason) || a.given.length > 0;

/** The longest register export, so one request can't read every year at once. */
const REGISTER_MAX_DAYS = 366;

export const attendance = {
  ...absenceReasons,
  forStudent: os.attendance.forStudent.handler(async ({ context, input }) => {
    const { db } = context;
    await can.seeStudent(context, input.studentId);
    const today = context.today;
    const periods = await db.select().from(t.gradingPeriod).orderBy(asc(t.gradingPeriod.startsOn));
    // This grading period only, as the contract says; the last year when today is in none.
    const from = periodOn(periods, today)?.startsOn ?? addDays(today, -365);
    const rows = await db
      .select()
      .from(m)
      .where(and(eq(m.studentId, input.studentId), daily(), gte(m.date, from)))
      .orderBy(asc(m.date));
    // The office's note can repeat what one parent said, so a parent who lives apart never gets it
    // here (issue 769); nor do the student and teachers, who don't keep the register.
    const readsReasons =
      holds(context.viewer, "keepRegister") && !(await isOwnChild(context, input.studentId));
    const records = rows
      .map((row) => toRecord(readsReasons ? row : { ...row, reason: null }))
      .reverse();
    const summary: Record<AttendanceStatus, number> = {
      present: 0,
      absent: 0,
      tardy: 0,
      excused: 0,
    };
    for (const r of records) summary[r.status]++;
    return { records, summary };
  }),

  sectionToday: os.attendance.sectionToday.handler(async ({ context, input }) => {
    const { db } = context;
    const section = await sectionOr404(db, input.sectionId);
    const today = context.today;
    await can.readRoster(context, section.id, today);
    const students = await studentsOn(db, section.id, today);
    const marks = await db
      .select()
      .from(m)
      .where(and(eq(m.sectionId, section.id), eq(m.date, today)));
    const officeSet = await db
      .select({ studentId: m.studentId, status: m.status })
      .from(m)
      .where(
        and(
          daily(),
          isNull(m.fromSectionId),
          eq(m.date, today),
          inArray(
            m.studentId,
            students.map((s) => s.id),
          ),
        ),
      );
    const state = await registersOf(db, today, eq(t.section.id, section.id));
    const noSchool = (await noSchoolDays(db, today, today)).has(today);
    return {
      date: today,
      taken: state.get(section.id)?.taken ?? false,
      // Nobody is asked on a no-school day. A register already started stays open (issue 820).
      ...(noSchool && { noSchool, ...(marks.length === 0 && { meets: false }) }),
      codes: await codesOf(db),
      entries: (await entriesOf(context, students, marks)).map((e) => {
        const day = officeSet.find((x) => x.studentId === e.student.id);
        return { ...e, ...(day && { officeSet: day.status }) };
      }),
    };
  }),

  /** Safe to resend (the offline queue may): marks replace themselves and alert only on a change. */
  take: os.attendance.take.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    const section = await sectionOr404(db, input.sectionId);
    const today = context.today;
    // The day the teacher took it (the screen sends it), not the day it reached the server.
    const day = input.date;
    await checkMarks(db, today, day, input.entries);
    await can.takeRegister(context, section.id, day);
    const onRegister = new Set((await studentsOn(db, section.id, day, today)).map((s) => s.id));
    if (input.entries.some((e) => !onRegister.has(e.studentId))) throw new ORPCError("FORBIDDEN");
    await Promise.all(input.entries.map((e) => can.markStudent(context, e.studentId)));
    if (input.entries.length === 0) return { saved: 0 };

    const ids = input.entries.map((e) => e.studentId);
    const { answer, toAlert } = await db.transaction(async (tx) => {
      // Saves of one register take turns (a double click), so the second sees the first's marks and
      // doesn't alert families again.
      await tx
        .select({ id: t.section.id })
        .from(t.section)
        .where(eq(t.section.id, section.id))
        .for("update");
      const before = await tx
        .select()
        .from(m)
        .where(and(eq(m.sectionId, section.id), inArray(m.studentId, ids), eq(m.date, day)));
      const { entries, taken } = toSave(input.entries, before);
      if (entries.length === 0) return { answer: taken, toAlert: [] };
      const marks = entries.map((e) => ({
        schoolId,
        studentId: e.studentId,
        date: day,
        status: e.status,
      }));
      // Two inserts for the whole class, however many students (issue 529).
      const status = { status: excluded(m.status) };
      await tx
        .insert(m)
        .values(
          marks.map((mark) => ({
            ...mark,
            id: markId(mark.studentId, section.id, day),
            sectionId: section.id,
          })),
        )
        .onConflictDoUpdate({ target: m.id, set: status });
      // The first class to mark a student sets the daily register and keeps it in step; another
      // class's mark and the office's word (no fromSectionId) stand.
      await tx
        .insert(m)
        .values(
          marks.map((mark) => ({
            ...mark,
            id: markId(mark.studentId, null, day),
            sectionId: null,
            fromSectionId: section.id,
          })),
        )
        .onConflictDoUpdate({
          target: m.id,
          set: status,
          setWhere: eq(m.fromSectionId, section.id),
        });
      const alerts = entries.filter((e) => {
        const old = before.find((r) => r.studentId === e.studentId);
        return alerting(e.status) && old?.status !== e.status;
      });
      return { answer: taken, toAlert: alerts.map((e) => e.studentId) };
    });
    if (toAlert.length > 0) {
      // No absence notice about a student who has left the school (issue 925).
      const people = await db
        .select()
        .from(t.person)
        .where(and(inArray(t.person.id, toAlert), atSchool(context.today)));
      // Each guardian who receives notices hears in their own language (issue 130).
      const guardians = await db
        .select({
          studentId: t.guardianship.studentId,
          id: t.person.id,
          language: t.person.language,
        })
        .from(t.guardianship)
        .innerJoin(t.person, eq(t.person.id, t.guardianship.guardianId))
        .where(
          and(
            inArray(t.guardianship.studentId, toAlert),
            eq(t.guardianship.receivesNotices, true),
            // A guardian who left the school hears nothing more from it (issue 537).
            eq(t.person.disabled, false),
          ),
        );
      for (const student of people) {
        const status = input.entries.find((e) => e.studentId === student.id)?.status;
        if (!status) continue;
        const { translations, ...en } = (status === "absent" ? noticeText.absent : noticeText.late)(
          student,
          day,
        );
        const text = { en, ar: translations.ar };
        for (const language of ["en", "ar"] as const) {
          const to = guardians
            .filter((g) => g.studentId === student.id && (g.language ?? "en") === language)
            .map((g) => g.id);
          if (to.length > 0) {
            // An absence today can't wait: the family may think the child is at school.
            const atOnce = day === context.today;
            // oxlint-disable-next-line no-await-in-loop -- notify only collects the notice in memory
            await context.notify?.({ ...text[language], people: to, atOnce });
          }
        }
      }
    }
    return answer;
  }),

  absencesToday: os.attendance.absencesToday.handler(async ({ context }) => {
    const { db } = context;
    can.keepRegister(context.viewer);
    const today = context.today;
    // Class marks too: a student present first period can be marked absent later. Not groups'.
    const rows = await db
      .select({ mark: m, person: t.person })
      .from(m)
      .innerJoin(t.person, eq(t.person.id, m.studentId))
      .where(and(eq(m.date, today), isNull(m.groupId), atSchool(today)));
    // Unexcused absences only: late and excused students are in school or accounted for (issue 130).
    const away = rows.filter((r) => r.mark.sectionId === null && r.mark.status === "absent");
    const listed = new Set(away.map((r) => r.person.id));
    const otherAway = new Set(
      rows
        .filter((r) => r.mark.status === "absent" || r.mark.status === "excused")
        .map((r) => r.person.id)
        .filter((id) => !listed.has(id)),
    ).size;
    const links = away.length
      ? await db
          .select({ studentId: t.guardianship.studentId, person: t.person })
          .from(t.guardianship)
          .innerJoin(t.person, eq(t.person.id, t.guardianship.guardianId))
          .where(
            and(
              inArray(
                t.guardianship.studentId,
                away.map((r) => r.person.id),
              ),
              // The office never calls a guardian who has left the school (issue 537).
              eq(t.person.disabled, false),
            ),
          )
      : [];
    const reasons = await reasonsBetween(context, today, today);
    const givenFor = (id: PersonId) =>
      reasons.filter((x) => x.studentId === id).map((x) => x.given);
    const absences = away
      .map((r) => ({
        record: toRecord(r.mark),
        student: toPerson(r.person),
        given: givenFor(r.person.id),
        guardians: links.filter((l) => l.studentId === r.person.id).map((l) => toPerson(l.person)),
      }))
      .sort(
        (a, b) =>
          Number(isExplained(a)) - Number(isExplained(b)) ||
          a.student.familyName.localeCompare(b.student.familyName),
      );
    const alsoGiven = [...new Set(reasons.map((x) => x.studentId))]
      .filter((id) => !listed.has(id))
      .flatMap((id) => {
        const own = rows.filter((x) => x.person.id === id);
        const mark = awayMark(own.map((x) => x.mark));
        const [first] = own;
        return mark && first
          ? [{ record: toRecord(mark), student: toPerson(first.person), given: givenFor(id) }]
          : [];
      });
    return { absences, alsoGiven, ...(await registersToday(context)), otherAway };
  }),

  correct: os.attendance.correct.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    const actor = context.viewer;
    can.keepRegister(actor);
    await can.markStudent(context, input.studentId);
    if (input.date > context.today)
      throw new ORPCError("BAD_REQUEST", { message: "That day hasn't happened yet." });
    const [student] = await db
      .select({ id: t.person.id, leftOn: t.person.leftOn })
      .from(t.person)
      .where(eq(t.person.id, input.studentId));
    if (!student) throw new ORPCError("BAD_REQUEST", { message: "No such student." });
    if (student.leftOn && input.date >= student.leftOn)
      throw new ORPCError("BAD_REQUEST", { message: "The student had left the school by then." });
    if (input.sectionId) {
      const [section] = await db
        .select({ id: t.section.id })
        .from(t.section)
        .where(eq(t.section.id, input.sectionId));
      if (!section) throw new ORPCError("BAD_REQUEST", { message: "No such class." });
    }
    const id = markId(input.studentId, input.sectionId, input.date);
    return audit.change(db, async (tx) => {
      const { status, reason } = input;
      const values = {
        id,
        schoolId,
        studentId: input.studentId,
        sectionId: input.sectionId,
        date: input.date,
        reason,
      };
      // Waits for whoever is making the row, then for whoever is changing it, so `old` is never stale.
      const [made] = status
        ? await tx
            .insert(m)
            .values({ ...values, status })
            .onConflictDoNothing()
            .returning()
        : [];
      const [old] = made ? [] : await tx.select().from(m).where(eq(m.id, id)).for("update");
      if (!made && !old)
        throw new ORPCError("BAD_REQUEST", { message: "The student has no mark that day." });
      if (old && status && status !== old.status && input.was !== old.status)
        throw changedSince(old.status);
      // Only `was` says a mark is meant. Without it, a page from before issue 1002 sends the mark it
      // shows with every reason, and that must not take the day from its class.
      const marks = status && input.was !== undefined ? { status, fromSectionId: null } : {};
      const [row] = made
        ? [made]
        : await tx
            .update(m)
            .set({ reason, ...marks })
            .where(eq(m.id, id))
            .returning();
      const record = toRecord(mustExist(row));
      return {
        result: record,
        audit: {
          schoolId,
          actorId: actor.id,
          action: "attendance.changed",
          subjectId: input.studentId,
          date: input.date,
          sectionId: input.sectionId,
          before: old?.status ?? null,
          after: record.status,
          reason,
        },
      };
    });
  }),

  register: os.attendance.register.handler(async ({ context, input }) => {
    const { db } = context;
    can.keepRegister(context.viewer);
    if (input.from > input.to || input.to > addDays(input.from, REGISTER_MAX_DAYS - 1))
      throw new ORPCError("BAD_REQUEST", {
        message: `Pick up to ${REGISTER_MAX_DAYS} days, the first day before the last.`,
      });
    const rows = await db
      .select({ mark: m, person: t.person })
      .from(m)
      .innerJoin(t.person, eq(t.person.id, m.studentId))
      .where(and(daily(), gte(m.date, input.from), lte(m.date, input.to)))
      .orderBy(asc(m.date), asc(t.person.familyName), asc(t.person.givenName));
    const said = new Map<string, string[]>();
    for (const { studentId, date, given } of await reasonsBetween(context, input.from, input.to)) {
      const key = `${studentId} ${date}`;
      said.set(key, [...(said.get(key) ?? []), given.reason]);
    }
    return rows.map((r) => ({
      record: toRecord(r.mark),
      student: toPerson(r.person),
      familyReasons: said.get(`${r.mark.studentId} ${r.mark.date}`) ?? [],
    }));
  }),

  groupToday: os.attendance.groupToday.handler(async ({ context, input }) => {
    const { db, today } = context;
    const { group, left, office } = await groupRegister(context, input.groupId);
    const marks = await db
      .select()
      .from(m)
      .where(and(eq(m.groupId, group.id), eq(m.date, today)));
    const students = await groupStudents(db, group);
    // Taken as a class register is: every student marked, bar the own children of those who run it.
    // The office's part is taken once those children are.
    const unmarked = students.filter((s) => !marks.some((x) => x.studentId === s.id));
    const own = await childrenAmong(
      db,
      office ? [] : await stillStaff(db, [group.ownerId, ...group.staffIds]),
      unmarked.map((s) => s.id),
    );
    return {
      date: today,
      name: group.name,
      // A closure or call-off after the register was taken leaves it open to those who could see it.
      meets: meetsOn(
        group.schedule,
        today,
        marks.length
          ? undefined
          : daysOff(
              await noSchoolDays(db, today, today),
              group.schedule ? (await callOffs(db, today)).get(group.id) : [],
            ),
      ),
      taken: students.length > 0 && unmarked.every((s) => own.some((o) => o.studentId === s.id)),
      codes: await codesOf(db),
      entries: (await entriesOf(context, students, marks)).map((e) => ({
        ...e,
        ...(left.includes(e.student.id) && { officeMarks: true as const }),
      })),
    };
  }),

  /** Safe to resend, as take is: a mark replaces itself, and the log keeps only a change. */
  takeGroup: os.attendance.takeGroup.handler(({ context, input }) =>
    context.db.transaction(async (tx) => {
      const { schoolId, viewer } = context;
      const inTx = { ...context, db: tx };
      // First, as a group edit does: everything below is checked against the group as it stays until
      // the marks are in. Saves of one register take turns too, so the log's `before` is never stale.
      const { group, office } = await groupRegister(inTx, input.groupId, true, input.date);
      const day = input.date;
      await checkMarks(tx, context.today, day, input.entries);
      const before = await tx
        .select()
        .from(m)
        .where(and(eq(m.groupId, group.id), eq(m.date, day)));
      // As groupToday: a register already started can still be corrected.
      const closed = before.length
        ? undefined
        : daysOff(
            await noSchoolDays(tx, day, day),
            group.schedule ? (await callOffs(tx, day)).get(group.id) : [],
          );
      if (!meetsOn(group.schedule, day, closed))
        throw new ORPCError("BAD_REQUEST", { message: "The group doesn't meet that day." });
      if (input.entries.some((e) => !group.studentIds.includes(e.studentId)))
        throw new ORPCError("FORBIDDEN");
      await Promise.all(input.entries.map((e) => can.markStudent(inTx, e.studentId)));
      const { entries, taken } = toSave(input.entries, before);
      if (entries.length === 0) return taken;
      await tx
        .insert(m)
        .values(
          entries.map((e) => ({
            id: markId(e.studentId, group.id, day),
            schoolId,
            studentId: e.studentId,
            date: day,
            status: e.status,
            sectionId: null,
            groupId: group.id,
          })),
        )
        .onConflictDoUpdate({ target: m.id, set: { status: excluded(m.status) } });
      if (!office) return taken;
      // Someone from outside the group marked its student, so the log says who (issue 815).
      const changes = entries.flatMap((e) => {
        const old = before.find((x) => x.studentId === e.studentId)?.status ?? null;
        return old === e.status ? [] : [{ ...e, old }];
      });
      if (changes.length > 0)
        await audit.record(
          tx,
          ...changes.map((c) => ({
            schoolId,
            actorId: viewer.id,
            action: "attendance.changed" as const,
            subjectId: c.studentId,
            date: day,
            groupId: group.id,
            before: c.old,
            after: c.status,
          })),
        );
      return taken;
    }),
  ),
};
