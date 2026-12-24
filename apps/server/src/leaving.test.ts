// Needs PostgreSQL: set CONTROL_DATABASE_URL (CI does). Issue 948: a student's last day, what saving
// it cancels, putting it back, Undo, and who may do any of it.
import { ORPCError } from "@orpc/server";
import { PersonId, starterAccess } from "@school-os/contract";
import { DEMO, generateDataset } from "@school-os/fake-data";
import { and, eq, gte, isNotNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { Client } from "pg";
import { describePostgres } from "./testing.ts";
import { FAKE_SCHOOL_NOW, serverAs, suiteDatabases } from "./test-databases.ts";

const TODAY = "2026-12-09";
const EARLY = "2027-01-05";
const LATE = "2027-01-07";

describePostgres("a student's last day (issue 948)", () => {
  let app: typeof import("./app.ts").app;
  let index: typeof import("./db/index.ts");
  let admin: typeof import("./admin.ts");
  let clock: typeof import("./clock.ts");
  let schoolId: string;
  const dbs = suiteDatabases("leaving");
  const data = generateDataset();
  // DEMO.parent's middle child: a brother and a sister stay.
  const kid = DEMO.student612;
  // A family with one child, so both parents stop getting news.
  const solo = data.families.find(
    (f) =>
      f.studentIds.length === 1 &&
      f.id !== "family-second-home" &&
      data.guardianships.filter((g) => g.studentId === f.studentIds[0]).length === 2,
  )!.studentIds[0]!;

  /** Another of the child's teachers, for a second meeting. */
  const second = data.sections.find(
    (s) => s.studentIds.includes(kid) && !s.teacherIds.includes(DEMO.teacher),
  )!.teacherIds[0]!;

  beforeAll(async () => {
    process.env["CONTROL_DATABASE_URL"] = dbs.url("control");
    clock = await import("./clock.ts");
    clock.setNow(FAKE_SCHOOL_NOW);
    index = await import("./db/index.ts");
    const appModule = await import("./app.ts");
    app = appModule.app;
    admin = await import("./admin.ts");
    const { createNotifications } = await import("./notifications.ts");
    appModule.setNotifications(
      createNotifications({
        schoolFor: index.schoolById,
        enqueue: async () => {},
        email: async () => {},
        signInLink: async () => "",
      }),
    );
    const { seed } = await import("./db/seed.ts");
    schoolId = (await seed({ hostname: "localhost", databaseUrl: dbs.url("a") })).school.id;
    await as(DEMO.office).lunch.saveWeek({
      startsOn: "2027-01-04",
      deadline: "2026-12-31T12:00",
      options: [EARLY, LATE].map((date) => ({
        date,
        name: "Rice",
        caterer: "Kitchen",
        priceCents: 500,
      })),
    });
    await as(DEMO.teacher).conferences.offer({
      date: EARLY,
      time: "14:00",
      count: 3,
      minutes: 20,
    });
    await as(second).conferences.offer({ date: LATE, time: "14:00", count: 3, minutes: 20 });
  }, 120_000);

  afterAll(async () => {
    await index.closeAll();
    await dbs.drop();
  }, 60_000);

  const as = serverAs(() => app);
  const db = () => index.schoolDb(dbs.url("a"));
  const t = () => index.schoolSchema;
  const code = (p: Promise<unknown>) =>
    p.then(
      () => "ok",
      (e: unknown) => (e instanceof ORPCError ? e.code : String(e)),
    );
  /** The student's last-day entries, newest first, as the principal reads them. */
  const log = async () =>
    (await import("./audit.ts")).read(
      db(),
      { id: DEMO.principal, roles: ["admin"], access: [starterAccess("principal")] },
      ["student.leaving"],
    );
  const office = () => as(DEMO.office).students;
  const set = (lastDay: string | null, studentId = kid) =>
    office().setLeaving({ studentId, lastDay });

  /** The bookings on the books for a student, "2026-12-15T14:00" or "lunch 2026-12-15". */
  async function booked(id = kid) {
    const slots = await db()
      .select()
      .from(t().conferenceSlot)
      .where(eq(t().conferenceSlot.studentId, id));
    const lunches = await db().select().from(t().lunchOrder).where(eq(t().lunchOrder.personId, id));
    return [
      ...slots.map((s) => s.startsAt.slice(0, 16)),
      ...lunches.map((l) => `lunch ${l.date}`),
    ].toSorted();
  }

  const slotAt = async (startsAt: string) => {
    const [slot] = await db()
      .select()
      .from(t().conferenceSlot)
      .where(eq(t().conferenceSlot.startsAt, `${startsAt}:00`));
    return slot!;
  };
  const book = async (startsAt: string, studentId = kid, parent = DEMO.parent) =>
    as(parent).conferences.book({ slotId: (await slotAt(startsAt)).id, studentId });
  const orderLunch = async (date: string) => {
    const { weeks } = await as(DEMO.parent).lunch.menus();
    const option = weeks.flatMap((w) => w.options).find((o) => o.date === date)!;
    await as(DEMO.parent).lunch.order({ personId: kid, date, optionId: option.id });
  };
  const all = [`${EARLY}T14:00`, `lunch ${EARLY}`, `lunch ${LATE}`, `${LATE}T14:00`].toSorted();

  beforeEach(async () => {
    clock.setNow(FAKE_SCHOOL_NOW);
    await db().delete(t().studentLeaving);
    await db().update(t().person).set({ leftOn: null, disabled: false });
    await db().update(t().conferenceSlot).set({ studentId: null });
    await db().delete(t().lunchOrder);
    await db().delete(t().notice);
    await book(`${EARLY}T14:00`);
    await book(`${LATE}T14:00`);
    await orderLunch(EARLY);
    await orderLunch(LATE);
  });

  const teacherNotices = async () =>
    (await as(second).core.inbox()).map((n) => n.title).filter((s) => /onference/.test(s));

  it("says what saving would do, and changes nothing", async () => {
    const preview = await office().leavingPreview({ studentId: kid, lastDay: EARLY });
    expect(preview.cancelled.map((b) => b.kind)).toEqual(["conference", "lunch"]);
    expect(preview.cancelled.map((b) => (b.kind === "lunch" ? b.date : b.startsAt.slice(0, 10))))
      // Nothing on the last day itself.
      .toEqual([LATE, LATE]);
    // A brother and a sister stay, so their parents keep getting news.
    expect(preview.stops).toEqual([]);
    expect(preview.stays.flatMap((s) => s.children.map((c) => c.id)).toSorted()).toEqual(
      [DEMO.studentHigh, DEMO.studentK5].toSorted(),
    );
    const alone = await office().leavingPreview({ studentId: solo, lastDay: EARLY });
    expect(alone.stops).toHaveLength(2);
    expect(alone.stays).toEqual([]);
    expect(await booked()).toEqual(all);
    expect(await teacherNotices()).toEqual([]);
    expect((await office().get({ studentId: kid })).leaving).toBeUndefined();
  });

  it("leaves out a brother or sister who is gone by that day", async () => {
    await set(TODAY, DEMO.studentK5);
    await set(EARLY, DEMO.studentHigh);
    const stays = async (lastDay: string) =>
      (await office().leavingPreview({ studentId: kid, lastDay })).stays
        .flatMap((s) => s.children.map((c) => c.id))
        .toSorted();
    expect(await stays(TODAY)).toEqual([DEMO.studentHigh]);
    expect(await stays(LATE)).toEqual([]);
  });

  it("cancels what is after the last day, tells the teacher and opens the time", async () => {
    const done = await set(EARLY);
    expect(done.saveId).toBeDefined();
    expect(done.cancelled).toHaveLength(2);
    expect(await booked()).toEqual([`${EARLY}T14:00`, `lunch ${EARLY}`]);
    expect((await slotAt(`${LATE}T14:00`)).studentId).toBeNull();
    expect(await teacherNotices()).toEqual([expect.stringContaining("Conference cancelled")]);
    const [notice] = await as(second).core.inbox();
    expect(notice!.body).toContain("January 5");
    expect((await office().get({ studentId: kid })).leaving).toEqual({ lastDay: EARLY });
    // A lunch or a time after the last day can't be booked again.
    expect(await code(orderLunch(LATE))).toBe("CONFLICT");
    expect(await code(book(`${LATE}T14:20`))).toBe("FORBIDDEN");
    const menus = await as(DEMO.parent).lunch.menus();
    expect(menus.orderFor.find((e) => e.personId === kid)?.lastDay).toBe(EARLY);
    const slots = await as(DEMO.parent).conferences.list();
    expect(slots.filter((s) => s.startsAt > LATE && s.studentIds.includes(kid))).toEqual([]);
  });

  it("puts back what now falls before the last day, and cancels again when it moves earlier", async () => {
    await set(TODAY);
    expect(await booked()).toEqual([]);
    const later = await set(EARLY);
    expect(later.restored.map((b) => b.kind)).toEqual(["conference", "lunch"]);
    expect(await booked()).toEqual([`${EARLY}T14:00`, `lunch ${EARLY}`]);
    await set(LATE);
    expect(await booked()).toEqual(all);
    await set("2027-01-04");
    expect(await booked()).toEqual([]);
    const staying = await set(null);
    expect(staying.restored).toHaveLength(4);
    expect(staying.lost).toEqual([]);
    expect(await booked()).toEqual(all);
    expect((await teacherNotices()).some((s) => s.includes("back on"))).toBe(true);
  });

  it("never puts back what someone cancelled by hand", async () => {
    const slot = await slotAt(`${EARLY}T14:00`);
    await as(DEMO.parent).conferences.cancel({ slotId: slot.id });
    await set(TODAY);
    await set(null);
    expect(await booked()).toEqual([`lunch ${EARLY}`, `lunch ${LATE}`, `${LATE}T14:00`].toSorted());
    // Nor one that came back and was then cancelled by hand.
    await set(TODAY);
    await set(null);
    await as(DEMO.parent).lunch.order({ personId: kid, date: LATE, optionId: null });
    await set(TODAY);
    const back = await set(null);
    expect(back.restored.map((b) => b.kind)).toEqual(["conference", "lunch"]);
    expect(await booked()).toEqual([`lunch ${EARLY}`, `${LATE}T14:00`].toSorted());
  });

  it("says so when the time was taken or removed since", async () => {
    await set(TODAY);
    const early = await slotAt(`${EARLY}T14:00`);
    // Another family takes one time; the teacher removes the other.
    const other = data.sections
      .find((s) => s.teacherIds.includes(DEMO.teacher) && s.studentIds.includes(kid))!
      .studentIds.find((id) => id !== kid)!;
    await db()
      .update(t().conferenceSlot)
      .set({ studentId: other })
      .where(eq(t().conferenceSlot.id, early.id));
    const late = await slotAt(`${LATE}T14:00`);
    await as(late.teacherId).conferences.cancel({ slotId: late.id });
    const done = await set(null);
    expect(done.lost.map((b) => b.kind)).toEqual(["conference", "conference"]);
    expect(done.restored.map((b) => b.kind)).toEqual(["lunch", "lunch"]);
    expect((await slotAt(`${EARLY}T14:00`)).studentId).toBe(other);
    await db().insert(t().conferenceSlot).values(late);
  });

  it("uses the school's day, not the server's, around midnight", async () => {
    await set(TODAY);
    const left = async () => (await office().get({ studentId: kid })).left ?? false;
    // 23:59 in New York on the last day.
    clock.setNow("2026-12-10T04:59:00Z");
    expect(await left()).toBe(false);
    clock.setNow("2026-12-10T05:00:00Z");
    expect(await left()).toBe(true);
  });

  it("takes a last day in the past, cancelling only what has not happened", async () => {
    const done = await set("2026-11-30");
    expect(done.cancelled).toHaveLength(4);
    expect((await office().get({ studentId: kid })).left).toBe(true);
    await db().update(t().person).set({ leftOn: null }).where(eq(t().person.id, kid));
    await db().delete(t().studentLeaving);
    await db()
      .update(t().conferenceSlot)
      .set({ studentId: kid })
      .where(eq(t().conferenceSlot.startsAt, `${EARLY}T14:00:00`));
    // After that meeting: it happened, so it stays.
    clock.setNow("2027-01-06T15:00:00Z");
    await set("2026-11-30");
    expect(await booked()).toContain(`${EARLY}T14:00`);
  });

  it("comes back after leaving without booking anything again", async () => {
    await set("2026-12-08");
    const back = await set(null);
    expect(back.restored).toEqual([]);
    expect(back.lost).toEqual([]);
    expect(await booked()).toEqual([]);
    const page = await office().get({ studentId: kid });
    expect(page.left).toBeUndefined();
    expect(page.leaving).toBeUndefined();
  });

  it("undoes a save, a changed date and a coming back", async () => {
    const first = await set(EARLY);
    await office().undoLeaving({ studentId: kid, saveId: first.saveId! });
    expect(await booked()).toEqual(all);
    expect((await office().get({ studentId: kid })).leaving).toBeUndefined();

    await set(EARLY);
    const moved = await set(TODAY);
    await office().undoLeaving({ studentId: kid, saveId: moved.saveId! });
    expect((await office().get({ studentId: kid })).leaving?.lastDay).toBe(EARLY);
    expect(await booked()).toEqual([`${EARLY}T14:00`, `lunch ${EARLY}`]);

    await set("2026-12-08");
    const cameBack = await set(null);
    await office().undoLeaving({ studentId: kid, saveId: cameBack.saveId! });
    expect((await office().get({ studentId: kid })).leaving?.lastDay).toBe("2026-12-08");
    expect(await booked()).toEqual([]);
    // What the original save cancelled is still remembered.
    await db().update(t().person).set({ leftOn: "2027-02-01" }).where(eq(t().person.id, kid));
    expect((await set(null)).restored).toHaveLength(4);
  });

  it("stays consistent through a double press, a stale Undo and two people at once", async () => {
    const [a, b] = await Promise.all([set(EARLY), set(EARLY)]);
    // The press that changed nothing offers no Undo.
    const saveId = (a.saveId ?? b.saveId)!;
    expect([a.saveId, b.saveId].filter(Boolean)).toHaveLength(1);
    expect(await teacherNotices()).toHaveLength(1);
    await office().undoLeaving({ studentId: kid, saveId });
    expect(await booked()).toEqual(all);
    expect(await code(office().undoLeaving({ studentId: kid, saveId }))).toBe("CONFLICT");

    const one = await set(EARLY);
    await as(DEMO.principal).students.setLeaving({ studentId: kid, lastDay: LATE });
    expect(await code(office().undoLeaving({ studentId: kid, saveId: one.saveId! }))).toBe(
      "CONFLICT",
    );
    await set(null);
    await Promise.all([
      set(EARLY),
      as(DEMO.principal).students.setLeaving({ studentId: kid, lastDay: null }),
    ]);
    const last = (await office().get({ studentId: kid })).leaving?.lastDay;
    expect(await booked()).toEqual(last ? [`${EARLY}T14:00`, `lunch ${EARLY}`] : all);
  });

  it("offers no Undo for a save that changed nothing", async () => {
    await set(EARLY);
    const again = await set(EARLY);
    expect(again.saveId).toBeUndefined();
    expect([...again.cancelled, ...again.restored, ...again.lost]).toEqual([]);
  });

  /** The parent's notices about conferences, "title | body". */
  const familyNotices = async () =>
    (await as(DEMO.parent).core.inbox())
      .filter((n) => /onference|اللقاء/.test(n.title))
      .map((n) => `${n.title} | ${n.body}`)
      .toSorted();
  const threadCount = async () => (await db().select().from(t().messageThread)).length;

  it("tells the parents from the school when a conference is cancelled and back, never why", async () => {
    const threads = await threadCount();
    await office().leavingPreview({ studentId: kid, lastDay: EARLY });
    expect(await familyNotices()).toEqual([]);
    const saved = await office().setLeaving({
      studentId: kid,
      lastDay: EARLY,
      reason: "movedAway",
    });
    const teacher = data.people.find((p) => p.id === second)!;
    const name = `${teacher.givenName} ${teacher.familyName}`;
    const cancelled = `Conference cancelled: January 7 at 14:00 | Your conference with ${name} on January 7 at 14:00 is cancelled.`;
    expect(await familyNotices()).toEqual([cancelled]);
    await office().undoLeaving({ studentId: kid, saveId: saved.saveId! });
    expect(await familyNotices()).toEqual([
      `Conference back on: January 7 at 14:00 | Your conference with ${name} on January 7 at 14:00 is back on.`,
      cancelled,
    ]);
    // Nothing is written in the teacher's name.
    expect(await threadCount()).toBe(threads);
    // Only the child's own parents.
    const rows = await db().select().from(t().notice);
    const told = rows.filter((n) => n.recipientId.startsWith("guardian"));
    expect(new Set(told.map((n) => n.recipientId))).toEqual(
      new Set(data.guardianships.filter((g) => g.studentId === kid).map((g) => g.guardianId)),
    );
    // In the parent's own language.
    const mine = eq(t().person.id, DEMO.parent);
    const [before] = await db().select().from(t().person).where(mine);
    await db().update(t().person).set({ language: "ar" }).where(mine);
    await db().delete(t().notice);
    await set(EARLY);
    await db().update(t().person).set({ language: before!.language }).where(mine);
    expect(await familyNotices()).toEqual([
      expect.stringMatching(
        /^أُلغي اللقاء يوم 7 يناير الساعة 14:00 \| أُلغي لقاؤك مع .+ يوم 7 يناير الساعة 14:00\.$/,
      ),
    ]);
    // A meeting already past: nothing to say.
    await set(null);
    await db().delete(t().notice);
    clock.setNow("2027-01-08T15:00:00Z");
    await set("2026-11-30");
    expect(await familyNotices()).toEqual([]);
  });

  it("tells no parent who doesn't get the child's notices, and says so", async () => {
    const g = t().guardianship;
    const off = and(eq(g.studentId, kid), eq(g.guardianId, DEMO.parent));
    const preview = () => office().leavingPreview({ studentId: kid, lastDay: EARLY });
    expect((await preview()).familyTold).toBe(true);
    await db().update(g).set({ receivesNotices: false }).where(off);
    await set(EARLY);
    expect(await familyNotices()).toEqual([]);
    await set(null);
    // Nobody left to tell.
    await db().update(g).set({ receivesNotices: false }).where(eq(g.studentId, kid));
    expect((await preview()).familyTold).toBe(false);
    await db().update(g).set({ receivesNotices: true }).where(eq(g.studentId, kid));
  });

  it("refuses to overwrite a date or reason changed since the screen showed it", async () => {
    const seen = { lastDay: null, reason: null };
    await office().setLeaving({ studentId: kid, lastDay: LATE, reason: "graduated", seen });
    for (const old of [seen, { lastDay: LATE, reason: null }])
      expect(await code(office().setLeaving({ studentId: kid, lastDay: EARLY, seen: old }))).toBe(
        "CONFLICT",
      );
    expect((await office().get({ studentId: kid })).leaving?.lastDay).toBe(LATE);
    const now = { lastDay: LATE, reason: "graduated" as const };
    await office().setLeaving({ studentId: kid, lastDay: EARLY, seen: now });
  });

  it("counts only parents who get the child's notices", async () => {
    const g = t().guardianship;
    const rows = await db().select().from(g).where(eq(g.studentId, solo));
    const where = and(eq(g.studentId, solo), eq(g.guardianId, rows[0]!.guardianId));
    await db().update(g).set({ receivesNotices: false }).where(where);
    const { stops } = await office().leavingPreview({ studentId: solo, lastDay: EARLY });
    await db().update(g).set({ receivesNotices: true }).where(where);
    expect(stops.map((p) => p.id)).toEqual([rows[1]!.guardianId]);
  });

  it("locks lunch weeks earliest first, whatever order it cancelled them in", async () => {
    const [sooner, later] = ["2027-01-04", "2027-01-11"];
    await as(DEMO.office).lunch.saveWeek({
      startsOn: later,
      deadline: "2027-01-08T12:00",
      options: [{ date: later, name: "Soup", caterer: "Kitchen", priceCents: 500 }],
    });
    await orderLunch(later);
    // The later week first in the ledger, then the earlier one.
    await set(LATE);
    await set(TODAY);
    const lockOf = (week: string) => sql`hashtext(${`lunch-week:${week}`})`;
    let restore: Promise<unknown> | undefined;
    await db().transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${lockOf(later)})`);
      restore = set(null);
      // Once the save waits for the later week, it must hold the earlier one already.
      await expect
        .poll(async () => {
          const waiting = await db().execute(
            sql`select 1 from pg_locks where locktype = 'advisory' and not granted`,
          );
          return waiting.rows.length;
        })
        .toBeGreaterThan(0);
      const free = await db().execute(
        sql`select pg_try_advisory_xact_lock(${lockOf(sooner)}) as free`,
      );
      expect(free.rows[0]).toEqual({ free: false });
    });
    await restore;
  });

  it("never lets a booking slip in after the last day", async () => {
    await db().update(t().conferenceSlot).set({ studentId: null });
    await Promise.all([code(book(`${LATE}T14:20`)), set(EARLY), code(orderLunch(LATE))]);
    const rows = await db()
      .select()
      .from(t().conferenceSlot)
      .where(
        and(
          eq(t().conferenceSlot.studentId, kid),
          gte(t().conferenceSlot.startsAt, "2027-01-06"),
          isNotNull(t().conferenceSlot.studentId),
        ),
      );
    expect(rows).toEqual([]);
    expect(await booked()).not.toContain(`lunch ${LATE}`);
  });

  it("keeps the reason from everyone but those who manage people, and logs who changed the date", async () => {
    await office().setLeaving({ studentId: kid, lastDay: EARLY, reason: "movedAway" });
    expect((await office().get({ studentId: kid })).leaving?.reason).toBe("movedAway");
    // Changing the date keeps it; null clears it.
    await set(LATE);
    expect((await office().get({ studentId: kid })).leaving?.reason).toBe("movedAway");
    await office().setLeaving({ studentId: kid, lastDay: LATE, reason: null });
    expect((await office().get({ studentId: kid })).leaving?.reason).toBeUndefined();
    await office().setLeaving({ studentId: kid, lastDay: LATE, reason: "graduated" });
    await set(null);
    const entries = await log();
    const rows = entries
      .slice(0, 3)
      .flatMap((e) =>
        e.action === "student.leaving" ? [[e.actorId, e.subjectId, e.before, e.after]] : [],
      );
    expect(rows).toEqual([
      [DEMO.office, kid, LATE, null],
      [DEMO.office, kid, EARLY, LATE],
      [DEMO.office, kid, null, EARLY],
    ]);
    const exported = await as(DEMO.principal).exports.full({});
    expect(Object.keys(exported)).not.toContain("student_leaving.json");
    expect(JSON.stringify([entries, exported["audit_entry.json"]])).not.toMatch(
      /movedAway|graduated/,
    );
    expect(JSON.stringify(await db().select().from(t().notice))).not.toMatch(/movedAway|graduated/);
  });

  it("refuses everyone who doesn't manage people, and anyone who isn't a student", async () => {
    const none = PersonId.parse("student-none");
    const principal = as(DEMO.principal);
    const { roles } = await principal.core.permissions();
    await principal.core.saveRole({
      name: "Grade lead",
      abilities: ["managePeople", "viewStudents"],
    });
    const role = (await principal.core.permissions()).roles.find(
      (r) => !roles.some((old) => old.id === r.id),
    )!;
    // Managing people is for the whole school: a role limited to grades gives none of it.
    await principal.core.giveRole({
      roleId: role.id,
      personId: DEMO.newStaff,
      scope: { kind: "grades", gradeLevels: [6] },
    });
    for (const who of [DEMO.teacher, DEMO.parent, kid, DEMO.billing, DEMO.newStaff])
      for (const studentId of [kid, none]) {
        const p = as(who).students;
        expect(await code(p.setLeaving({ studentId, lastDay: EARLY }))).toBe("FORBIDDEN");
        expect(await code(p.leavingPreview({ studentId, lastDay: EARLY }))).toBe("FORBIDDEN");
        expect(await code(p.undoLeaving({ studentId, saveId: "x" }))).toBe("FORBIDDEN");
      }
    for (const studentId of [none, DEMO.teacher, DEMO.parent]) {
      expect(await code(set(EARLY, studentId))).toBe("NOT_FOUND");
      expect(await code(office().leavingPreview({ studentId, lastDay: EARLY }))).toBe("NOT_FOUND");
    }
    expect(await code(set("1999-01-01"))).toBe("BAD_REQUEST");
    expect(await code(principal.students.setLeaving({ studentId: kid, lastDay: EARLY }))).toBe(
      "ok",
    );
  });

  it("leaves a locked-out student locked out when they come back", async () => {
    await db().update(t().person).set({ disabled: true }).where(eq(t().person.id, kid));
    await set("2026-12-01");
    expect(await office().get({ studentId: kid })).toMatchObject({
      locked: true,
      leaving: { lastDay: "2026-12-01" },
    });
    await set(null);
    const [row] = await db().select().from(t().person).where(eq(t().person.id, kid));
    expect(row).toMatchObject({ disabled: true, leftOn: null });
    expect((await as.signIn(kid)).status).not.toBe(200);
  });

  it("works the same from the host command", async () => {
    const cli = (command: string, ...more: string[]) =>
      admin.main(
        ["admin", command, "--school", schoolId, "--person", kid, "--reason", "moving", ...more],
        () => {},
      );
    // The command takes the first day gone.
    expect(await cli("set-leaving-date", "--on", "2027-01-06")).toBe(0);
    expect(await booked()).toEqual([`${EARLY}T14:00`, `lunch ${EARLY}`]);
    expect(await teacherNotices()).toHaveLength(1);
    const [entry] = await log();
    expect(entry).toMatchObject({ actorId: "host", subjectId: kid, after: EARLY });
    expect(await cli("enable-person")).toBe(0);
    expect(await booked()).toEqual(all);
  });

  it("takes them off the class lists, register and gradebook, and Undo or coming back returns them", async () => {
    const sectionId = data.sections.find(
      (x) => x.teacherIds.includes(DEMO.teacher) && x.studentIds.includes(kid),
    )!.id;
    const teacher = as(DEMO.teacher);
    const has = (rows: readonly { id: string }[]) => rows.some((r) => r.id === kid);
    const where = async () => {
      const [roster, departed, register, grades] = await Promise.all([
        teacher.core.roster({ sectionId }),
        teacher.core.departed({ sectionId }),
        teacher.attendance.sectionToday({ sectionId }),
        teacher.gradebook.section({ sectionId }),
      ]);
      return [
        has(roster),
        has(departed),
        register.entries.some((e) => e.student.id === kid),
        has(grades.students),
      ];
    };
    const here = [true, false, true, true];
    const gone = [false, true, false, false];
    expect(await where()).toEqual(here);

    const saved = await set("2026-12-08");
    expect(await where()).toEqual(gone);
    await office().undoLeaving({ studentId: kid, saveId: saved.saveId! });
    expect(await where()).toEqual(here);

    await set("2026-12-08");
    await set(null);
    expect(await where()).toEqual(here);
  });

  // Several at once (issue 949). `kid` has a brother and a sister; `solo` has no one else here.
  const NONE = { lastDay: null, reason: null };
  const rows = async (ids: PersonId[]) =>
    (await office().list({})).filter((r) => ids.includes(r.id));
  const together = async (
    ids: PersonId[],
    lastDay: string,
    reason?: "graduated" | "movedAway",
    who = DEMO.office,
  ) => {
    const now = await rows(ids);
    return as(who).students.setLeavingGroup({
      students: ids.map((studentId) => {
        const row = now.find((r) => r.id === studentId);
        return {
          studentId,
          seen: { lastDay: row?.lastDay ?? null, reason: row?.reason ?? null },
        };
      }),
      lastDay,
      ...(reason && { reason }),
      saveId: crypto.randomUUID(),
    });
  };
  const lastDays = async (ids: PersonId[]) => {
    const now = await rows(ids);
    return ids.map((id) => now.find((r) => r.id === id)?.lastDay ?? null);
  };

  it("saves one last day for several, with a line each and one notice per teacher", async () => {
    const before = (await log()).length;
    await db().delete(t().notice);
    const done = await together([kid, solo], TODAY, "graduated", DEMO.principal);
    expect(done.saved.map((s) => s.studentId).toSorted()).toEqual([kid, solo].toSorted());
    expect(await lastDays([kid, solo])).toEqual([TODAY, TODAY]);
    expect((await rows([solo]))[0]?.reason).toBe("graduated");
    expect(done.cancelled.map((c) => c.student.id)).toEqual([kid, kid, kid, kid]);
    expect(
      (await log())
        .slice(0, (await log()).length - before)
        .map((e) => e.subjectId)
        .toSorted(),
    ).toEqual([kid, solo].toSorted());
    // The second teacher has one meeting, the first one: a notice each, in the single words.
    expect(await teacherNotices()).toEqual([expect.stringMatching(/^Conference cancelled/)]);
    expect(await familyNotices()).toHaveLength(2);
  });

  it("tells a teacher with several cancelled meetings once", async () => {
    await book(`${EARLY}T14:20`, DEMO.studentK5).catch(() => {});
    const sibling = (await slotAt(`${EARLY}T14:20`)).studentId ?? DEMO.studentK5;
    await db()
      .update(t().conferenceSlot)
      .set({ studentId: sibling })
      .where(eq(t().conferenceSlot.startsAt, `${EARLY}T14:20:00`));
    await db().delete(t().notice);
    await together([kid, sibling], TODAY);
    const mine = (await as(DEMO.teacher).core.inbox()).filter((n) => /onference/.test(n.title));
    expect(mine.map((n) => n.title)).toEqual(["Conferences cancelled: 2"]);
    expect(mine[0]!.body.split("\n")).toHaveLength(3);
    // The last day, as the notice for one meeting gives it.
    expect(mine[0]!.body.match(/\(last day .*?December 9\)/g)).toHaveLength(2);
  });

  it("counts brothers and sisters leaving in the same save", async () => {
    const preview = (studentIds: PersonId[]) =>
      office().leavingGroupPreview({ studentIds, lastDay: EARLY });
    const one = await preview([kid, solo]);
    expect(one.stops).toHaveLength(2);
    expect(one.stays.flatMap((s) => s.children.map((c) => c.id)).toSorted()).toEqual(
      [DEMO.studentHigh, DEMO.studentK5].toSorted(),
    );
    const all3 = await preview([kid, DEMO.studentK5, DEMO.studentHigh]);
    expect(all3.stays).toEqual([]);
    expect(all3.stops.length).toBeGreaterThan(0);
    // A preview changes nothing.
    expect(await lastDays([kid, solo])).toEqual([null, null]);
    expect(await booked()).toEqual(all);
    expect(await teacherNotices()).toEqual([]);
  });

  it("saves everyone or nobody", async () => {
    for (const bad of [PersonId.parse("student-none"), DEMO.teacher]) {
      expect(await code(together([kid, bad], EARLY))).toBe("NOT_FOUND");
      expect(
        await code(office().leavingGroupPreview({ studentIds: [kid, bad], lastDay: EARLY })),
      ).toBe("NOT_FOUND");
      expect(
        await code(office().undoLeavingGroup({ saved: [{ studentId: bad, saveId: "x" }] })),
      ).toBe("NOT_FOUND");
    }
    // One student changed since the page was read: nothing is saved.
    await set(LATE, solo);
    const stale = office().setLeavingGroup({
      students: [kid, solo].map((studentId) => ({ studentId, seen: NONE })),
      lastDay: EARLY,
      saveId: crypto.randomUUID(),
    });
    expect(await code(stale)).toBe("CONFLICT");
    expect(await lastDays([kid, solo])).toEqual([null, LATE]);
    expect(await booked()).toEqual(all);
    const many = Array.from({ length: 501 }, (_, i) => PersonId.parse(`student-x${i}`));
    expect(await code(office().leavingGroupPreview({ studentIds: many, lastDay: EARLY }))).toBe(
      "BAD_REQUEST",
    );
    expect(await code(together([kid], "1999-01-01"))).toBe("BAD_REQUEST");
  });

  it("changes nothing on a second press, and keeps a reason nobody replaced", async () => {
    await office().setLeaving({ studentId: solo, lastDay: LATE, reason: "movedAway" });
    const send = {
      students: [
        { studentId: kid, seen: NONE },
        { studentId: solo, seen: { lastDay: LATE, reason: "movedAway" as const } },
      ],
      lastDay: EARLY,
      saveId: crypto.randomUUID(),
    };
    await office().setLeavingGroup(send);
    expect((await rows([solo]))[0]).toMatchObject({ lastDay: EARLY, reason: "movedAway" });
    const lines = (await log()).length;
    await db().delete(t().notice);
    expect(await office().setLeavingGroup({ ...send, saveId: crypto.randomUUID() })).toEqual({
      saved: [],
      changedSince: [],
      cancelled: [],
      restored: [],
      lost: [],
    });
    expect((await log()).length).toBe(lines);
    expect(await teacherNotices()).toEqual([]);
  });

  it("undoes only what the save changed, and never a later change", async () => {
    await set(EARLY, DEMO.studentK5);
    const ids = [kid, solo, DEMO.studentK5, DEMO.studentHigh];
    const done = await together(ids, EARLY);
    // The one already there was not changed by this save.
    expect(done.saved.map((s) => s.studentId)).not.toContain(DEMO.studentK5);
    await set(LATE, solo);
    const undone = await office().undoLeavingGroup({ saved: done.saved });
    expect(undone.undone).toBe(2);
    expect(undone.skipped.map((p) => p.id)).toEqual([solo]);
    expect(undone.restored.map((r) => r.student.id)).toEqual([kid, kid]);
    expect(await lastDays(ids)).toEqual([null, LATE, EARLY, null]);
    expect(await booked()).toEqual(all);
    // Undo pressed again does nothing.
    expect((await office().undoLeavingGroup({ saved: done.saved })).undone).toBe(0);
    expect(await lastDays(ids)).toEqual([null, LATE, EARLY, null]);
  });

  it("asks the database the same number of times for 2 students as for 30", async () => {
    const ids = data.people.filter((p) => p.roles.includes("student")).map((p) => p.id);
    const spy = vi.spyOn(Client.prototype, "query");
    const count = async (studentIds: PersonId[]) => {
      spy.mockClear();
      await office().leavingGroupPreview({ studentIds, lastDay: EARLY });
      return spy.mock.calls.length;
    };
    try {
      expect(await count(ids.slice(0, 30))).toBeLessThanOrEqual(await count([kid, solo]));
    } finally {
      spy.mockRestore();
    }
  });

  it("takes two saves, a booking and a lunch order at once", async () => {
    const ids = [kid, solo, DEMO.studentK5, DEMO.studentHigh];
    for (let i = 0; i < 4; i++) {
      const results = await Promise.all([
        code(together(ids, i % 2 ? EARLY : LATE)),
        code(together(ids.toReversed(), i % 2 ? LATE : EARLY, undefined, DEMO.principal)),
        code(set(TODAY)),
        code(book(`${LATE}T14:20`)),
        code(orderLunch(LATE)),
      ]);
      // A loser is told so; nobody meets a deadlock.
      for (const r of results) expect(["ok", "CONFLICT", "FORBIDDEN"]).toContain(r);
      await set(null);
    }
    // All of one save or all of the other.
    await Promise.all([code(together(ids, EARLY)), code(together(ids.toReversed(), LATE))]);
    expect(new Set(await lastDays(ids)).size).toBe(1);
  });

  /** One save of `kid` and `solo`, as the screen sends it, to send again. */
  const sending = (lastDay: string) => ({
    students: [kid, solo].map((studentId) => ({ studentId, seen: NONE })),
    lastDay,
    reason: "graduated" as const,
    saveId: crypto.randomUUID(),
  });
  const written = async () => [
    (await log()).length,
    (await db().select().from(t().notice)).length,
    await booked(),
  ];

  it("answers the same ID with what the first send did, and applies nothing", async () => {
    // Cancelled by an earlier date, so not by the save below.
    await set(LATE);
    await set("2027-01-04", DEMO.studentK5);
    await set(EARLY);
    const now = await rows([kid, solo]);
    const send = {
      ...sending(TODAY),
      students: [kid, solo].map((studentId) => {
        const row = now.find((r) => r.id === studentId);
        return { studentId, seen: { lastDay: row?.lastDay ?? null, reason: row?.reason ?? null } };
      }),
    };
    const first = await office().setLeavingGroup(send);
    // Two of the four: the other two went with the earlier date.
    expect(first.cancelled).toHaveLength(2);
    const before = await written();
    expect(await office().setLeavingGroup(send)).toEqual(first);
    expect(await written()).toEqual(before);
    expect((await office().undoLeavingGroup({ saved: first.saved })).restored).toHaveLength(2);
  });

  it("never applies an ID again over a colleague who cleared one, or all", async () => {
    for (const lastDay of [EARLY, "2026-12-08"]) {
      const send = sending(lastDay);
      const first = await office().setLeavingGroup(send);
      await as(DEMO.principal).students.setLeaving({ studentId: solo, lastDay: null });
      const one = await office().setLeavingGroup(send);
      expect(one.saved.map((s) => s.studentId)).toEqual([kid]);
      expect(one.changedSince.map((p) => p.id)).toEqual([solo]);
      expect(one.cancelled).toEqual(first.cancelled);
      expect(await lastDays([kid, solo])).toEqual([lastDay, null]);
      await as(DEMO.principal).students.setLeaving({ studentId: kid, lastDay: null });
      const none = await office().setLeavingGroup(send);
      expect(none.saved).toEqual([]);
      expect(none.changedSince.map((p) => p.id).toSorted()).toEqual([kid, solo].toSorted());
      expect(await lastDays([kid, solo])).toEqual([null, null]);
    }
  });

  it("applies the same ID once when it arrives twice at the same moment", async () => {
    const send = sending(TODAY);
    const lines = (await log()).length;
    await db().delete(t().notice);
    const [a, b] = await Promise.all([
      office().setLeavingGroup(send),
      office().setLeavingGroup(send),
    ]);
    expect(a).toEqual(b);
    expect(a.saved).toHaveLength(2);
    expect((await log()).length).toBe(lines + 2);
    expect(await teacherNotices()).toHaveLength(1);
  });

  it("refuses an ID from another person, another request or a single save", async () => {
    const send = sending(EARLY);
    await office().setLeavingGroup(send);
    const before = await lastDays([kid, solo]);
    const tries = [
      () => as(DEMO.principal).students.setLeavingGroup(send),
      () => office().setLeavingGroup({ ...send, students: [send.students[0]!] }),
      () => office().setLeavingGroup({ ...send, lastDay: LATE }),
    ];
    const single = await office().setLeaving({ studentId: DEMO.studentK5, lastDay: LATE });
    const borrowed = { ...sending(EARLY), saveId: single.saveId! };
    tries.push(
      () => office().setLeavingGroup(borrowed),
      () => office().setLeavingGroup({ ...borrowed, students: [{ studentId: kid, seen: NONE }] }),
    );
    for (const run of tries) expect(await code(run())).toBe("BAD_REQUEST");
    expect(await lastDays([kid, solo])).toEqual(before);
  });

  it("applies an ID whose first send was refused, or never arrived, as any save", async () => {
    const send = sending(EARLY);
    await set(LATE, solo);
    expect(await code(office().setLeavingGroup(send))).toBe("CONFLICT");
    await set(null, solo);
    expect((await office().setLeavingGroup(send)).saved).toHaveLength(2);
  });
});
