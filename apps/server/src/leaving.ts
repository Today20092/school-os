// A student's last day (issue 948), for the office's screen and the host command alike. `leftOn`
// stays the one fact every other module reads; this file also cancels the conferences and lunches
// after the last day, keeps what it cancelled so a later change can put it back, and keeps the
// office's reason. Every change locks the student's row, which a booking and a lunch order read
// with a share lock, so none slips in between.
import type { LeavingBooking, LeavingReason, PersonId } from "@school-os/contract";
import { and, asc, eq, gte, inArray, lt, gt, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { record } from "./audit.ts";
import { addDays, schoolNow } from "./clock.ts";
import { familiesOf } from "./messaging.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";
import { noticeText } from "./notice-text.ts";
import type { NewNotice } from "./notifications.ts";

const slot = t.conferenceSlot;
const order = t.lunchOrder;

/** A booking a save cancelled: enough to put it back, or to say which one couldn't be. */
export type Cancelled =
  | { kind: "conference"; slotId: string; teacherId: PersonId; startsAt: string }
  | { kind: "lunch"; date: string; optionId: string; meal: string; orderedBy: PersonId };

/** What Undo needs to know about the last change. */
export type LeavingUndo = {
  id: string;
  leftOn: string | null;
  reason: LeavingReason | null;
  /** Entries the change forgot without putting them back. */
  dropped: Cancelled[];
};

type Input = {
  studentId: PersonId;
  /** The first day no longer at school; null: not leaving. */
  leftOn: string | null;
  /** Undefined keeps the reason on record. */
  reason?: LeavingReason | null | undefined;
  actorId: PersonId;
  /** What the screen showed: a date or reason changed since is not overwritten. */
  seen?: { leftOn: string | null; reason: LeavingReason | null } | undefined;
};

/** Holds `key` until the transaction ends; conference bookings take the same ones. */
const lock = (tx: SchoolDb, key: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${key}))`);

/** The students' rows, locked in one order against bookings and other saves until the end. */
const lockStudents = (tx: SchoolDb, ids: PersonId[]) =>
  tx
    .select()
    .from(t.person)
    .where(and(inArray(t.person.id, ids), sql`'student' = any(${t.person.roles})`))
    .orderBy(asc(t.person.id))
    // Not "update": a message about a student may be written while we hold the row.
    .for("no key update");

/** Each student with their brothers and sisters: the children conferences.ts counts. */
async function familiesAround(tx: SchoolDb, ids: PersonId[]) {
  const own = alias(t.guardianship, "own");
  const rows = ids.length
    ? await tx
        .select({ studentId: own.studentId, child: t.guardianship.studentId })
        .from(own)
        .innerJoin(t.guardianship, eq(t.guardianship.guardianId, own.guardianId))
        .where(inArray(own.studentId, ids))
    : [];
  return new Map(
    ids.map((id) => [id, [id, ...rows.filter((r) => r.studentId === id).map((r) => r.child)]]),
  );
}

/** Every lock putting these back needs, in one order, so two saves never wait on each other. */
async function lockToRestore(tx: SchoolDb, family: PersonId[], entries: Cancelled[]) {
  if (entries.some((e) => e.kind === "conference"))
    // oxlint-disable-next-line no-await-in-loop -- in order, so bookings never deadlock
    for (const id of family) await lock(tx, `conference-student:${id}`);
  const meals = entries.flatMap((e) => (e.kind === "lunch" ? [e.optionId] : []));
  if (!meals.length) return;
  const o = t.lunchOption;
  const weeks = await tx
    .selectDistinct({ startsOn: o.startsOn })
    .from(o)
    .where(inArray(o.id, meals))
    .orderBy(asc(o.startsOn));
  // The same lock as saving a menu, so a meal can't be removed while it is ordered again.
  // oxlint-disable-next-line no-await-in-loop -- in order, the earliest week first
  for (const { startsOn } of weeks) await lock(tx, `lunch-week:${startsOn}`);
}

/** Puts one booking back, unless its time was taken since. */
async function putBack(
  tx: SchoolDb,
  studentId: PersonId,
  family: PersonId[],
  entry: Cancelled,
  now: string,
) {
  if (entry.kind === "lunch") {
    const o = t.lunchOption;
    const [option] = await tx
      .select({ schoolId: o.schoolId })
      .from(o)
      .where(and(eq(o.id, entry.optionId), eq(o.date, entry.date)));
    if (!option) return false;
    const added = await tx
      .insert(order)
      .values({
        personId: studentId,
        date: entry.date,
        schoolId: option.schoolId,
        optionId: entry.optionId,
        orderedBy: entry.orderedBy,
      })
      .onConflictDoNothing()
      .returning();
    return added.length > 0;
  }
  // No parent is in two meetings at once.
  const [free] = await tx.select().from(slot).where(eq(slot.id, entry.slotId)).for("update");
  if (!free || free.studentId !== null || free.startsAt < now) return false;
  const [clash] = await tx
    .select({ id: slot.id })
    .from(slot)
    .where(
      sql`(${and(
        inArray(slot.studentId, family),
        lt(slot.startsAt, free.endsAt),
        gt(slot.endsAt, free.startsAt),
      )}) or (${and(
        eq(slot.teacherId, free.teacherId),
        eq(slot.studentId, studentId),
        gte(slot.startsAt, now.slice(0, 10)),
      )})`,
    )
    .limit(1);
  if (clash) return false;
  await tx.update(slot).set({ studentId }).where(eq(slot.id, free.id));
  return true;
}

/** Cancels what each student has booked from their own `from` on, and says what that was. */
async function cancelFrom(
  tx: SchoolDb,
  leaving: { studentId: PersonId; from: string }[],
  now: string,
) {
  const found = new Map<PersonId, Cancelled[]>();
  if (!leaving.length) return found;
  const add = (id: PersonId, entry: Cancelled) => found.set(id, [...(found.get(id) ?? []), entry]);
  // Usually everyone shares one day; an Undo may give each their own.
  const days = [...new Set(leaving.map((l) => l.from))].map((from) => ({
    from,
    ids: leaving.filter((l) => l.from === from).map((l) => l.studentId),
  }));
  const booked = await tx
    .select()
    .from(slot)
    // A meeting that has started happened; its record stays.
    .where(
      and(
        gte(slot.startsAt, now),
        or(...days.map((d) => and(inArray(slot.studentId, d.ids), gte(slot.startsAt, d.from)))),
      ),
    )
    .orderBy(asc(slot.startsAt))
    .for("update");
  if (booked.length)
    await tx
      .update(slot)
      .set({ studentId: null })
      .where(
        inArray(
          slot.id,
          booked.map((s) => s.id),
        ),
      );
  const today = now.slice(0, 10);
  const meals = await tx
    .delete(order)
    .where(
      or(
        ...days.map((d) =>
          and(inArray(order.personId, d.ids), gte(order.date, d.from > today ? d.from : today)),
        ),
      ),
    )
    .returning();
  const names = meals.length
    ? await tx
        .select({ id: t.lunchOption.id, name: t.lunchOption.name })
        .from(t.lunchOption)
        .where(
          inArray(
            t.lunchOption.id,
            meals.map((m) => m.optionId),
          ),
        )
    : [];
  for (const s of booked)
    if (s.studentId)
      add(s.studentId, {
        kind: "conference",
        slotId: s.id,
        teacherId: s.teacherId,
        startsAt: s.startsAt,
      });
  for (const m of meals.toSorted((a, b) => a.date.localeCompare(b.date)))
    add(m.personId, {
      kind: "lunch",
      date: m.date,
      optionId: m.optionId,
      meal: names.find((n) => n.id === m.optionId)?.name ?? "",
      orderedBy: m.orderedBy,
    });
  return found;
}

const dayOf = (e: Cancelled) => (e.kind === "lunch" ? e.date : e.startsAt.slice(0, 10));
const passed = (e: Cancelled, now: string) =>
  e.kind === "lunch" ? e.date < now.slice(0, 10) : e.startsAt < now;

/** Names the entries for the screen, with the teachers read once for all of them. */
async function namer(tx: SchoolDb, entries: Cancelled[]) {
  const ids = [...new Set(entries.flatMap((e) => (e.kind === "conference" ? [e.teacherId] : [])))];
  const teachers = ids.length
    ? await tx.select().from(t.person).where(inArray(t.person.id, ids))
    : [];
  const named = (e: Cancelled): LeavingBooking => {
    if (e.kind === "lunch") return { kind: "lunch", date: e.date, meal: e.meal };
    const p = teachers.find((x) => x.id === e.teacherId);
    return {
      kind: "conference",
      startsAt: e.startsAt,
      teacher: {
        id: e.teacherId,
        givenName: p?.givenName ?? "",
        familyName: p?.familyName ?? "",
        ...(p?.arabicName && { arabicName: p.arabicName }),
      },
    };
  };
  return { teachers, named };
}

type One = { studentId: PersonId } & (
  | (Omit<Input, "actorId" | "studentId"> & { saveId?: string | undefined })
  | { undoOf: string }
);

/**
 * Sets, moves or clears the students' last days, inside the caller's transaction, which must also
 * store the returned `notices`. Each student answers `"missing"` (not a student) or `"changed"`
 * (changed since what was seen, or since the change to undo), and is then left alone. With `undoOf`,
 * puts back the change with that ID. The queries don't grow with the number of students; putting
 * back an earlier cancellation asks a few per booking.
 */
export async function changeLeavings(tx: SchoolDb, actorId: PersonId, inputs: One[]) {
  const ids = inputs.map((i) => i.studentId).toSorted();
  const students = new Map((await lockStudents(tx, ids)).map((p) => [p.id, p]));
  const now = await schoolNow(tx);
  const today = now.slice(0, 10);
  const records = await tx
    .select()
    .from(t.studentLeaving)
    .where(inArray(t.studentLeaving.studentId, ids));
  const refused = new Map<PersonId, "missing" | "changed">();
  const plans = inputs
    .toSorted((a, b) => a.studentId.localeCompare(b.studentId))
    .flatMap((input) => {
      const { studentId } = input;
      const student = students.get(studentId);
      if (!student) {
        refused.set(studentId, "missing");
        return [];
      }
      const kept = records.find((r) => r.studentId === studentId);
      const before = student.leftOn;
      const undo = "undoOf" in input ? kept?.undo : undefined;
      if ("undoOf" in input && undo?.id !== input.undoOf) {
        refused.set(studentId, "changed");
        return [];
      }
      const leftOn = "undoOf" in input ? (undo?.leftOn ?? null) : input.leftOn;
      const oldReason = kept?.reason ?? null;
      // Not leaving, no reason: it goes with the date (docs/privacy.md).
      const reason =
        leftOn === null
          ? null
          : "undoOf" in input
            ? (undo?.reason ?? null)
            : input.reason === undefined
              ? oldReason
              : input.reason;
      const seen = "undoOf" in input ? undefined : input.seen;
      // What is already so needs no overwriting: the same save sent twice changes nothing.
      if (
        seen &&
        (seen.leftOn !== before || seen.reason !== oldReason) &&
        (before !== leftOn || oldReason !== reason)
      ) {
        refused.set(studentId, "changed");
        return [];
      }
      // Someone who had left and comes back books again; anything else puts back what now falls
      // before the last day.
      const cameBack = !undo && leftOn === null && before !== null && before <= today;
      const ledger = [...(kept?.cancelled ?? []), ...(undo?.dropped ?? [])];
      const dropped: Cancelled[] = [];
      const stays: Cancelled[] = [];
      const back: Cancelled[] = [];
      for (const entry of ledger) {
        if (cameBack || passed(entry, now)) dropped.push(entry);
        else if (leftOn !== null && dayOf(entry) >= leftOn) stays.push(entry);
        else back.push(entry);
      }
      const restored: Cancelled[] = [];
      const lost: Cancelled[] = [];
      return [
        {
          student,
          before,
          leftOn,
          oldReason,
          reason,
          undo,
          /** The ID the screen made for this save, if it did. */
          sentId: "undoOf" in input ? undefined : input.saveId,
          keptId: kept?.undo?.id,
          dropped,
          stays,
          back,
          restored,
          lost,
        },
      ];
    });

  const restoring = plans.filter((p) => p.back.length);
  const families = await familiesAround(
    tx,
    restoring.map((p) => p.student.id),
  );
  await lockToRestore(
    tx,
    [...new Set([...families.values()].flat())].toSorted(),
    restoring.flatMap((p) => p.back),
  );
  for (const plan of restoring)
    for (const entry of plan.back) {
      const family = families.get(plan.student.id) ?? [];
      // oxlint-disable-next-line no-await-in-loop -- one at a time, so each sees the one before
      if (await putBack(tx, plan.student.id, family, entry, now)) plan.restored.push(entry);
      else {
        plan.lost.push(entry);
        plan.dropped.push(entry);
      }
    }
  const found = await cancelFrom(
    tx,
    plans.flatMap((p) => (p.leftOn ? [{ studentId: p.student.id, from: p.leftOn }] : [])),
    now,
  );

  const done = plans.map((plan) => {
    const cancelled = found.get(plan.student.id) ?? [];
    // A second press changes nothing, and must not take the place of what Undo would put back.
    const changed =
      plan.before !== plan.leftOn ||
      plan.reason !== plan.oldReason ||
      cancelled.length + plan.restored.length + plan.lost.length > 0;
    // No Undo for a save that changed nothing: it would take back an older one.
    const saveId = changed && !plan.undo ? (plan.sentId ?? crypto.randomUUID()) : undefined;
    // A retry after a lost answer: the first try did it, so say what it left and offer its Undo.
    const repeat = !changed && plan.sentId !== undefined && plan.sentId === plan.keptId;
    return { ...plan, cancelled, changed, saveId, repeat };
  });
  const changes = done.filter((p) => p.changed);
  if (changes.length) {
    await tx
      .insert(t.studentLeaving)
      .values(
        changes.map((p) => ({
          studentId: p.student.id,
          schoolId: p.student.schoolId,
          reason: p.reason,
          cancelled: [...p.stays, ...p.cancelled],
          undo: p.saveId
            ? { id: p.saveId, leftOn: p.before, reason: p.oldReason, dropped: p.dropped }
            : null,
        })),
      )
      .onConflictDoUpdate({
        target: t.studentLeaving.studentId,
        set: {
          reason: sql`excluded.reason`,
          cancelled: sql`excluded.cancelled`,
          undo: sql`excluded.undo`,
        },
      });
    for (const leftOn of new Set(changes.map((p) => p.leftOn)))
      // oxlint-disable-next-line no-await-in-loop -- one per distinct day, usually one
      await tx
        .update(t.person)
        .set({ leftOn })
        .where(
          inArray(
            t.person.id,
            changes.filter((p) => p.leftOn === leftOn).map((p) => p.student.id),
          ),
        );
  }
  await record(
    tx,
    ...done
      .filter((p) => p.before !== p.leftOn)
      .map((p) => ({
        schoolId: p.student.schoolId,
        actorId,
        subjectId: p.student.id,
        action: "student.leaving" as const,
        // The last days, as people say them; never the reason.
        before: p.before && addDays(p.before, -1),
        after: p.leftOn && addDays(p.leftOn, -1),
      })),
  );

  const conferences = done.flatMap((p) =>
    [
      ...p.cancelled.map((e) => ({ e, again: false })),
      ...p.restored.map((e) => ({ e, again: true })),
    ].flatMap(({ e, again }) =>
      e.kind === "conference"
        ? [{ ...e, again, student: p.student, lastDay: p.leftOn && addDays(p.leftOn, -1) }]
        : [],
    ),
  );
  const { teachers, named } = await namer(
    tx,
    done.flatMap((p) => [...p.cancelled, ...p.restored, ...p.lost, ...(p.repeat ? p.stays : [])]),
  );
  // One notice per teacher: several meetings in one save are listed in one.
  const notices: NewNotice[] = [];
  for (const again of [false, true]) {
    const mine = conferences.filter((c) => c.again === again);
    for (const teacherId of new Set(mine.map((c) => c.teacherId))) {
      const meetings = mine
        .filter((c) => c.teacherId === teacherId)
        .toSorted((a, b) => a.startsAt.localeCompare(b.startsAt));
      const [first] = meetings;
      if (!first) continue;
      const text =
        meetings.length > 1
          ? noticeText.conferencesByLeaving(meetings, again)
          : again
            ? noticeText.conferenceBackOn(first.student, first.startsAt)
            : first.lastDay &&
              noticeText.conferenceCancelledByLeaving(first.student, first.startsAt, first.lastDay);
      if (text) notices.push({ ...text, path: "/conferences", people: [teacherId] });
    }
  }
  // The child's own parents hear of it from the school, not in the teacher's name, and never why.
  const told = new Set<PersonId>();
  if (conferences.length) {
    const booked = [...new Set(conferences.map((c) => c.student.id))];
    // Not `guardiansOf`: it tells nobody once the last day has passed.
    const g = t.guardianship;
    const wants = await tx
      .select({ id: g.guardianId, studentId: g.studentId })
      .from(g)
      .where(and(inArray(g.studentId, booked), eq(g.receivesNotices, true)));
    const homes = await familiesOf(tx, booked);
    for (const { student, teacherId, startsAt, again } of conferences) {
      const parents = [
        ...new Set(homes.filter((f) => f.studentId === student.id).flatMap((f) => f.guardianIds)),
      ].filter((id) => wants.some((w) => w.id === id && w.studentId === student.id));
      const teacher = teachers.find((p) => p.id === teacherId);
      if (!parents.length) continue;
      told.add(student.id);
      if (teacher)
        notices.push({
          ...noticeText.familyConference(teacher, startsAt, again),
          path: "/conferences",
          people: parents,
        });
    }
  }
  return {
    refused,
    notices,
    students: done.map((p) => ({
      student: p.student,
      saveId: p.repeat ? p.sentId : p.saveId,
      cancelled: (p.repeat ? p.stays : p.cancelled).map(named),
      restored: p.restored.map(named),
      lost: p.lost.map(named),
      familyTold: told.has(p.student.id),
    })),
  };
}

/**
 * `changeLeavings` for one student. `undefined` when there is no such student, `"changed"` when it
 * was changed since.
 */
export async function changeLeaving(
  tx: SchoolDb,
  { actorId, ...input }: Input | { actorId: PersonId; studentId: PersonId; undoOf: string },
) {
  const { refused, notices, students } = await changeLeavings(tx, actorId, [input]);
  if (refused.get(input.studentId) === "changed") return "changed" as const;
  const [one] = students;
  if (!one) return undefined;
  const { saveId, cancelled, restored, lost, familyTold } = one;
  return { ...(saveId && { saveId }), cancelled, restored, lost, familyTold, notices };
}
