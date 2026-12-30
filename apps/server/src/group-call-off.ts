// Calling off one meeting of a group, and putting it back (issue 964). The group stays as it is: a
// row per called-off meeting says which day, and who was told. groups.ts reads them.
import { ORPCError } from "@orpc/server";
import {
  meetsOn,
  mayCallOff,
  nextMeeting,
  type PersonId,
  runsGroup,
  type StudentGroup,
} from "@school-os/contract";
import { and, eq, gte, inArray } from "drizzle-orm";
import { authed, factsOf, stillAtSchool, stillStaff, type SignedIn } from "./access.ts";
import * as audit from "./audit.ts";
import { addDays, noSchoolDays, now, schoolNow } from "./clock.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";
import { callOffs, cannotChange, daysOff, refuse, settingsOf, toGroup } from "./groups.ts";
import { noticeText } from "./notice-text.ts";
import { guardianLinks, type NewNotice } from "./notifications.ts";

const os = authed;
const o = t.groupCallOff;

/** How many coming meetings the pop-up offers. */
const CHOICES = 12;

/**
 * The group, if this person may call its meetings off; anyone who can't see it gets NOT_FOUND. With
 * `lock`, in a transaction, two people pressing at once take turns.
 */
async function mine(context: SignedIn, db: SchoolDb, id: string, lock = false) {
  const read = db.select().from(t.studentGroup).where(eq(t.studentGroup.id, id));
  const [row] = await (lock ? read.for("update") : read);
  if (!row) throw new ORPCError("NOT_FOUND");
  const group = toGroup(row);
  if (!mayCallOff(context.viewer, runsGroup(await factsOf({ ...context, db }), group)))
    throw await cannotChange({ ...context, db }, id);
  return group;
}

/** The meeting on `date`, if it can still be called off or put back: one still to end. */
async function meetingOn(db: SchoolDb, group: StudentGroup, date: string) {
  const { schedule } = group;
  const wall = await schoolNow(db);
  if (
    !schedule ||
    nextMeeting(
      { ...schedule, startsOn: date, endsOn: date },
      wall,
      await noSchoolDays(db, date, date),
    ) !== date ||
    !meetsOn(schedule, date)
  )
    throw refuse("groupNotMeeting", "The group has no meeting to change on that day.");
  return schedule;
}

/** The students still at the school, and the parents who get their notices, by child. */
async function family(db: SchoolDb, group: StudentGroup, today: string) {
  const students = await stillAtSchool(db, group.studentIds, today);
  const parents = new Map<PersonId, PersonId[]>();
  for (const l of await guardianLinks(db, students))
    if (l.receivesNotices) parents.set(l.id, [...(parents.get(l.id) ?? []), l.studentId]);
  return { students, parents };
}

/**
 * One message for each student, for each parent naming their own children in the group, so a family
 * with two there reads it once, and for each other person who runs it, so no coach turns up to a
 * practice the office called off. Not whoever pressed, unless their child is in it. `only`: the
 * people who may get it.
 */
async function tell(
  context: SignedIn,
  db: SchoolDb,
  group: StudentGroup,
  meeting: { date: string; startsAt: number; reason: string | null; back: boolean },
  only?: ReadonlySet<PersonId>,
) {
  const { students, parents } = await family(db, group, context.today);
  const { kinds } = await settingsOf(db, context.schoolId);
  const isPrivate = kinds.find((k) => k.id === group.kindId)?.private !== false;
  const children = students.length
    ? await db
        .select({
          id: t.person.id,
          givenName: t.person.givenName,
          familyName: t.person.familyName,
          arabicGivenName: t.person.arabicGivenName,
        })
        .from(t.person)
        .where(inArray(t.person.id, students))
        .orderBy(t.person.givenName)
    : [];
  // Parents of the same children read the same words.
  const sets = new Map<string, { of: PersonId[]; to: PersonId[] }>();
  for (const [parent, of] of parents) {
    const key = of.toSorted().join();
    const set = sets.get(key) ?? { of, to: [] };
    sets.set(key, { ...set, to: [...set.to, parent] });
  }
  const runners = await stillStaff(
    db,
    [...new Set([group.ownerId, ...group.staffIds])].filter(
      (id) => id !== context.viewer.id && !parents.has(id),
    ),
  );
  const notices: (NewNotice & { people: PersonId[] })[] = [
    { of: [] as PersonId[], to: [...students, ...runners] },
    ...sets.values(),
  ].flatMap(({ of, to }) => {
    const people = only ? to.filter((id) => only.has(id)) : to;
    if (!people.length) return [];
    return [
      {
        ...noticeText.meetingCalledOff({
          ...meeting,
          group: group.name,
          isPrivate,
          children: children.filter((c) => of.includes(c.id)),
        }),
        path: `/groups/${encodeURIComponent(group.id)}`,
        atOnce: meeting.date === context.today,
        people,
      },
    ];
  });
  if (notices.length) await context.storeNotices?.(db, notices);
  return [...new Set(notices.flatMap((n) => n.people))];
}

