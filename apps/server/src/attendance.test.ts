// Needs PostgreSQL: set CONTROL_DATABASE_URL (CI does). The legal daily register (issue 130): teachers
// and covering substitutes mark today's class, guardians hear of absences, the office corrects past days.
import { starterAccess } from "@school-os/contract";
import { ORPCError } from "@orpc/client";
import { DEMO } from "@school-os/fake-data";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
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
    const absences = await office.attendance.absencesToday();
    expect(absences.map((a) => [a.record.studentId, a.record.status])).toEqual([
      [student.id, "absent"],
    ]);

    const inbox = await as(guardian.guardianId).core.inbox();
    expect(inbox).toHaveLength(1);
    expect(inbox[0]!.title).toContain(student.givenName);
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
      reason: "Ill",
    });
    const absences = await office.attendance.absencesToday();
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

  it("corrections of one day at once each audit the status they replaced", async () => {
    const office = as(DEMO.office);
    const { today } = await office.core.me();
    const date = dayFrom(today, -20);
    const m = index.schoolSchema.attendanceMark;
    const studentId = DEMO.studentK5;
    await schoolDb
      .delete(m)
      .where(and(eq(m.studentId, studentId), eq(m.date, date), isNull(m.sectionId)));
    const statuses = ["absent", "tardy", "excused", "present"] as const;
    await Promise.all(
      statuses.map((status) =>
        office.attendance.correct({ studentId, date, sectionId: null, status, reason: "Check" }),
      ),
    );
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
});
