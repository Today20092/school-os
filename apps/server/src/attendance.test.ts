// Needs PostgreSQL: set CONTROL_DATABASE_URL (CI does). The legal daily register (issue 130): teachers
// and covering substitutes mark today's class, guardians hear of absences, the office corrects past days.
import { AttendanceStatus, changedVersion, PersonId, starterAccess } from "@school-os/contract";
import { ORPCError } from "@orpc/client";
import { DEMO } from "@school-os/fake-data";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { describePostgres } from "./testing.ts";
import { FAKE_SCHOOL_NOW, serverAs, suiteDatabases } from "./test-databases.ts";

describePostgres("attendance on PostgreSQL", () => {
  let app: typeof import("./app.ts").app;
  let index: typeof import("./db/index.ts");
  let audit: typeof import("./audit.ts");
  let schoolDb: import("./db/index.ts").SchoolDb;
  const queued: unknown[] = [];
  const dbs = suiteDatabases("attendance");
  const dbUrl = dbs.url;
  /** What the freshly seeded school held, read before the suite empties the register. */
  let seeded: Awaited<ReturnType<typeof readSeeded>>;

  const readSeeded = async () => {
    const teacher = as(DEMO.teacher);
    const classes = await teacher.core.sections({});
    const { today } = await teacher.core.me();
    return {
      today,
      absences: (await as(DEMO.office).attendance.absencesToday()).absences,
      child: await as(DEMO.parent).attendance.forStudent({ studentId: DEMO.studentK5 }),
      taken: (await teacher.home.teacher()).meetings.flatMap((m) =>
        m.kind === "class" && m.register === "taken" ? [m.section.id] : [],
      ),
      firstTwo: classes.slice(0, 2).map((c) => c.id),
      marks: await schoolDb.select().from(index.schoolSchema.attendanceMark),
    };
  };

  beforeAll(async () => {
    // Its own control database, which seed creates through the maintenance database.
    process.env["CONTROL_DATABASE_URL"] = dbUrl("control");
    // The fake school's fixed day, so "today" and "late" don't depend on when this runs.
    (await import("./clock.ts")).setNow(FAKE_SCHOOL_NOW);
    index = await import("./db/index.ts");
    audit = await import("./audit.ts");
    const { createNotifications } = await import("./notifications.ts");
    let setNotifications: typeof import("./app.ts").setNotifications;
    ({ app, setNotifications } = await import("./app.ts"));
    const { seed } = await import("./db/seed.ts");
    await seed({ hostname: "localhost", databaseUrl: dbUrl("a") });
    schoolDb = index.schoolDb(dbUrl("a"));
    setNotifications(
      createNotifications({
        schoolFor: async () => {
          throw new Error("not delivering in this test");
        },
        enqueue: async (batch) => void queued.push(...batch),
        email: async () => {},
        signInLink: async () => "",
      }),
    );
    // The tests below take their own registers, from none taken.
    seeded = await readSeeded();
    await schoolDb.delete(index.schoolSchema.attendanceMark);
  }, 120_000);

  afterAll(async () => {
    await index.closeAll();
    await dbs.drop();
  }, 60_000);

  const as = serverAs(() => app);
  const code = (p: Promise<unknown>) =>
    p.then(
      () => "ok",
      (e: unknown) => (e instanceof ORPCError ? e.code : String(e)),
    );
  const dayFrom = (today: string, n: number) => {
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  /** A class the teacher teaches, with a student whose guardian receives notices. */
  const mathClass = async () => {
    const teacher = as(DEMO.teacher);
    const [section] = await teacher.core.sections({});
    const roster = await teacher.core.roster({ sectionId: section!.id });
    const t = index.schoolSchema;
    const links = await schoolDb.select().from(t.guardianship);
    const student = roster.find((s) =>
      links.some((g) => g.studentId === s.id && g.receivesNotices),
    )!;
    const guardian = links.find((g) => g.studentId === student.id && g.receivesNotices)!;
    const quiet = links.find((g) => g.studentId === student.id && !g.receivesNotices);
    const { today } = await teacher.core.me();
    return { teacher, section: section!, roster, student, guardian, quiet, today };
  };

  it("a fresh seed holds today's absences, a child's counts and the teacher's first two classes (issue 763)", () => {
    expect(seeded.absences.length).toBeGreaterThan(0);
    expect(seeded.absences.map((a) => a.student.id)).toContain(DEMO.studentK5);
    expect(seeded.child.summary.present).toBeGreaterThan(0);
    expect(seeded.child.records[0]).toMatchObject({ date: seeded.today, status: "absent" });
    expect(seeded.taken).toEqual(seeded.firstTwo);
    // Keyed as `take` keys them, and the daily row follows its class, so saving again replaces both.
    expect(seeded.marks.map((m) => m.id)).toEqual(
      seeded.marks.map((m) => `${m.studentId}:${m.sectionId ?? "day"}:${m.date}`),
    );
    const followed = seeded.marks
      .filter((m) => m.sectionId && m.status === "present")
      .map((mark) =>
        seeded.marks.find(
          (d) => !d.sectionId && d.studentId === mark.studentId && d.date === mark.date,
        ),
      );
    expect(followed.length).toBeGreaterThan(0);
    expect(followed.filter((day) => !day?.fromSectionId)).toEqual([]);
  });

  const atOnce = async (id: PersonId) => {
    const { notice } = index.schoolSchema;
    const rows = await schoolDb.select().from(notice).where(eq(notice.recipientId, id));
    return rows.map((n) => n.atOnce);
  };

  it("a teacher marks today; the register, the office list and the guardian's inbox follow", async () => {
    const { teacher, section, roster, student, guardian, quiet } = await mathClass();
    const before = await teacher.attendance.sectionToday({ sectionId: section.id });
    expect(before.taken).toBe(false);
    expect(before.codes).toEqual(["present", "absent", "tardy", "excused"]);

    const entries = roster.map((s) => ({
      studentId: s.id,
      status: s.id === student.id ? ("absent" as const) : ("present" as const),
    }));
    // Two saves at once (a double click) both succeed: the first sets the daily register.
    expect(
      await Promise.all([
        teacher.attendance.take({ sectionId: section.id, entries, date: before.date }),
        teacher.attendance.take({ sectionId: section.id, entries, date: before.date }),
      ]),
    ).toEqual([{ saved: roster.length }, { saved: roster.length }]);

    const after = await teacher.attendance.sectionToday({ sectionId: section.id });
    expect(after.taken).toBe(true);
    expect(after.entries.find((e) => e.student.id === student.id)?.status).toBe("absent");

    const office = as(DEMO.office);
    const { absences } = await office.attendance.absencesToday();
    expect(absences.map((a) => [a.record.studentId, a.record.status])).toEqual([
      [student.id, "absent"],
    ]);

    const inbox = await as(guardian.guardianId).core.inbox();
    expect(inbox).toHaveLength(1);
    expect(inbox[0]!.title).toContain(student.givenName);
    // The child may be thought to be at school: this never waits for quiet hours (issue 759).
    expect(await atOnce(guardian.guardianId)).toEqual([true]);
    const quietInbox = quiet ? await as(quiet.guardianId).core.inbox() : [];
    expect(quietInbox).toHaveLength(0);

    // Resending the same marks (the offline queue may) sends no second alert.
    await teacher.attendance.take({ sectionId: section.id, entries, date: before.date });
    expect(await as(guardian.guardianId).core.inbox()).toHaveLength(1);
  });

  it("a register taken offline lands on the day it was taken, in the guardian's language", async () => {
    const { teacher, section, roster, guardian } = await mathClass();
    const office = as(DEMO.office);
    const { today } = await office.core.me();
    const takenOn = dayFrom(today, -2);
    const other = roster.find((s) => s.id !== guardian.studentId)!;
    await index
      .schoolDb(dbUrl("a"))
      .update(index.schoolSchema.person)
      .set({ language: "ar" })
      .where(eq(index.schoolSchema.person.id, guardian.guardianId));
    const entries = [{ studentId: guardian.studentId, status: "tardy" as const }];
    await teacher.attendance.take({ sectionId: section.id, date: takenOn, entries });
    const { records } = await office.attendance.forStudent({ studentId: guardian.studentId });
    expect(records.find((r) => r.date === takenOn)?.status).toBe("tardy");
    const inbox = await as(guardian.guardianId).core.inbox();
    expect(inbox.some((n) => n.title.startsWith("سُجّل تأخر") && n.title.includes(takenOn))).toBe(
      true,
    );
    expect(new Set(await atOnce(guardian.guardianId))).toEqual(new Set([true, false]));
    // Only today and the week before: older or future days need the office.
    const late = [{ studentId: other.id, status: "present" as const }];
    for (const date of [dayFrom(today, -8), dayFrom(today, 1)])
      expect(
        await code(teacher.attendance.take({ sectionId: section.id, date, entries: late })),
      ).toBe("BAD_REQUEST");
    await schoolDb
      .update(index.schoolSchema.person)
      .set({ language: "en" })
      .where(eq(index.schoolSchema.person.id, guardian.guardianId));
  });

  it("sends each guardian the absence alert in their own language", async () => {
    const { teacher, section, student, guardian, today } = await mathClass();
    const t = index.schoolSchema;
    await schoolDb
      .update(t.person)
      .set({ language: "ar" })
      .where(eq(t.person.id, guardian.guardianId));
    await teacher.attendance.take({
      sectionId: section.id,
      entries: [{ studentId: student.id, status: "tardy" }],
      date: today,
    });
    const [notice] = await as(guardian.guardianId).core.inbox();
    expect(notice!.title).toContain("تأخر");
    expect(notice!.body).not.toContain("arrived late");
    await schoolDb
      .update(t.person)
      .set({ language: "en" })
      .where(eq(t.person.id, guardian.guardianId));
  });

  it("only the class's teachers, a substitute covering today, and the office may take it", async () => {
    const { section, roster } = await mathClass();
    const entries = [{ studentId: roster[0]!.id, status: "present" as const }];
    const office = as(DEMO.office);
    const { today } = await office.core.me();
    const cover = (startsOn: string, endsOn: string) =>
      office.core.grantCover({
        sectionId: section.id,
        teacherId: DEMO.homeroomTeacher,
        startsOn,
        endsOn,
      });
    const sub = as(DEMO.homeroomTeacher);
    expect(await code(sub.attendance.take({ sectionId: section.id, entries, date: today }))).toBe(
      "FORBIDDEN",
    );
    await cover(dayFrom(today, -3), dayFrom(today, -1));
    expect(await code(sub.attendance.take({ sectionId: section.id, entries, date: today }))).toBe(
      "FORBIDDEN",
    );
    await cover(today, today);
    expect(await code(sub.attendance.take({ sectionId: section.id, entries, date: today }))).toBe(
      "ok",
    );

    for (const id of [DEMO.parent, DEMO.student612, DEMO.billing])
      expect(await code(as(id).attendance.sectionToday({ sectionId: section.id }))).toBe(
        "FORBIDDEN",
      );
    // A student not on this register can't be marked through it.
    const teacher = as(DEMO.teacher);
    expect(
      await code(
        teacher.attendance.take({
          sectionId: section.id,
          entries: [{ studentId: DEMO.studentK5, status: "absent" }],
          date: today,
        }),
      ),
    ).toBe("FORBIDDEN");
  });

  it("offers only the school's own attendance codes", async () => {
    const { teacher, section, roster, today } = await mathClass();
    const t = index.schoolSchema;
    await schoolDb.update(t.school).set({ attendanceCodes: ["present", "absent", "tardy"] });
    try {
      expect((await teacher.attendance.sectionToday({ sectionId: section.id })).codes).toEqual([
        "present",
        "absent",
        "tardy",
      ]);
      expect(
        await code(
          teacher.attendance.take({
            sectionId: section.id,
            entries: [{ studentId: roster[0]!.id, status: "excused" }],
            date: today,
          }),
        ),
      ).toBe("BAD_REQUEST");
    } finally {
      await schoolDb
        .update(t.school)
        .set({ attendanceCodes: ["present", "absent", "tardy", "excused"] });
    }
  });

  it("the office corrects a past day with a reason, audited, and exports the register", async () => {
    const office = as(DEMO.office);
    const { today } = await office.core.me();
    const yesterday = dayFrom(today, -1);
    const change = {
      studentId: DEMO.student612,
      date: yesterday,
      sectionId: null,
      status: "excused" as const,
      reason: "Dentist",
    };
    expect(await code(as(DEMO.teacher).attendance.correct(change))).toBe("FORBIDDEN");
    expect(await code(office.attendance.correct({ ...change, reason: " " }))).toBe("BAD_REQUEST");
    expect(await code(office.attendance.correct({ ...change, date: dayFrom(today, 1) }))).toBe(
      "BAD_REQUEST",
    );

    const record = await office.attendance.correct(change);
    expect(record).toMatchObject({ status: "excused", reason: "Dentist", date: yesterday });

    const t = index.schoolSchema;
    const [principal] = await schoolDb
      .select()
      .from(t.person)
      .where(eq(t.person.id, DEMO.principal));
    const log = await audit.read(schoolDb, { ...principal!, access: [starterAccess("principal")] });
    expect(log.find((e) => e.action === "attendance.changed")).toMatchObject({
      actorId: DEMO.office,
      subjectId: DEMO.student612,
      date: yesterday,
      before: null,
      after: "excused",
      reason: "Dentist",
    });

    const register = await office.attendance.register({ from: yesterday, to: today });
    expect(register.find((r) => r.record.date === yesterday)?.record).toMatchObject({
      studentId: DEMO.student612,
      status: "excused",
    });
    expect(await code(as(DEMO.teacher).attendance.register({ from: yesterday, to: today }))).toBe(
      "FORBIDDEN",
    );

    // Recording the reason for today's absence takes it off the unexplained list.
    const { student } = await mathClass();
    await office.attendance.correct({
      studentId: student.id,
      date: today,
      sectionId: null,
      status: "absent",
      was: (await office.attendance.register({ from: today, to: today })).find(
        (r) => r.student.id === student.id,
      )!.record.status,
      reason: "Ill",
    });
    const { absences } = await office.attendance.absencesToday();
    expect(absences.find((a) => a.record.studentId === student.id)?.record.reason).toBe("Ill");
  });

  it("saves of one register take turns; the daily register follows its class, not over the office", async () => {
    const { teacher, section, roster, student, today } = await mathClass();
    const other = roster.find((s) => s.id !== student.id)!;
    const take = (status: "tardy" | "present") =>
      teacher.attendance.take({
        sectionId: section.id,
        date: today,
        entries: [other, student].map((s) => ({ studentId: s.id, status })),
      });
    await Promise.all(
      (["tardy", "present", "tardy", "present", "tardy", "present"] as const).map(take),
    );
    const m = index.schoolSchema.attendanceMark;
    const marks = await schoolDb
      .select()
      .from(m)
      .where(and(inArray(m.studentId, [other.id, student.id]), eq(m.date, today)));
    const status = (id: string, sectionId: string | null) =>
      marks.find((r) => r.studentId === id && r.sectionId === sectionId)?.status;
    expect(status(other.id, null)).toBe(status(other.id, section.id));
    expect(status(student.id, null)).toBe("absent"); // The office's correction above stands.
  });

  it("rejects a register with one student twice, and a register export over a year", async () => {
    const { teacher, section, student, today } = await mathClass();
    const entries = [
      { studentId: student.id, status: "present" as const },
      { studentId: student.id, status: "absent" as const },
    ];
    expect(
      await code(teacher.attendance.take({ sectionId: section.id, entries, date: today })),
    ).toBe("BAD_REQUEST");
    const office = as(DEMO.office);
    expect(await code(office.attendance.register({ from: today, to: dayFrom(today, -1) }))).toBe(
      "BAD_REQUEST",
    );
    expect(await code(office.attendance.register({ from: dayFrom(today, -366), to: today }))).toBe(
      "BAD_REQUEST",
    );
    expect(await code(office.attendance.register({ from: dayFrom(today, -365), to: today }))).toBe(
      "ok",
    );
  });

  it("corrections of one day at once each say what they replace, and audit it", async () => {
    const office = as(DEMO.office);
    const { today } = await office.core.me();
    const date = dayFrom(today, -20);
    const m = index.schoolSchema.attendanceMark;
    const studentId = DEMO.studentK5;
    await schoolDb
      .delete(m)
      .where(and(eq(m.studentId, studentId), eq(m.date, date), isNull(m.sectionId)));
    const statuses = ["absent", "tardy", "excused", "present"] as const;
    // Each opened on an empty day. All but the first are told of the mark there now, and save over it.
    const save = async (status: AttendanceStatus, was: AttendanceStatus | null): Promise<unknown> =>
      office.attendance
        .correct({ studentId, date, sectionId: null, status, was, reason: "Check" })
        .catch((e: unknown) => save(status, AttendanceStatus.parse(changedVersion(e))));
    await Promise.all(statuses.map((status) => save(status, null)));
    const [principal] = await schoolDb
      .select()
      .from(index.schoolSchema.person)
      .where(eq(index.schoolSchema.person.id, DEMO.principal));
    const changes = (
      await audit.read(schoolDb, { ...principal!, access: [starterAccess("principal")] })
    ).flatMap((e) =>
      e.action === "attendance.changed" && e.subjectId === studentId && e.date === date ? [e] : [],
    );
    expect(changes).toHaveLength(statuses.length);
    // Taking turns, each one replaced the one before: the first replaced nothing, and no status
    // was replaced twice.
    const replaced = changes.map((e) => e.before);
    expect(new Set(replaced).size).toBe(statuses.length);
    const last = changes.find((e) => !replaced.includes(e.after));
    expect(replaced.filter((s) => s !== null).sort()).toEqual(
      statuses.filter((s) => s !== last?.after).sort(),
    );
  });

  it("rejects a mixed roster without saving marks or sending an absence alert", async () => {
    const { teacher, section, roster, today } = await mathClass();
    const sectionBefore = await teacher.attendance.sectionToday({ sectionId: section.id });
    const links = await schoolDb.select().from(index.schoolSchema.guardianship);
    const recipient = sectionBefore.entries.find(
      (entry) =>
        entry.status !== "absent" &&
        links.some((link) => link.studentId === entry.student.id && link.receivesNotices),
    );
    if (!recipient)
      throw new Error("Math 7 needs a student with a notice guardian who isn't absent.");
    const guardian = links.find(
      (link) => link.studentId === recipient.student.id && link.receivesNotices,
    );
    if (!guardian) throw new Error("The selected student needs a guardian who receives notices.");

    const office = as(DEMO.office);
    const guardianClient = as(guardian.guardianId);
    const registerBefore = await office.attendance.register({ from: today, to: today });
    const absencesBefore = await office.attendance.absencesToday();
    const inboxBefore = await guardianClient.core.inbox();
    const validAbsence = { studentId: recipient.student.id, status: "absent" as const };
    const outsideStudent = { studentId: DEMO.studentK5, status: "present" as const };

    expect(roster.some((student) => student.id === outsideStudent.studentId)).toBe(false);
    expect(
      await code(
        teacher.attendance.take({
          sectionId: section.id,
          date: today,
          entries: [validAbsence, outsideStudent],
        }),
      ),
    ).toBe("FORBIDDEN");

    expect(await teacher.attendance.sectionToday({ sectionId: section.id })).toEqual(sectionBefore);
    expect(await office.attendance.register({ from: today, to: today })).toEqual(registerBefore);
    expect(await office.attendance.absencesToday()).toEqual(absencesBefore);
    expect(await guardianClient.core.inbox()).toEqual(inboxBefore);

    await expect(
      teacher.attendance.take({ sectionId: section.id, date: today, entries: [validAbsence] }),
    ).resolves.toEqual({ saved: 1 });

    const sectionAfter = await teacher.attendance.sectionToday({ sectionId: section.id });
    expect(
      sectionAfter.entries.find((entry) => entry.student.id === recipient.student.id)?.status,
    ).toBe("absent");
    const registerAfter = await office.attendance.register({ from: today, to: today });
    expect(
      registerAfter.find((row) => row.record.studentId === recipient.student.id)?.record.status,
    ).toBe("absent");
    const { absences: absencesAfter } = await office.attendance.absencesToday();
    expect(absencesAfter.some((row) => row.record.studentId === recipient.student.id)).toBe(true);

    const inboxAfter = await guardianClient.core.inbox();
    const priorNoticeIds = new Set(inboxBefore.map((notice) => notice.id));
    const newNotices = inboxAfter.filter((notice) => !priorNoticeIds.has(notice.id));
    expect(newNotices).toHaveLength(1);
    expect(newNotices[0]?.title).toContain(recipient.student.givenName);
  });

  it("says whether today's class registers are all in, and never counts a day off", async () => {
    const t = index.schoolSchema;
    await schoolDb.delete(t.attendanceMark);
    const office = as(DEMO.office);
    const principal = as(DEMO.principal);
    const status = () => office.attendance.absencesToday();
    const { today } = await office.core.me();
    const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
    const meeting = (await principal.core.sections({})).filter((s) => s.days.includes(weekday));
    const registers = await Promise.all(
      meeting.map((s) => principal.attendance.sectionToday({ sectionId: s.id })),
    );
    const classes = meeting
      .map((s, i) => ({
        sectionId: s.id,
        students: registers[i]!.entries.map((e) => e.student.id),
      }))
      .filter((c) => c.students.length > 0);
    const take = (c: (typeof classes)[number], students = c.students) =>
      principal.attendance.take({
        sectionId: c.sectionId,
        date: today,
        entries: students.map((studentId) => ({ studentId, status: "present" as const })),
      });
    const expected = classes.length;
    expect(expected).toBeGreaterThan(1);

    // Nothing taken: the empty absence list says nothing about who is here.
    expect(await status()).toEqual({
      absences: [],
      alsoGiven: [],
      registers: { expected, missing: expected },
      needsMark: [],
      otherAway: 0,
    });

    // All but one, and one mark short in the last: that register is still missing.
    const [last, ...rest] = classes;
    for (const c of rest) await take(c);
    expect((await status()).registers).toEqual({ expected, missing: 1 });
    await take(last!, last!.students.slice(1));
    expect((await status()).registers).toEqual({ expected, missing: 1 });

    await take(last!);
    expect(await status()).toEqual({
      absences: [],
      alsoGiven: [],
      registers: { expected, missing: 0 },
      needsMark: [],
      otherAway: 0,
    });

    // Excused for the day, or marked absent by a later class: not everyone is here.
    const [first, second] = last!.students;
    await office.attendance.correct({
      studentId: first!,
      date: today,
      sectionId: null,
      status: "excused",
      was: "present",
      reason: "Appointment",
    });
    await office.attendance.correct({
      studentId: second!,
      date: today,
      sectionId: last!.sectionId,
      status: "absent",
      was: "present",
      reason: "Left early",
    });
    expect(await status()).toMatchObject({ absences: [], otherAway: 2 });

    // A school-wide holiday, then a weekend: no register is expected.
    await schoolDb.insert(t.calendarEvent).values({
      id: "event-day-off",
      schoolId: (await office.core.me()).school.id,
      title: "Day off",
      startsAt: `${today}T00:00:00`,
      endsAt: `${today}T23:59:00`,
      allDay: true,
      audience: { scope: "school" },
      kind: "holiday",
    });
    expect((await status()).registers).toEqual({ expected: 0, missing: 0 });
    await schoolDb.delete(t.calendarEvent).where(eq(t.calendarEvent.id, "event-day-off"));
    const { setNow } = await import("./clock.ts");
    setNow("2026-12-12T15:00:00Z");
    try {
      expect((await status()).registers).toEqual({ expected: 0, missing: 0 });
    } finally {
      setNow(FAKE_SCHOOL_NOW);
    }
  });

  // Issue 804: staff never mark their own child (#119), and the rest of that class still gets saved.
  /** A class with `parent`'s child in it: one they teach, or one they don't, to cover. */
  const classWithOwnChild = async (parent: string, teaches: boolean) => {
    const t = index.schoolSchema;
    const links = await schoolDb.select().from(t.guardianship);
    const children = links.filter((g) => g.guardianId === parent).map((g) => g.studentId);
    const sections = await as(DEMO.principal).core.sections({});
    const section = sections.find(
      (s) =>
        s.days.includes(3) &&
        s.teacherIds.includes(PersonId.parse(parent)) === teaches &&
        s.studentIds.length > 1 &&
        s.studentIds.some((id) => children.includes(id)),
    )!;
    return { section, child: section.studentIds.find((id) => children.includes(id))! };
  };

  it.each([
    ["a teacher", true],
    ["a substitute", false],
  ])("%s saves everyone but their own child, whom the office marks", async (_, teaches) => {
    await schoolDb.delete(index.schoolSchema.attendanceMark);
    const parent = DEMO.teacherParent;
    const { section, child } = await classWithOwnChild(parent, teaches);
    const staff = as(parent);
    const office = as(DEMO.office);
    const { today } = await office.core.me();
    if (!teaches)
      await office.core.grantCover({
        sectionId: section.id,
        teacherId: parent,
        startsOn: today,
        endsOn: today,
      });
    const before = await staff.attendance.sectionToday({ sectionId: section.id });
    expect(before.entries.filter((e) => e.ownChild).map((e) => e.student.id)).toEqual([child]);
    const all = before.entries.map((e) => ({
      studentId: e.student.id,
      status: "present" as const,
    }));
    const others = all.filter((e) => e.studentId !== child);
    for (const entries of [all, all.filter((e) => e.studentId === child)])
      expect(
        await code(staff.attendance.take({ sectionId: section.id, date: today, entries })),
      ).toBe("FORBIDDEN");
    const status = () => office.attendance.absencesToday();
    const waiting = await status();
    expect(waiting.needsMark).toEqual([]);

    await staff.attendance.take({ sectionId: section.id, date: today, entries: others });
    expect((await staff.attendance.sectionToday({ sectionId: section.id })).taken).toBe(true);
    const taken = await status();
    expect(taken.registers.missing).toBe(waiting.registers.missing - 1);
    expect(taken.needsMark).toMatchObject([
      { kind: "class", student: { id: child }, sectionId: section.id },
    ]);
    const home = await staff.home.teacher();
    const card = home.meetings.find((m) => m.kind === "class" && m.section.id === section.id);
    expect(card).toMatchObject({ register: "taken" });

    await office.attendance.take({
      sectionId: section.id,
      date: today,
      entries: [{ studentId: child, status: "absent" }],
    });
    expect((await status()).needsMark).toEqual([]);
  });

  it("a default never replaces a mark someone made in a class, nor tells the family", async () => {
    await schoolDb.delete(index.schoolSchema.attendanceMark);
    const { section, child } = await classWithOwnChild(DEMO.teacherParent, true);
    const sectionId = section.id;
    const [office, principal] = [as(DEMO.office), as(DEMO.principal)];
    const { date, entries } = await office.attendance.sectionToday({ sectionId });
    const ids = entries.map((e) => e.student.id).filter((id) => id !== child);
    const present = (studentId: PersonId) => ({ studentId, status: "present" as const });
    const byDefault = (studentId: PersonId) => ({
      ...present(studentId),
      byDefault: true as const,
    });
    const marks = async () =>
      new Map(
        (await office.attendance.sectionToday({ sectionId })).entries.map((e) => [
          e.student.id,
          e.status,
        ]),
      );
    await as(DEMO.teacherParent).attendance.take({ sectionId, date, entries: ids.map(present) });

    // Both have it open with the child unmarked. The office marks them; then the principal, who
    // changes only another student, sends the child as shown.
    const absent = { studentId: child, status: "absent" as const };
    await office.attendance.take({ sectionId, date, entries: [absent] });
    const sent = queued.length;
    expect(
      await principal.attendance.take({
        sectionId,
        date,
        entries: [{ ...byDefault(child), status: "tardy" }, present(ids[0]!)],
      }),
    ).toEqual({ saved: 1 });
    expect((await marks()).get(child)).toBe("absent");
    expect(queued.length).toBe(sent);
    const daily = await office.attendance.forStudent({ studentId: child });
    expect(daily.records.find((r) => r.date === date)?.status).toBe("absent");
    // A choice, or an older app that sends no flag, still replaces it.
    await principal.attendance.take({ sectionId, date, entries: [present(child)] });
    expect((await marks()).get(child)).toBe("present");

    // Two first saves at once: each keeps the other's choice, whichever lands first.
    await schoolDb.delete(index.schoolSchema.attendanceMark);
    const [one, two] = [ids[0]!, ids[1]!];
    const all = [...ids, child];
    const first = (chosen: PersonId, status: "absent" | "tardy") =>
      all.map((id) => (id === chosen ? { studentId: id, status } : byDefault(id)));
    await Promise.all([
      office.attendance.take({ sectionId, date, entries: first(one, "absent") }),
      principal.attendance.take({ sectionId, date, entries: first(two, "tardy") }),
    ]);
    const after = await marks();
    expect([after.get(one), after.get(two)]).toEqual(["absent", "tardy"]);
    expect([...after.values()].filter((s) => s === "present")).toHaveLength(all.length - 2);
  });

  it("a group register leaves out the own child of whoever runs it", async () => {
    const parent = DEMO.teacherParent;
    const { child } = await classWithOwnChild(parent, true);
    const principal = as(DEMO.principal);
    const { groups } = await principal.groups.list();
    const soccer = groups.find((g) => g.id === "group-soccer")!;
    await principal.groups.allowAttendance({ allowed: true });
    const { takesAttendance: _, ...edit } = soccer;
    await principal.groups.save({
      ...edit,
      ownerId: parent,
      staffIds: [],
      studentIds: [child, DEMO.student612],
      schedule: null,
    });
    await principal.groups.setAttendance({ id: soccer.id, on: true });
    const runner = as(parent);
    const before = await runner.attendance.groupToday({ groupId: soccer.id });
    expect(before.entries.filter((e) => e.ownChild).map((e) => e.student.id)).toEqual([child]);
    const take = (studentId: PersonId) =>
      code(
        runner.attendance.takeGroup({
          groupId: soccer.id,
          date: before.date,
          entries: [{ studentId, status: "present" }],
        }),
      );
    expect(await take(child)).toBe("FORBIDDEN");
    expect(await take(DEMO.student612)).toBe("ok");
    expect((await runner.attendance.groupToday({ groupId: soccer.id })).taken).toBe(true);
  });

  // Issue 815: in a group only a student's own parent runs, the office marks that student.
  describe("a group only a student's own parent runs", () => {
    const parent = PersonId.parse(DEMO.teacherParent);
    const teacher = PersonId.parse(DEMO.teacher);
    const principal = () => as(DEMO.principal);
    const office = () => as(DEMO.office);
    const other = DEMO.student612;
    let kids: PersonId[];
    let today: string;
    let group: Awaited<ReturnType<ReturnType<typeof as>["groups"]["save"]>>;

    /** Saves the group again with these changes. */
    const change = async (
      changes: Partial<Pick<typeof group, "ownerId" | "staffIds" | "studentIds" | "schedule">>,
    ) => {
      const { schoolId: _, takesAttendance: __, ...edit } = group;
      group = await principal().groups.save({ ...edit, ...changes });
    };
    const take = (as_: string, studentIds: PersonId[], status: "present" | "absent" = "present") =>
      code(
        as(as_).attendance.takeGroup({
          groupId: group.id,
          date: today,
          entries: studentIds.map((studentId) => ({ studentId, status })),
        }),
      );
    const register = (as_: string) => as(as_).attendance.groupToday({ groupId: group.id });
    /** The children the office's Home lists for this group. */
    const waiting = async () =>
      (await office().attendance.absencesToday()).needsMark
        .filter((n) => n.kind === "group" && n.groupId === group.id)
        .map((n) => n.student.id);
    /** Whether the office's Groups page leads to this register. */
    const linked = async () => (await office().groups.list()).officeMarks.includes(group.id);
    const refused = async () => {
      expect(await code(register(DEMO.office))).toBe("FORBIDDEN");
      expect(await take(DEMO.office, [kids[0]!])).toBe("FORBIDDEN");
      expect(await waiting()).toEqual([]);
      expect(await linked()).toBe(false);
    };

    beforeEach(async () => {
      const { guardianship } = index.schoolSchema;
      const links = await schoolDb.select().from(guardianship);
      kids = links.filter((l) => l.guardianId === parent).map((l) => l.studentId);
      ({ today } = await office().core.me());
      await principal().groups.allowAttendance({ allowed: true });
      group = await principal().groups.save({
        name: "Robotics",
        kindId: "support", // Private.
        ownerId: parent,
        staffIds: [],
        studentIds: [kids[0]!, other],
        schedule: null,
      });
      group = await principal().groups.setAttendance({ id: group.id, on: true });
    });
    afterEach(async () => {
      await principal().groups.allowAttendance({ allowed: true });
      await principal().groups.delete({ id: group.id });
    });

    it("the office's Home keeps a started register on a day closed afterwards (issue 962)", async () => {
      const snowDay = {
        title: "Snow day",
        kind: "holiday" as const,
        startsAt: `${today}T00:00:00`,
        endsAt: `${today}T23:59:00`,
        allDay: true,
        audience: { scope: "school" as const },
      };
      const holiday = await principal().calendar.saveSchoolEvent(snowDay);
      try {
        expect(await waiting()).toEqual([]);
        await principal().calendar.deleteEvent({ id: holiday.id });
        expect(await take(parent, [other])).toBe("ok");
        await principal().calendar.saveSchoolEvent(snowDay);
        expect(await waiting()).toEqual([kids[0]]);
      } finally {
        const events = await principal().calendar.events({ from: today, to: today });
        for (const e of events.filter((x) => x.title === "Snow day"))
          await principal().calendar.deleteEvent({ id: e.id });
      }
    });

    it("the office marks that student and no other, and sees no other", async () => {
      const [child] = kids;
      expect(await waiting()).toEqual([child]);
      expect(await linked()).toBe(true);
      expect(await take(parent, [other], "absent")).toBe("ok");
      const mine = await register(parent);
      expect(mine.entries.find((e) => e.student.id === child)).toMatchObject({
        ownChild: true,
        officeMarks: true,
      });
      expect(mine.entries.find((e) => e.student.id === other)).not.toHaveProperty("officeMarks");

      const seen = await register(DEMO.office);
      expect(seen).toMatchObject({ name: "Robotics", taken: false });
      expect(seen.entries.map((e) => [e.student.id, e.status])).toEqual([[child, null]]);
      expect(await take(DEMO.office, [other])).toBe("FORBIDDEN");
      expect(await take(DEMO.office, [child!, other])).toBe("FORBIDDEN");
      expect(await take(parent, [child!])).toBe("FORBIDDEN");
      // Nobody else: another teacher, someone who only bills, or the family's other parent.
      for (const id of [DEMO.teacher, DEMO.billing, DEMO.parent, "guardian-2"]) {
        expect(await code(register(id))).toBe("FORBIDDEN");
        expect(await take(id, [child!])).toBe("FORBIDDEN");
        expect((await as(id).groups.list()).officeMarks).toEqual([]);
      }

      expect(await take(DEMO.office, [child!], "absent")).toBe("ok");
      expect((await register(DEMO.office)).taken).toBe(true);
      expect(await waiting()).toEqual([]);
      const after = await register(parent);
      expect(after.entries.map((e) => e.status)).toEqual(["absent", "absent"]);
      // The office corrects it from the same place; sent again, it changes and logs nothing.
      expect(await linked()).toBe(true);
      expect(await take(DEMO.office, [child!])).toBe("ok");
      expect(await take(DEMO.office, [child!])).toBe("ok");
      const log = (
        await audit.read(schoolDb, {
          id: PersonId.parse(DEMO.principal),
          roles: ["admin"],
          access: [starterAccess("principal")],
        })
      ).flatMap((e) => (e.action === "attendance.changed" && e.groupId === group.id ? [e] : []));
      expect(log.map((e) => [e.actorId, e.subjectId, e.date, e.before, e.after])).toEqual([
        [DEMO.office, child, today, "absent", "present"],
        [DEMO.office, child, today, null, "absent"],
      ]);
    });

    it("a second person who isn't the child's parent takes over, and a saved mark stays", async () => {
      const [child] = kids;
      expect(await take(DEMO.office, [child!], "absent")).toBe("ok");
      await change({ staffIds: [teacher] });
      await refused();
      const row = (await register(parent)).entries.find((e) => e.student.id === child);
      expect(row).toMatchObject({ status: "absent", ownChild: true });
      expect(row).not.toHaveProperty("officeMarks");
      expect(await take(teacher, [child!])).toBe("ok");
      // Taken off again, or gone from the school, it is the office's once more.
      await change({ staffIds: [] });
      expect((await register(DEMO.office)).entries.map((e) => e.status)).toEqual(["present"]);
      await change({ staffIds: [teacher] });
      const { person } = index.schoolSchema;
      await schoolDb.update(person).set({ disabled: true }).where(eq(person.id, teacher));
      try {
        expect(await take(DEMO.office, [child!])).toBe("ok");
      } finally {
        await schoolDb.update(person).set({ disabled: false }).where(eq(person.id, teacher));
      }
    });

    it("refuses the office when a second person is added while it saves", async () => {
      const { studentGroup, attendanceMark } = index.schoolSchema;
      // Added in an edit that hasn't committed when the save starts, and commits while the save waits.
      const save = await schoolDb.transaction(async (tx) => {
        await tx
          .update(studentGroup)
          .set({ staffIds: [teacher] })
          .where(eq(studentGroup.id, group.id));
        const answer = take(DEMO.office, [kids[0]!]);
        for (let tries = 0; ; tries++) {
          const { rows } = await tx.execute(
            sql`select 1 from pg_locks where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))`,
          );
          if (rows.length > 0) break;
          if (tries > 200) throw new Error("The save didn't wait for the edit.");
          await new Promise((r) => setTimeout(r, 25));
        }
        return { answer };
      });
      expect(await save.answer).toBe("FORBIDDEN");
      expect(
        await schoolDb.select().from(attendanceMark).where(eq(attendanceMark.groupId, group.id)),
      ).toEqual([]);
    });

    it("a default never replaces a mark someone made, nor is it logged", async () => {
      await change({ studentIds: kids.slice(0, 2) });
      const [one, two] = [kids[0]!, kids[1]!];
      const save = (id: string, chosen: PersonId, status: "absent" | "tardy") =>
        as(id).attendance.takeGroup({
          groupId: group.id,
          date: today,
          entries: [one, two].map((studentId) =>
            studentId === chosen
              ? { studentId, status }
              : { studentId, status: "present", byDefault: true },
          ),
        });
      // Two first saves at once, then one more from a screen that still shows nobody marked.
      await Promise.all([save(DEMO.office, one, "absent"), save(DEMO.principal, two, "tardy")]);
      const marks = async () => (await register(DEMO.office)).entries.map((e) => e.status);
      const order = (await register(DEMO.office)).entries.map((e) => e.student.id);
      const want = order.map((id) => (id === one ? "absent" : "tardy"));
      expect(await marks()).toEqual(want);
      const logged = () =>
        schoolDb.$count(
          index.schoolSchema.auditEntry,
          eq(index.schoolSchema.auditEntry.action, "attendance.changed"),
        );
      const before = await logged();
      expect(await save(DEMO.principal, two, "tardy")).toEqual({ saved: 1 });
      expect(await marks()).toEqual(want);
      expect(await logged()).toBe(before);
    });

    it("covers brothers and sisters, and a group both parents run", async () => {
      await change({ studentIds: [kids[0]!, kids[1]!, other] });
      expect((await waiting()).toSorted()).toEqual([kids[0]!, kids[1]!].toSorted());
      expect(await take(DEMO.office, [kids[0]!, kids[1]!])).toBe("ok");

      const { person } = index.schoolSchema;
      const setRoles = (roles: ("parent" | "teacher")[]) =>
        schoolDb
          .update(person)
          .set({ roles })
          .where(eq(person.id, PersonId.parse("guardian-2")));
      await setRoles(["parent", "teacher"]);
      try {
        await change({ staffIds: [PersonId.parse("guardian-2")] });
        expect((await register(DEMO.office)).entries).toHaveLength(2);
        expect(await take("guardian-2", [kids[0]!])).toBe("FORBIDDEN");
      } finally {
        await change({ staffIds: [] });
        await setRoles(["parent"]);
      }
    });

    it("ends when the child leaves the group, attendance is turned off or it doesn't meet", async () => {
      const [child] = kids;
      expect(await take(DEMO.office, [child!], "absent")).toBe("ok");
      await change({ studentIds: [other] });
      await refused();
      await change({ studentIds: [child!, other] });
      expect((await register(DEMO.office)).entries.map((e) => e.status)).toEqual(["absent"]);

      const weekday = new Date(`${today}T00:00:00Z`).getUTCDay() || 7;
      await change({ studentIds: [kids[1]!, other] });
      expect(await waiting()).toEqual([kids[1]]);
      const times = { startsAt: 900, endsAt: 960 };
      await change({ schedule: { days: [(weekday % 7) + 1], ...times } });
      expect(await waiting()).toEqual([]);
      expect(await take(DEMO.office, [kids[1]!])).toBe("BAD_REQUEST");
      await change({ schedule: { days: [weekday], ...times } });
      expect(await waiting()).toEqual([kids[1]]);

      for (const off of [
        () => principal().groups.setAttendance({ id: group.id, on: false }),
        async () => {
          await principal().groups.setAttendance({ id: group.id, on: true });
          await principal().groups.allowAttendance({ allowed: false });
        },
      ]) {
        await off();
        expect(await code(register(DEMO.office))).toBe("NOT_FOUND");
        expect(await take(DEMO.office, [kids[1]!])).toBe("NOT_FOUND");
        expect(await waiting()).toEqual([]);
        expect(await linked()).toBe(false);
      }
    });

    it("lets any role that keeps the school's register mark, but not one kept to some grades", async () => {
      const billing = PersonId.parse(DEMO.billing);
      const role = await principal().core.saveRole({
        name: "Register only",
        abilities: ["keepRegister"],
        confirmed: true,
      });
      try {
        const give = (scope: { kind: "school" } | { kind: "grades"; gradeLevels: number[] }) =>
          principal().core.giveRole({ roleId: role.id, personId: billing, scope });
        await give({ kind: "grades", gradeLevels: [0] });
        expect(await code(register(billing))).toBe("FORBIDDEN");
        expect(await take(billing, [kids[0]!])).toBe("FORBIDDEN");
        await give({ kind: "school" });
        expect((await register(billing)).entries.map((e) => e.student.id)).toEqual([kids[0]]);
        expect(await take(billing, [kids[0]!])).toBe("ok");
      } finally {
        await principal().core.takeRole({ roleId: role.id, personId: billing });
        await principal().core.deleteRole({ roleId: role.id });
      }
    });
  });
});
