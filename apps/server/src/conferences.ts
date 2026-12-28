// Parent–teacher conferences (issue 205).
// A teacher offers and removes their own slots, and a parent books one for their child with a teacher
// who teaches that child, never seeing another family's booking (docs/privacy.md). Offers and bookings
// hold advisory locks, so requests at the same time can't overlap a teacher's slots, book one slot
// twice, or put one parent in two meetings at once (issue 281).
import { ORPCError } from "@orpc/server";
import {
  type CalendarEvent,
  CONFERENCE_EVENT,
  type ConferenceSlot,
  type PersonId,
} from "@school-os/contract";
import { and, asc, eq, gt, gte, inArray, isNotNull, lt, or, sql } from "drizzle-orm";
import {
  authed,
  can,
  childrenOf,
  inForceOn,
  isAtSchool,
  mustExist,
  type SignedIn,
  type Viewing,
} from "./access.ts";
import { addDays, school, schoolNow } from "./clock.ts";
import { peopleById, periodStart } from "./core.ts";
import { shared } from "./db/share.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";
import { familiesToWrite, holdContact, startThreads } from "./messaging.ts";
import { noticeText } from "./notice-text.ts";
import type { NewNotice } from "./notifications.ts";

const os = authed;
const s = t.conferenceSlot;
type PersonRow = typeof t.person.$inferSelect;
type SlotRow = typeof s.$inferSelect;

/** Full names of the teachers and booked students on these slots. */
async function namesIn(db: SchoolDb, rows: SlotRow[]) {
  const people = await peopleById(
    db,
    rows.flatMap((r) => (r.studentId ? [r.teacherId, r.studentId] : [r.teacherId])),
  );
  return (id: PersonId) => {
    const p = mustExist(people.get(id));
    return `${p.givenName} ${p.familyName}`;
  };
}

const bookedSlots = shared((db: SchoolDb, from: string, to: string) =>
  db
    .select()
    .from(s)
    .where(and(gte(s.startsAt, from), lt(s.startsAt, addDays(to, 1)), isNotNull(s.studentId))),
);

/** Booked conferences, as meetings on the teacher's and the child's family's calendar only. */
export async function conferenceMeetings(
  v: Viewing,
  from: string,
  to: string,
  studentId?: PersonId,
): Promise<CalendarEvent[]> {
  const { db, viewer } = v;
  const kids = (await childrenOf(db, viewer.id)).map((k) => k.id);
  const rows = (await bookedSlots(db, from, to)).filter(
    (r) =>
      (!studentId || r.studentId === studentId) &&
      (r.teacherId === viewer.id || (r.studentId !== null && kids.includes(r.studentId))),
  );
  const name = await namesIn(db, rows);
  return rows.flatMap((r) =>
    r.studentId
      ? [
          {
            id: `${CONFERENCE_EVENT}${r.id}`,
            schoolId: r.schoolId,
            title: `Conference: ${name(r.studentId)} with ${name(r.teacherId)}`,
            startsAt: r.startsAt,
            endsAt: r.endsAt,
            allDay: false,
            audience: { scope: "school" as const },
            kind: "meeting" as const,
            // For a parent, the child it is about, as a group's meeting says (issue 768).
            ...(kids.includes(r.studentId) && { studentIds: [r.studentId] }),
          },
        ]
      : [],
  );
}

/** "2026-12-11T13:00:00" plus minutes, as school-local wall time. */
const addMinutes = (wallTime: string, minutes: number) =>
  new Date(Date.parse(`${wallTime}Z`) + minutes * 60_000).toISOString().slice(0, 19);

