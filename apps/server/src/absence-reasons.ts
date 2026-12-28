// Why a child is away today, as each guardian tells the office from Home (issue 769). A reason never
// touches the mark or whether it is excused: attendance.ts owns those. It goes into no notice, search,
// log or webhook, only to the guardian's own home and to staff who keep the register.
import { ORPCError } from "@orpc/server";
import type { ErrorData, GivenReason, MyAbsence, PersonId } from "@school-os/contract";
import { and, desc, eq, gte, isNull, lte } from "drizzle-orm";
import { authed, can, knowsAbsenceReason, viewingNow, type SignedIn } from "./access.ts";
import * as audit from "./audit.ts";
import { school, schoolNow, schoolToday } from "./clock.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";
import { familiesToWrite } from "./messaging.ts";

const os = authed.attendance;
const r = t.absenceReason;
const m = t.attendanceMark;
type MarkRow = typeof m.$inferSelect;

/**
 * The mark that says a student is absent or late, among one day's marks in the daily register and in
 * classes (a group's never count). What the office set for the day stands, and so does an excuse. A
 * child who was here first and then missed a class counts: the family was told of that mark.
 */
export function awayMark(marks: MarkRow[]) {
  const isAway = (x: MarkRow) => x.status === "absent" || x.status === "tardy";
  const day = marks.find((x) => x.sectionId === null);
  if (day && (day.fromSectionId === null || day.status !== "present"))
    return isAway(day) ? day : undefined;
  const away = marks.filter(isAway);
  return away.find((x) => x.status === "absent") ?? away[0];
}

const awayToday = async (db: SchoolDb, studentId: PersonId, date: string) =>
  awayMark(
    await db
      .select()
      .from(m)
      .where(and(eq(m.studentId, studentId), eq(m.date, date), isNull(m.groupId))),
  );

/** The reasons given for these days that this member of staff may read, the latest first. */
export async function reasonsBetween({ db, viewer }: SignedIn, from: string, to: string) {
  const rows = await db
    .select({ row: r, by: t.person })
    .from(r)
    .innerJoin(t.person, eq(t.person.id, r.guardianId))
    .where(
      and(
        gte(r.date, from),
        lte(r.date, to),
        knowsAbsenceReason(viewer.id, r.guardianId, r.studentId),
      ),
    )
    .orderBy(desc(r.at), r.guardianId);
  return rows.map(({ row, by }) => ({
    studentId: row.studentId,
    date: row.date,
    given: toGiven(row, by),
  }));
}

const toGiven = (
  { reason, at }: typeof r.$inferSelect,
  { id, givenName, familyName, arabicName }: typeof t.person.$inferSelect,
): GivenReason => ({
  by: { id, givenName, familyName, ...(arabicName && { arabicName }) },
  reason,
  at,
});

/** Today's absence as this guardian sees it (attendance.myAbsence, home.parent). */
export async function absenceOf(context: SignedIn, studentId: PersonId): Promise<MyAbsence> {
  const { db, viewer, today } = context;
  await can.giveAbsenceReason(context, studentId);
  const mark = await awayToday(db, studentId, today);
  const rows = await db
    .select({ row: r, by: t.person })
    .from(r)
    .innerJoin(t.person, eq(t.person.id, r.guardianId))
    .where(and(eq(r.studentId, studentId), eq(r.date, today)))
    .orderBy(desc(r.at), r.guardianId);
  // The homes a conversation about the child has, so parents who live apart stay apart here too.
  const home = rows.some(({ row }) => row.guardianId !== viewer.id)
    ? (await familiesToWrite(db, [studentId])).homes
        .filter((h) => h.guardianIds.includes(viewer.id))
        .flatMap((h) => h.guardianIds)
    : [];
  return {
    date: today,
    status: mark?.status === "absent" || mark?.status === "tardy" ? mark.status : null,
    choices: (await school(db)).absenceReasons,
    mine: rows.find(({ row }) => row.guardianId === viewer.id)?.row.reason ?? null,
    household: rows
      .filter(({ row }) => row.guardianId !== viewer.id && home.includes(row.guardianId))
      .map(({ row, by }) => toGiven(row, by)),
    officeKnows: Boolean(mark?.reason),
  };
}

export const absenceReasons = {
  myAbsence: os.myAbsence.handler(({ context, input }) => absenceOf(context, input.studentId)),

  giveReason: os.giveReason.handler(({ context, input: { studentId, date, reason } }) =>
    audit.change(context.db, async (tx) => {
      const { schoolId, viewer } = context;
      const g = t.guardianship;
      // Two sends by one guardian take turns, and a link being removed either ends first or waits.
      await tx
        .select({ id: g.id })
        .from(g)
        .where(and(eq(g.guardianId, viewer.id), eq(g.studentId, studentId)))
        .for("update");
      await can.giveAbsenceReason(await viewingNow(tx, context), studentId);
      const refuse = (why: ErrorData["reason"], message: string) => {
        throw new ORPCError("BAD_REQUEST", { message, data: { reason: why } satisfies ErrorData });
      };
      if (date !== (await schoolToday(tx))) refuse("absenceDayOver", "That day is over.");
      if (!(await awayToday(tx, studentId, date)))
        refuse("notMarkedAway", "The student isn't marked absent or late.");
      const own = and(eq(r.studentId, studentId), eq(r.date, date), eq(r.guardianId, viewer.id));
      const [old] = await tx.select().from(r).where(own);
      const result = { ok: true as const };
      if (old?.reason === reason) return { result, audit: null };
      const at = await schoolNow(tx);
      await tx
        .insert(r)
        .values({ studentId, date, guardianId: viewer.id, schoolId, reason, at })
        .onConflictDoUpdate({ target: [r.studentId, r.date, r.guardianId], set: { reason, at } });
      return {
        result,
        audit: {
          schoolId,
          actorId: viewer.id,
          subjectId: studentId,
          action: "absenceReason.given",
          date,
          before: old?.reason ?? null,
          after: reason,
        },
      };
    }),
  ),

  reasonChoices: os.reasonChoices.handler(async ({ context }) => {
    can.changeSchoolSettings(context.viewer);
    return (await school(context.db)).absenceReasons;
  }),

  setReasonChoices: os.setReasonChoices.handler(async ({ context, input }) => {
    can.changeSchoolSettings(context.viewer);
    await context.db.update(t.school).set({ absenceReasons: input.choices });
    return input.choices;
  }),
};
