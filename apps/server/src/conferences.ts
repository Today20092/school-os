// Parent–teacher conferences (issue 205).
// A teacher offers and removes their own slots, and a parent books one for their child with a teacher
// who teaches that child, never seeing another family's booking (docs/privacy.md). Offers and bookings
// hold advisory locks, so requests at the same time can't overlap a teacher's slots, book one slot
// twice, or put one parent in two meetings at once (issue 281).
import { ORPCError } from "@orpc/server";
import { type CalendarEvent, type ConferenceSlot, type PersonId } from "@school-os/contract";
import { and, asc, eq, gt, gte, inArray, isNotNull, lt, or, sql } from "drizzle-orm";
import {
  authed,
  can,
  childrenOf,
  inForceOn,
  mustExist,
  type SignedIn,
  type Viewing,
} from "./access.ts";
import { addDays, school, schoolNow } from "./clock.ts";
import { peopleById } from "./core.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";
import { addMessage, familiesOf, type Writer } from "./messaging.ts";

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

/** Booked conferences, as meetings on the teacher's and the child's family's calendar only. */
export async function conferenceMeetings(
  v: Viewing,
  from: string,
  to: string,
  studentId?: PersonId,
): Promise<CalendarEvent[]> {
  const { db, viewer } = v;
  const kids = (await childrenOf(db, viewer.id)).map((k) => k.id);
  const rows = await db
    .select()
    .from(s)
    .where(
      and(
        gte(s.startsAt, from),
        lt(s.startsAt, addDays(to, 1)),
        studentId ? eq(s.studentId, studentId) : isNotNull(s.studentId),
        or(eq(s.teacherId, viewer.id), kids.length ? inArray(s.studentId, kids) : undefined),
      ),
    );
  const name = await namesIn(db, rows);
  return rows.flatMap((r) =>
    r.studentId
      ? [
          {
            id: `event-${r.id}`,
            schoolId: r.schoolId,
            title: `Conference: ${name(r.studentId)} with ${name(r.teacherId)}`,
            startsAt: r.startsAt,
            endsAt: r.endsAt,
            allDay: false,
            audience: { scope: "school" as const },
            kind: "meeting" as const,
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
async function visibleSlots(v: SignedIn, slotId?: string): Promise<ConferenceSlot[]> {
  const { db, viewer: me, today } = v;
  const kids = (await childrenOf(db, me.id)).map((k) => k.id);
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
  return rows.flatMap((r): ConferenceSlot[] => {
    const own = r.teacherId === me.id;
    const taught = own ? [] : taughtBy(r.teacherId);
    const ours = r.studentId !== null && (own || kids.includes(r.studentId));
    if (!own && (!taught.length || (r.studentId !== null && !ours))) return [];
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
        studentIds: taught,
      },
    ];
  });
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
      // Every booking holds its child's lock, taken in one order so two bookings can't deadlock;
      // the slot's row lock then lets only one of two families booking it at once through.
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
      for (const notice of notices) await context.notify?.(notice);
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
  tx: Writer,
  teacher: PersonRow,
  slot: { id: string; schoolId: string; startsAt: string; studentId: PersonId },
  defaultLanguage: (typeof t.school.$inferSelect)["defaultLanguage"],
  sentAt: string,
) {
  const guardianIds = [
    ...new Set((await familiesOf(tx, [slot.studentId])).flatMap((f) => f.guardianIds)),
  ];
  const people = await tx
    .select()
    .from(t.person)
    .where(inArray(t.person.id, [slot.studentId, ...guardianIds]));
  const child = mustExist(people.find((p) => p.id === slot.studentId));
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
      body: `I've cancelled ${child.givenName}'s conference on ${day("en-US")} at ${time}. Book another time on the Conferences page, or reply here.`,
    },
    ar: {
      subject: `أُلغي لقاء ${child.arabicGivenName || child.givenName} مع ${teacher.arabicName || `${teacher.givenName} ${teacher.familyName}`}`,
      body: `ألغيتُ لقاء ${child.arabicGivenName || child.givenName} يوم ${day("ar-u-nu-latn")} الساعة ${time}. احجز موعدًا آخر من صفحة لقاءات أولياء الأمور، أو ردّ هنا.`,
    },
  };
  const notices: Awaited<ReturnType<typeof addMessage>>[] = [];
  for (const guardianId of guardianIds) {
    const guardian = mustExist(people.find((p) => p.id === guardianId));
    const { subject, body } = text[guardian.language ?? defaultLanguage];
    const id = `thread-${crypto.randomUUID()}`;
    await tx
      .insert(t.messageThread)
      .values({ id, schoolId: slot.schoolId, subject, studentId: slot.studentId });
    await tx.insert(t.threadParticipant).values([
      { threadId: id, personId: teacher.id, position: 0 },
      { threadId: id, personId: guardianId, position: 1 },
    ]);
    notices.push(await addMessage(tx, id, teacher, body, sentAt));
  }
  return notices;
}
