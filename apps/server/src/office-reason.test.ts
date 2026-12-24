// Needs PostgreSQL (CI sets CONTROL_DATABASE_URL). The office's reason never changes a mark, whatever its
// page showed, and a mark it does change is never replaced unseen (issue 1002).
import { ORPCError } from "@orpc/client";
import type { AttendanceRecord, AttendanceStatus, SectionId } from "@school-os/contract";
import { DEMO } from "@school-os/fake-data";
import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { FAKE_SCHOOL_NOW, serverAs, suiteDatabases } from "./test-databases.ts";
import { describePostgres } from "./testing.ts";

describePostgres("the office's reason and the class's mark (issue 1002)", () => {
  let app: typeof import("./app.ts").app;
  let index: typeof import("./db/index.ts");
  let clock: typeof import("./clock.ts");
  const dbs = suiteDatabases("officereason");
  const child = DEMO.studentK5;
  const date = "2026-12-09";
  let classes: SectionId[];

  const db = () => index.schoolDb(dbs.url("school"));
  const as = serverAs(() => app);
  const office = () => as(DEMO.office).attendance;
  /** What a class says, sent for `day`. */
  const take = (sectionId: SectionId, status: AttendanceStatus, day = date) =>
    as(DEMO.principal).attendance.take({
      sectionId,
      date: day,
      entries: [{ studentId: child, status }],
    });
  /** The child's row in the register the office exports. */
  const dayOf = async (day = date) =>
    (await office().register({ from: day, to: day })).find((r) => r.student.id === child)?.record;
  /** The row the office's Home loaded. */
  const shown = async () => {
    const { absences } = await office().absencesToday();
    return absences.find((a) => a.student.id === child)!.record;
  };
  const day = { studentId: child, date, sectionId: null };
  /** The office's reason, as its page sends it now: with no mark. */
  const explain = (reason: string) => office().correct({ ...day, reason });
  const registerOf = async (sectionId: SectionId) =>
    (await office().sectionToday({ sectionId })).entries.find((e) => e.student.id === child)!;
  const inbox = () => as(DEMO.parent).core.inbox();
  let earlier: Set<string>;
  /** What the family was told about the child's marks in this test, the oldest first. */
  const told = async () =>
    (await inbox())
      .filter((n) => !earlier.has(n.id) && n.title.includes(" was marked "))
      .map((n) => n.title.replace(/^\S+ /, ""))
      .toReversed();
  const changed = (version: AttendanceStatus) => ({ reason: "recordChanged", version });
  /** Entries the append-only log held before this test. */
  let inLog = 0;
  const logged = async () => {
    const a = index.schoolSchema.auditEntry;
    const rows = await db().select().from(a).orderBy(desc(a.at));
    const mine = rows.slice(0, rows.length - inLog).filter((r) => r.subjectId === child);
    return mine.map((r) => [r.details["before"], r.details["after"], r.details["reason"]]);
  };
  /** As a page loaded before this fix sends it: always with the mark it showed. */
  const saveFromOldPage = (record: AttendanceRecord, reason: string) =>
    office().correct({ studentId: child, date, sectionId: null, status: record.status, reason });
  const refusal = (p: Promise<unknown>) =>
    p.then(
      () => "saved",
      (e: unknown) => (e instanceof ORPCError ? e.data : String(e)),
    );

  beforeAll(async () => {
    process.env["CONTROL_DATABASE_URL"] = dbs.url("control");
    clock = await import("./clock.ts");
    clock.setNow(FAKE_SCHOOL_NOW);
    index = await import("./db/index.ts");
    const appModule = await import("./app.ts");
    app = appModule.app;
    const { createNotifications } = await import("./notifications.ts");
    appModule.setNotifications(
      createNotifications({
        schoolFor: index.schoolById,
        enqueue: async () => {},
        email: async () => {},
        signInLink: async () => "link",
      }),
    );
    const { seed } = await import("./db/seed.ts");
    const data = await seed({ hostname: "localhost", databaseUrl: dbs.url("school") });
    classes = data.sections.filter((s) => s.studentIds.includes(child)).map((s) => s.id);
  }, 120_000);

  beforeEach(async () => {
    clock.setNow(FAKE_SCHOOL_NOW);
    const { attendanceMark: m, auditEntry } = index.schoolSchema;
    inLog = await db().$count(auditEntry);
    await db()
      .delete(m)
      .where(and(eq(m.studentId, child), eq(m.date, date)));
    earlier = new Set((await inbox()).map((n) => n.id));
    await take(classes[0]!, "absent");
  });

  afterAll(async () => {
    clock.setNow(undefined);
    await index.closeAll();
    await dbs.drop();
  }, 60_000);

  it("a page from before the fix never undoes a correction, and the next one still applies", async () => {
    const page = await shown();
    await take(classes[0]!, "tardy");
    // Its reason comes with the mark it showed, so it is refused rather than believed.
    expect(await refusal(saveFromOldPage(page, "Ill, by phone"))).toEqual(changed("tardy"));
    expect(await dayOf()).toMatchObject({ status: "tardy" });
    expect((await dayOf())?.reason).toBeUndefined();
    await take(classes[0]!, "present");
    expect(await dayOf()).toMatchObject({ status: "present" });
  });

  it("a page from before the fix saves a reason for an unchanged mark, and the class can still correct it", async () => {
    await saveFromOldPage(await shown(), "Ill, by phone");
    expect(await dayOf()).toMatchObject({ status: "absent", reason: "Ill, by phone" });
    await take(classes[0]!, "present");
    expect(await dayOf()).toMatchObject({ status: "present" });
  });

  it("absent, the office's page loads, late, the office's reason, present: each mark is the class's", async () => {
    await shown();
    await take(classes[0]!, "tardy");
    expect(await explain("Ill, by phone")).toMatchObject({
      status: "tardy",
      reason: "Ill, by phone",
    });
    expect(await dayOf()).toMatchObject({ status: "tardy", reason: "Ill, by phone" });
    // The log says who wrote it, and that no mark changed.
    expect(await logged()).toEqual([["tardy", "tardy", "Ill, by phone"]]);
    await take(classes[0]!, "present");
    expect(await dayOf()).toMatchObject({ status: "present" });
    const home = await office().absencesToday();
    expect(home.absences.some((a) => a.student.id === child)).toBe(false);
    // The family heard of each mark once, and of no absence after the correction.
    expect(await told()).toEqual([`was marked absent on ${date}`, `was marked late on ${date}`]);
  });

  it("the office first, then two of its people: every reason leaves the mark to the class", async () => {
    await explain("Ill, by phone");
    await take(classes[0]!, "tardy");
    expect(await dayOf()).toMatchObject({ status: "tardy" });
    await Promise.all([
      explain("Dentist"),
      as(DEMO.principal).attendance.correct({ ...day, reason: "Dentist, till ten" }),
      take(classes[0]!, "present"),
    ]);
    expect(await dayOf()).toMatchObject({ status: "present" });
    expect(await logged()).toHaveLength(3);
  });

  it("an excused mark stays excused through a reason, and is still the class's to correct", async () => {
    await take(classes[0]!, "excused");
    await explain("Doctor's note seen");
    expect(await dayOf()).toMatchObject({ status: "excused", reason: "Doctor's note seen" });
    await take(classes[0]!, "present");
    expect(await dayOf()).toMatchObject({ status: "present" });
  });

  it("several classes: the first still sets the day after a reason, and no other does", async () => {
    await explain("Bus was late");
    await take(classes[1]!, "present");
    expect(await dayOf()).toMatchObject({ status: "absent" });
    await take(classes[0]!, "tardy");
    expect(await dayOf()).toMatchObject({ status: "tardy" });
    // A reason about one class's mark stays with that mark.
    await take(classes[1]!, "absent");
    await as(DEMO.office).attendance.correct({ ...day, sectionId: classes[1]!, reason: "Nurse" });
    expect(await dayOf()).toMatchObject({ status: "tardy", reason: "Bus was late" });
    expect((await registerOf(classes[1]!)).status).toBe("absent");
  });

  it("a correction made offline lands on its day after the office's reason", async () => {
    clock.setNow("2026-12-10T15:00:00Z");
    await explain("Ill, by phone");
    await take(classes[0]!, "tardy");
    expect(await dayOf()).toMatchObject({ status: "tardy", reason: "Ill, by phone" });
  });

  it("a mark the office sets stands, once it has seen the mark it replaces, and the class is told", async () => {
    await take(classes[0]!, "tardy");
    const set = (was: AttendanceStatus) =>
      office().correct({ ...day, status: "excused", was, reason: "Accepted" });
    expect(await refusal(set("absent"))).toEqual(changed("tardy"));
    expect(await dayOf()).toMatchObject({ status: "tardy" });
    expect((await registerOf(classes[0]!)).officeSet).toBeUndefined();
    await set("tardy");
    // Sent again after a lost answer, it says the same thing.
    await set("tardy");
    await explain("Accepted, letter on file");
    await take(classes[0]!, "present");
    expect(await dayOf()).toMatchObject({ status: "excused", reason: "Accepted, letter on file" });
    expect(await registerOf(classes[0]!)).toMatchObject({
      status: "present",
      officeSet: "excused",
    });
  });

  it("a register that says what it has seen leaves a newer mark, and saves the rest of the class", async () => {
    const other = (await office().sectionToday({ sectionId: classes[0]! })).entries.find(
      (e) => e.student.id !== child,
    )!.student.id;
    const save = (status: AttendanceStatus, seen?: AttendanceStatus[]) =>
      office().take({
        sectionId: classes[0]!,
        date,
        entries: [
          { studentId: child, status, ...(seen && { seen }) },
          { studentId: other, status, seen: ["present", "tardy", "excused"] },
        ],
      });
    await office().take({
      sectionId: classes[0]!,
      date,
      entries: [{ studentId: other, status: "present" }],
    });
    await take(classes[0]!, "tardy");
    for (const seen of [["absent"], []] satisfies AttendanceStatus[][])
      expect(await save("excused", seen)).toEqual({ saved: 1, changed: [child] });
    const { entries } = await office().sectionToday({ sectionId: classes[0]! });
    const statusOf = (id: string) => entries.find((e) => e.student.id === id)?.status;
    expect([statusOf(child), statusOf(other)]).toEqual(["tardy", "excused"]);
    // Already what is sent, one of the marks seen, or nothing said about them: saved.
    expect(await save("tardy", ["absent"])).toEqual({ saved: 2 });
    expect(await save("excused", ["present", "tardy"])).toEqual({ saved: 2 });
    await save("present");
    expect(await dayOf()).toMatchObject({ status: "present" });
  });

  it("a reason needs a mark to explain", async () => {
    const nobody = { ...day, date: "2026-12-05" };
    expect(await refusal(office().correct({ ...nobody, reason: "Ill" }))).toBeUndefined();
    expect(await dayOf(nobody.date)).toBeUndefined();
  });
});
