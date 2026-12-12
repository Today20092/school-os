// The legal daily register on PostgreSQL (issue 130, docs/features.md). Teachers and covering
// substitutes mark a class on the day they take it (sent later from the offline queue, it keeps that
// day); the first class to mark a student sets their daily row, which the
// office can correct on any day so far, with a reason and an audit entry. Absent and tardy marks
// tell the guardians who receive notices.
import { ORPCError } from "@orpc/server";
import {
  periodOn,
  TAKE_WINDOW_DAYS,
  TAKE_WINDOW_MESSAGE,
  type ErrorData,
  type AttendanceRecord,
  type AttendanceStatus,
  type PersonId,
  type SectionId,
} from "@school-os/contract";
import { and, asc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { can, mustExist, authed } from "./access.ts";
import * as audit from "./audit.ts";
import { addDays, school } from "./clock.ts";
import { toPerson } from "./core.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";
import { noticeText } from "./notice-text.ts";
import { studentsOn as enrolledOn } from "./core.ts";

const os = authed;
const m = t.attendanceMark;
type MarkRow = typeof m.$inferSelect;

const markId = (studentId: string, sectionId: string | null, date: string) =>
  `${studentId}:${sectionId ?? "day"}:${date}`;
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

/** Students enrolled in the class on `day`, by family name. */
const studentsOn = async (db: SchoolDb, sectionId: SectionId, day: string) =>
  (await enrolledOn(db, sectionId, day)).sort((a, b) => a.familyName.localeCompare(b.familyName));

const codesOf = async (db: SchoolDb) => (await school(db)).attendanceCodes;

const alerting = (s: AttendanceStatus | undefined) => s === "absent" || s === "tardy";

/** The longest register export, so one request can't read every year at once. */
export const REGISTER_MAX_DAYS = 366;

export const attendance = {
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
      .where(and(eq(m.studentId, input.studentId), isNull(m.sectionId), gte(m.date, from)))
      .orderBy(asc(m.date));
    const records = rows.map(toRecord).reverse();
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
    return {
      date: today,
      taken: marks.length > 0,
      codes: await codesOf(db),
      entries: students.map((s) => ({
        student: toPerson(s),
        status: marks.find((x) => x.studentId === s.id)?.status ?? null,
      })),
    };
  }),

  /** Safe to resend (the offline queue may): marks replace themselves and alert only on a change. */
  take: os.attendance.take.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    const section = await sectionOr404(db, input.sectionId);
    const today = context.today;
    // The day the teacher took it (the screen sends it), not the day it reached the server.
    const day = input.date;
    if (day > today || day < addDays(today, -TAKE_WINDOW_DAYS))
      throw new ORPCError("BAD_REQUEST", {
        message: TAKE_WINDOW_MESSAGE,
        data: { reason: "takeWindowClosed" } satisfies ErrorData,
      });
    await can.takeRegister(context, section.id, day);
    if (new Set(input.entries.map((e) => e.studentId)).size !== input.entries.length)
      throw new ORPCError("BAD_REQUEST", { message: "Each student can have only one mark." });
    const onRegister = new Set((await studentsOn(db, section.id, day)).map((s) => s.id));
    for (const e of input.entries) {
      if (!onRegister.has(e.studentId)) throw new ORPCError("FORBIDDEN");
      await can.markStudent(context, e.studentId);
    }
    const codes = await codesOf(db);
    if (input.entries.some((e) => !codes.includes(e.status)))
      throw new ORPCError("BAD_REQUEST", { message: "The school doesn't use that mark." });
    if (input.entries.length === 0) return { saved: 0 };

    const ids = input.entries.map((e) => e.studentId);
    const toAlert = await db.transaction(async (tx) => {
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
        .where(and(inArray(m.studentId, ids), eq(m.date, day)));
      const alerts: PersonId[] = [];
      for (const e of input.entries) {
        const old = before.find((r) => r.sectionId === section.id && r.studentId === e.studentId);
        if (alerting(e.status) && old?.status !== e.status) alerts.push(e.studentId);
        const mark = { schoolId, studentId: e.studentId, date: day, status: e.status };
        await tx
          .insert(m)
          .values({ ...mark, id: markId(e.studentId, section.id, day), sectionId: section.id })
          .onConflictDoUpdate({ target: m.id, set: { status: e.status } });
        // The first class to mark a student sets the daily register and keeps it in step; another
        // class's mark and the office's word (no fromSectionId) stand.
        await tx
          .insert(m)
          .values({
            ...mark,
            id: markId(e.studentId, null, day),
            sectionId: null,
            fromSectionId: section.id,
          })
          .onConflictDoUpdate({
            target: m.id,
            set: { status: e.status },
            setWhere: eq(m.fromSectionId, section.id),
          });
      }
      return alerts;
    });
    if (toAlert.length > 0) {
      const people = await db.select().from(t.person).where(inArray(t.person.id, toAlert));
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
          and(inArray(t.guardianship.studentId, toAlert), eq(t.guardianship.receivesNotices, true)),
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
          if (to.length > 0) await context.notify?.({ ...text[language], people: to });
        }
      }
    }
    return { saved: input.entries.length };
  }),

  absencesToday: os.attendance.absencesToday.handler(async ({ context }) => {
    const { db } = context;
    can.keepRegister(context.viewer);
    const today = context.today;
    const rows = await db
      .select({ mark: m, person: t.person })
      .from(m)
      .innerJoin(t.person, eq(t.person.id, m.studentId))
      .where(and(eq(m.date, today), isNull(m.sectionId)));
    // Unexcused absences only: late and excused students are in school or accounted for (issue 130).
    const away = rows.filter((r) => r.mark.status === "absent");
    const links = away.length
      ? await db
          .select({ studentId: t.guardianship.studentId, person: t.person })
          .from(t.guardianship)
          .innerJoin(t.person, eq(t.person.id, t.guardianship.guardianId))
          .where(
            inArray(
              t.guardianship.studentId,
              away.map((r) => r.person.id),
            ),
          )
      : [];
    return away
      .map((r) => ({
        record: toRecord(r.mark),
        student: toPerson(r.person),
        guardians: links.filter((l) => l.studentId === r.person.id).map((l) => toPerson(l.person)),
      }))
      .sort(
        (a, b) =>
          Number(Boolean(a.record.reason)) - Number(Boolean(b.record.reason)) ||
          a.student.familyName.localeCompare(b.student.familyName),
      );
  }),

  correct: os.attendance.correct.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    const actor = context.viewer;
    can.keepRegister(actor);
    await can.markStudent(context, input.studentId);
    if (input.date > context.today)
      throw new ORPCError("BAD_REQUEST", { message: "That day hasn't happened yet." });
    const [student] = await db
      .select({ id: t.person.id })
      .from(t.person)
      .where(eq(t.person.id, input.studentId));
    if (!student) throw new ORPCError("BAD_REQUEST", { message: "No such student." });
    if (input.sectionId) {
      const [section] = await db
        .select({ id: t.section.id })
        .from(t.section)
        .where(eq(t.section.id, input.sectionId));
      if (!section) throw new ORPCError("BAD_REQUEST", { message: "No such class." });
    }
    const id = markId(input.studentId, input.sectionId, input.date);
    return audit.change(db, async (tx) => {
      // Corrections of one mark take turns, even before its row exists, so `before` is never stale.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${id}))`);
      const [old] = await tx.select().from(m).where(eq(m.id, id));
      const values = {
        id,
        schoolId,
        studentId: input.studentId,
        sectionId: input.sectionId,
        date: input.date,
        status: input.status,
        reason: input.reason,
        fromSectionId: null,
      };
      const [row] = await tx
        .insert(m)
        .values(values)
        .onConflictDoUpdate({
          target: m.id,
          set: { status: input.status, reason: input.reason, fromSectionId: null },
        })
        .returning();
      return {
        result: toRecord(mustExist(row)),
        audit: {
          schoolId,
          actorId: actor.id,
          action: "attendance.changed",
          subjectId: input.studentId,
          date: input.date,
          sectionId: input.sectionId,
          before: old?.status ?? null,
          after: input.status,
          reason: input.reason,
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
      .where(and(isNull(m.sectionId), gte(m.date, input.from), lte(m.date, input.to)))
      .orderBy(asc(m.date), asc(t.person.familyName), asc(t.person.givenName));
    return rows.map((r) => ({ record: toRecord(r.mark), student: toPerson(r.person) }));
  }),
};