export const groupCallOff = {
  callOffChoices: os.groups.callOffChoices.handler(async ({ context, input }) => {
    const { db, today } = context;
    const group = await mine(context, db, input.id);
    const { schedule } = group;
    const last = addDays(today, 366);
    const meetings: string[] = [];
    if (schedule) {
      const off = (await callOffs(db, today)).get(group.id);
      const closed = daysOff(await noSchoolDays(db, today, last), off);
      const wall = await schoolNow(db);
      let from = wall;
      while (meetings.length < CHOICES) {
        const date = nextMeeting(schedule, from, closed);
        if (!date || date > last) break;
        meetings.push(date);
        from = `${addDays(date, 1)}T00:00:00`;
      }
    }
    const marked = meetings.length
      ? await db
          .selectDistinct({ date: t.attendanceMark.date })
          .from(t.attendanceMark)
          .where(and(eq(t.attendanceMark.groupId, group.id), gte(t.attendanceMark.date, today)))
      : [];
    const { parents } = await family(db, group, today);
    return {
      meetings: meetings.map((date) => ({
        date,
        attendanceTaken: marked.some((x) => x.date === date),
      })),
      // Brothers and sisters share their parents, so they are one family.
      families: new Set([...parents.values()].map((of) => of.toSorted().join())).size,
    };
  }),

  callOff: os.groups.callOff.handler(async ({ context, input }) => {
    const { db, schoolId, viewer, today } = context;
    return audit.change<{ already: boolean }>(db, async (tx) => {
      const group = await mine(context, tx, input.id, true);
      const [sent] = await tx
        .select({ date: o.date })
        .from(o)
        .where(and(eq(o.groupId, group.id), eq(o.changeId, input.changeId)));
      // Sent again after a lost answer, even if put back since: nothing more happens.
      if (sent) return { result: { already: false }, audit: null };
      const off = (await callOffs(tx, today)).get(group.id);
      if (off?.some((c) => c.date === input.date))
        return { result: { already: true }, audit: null };
      if (input.date > addDays(today, 366))
        throw refuse("groupNotMeeting", "Choose a meeting within a year.");
      const { startsAt } = await meetingOn(tx, group, input.date);
      const reason = input.reason || null;
      const told = await tell(context, tx, group, {
        date: input.date,
        startsAt,
        reason,
        back: false,
      });
      // A coach who called it off knows too, so hears if someone else puts it back.
      if (runsGroup(await factsOf({ ...context, db: tx }), group)) told.push(viewer.id);
      await tx.insert(o).values({
        groupId: group.id,
        changeId: input.changeId,
        schoolId,
        date: input.date,
        reason,
        told,
      });
      return {
        result: { already: false },
        audit: {
          schoolId,
          actorId: viewer.id,
          subjectId: group.id,
          action: "group.calledOff" as const,
          name: group.name,
          date: input.date,
          ...(reason && { reason }),
        },
      };
    });
  }),

  putBack: os.groups.putBack.handler(async ({ context, input }) => {
    const { db, schoolId, viewer } = context;
    return audit.change(db, async (tx) => {
      const group = await mine(context, tx, input.id, true);
      const where = and(eq(o.groupId, group.id), eq(o.changeId, input.changeId));
      const [off] = await tx.select().from(o).where(where);
      if (!off) throw new ORPCError("NOT_FOUND");
      // Pressed twice, or sent again: it is on already.
      if (off.putBackAt !== null) return { result: { ok: true }, audit: null };
      const { startsAt } = await meetingOn(tx, group, off.date);
      await tx.update(o).set({ putBackAt: now().toISOString() }).where(where);
      await tell(
        context,
        tx,
        group,
        { date: off.date, startsAt, reason: null, back: true },
        new Set(off.told),
      );
      return {
        result: { ok: true },
        audit: {
          schoolId,
          actorId: viewer.id,
          subjectId: group.id,
          action: "group.putBack" as const,
          name: group.name,
          date: off.date,
        },
      };
    });
  }),
};