/** Holds `key` until the transaction ends. */
const lock = (tx: Pick<SchoolDb, "execute">, key: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${key}))`);

/**
 * Conference slots this viewer sees from today on, or the one with `slotId`: their own as the
 * teacher, and as a parent the open slots of the teachers of the classes their children are in
 * today, plus their own children's bookings, never another family's.
 */
export async function visibleSlots(v: SignedIn, slotId?: string): Promise<ConferenceSlot[]> {
  const { db, viewer: me, today } = v;
  const children = await childrenOf(db, me.id);
  const kids = children.map((k) => k.id);
  // No new times through a child who left (issue 925); bookings already made stay.
  const here = new Set(children.filter((k) => isAtSchool(k, today)).map((k) => k.id));
  const m = t.sectionMember;
  const enrolled = kids.length
    ? await db
        .select({ sectionId: m.sectionId, studentId: m.personId })
        .from(m)
        .where(
          and(
            eq(m.kind, "student"),
            inArray(m.personId, kids),
            inForceOn(m.startsOn, m.endsOn, today),
          ),
        )
    : [];
  const teaching = enrolled.length
    ? await db
        .select({ sectionId: m.sectionId, teacherId: m.personId })
        .from(m)
        .where(
          and(
            eq(m.kind, "teacher"),
            inArray(
              m.sectionId,
              enrolled.map((e) => e.sectionId),
            ),
          ),
        )
    : [];
  /** The viewer's children this teacher teaches. */
  const taughtBy = (teacherId: PersonId) =>
    kids.filter((k) =>
      enrolled.some(
        (e) =>
          e.studentId === k &&
          teaching.some((x) => x.sectionId === e.sectionId && x.teacherId === teacherId),
      ),
    );
  const teachers = [...new Set(teaching.map((x) => x.teacherId))];
  const rows = await db
    .select()
    .from(s)
    .where(
      and(
        slotId ? eq(s.id, slotId) : undefined,
        gte(s.startsAt, today),
        or(eq(s.teacherId, me.id), teachers.length ? inArray(s.teacherId, teachers) : undefined),
      ),
    )
    .orderBy(asc(s.startsAt), asc(s.id));
  const name = await namesIn(db, rows);
  // Nor a time after the last day of a child who is leaving (issue 948).
  const leftOn = new Map(children.map((k) => [k.id, k.leftOn]));
  return rows.flatMap((r): ConferenceSlot[] => {
    const own = r.teacherId === me.id;
    const taught = own
      ? []
      : taughtBy(r.teacherId).filter((k) => here.has(k) && r.startsAt < (leftOn.get(k) ?? "9999"));
    const ours = r.studentId !== null && (own || kids.includes(r.studentId));
    if (!own && (r.studentId === null ? !taught.length : !ours)) return [];
    return [
      {
        id: r.id,
        schoolId: r.schoolId,
        teacherId: r.teacherId,
        teacherName: name(r.teacherId),
        startsAt: r.startsAt,
        endsAt: r.endsAt,
        ...(ours && r.studentId
          ? { booking: { studentId: r.studentId, studentName: name(r.studentId) } }
          : {}),
        // The child of a booking stays listed after they leave, so it can still be seen and cancelled.
        studentIds:
          ours && !own && r.studentId && !taught.includes(r.studentId)
            ? [...taught, r.studentId]
            : taught,
      },
    ];
  });
}

/**
 * The first time still open for each of the viewer's children who has had no conference and booked
 * none this grading period (issue 768), from the `slots` the viewer sees.
 */
export async function conferencesToBook(
  { db, viewer: me, today }: SignedIn,
  slots: ConferenceSlot[],
) {
  const kids = (await childrenOf(db, me.id)).map((k) => k.id);
  const now = await schoolNow(db);
  const open = slots.filter((x) => !x.booking && x.startsAt > now);
  if (open.length === 0) return new Map<PersonId, string>();
  const booked = await db
    .selectDistinct({ id: s.studentId })
    .from(s)
    .where(and(inArray(s.studentId, kids), gte(s.startsAt, await periodStart(db, today))));
  const done = new Set(booked.map((b) => b.id));
  return new Map(
    kids.flatMap((k) => {
      const first = !done.has(k) && open.find((x) => x.studentIds.includes(k));
      return first ? [[k, first.startsAt] as const] : [];
    }),
  );
}

export const conferences = {
  list: os.conferences.list.handler(({ context }) => visibleSlots(context)),

  offer: os.conferences.offer.handler(async ({ context, input }) => {
    const { db, schoolId, viewer: me } = context;
    can.offerConferences(me);
    const first = `${input.date}T${input.time.slice(0, 5)}:00`;
    const slots = Array.from({ length: input.count }, (_, i) => {
      const startsAt = addMinutes(first, i * input.minutes);
      return {
        id: `conference-${crypto.randomUUID()}`,
        schoolId,
        teacherId: me.id,
        startsAt,
        endsAt: addMinutes(startsAt, input.minutes),
      };
    });
    const end = addMinutes(first, input.count * input.minutes);
    // A start already gone, and a run that spills past midnight, are mistakes.
    if (first < (await schoolNow(db)) || end.slice(0, 10) !== input.date)
      throw new ORPCError("BAD_REQUEST");
    await db.transaction(async (tx) => {
      await lock(tx, `conference-teacher:${me.id}`);
      // The run is back to back, so it overlaps a slot exactly when its whole span does.
      const [clash] = await tx
        .select({ id: s.id })
        .from(s)
        .where(and(eq(s.teacherId, me.id), lt(s.startsAt, end), gt(s.endsAt, first)))
        .limit(1);
      if (clash) throw new ORPCError("CONFLICT");
      await tx.insert(s).values(slots);
    });
    const ids = new Set(slots.map((x) => x.id));
    return (await visibleSlots(context)).filter((x) => ids.has(x.id));
  }),

  book: os.conferences.book.handler(async ({ context, input }) => {
    const { db, viewer: me, today } = context;
    const [slot] = await visibleSlots(context, input.slotId);
    if (!slot) throw new ORPCError("NOT_FOUND");
    if (!slot.studentIds.includes(input.studentId)) throw new ORPCError("FORBIDDEN");
    // The list keeps all of today's slots, so one that has already started is refused here.
    if (slot.startsAt < (await schoolNow(db))) throw new ORPCError("BAD_REQUEST");
    // A parent can't be in two meetings at once: any of their children counts. A half-sibling in
    // the child's other home isn't theirs, so that booking neither blocks nor shows (issue 281).
    const family = [
      ...new Set([input.studentId, ...(await childrenOf(db, me.id)).map((k) => k.id)]),
    ].toSorted();
    await db.transaction(async (tx) => {
      // The last day may have been set since the slot was read; a save waits for this booking.
      const [child] = await tx
        .select({ leftOn: t.person.leftOn })
        .from(t.person)
        .where(eq(t.person.id, input.studentId))
        .for("share");
      if (child?.leftOn && slot.startsAt >= child.leftOn) throw new ORPCError("CONFLICT");
      // Every booking holds its child's lock, taken in one order so two bookings can't deadlock;
      // the slot's row lock then lets only one of two families booking it at once through.
      // oxlint-disable-next-line no-await-in-loop -- one at a time, in order, so bookings never deadlock
      for (const id of family) await lock(tx, `conference-student:${id}`);
      const [stored] = await tx.select().from(s).where(eq(s.id, slot.id)).for("update");
      if (!stored) throw new ORPCError("NOT_FOUND");
      const [already] = await tx
        .select({ id: s.id })
        .from(s)
        .where(
          and(
            eq(s.teacherId, stored.teacherId),
            eq(s.studentId, input.studentId),
            gte(s.startsAt, today),
          ),
        )
        .limit(1);
      if (stored.studentId !== null || already) throw new ORPCError("CONFLICT");
      const [clash] = await tx
        .select({ id: s.id })
        .from(s)
        .where(
          and(
            inArray(s.studentId, family),
            lt(s.startsAt, stored.endsAt),
            gt(s.endsAt, stored.startsAt),
          ),
        )
        .limit(1);
      if (clash) throw new ORPCError("CONFLICT", { data: { clashWith: clash.id } });
      await tx.update(s).set({ studentId: input.studentId }).where(eq(s.id, stored.id));
    });
    return mustExist((await visibleSlots(context, slot.id))[0]);
  }),

  cancel: os.conferences.cancel.handler(async ({ context, input }) => {
    const { db, viewer: me } = context;
    const [slot] = await db.select().from(s).where(eq(s.id, input.slotId));
    if (!slot) throw new ORPCError("NOT_FOUND");
    if (slot.teacherId === me.id) {
      const { defaultLanguage } = await school(db);
      const sentAt = await schoolNow(db);
      const notices = await db.transaction(async (tx) => {
        // The row as deleted, so a booking made a moment ago still gets its message.
        const [gone] = await tx.delete(s).where(eq(s.id, slot.id)).returning();
        return gone?.studentId
          ? tellFamily(tx, me, { ...gone, studentId: gone.studentId }, defaultLanguage, sentAt)
          : [];
      });
      const atOnce = slot.startsAt.slice(0, 10) === sentAt.slice(0, 10);
      // oxlint-disable-next-line no-await-in-loop -- notify only collects the notice in memory
      for (const notice of notices) await context.notify?.({ ...notice, atOnce });
    } else {
      const kids = (await childrenOf(db, me.id)).map((k) => k.id);
      if (!slot.studentId || !kids.includes(slot.studentId)) throw new ORPCError("NOT_FOUND");
      await db
        .update(s)
        .set({ studentId: null })
        .where(and(eq(s.id, slot.id), eq(s.studentId, slot.studentId)));
    }
    return { ok: true };
  }),
};

/**
 * A message from the teacher to each of the child's guardians, through the inbox they already use,
 * in the guardian's language; returns the notices to send once the change commits.
 */
async function tellFamily(
  tx: SchoolDb,
  teacher: PersonRow,
  slot: { id: string; schoolId: string; startsAt: string; studentId: PersonId },
  defaultLanguage: (typeof t.school.$inferSelect)["defaultLanguage"],
  sentAt: string,
): Promise<NewNotice[]> {
  await holdContact(tx, teacher.id, [slot.studentId]);
  const { homes, leftOut, isClosed } = await familiesToWrite(tx, [slot.studentId]);
  const guardianIds = [...new Set(homes.flatMap((f) => f.guardianIds))];
  // No conversation with them (issue 789), but the school tells them, so nobody comes for nothing.
  const plainNotice = (people: PersonId[]) =>
    people.length
      ? [
          {
            ...noticeText.familyConference(teacher, slot.startsAt, false),
            path: "/conferences",
            people,
          },
        ]
      : [];
  // Closed to the teacher, who is a guardian too: they start none, so everyone gets the notice.
  if (isClosed(teacher.id, slot.studentId))
    return plainNotice([...guardianIds, ...leftOut].filter((id) => id !== teacher.id));
  const people = await tx
    .select()
    .from(t.person)
    .where(inArray(t.person.id, [slot.studentId, ...guardianIds]));
  const child = mustExist(people.find((p) => p.id === slot.studentId));
  // No new times for a child who left (issue 925), so the message asks for none.
  const here = isAtSchool(child, sentAt.slice(0, 10));
  const time = slot.startsAt.slice(11, 16);
  const day = (locale: string) =>
    new Date(`${slot.startsAt}Z`).toLocaleDateString(locale, {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
  const text = {
    en: {
      subject: `Conference cancelled: ${child.givenName} with ${teacher.givenName} ${teacher.familyName}`,
      body: `I've cancelled ${child.givenName}'s conference on ${day("en-US")} at ${time}.${here ? " Book another time on the Conferences page, or reply here." : ""}`,
    },
    ar: {
      subject: `أُلغي لقاء ${child.arabicGivenName || child.givenName} مع ${teacher.arabicName || `${teacher.givenName} ${teacher.familyName}`}`,
      body: `ألغيتُ لقاء ${child.arabicGivenName || child.givenName} يوم ${day("ar-u-nu-latn")} الساعة ${time}.${here ? " احجز موعدًا آخر من صفحة لقاءات أولياء الأمور، أو ردّ هنا." : ""}`,
    },
  };
  const started = await startThreads(
    tx,
    teacher,
    sentAt,
    guardianIds.map((guardianId) => {
      const guardian = mustExist(people.find((p) => p.id === guardianId));
      const { subject, body } = text[guardian.language ?? defaultLanguage];
      return {
        schoolId: slot.schoolId,
        subject,
        studentId: slot.studentId,
        to: [guardianId],
        body,
      };
    }),
  );
  return [...started.map((thread) => thread.notice), ...plainNotice(leftOut)];
}
