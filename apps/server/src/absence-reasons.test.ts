// Needs PostgreSQL (CI sets CONTROL_DATABASE_URL). A guardian says why their child is away today
// (issue 769): who may, what survives a corrected mark, two homes, two people at once, a new day.
import { ORPCError } from "@orpc/client";
import {
  type AttendanceStatus,
  DEFAULT_ABSENCE_REASONS,
  PersonId,
  type SectionId,
} from "@school-os/contract";
import { DEMO } from "@school-os/fake-data";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { FAKE_SCHOOL_NOW, serverAs, suiteDatabases } from "./test-databases.ts";
import { describePostgres } from "./testing.ts";

describePostgres("why a child is away, from a parent (issue 769)", () => {
  let app: typeof import("./app.ts").app;
  let index: typeof import("./db/index.ts");
  let clock: typeof import("./clock.ts");
  let data: Awaited<ReturnType<typeof import("./db/seed.ts").seed>>;
  const queued: unknown[] = [];
  const dbs = suiteDatabases("absencereasons");
  const child = DEMO.studentK5;
  const mother = DEMO.parent;
  const father = PersonId.parse("guardian-1");
  /** Also the child's guardian, and works in the school's office. */
  const officeParent = PersonId.parse("staff-769");
  const date = "2026-12-09";
  let classes: SectionId[];

  const db = () => index.schoolDb(dbs.url("school"));
  const t = () => index.schoolSchema;
  const as = serverAs(() => app);
  const code = (p: Promise<unknown>) =>
    p.then(
      () => "ok",
      (e: unknown) => {
        if (!(e instanceof ORPCError)) return String(e);
        const detail: { reason?: string } | undefined = e.data;
        return detail?.reason ?? e.code;
      },
    );
  const byPerson = (a: string[], b: string[]) => a.join().localeCompare(b.join());
  const give = (who: PersonId, reason: string, studentId = child, day = date) =>
    as(who).attendance.giveReason({ studentId, date: day, reason });
  const mine = (who: PersonId, studentId = child) => as(who).attendance.myAbsence({ studentId });
  /** The office's word on the day. */
  const setDay = async (status: AttendanceStatus, reason = "Set by a test") => {
    const [now] = await db()
      .select()
      .from(t().attendanceMark)
      .where(eq(t().attendanceMark.id, `${child}:day:${date}`));
    const day = { studentId: child, date, sectionId: null };
    await as(DEMO.office).attendance.correct({ ...day, status, was: now?.status ?? null, reason });
  };
  /** What a class says, with the daily register following its first class, as `take` leaves it. */
  const take = (sectionId: SectionId, status: AttendanceStatus) =>
    as(DEMO.principal).attendance.take({
      sectionId,
      date,
      entries: [{ studentId: child, status }],
    });
  const stored = async () =>
    (await db().select().from(t().absenceReason))
      .map((r) => [r.guardianId, r.reason])
      .toSorted(byPerson);
  /** What the office's Home says about the child, wherever it lists them. */
  const officeSees = async (who = DEMO.office) => {
    const { absences, alsoGiven } = await as(who).attendance.absencesToday();
    const row = [...absences, ...alsoGiven].find((a) => a.student.id === child);
    return row && row.given.map((g) => [g.by.id, g.reason]).toSorted(byPerson);
  };
  const apart = (on: boolean) =>
    db()
      .update(t().guardianship)
      .set({ separateHousehold: on })
      .where(and(eq(t().guardianship.guardianId, father), eq(t().guardianship.studentId, child)));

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
        enqueue: async (batch) => void queued.push(...batch),
        email: async () => {},
        signInLink: async () => "link",
      }),
    );
    const { seed } = await import("./db/seed.ts");
    data = await seed({ hostname: "localhost", databaseUrl: dbs.url("school") });
    classes = data.sections.filter((s) => s.studentIds.includes(child)).map((s) => s.id);
    await db()
      .insert(t().person)
      .values({
        id: officeParent,
        schoolId: data.school.id,
        givenName: "Hana",
        familyName: "Officeparent",
        roles: ["parent", "admin"],
        email: "hana@example.com",
      });
    await as(DEMO.principal).core.giveRole({
      personId: officeParent,
      roleId: "role-office",
      scope: { kind: "school" },
    });
    await db().insert(t().guardianship).values({
      id: "guardianship-769",
      schoolId: data.school.id,
      guardianId: officeParent,
      studentId: child,
      seesGrades: true,
      receivesNotices: false,
      canPickUp: true,
      separateHousehold: true,
    });
  }, 120_000);

  beforeEach(async () => {
    clock.setNow(FAKE_SCHOOL_NOW);
    await db().delete(t().absenceReason);
    await db()
      .delete(t().attendanceMark)
      .where(and(eq(t().attendanceMark.studentId, child), eq(t().attendanceMark.date, date)));
    await apart(false);
    await take(classes[0]!, "absent");
    queued.length = 0;
  });

  afterAll(async () => {
    clock.setNow(undefined);
    await index.closeAll();
    await dbs.drop();
  }, 60_000);

  it("only a guardian who may see the child's attendance gives a reason, whatever else they are", async () => {
    const otherParent = data.guardianships.find((g) => ![mother, father].includes(g.guardianId))!;
    const teacher = data.sections.find((s) => s.id === classes[0])!.teacherIds[0]!;
    const answers: [string, PersonId, string][] = [
      ["mother", mother, "ok"],
      ["father", father, "ok"],
      ["a parent who works in the office", officeParent, "ok"],
      ["another child's parent", otherParent.guardianId, "FORBIDDEN"],
      ["the child", child, "FORBIDDEN"],
      ["another student", DEMO.student612, "FORBIDDEN"],
      ["the child's teacher", teacher, "FORBIDDEN"],
      ["the office", DEMO.office, "FORBIDDEN"],
      ["the principal", DEMO.principal, "FORBIDDEN"],
      ["billing", DEMO.billing, "FORBIDDEN"],
      ["staff with no role", DEMO.newStaff, "FORBIDDEN"],
    ];
    for (const [name, who, answer] of answers) {
      expect([name, await code(mine(who))]).toEqual([name, answer]);
      expect([name, await code(give(who, `From ${name}`))]).toEqual([name, answer]);
    }
    expect(await code(as().attendance.giveReason({ studentId: child, date, reason: "x" }))).toBe(
      "UNAUTHORIZED",
    );
    expect(await stored()).toHaveLength(3);
    // Someone else's child, though this parent has an absent child too.
    const stranger = data.people.find(
      (p) =>
        p.roles.includes("student") &&
        !data.guardianships.some((g) => g.guardianId === mother && g.studentId === p.id),
    )!;
    expect(await code(give(mother, "Sick", stranger.id))).toBe("FORBIDDEN");
    for (const bad of ["", "   ", "x".repeat(201)])
      expect(await code(give(mother, bad))).toBe("BAD_REQUEST");
  });

  it("a link removed a moment ago refuses the reason, also while the removal is being saved", async () => {
    const g = t().guardianship;
    const link = and(eq(g.guardianId, father), eq(g.studentId, child));
    const [row] = await db().select().from(g).where(link);
    let sending: Promise<string> | undefined;
    await db().transaction(async (tx) => {
      await tx.delete(g).where(link);
      sending = code(give(father, "Sick"));
      // It waits for the removal rather than reading the link as it was.
      await expect
        .poll(async () => {
          const locks = await db().execute<{ n: number }>(
            sql`select count(distinct pid)::int as n from pg_locks where not granted and pid in (select pid from pg_stat_activity where datname = current_database())`,
          );
          return locks.rows[0]!.n;
        })
        .toBeGreaterThan(0);
    });
    expect(await sending).toBe("FORBIDDEN");
    expect(await stored()).toEqual([]);
    await db().insert(g).values(row!);
  });

  it("a child who left the school is asked for nothing", async () => {
    const p = t().person;
    await db().update(p).set({ leftOn: date }).where(eq(p.id, child));
    expect(await code(mine(mother))).toBe("FORBIDDEN");
    expect(await code(give(mother, "Sick"))).toBe("FORBIDDEN");
    await db().update(p).set({ leftOn: null }).where(eq(p.id, child));
  });

  it("survives every correction of the mark and never changes it, nor whether it is excused", async () => {
    const marks = () =>
      db()
        .select()
        .from(t().attendanceMark)
        .where(and(eq(t().attendanceMark.studentId, child), eq(t().attendanceMark.date, date)))
        .orderBy(t().attendanceMark.id);
    const before = await marks();
    await give(mother, "Sick");
    expect(await marks()).toEqual(before);
    const kept = { mine: "Sick" };

    // The teacher corrects absent to late, to present, and to absent again.
    await take(classes[0]!, "tardy");
    expect(await mine(mother)).toMatchObject({ status: "tardy", ...kept });
    expect(await officeSees()).toEqual([[mother, "Sick"]]);
    await take(classes[0]!, "present");
    expect(await mine(mother)).toMatchObject({ status: null, ...kept });
    expect(await officeSees()).toBeUndefined();
    expect(await code(give(mother, "Not needed"))).toBe("notMarkedAway");
    await take(classes[0]!, "absent");
    expect(await mine(mother)).toMatchObject({ status: "absent", ...kept });

    // The office writes its own reason: both stay, each with who said it.
    await setDay("absent", "Flu, by phone");
    const { absences } = await as(DEMO.office).attendance.absencesToday();
    const row = absences.find((a) => a.student.id === child)!;
    expect(row.record.reason).toBe("Flu, by phone");
    expect(row.given).toEqual([
      expect.objectContaining({ reason: "Sick", at: "2026-12-09T10:00:00" }),
    ]);
    // The parent may still correct their own words; the office's stay.
    await give(mother, "A cold");
    expect(await officeSees()).toEqual([[mother, "A cold"]]);
    expect((await marks()).find((m) => m.sectionId === null)?.reason).toBe("Flu, by phone");
    // Only the office excuses, and then nothing is asked.
    await setDay("excused", "Accepted");
    expect(await mine(mother)).toMatchObject({ status: null, mine: "A cold" });
  });

  it("asks once a day, whichever class marked the child, and not after the office has a reason", async () => {
    await take(classes[0]!, "present");
    expect(await mine(mother)).toMatchObject({ status: null });
    // Here first, then missed a later class: the family was told, so they can say why.
    await take(classes[1]!, "absent");
    expect(await mine(mother)).toMatchObject({ status: "absent", mine: null });
    await take(classes[2]!, "tardy");
    await give(mother, "Appointment");
    expect(await stored()).toEqual([[mother, "Appointment"]]);
    const { absences, alsoGiven } = await as(DEMO.office).attendance.absencesToday();
    expect(absences.some((a) => a.student.id === child)).toBe(false);
    expect(alsoGiven.find((a) => a.student.id === child)).toMatchObject({
      record: { sectionId: classes[1], status: "absent" },
      given: [{ reason: "Appointment" }],
    });
    // The office says the child was here all day: nothing is left to explain.
    await setDay("present");
    expect(await mine(mother)).toMatchObject({ status: null });
    await setDay("absent", "Known");
    expect(await mine(father)).toMatchObject({ status: "absent", mine: null, officeKnows: true });
  });

  it("two guardians at once both keep their words; one guardian's sends each log what they replaced", async () => {
    await Promise.all([give(mother, "Sick"), give(father, "Family travel")]);
    const both = [
      [father, "Family travel"],
      [mother, "Sick"],
    ].toSorted(byPerson);
    expect(await stored()).toEqual(both);
    expect(await officeSees()).toEqual(both);

    const words = ["one", "two", "three", "four"];
    await Promise.all(words.map((w) => give(mother, w)));
    // Sent again unchanged (a double tap, a lost answer): no second entry.
    const last = (await mine(mother)).mine!;
    await give(mother, last);
    const a = t().auditEntry;
    const log = await db()
      .select()
      .from(a)
      .where(
        and(eq(a.action, "absenceReason.given"), eq(a.actorId, mother), eq(a.subjectId, child)),
      );
    const mineNow = log.map((e) => e.details).filter((d) => words.includes(String(d["after"])));
    expect(mineNow).toHaveLength(words.length);
    // Each replaced a different one, so nothing was lost between them.
    expect(new Set(mineNow.map((d) => d["before"])).size).toBe(words.length);
    expect(mineNow.filter((d) => d["before"] === last)).toEqual([]);
  });

  it("shows the other parent's words in one home, and never that they exist in another", async () => {
    await give(father, "Court date");
    expect((await mine(mother)).household).toEqual([
      expect.objectContaining({
        by: expect.objectContaining({ id: father }),
        reason: "Court date",
      }),
    ]);
    await apart(true);
    const alone = await mine(mother);
    expect(alone).toMatchObject({
      status: "absent",
      mine: null,
      household: [],
      officeKnows: false,
    });
    // The office repeats one parent's words: the other home learns only that the office knows.
    await setDay("absent", "Father: court date");
    const told = JSON.stringify([
      await mine(mother),
      await as(mother).attendance.forStudent({ studentId: child }),
      await as(child).attendance.forStudent({ studentId: child }),
    ]);
    expect(told).not.toMatch(/court|guardian-1\b/i);
    expect(told).toContain('"officeKnows":true');
    // Nor does a parent who works in the office read it there, in the log or in the register.
    expect(await officeSees()).toEqual([[father, "Court date"]]);
    expect(await officeSees(officeParent)).toEqual([]);
    const register = async (who: PersonId) =>
      (await as(who).attendance.register({ from: date, to: date })).find(
        (r) => r.student.id === child,
      )?.familyReasons;
    expect(await register(DEMO.office)).toEqual(["Court date"]);
    expect(await register(officeParent)).toEqual([]);
  });

  it("a guardian the office stopped messages with still gives a reason, and stays apart", async () => {
    const f = { studentId: child, guardianId: father, reason: "Order on file" };
    await as(DEMO.office).students.setNoContact({ ...f, on: true, was: null });
    await give(father, "Sick");
    expect(await officeSees()).toEqual([[father, "Sick"]]);
    expect((await mine(mother)).household).toEqual([]);
    await give(mother, "A cold");
    expect((await mine(father)).household).toEqual([]);
    await as(DEMO.office).students.setNoContact({ ...f, on: false, was: "Order on file" });
  });

  it("belongs to the school's own day: refused once it is over there, and asked afresh the next", async () => {
    // 11:59 pm in New York is already tomorrow in UTC.
    clock.setNow("2026-12-10T04:59:00Z");
    await give(mother, "Sick");
    clock.setNow("2026-12-10T05:00:00Z");
    expect(await code(give(mother, "Too late"))).toBe("absenceDayOver");
    expect(await stored()).toEqual([[mother, "Sick"]]);
    expect(await mine(mother)).toMatchObject({ date: "2026-12-10", status: null, mine: null });
    expect(await code(give(mother, "Early", child, "2026-12-11"))).toBe("absenceDayOver");
    // The office finds yesterday's in the register.
    const [row] = (await as(DEMO.office).attendance.register({ from: date, to: date })).filter(
      (r) => r.student.id === child,
    );
    expect(row?.familyReasons).toEqual(["Sick"]);
  });

  it("the school sets the ready-made reasons, and a reason given keeps its words", async () => {
    const principal = as(DEMO.principal);
    expect((await mine(mother)).choices).toEqual([...DEFAULT_ABSENCE_REASONS]);
    await give(mother, "Appointment");
    const next = ["Sick", "Doctor or dentist"];
    for (const who of [DEMO.office, DEMO.teacher, mother]) {
      expect(await code(as(who).attendance.setReasonChoices({ choices: next }))).toBe("FORBIDDEN");
      expect(await code(as(who).attendance.reasonChoices())).toBe("FORBIDDEN");
    }
    for (const choices of [["Sick", "sick"], [""], ["x".repeat(41)], Array(9).fill("x")])
      expect(await code(principal.attendance.setReasonChoices({ choices }))).toBe("BAD_REQUEST");
    await principal.attendance.setReasonChoices({ choices: next });
    expect(await mine(mother)).toMatchObject({ choices: next, mine: "Appointment" });
    await principal.attendance.setReasonChoices({ choices: [] });
    expect(await mine(mother)).toMatchObject({ choices: [], mine: "Appointment" });
    await principal.attendance.setReasonChoices({ choices: [...DEFAULT_ABSENCE_REASONS] });
  });

  it("goes into no notice, webhook, search or saved answer, and into the export as privacy allows", async () => {
    const secret = "Zanzibar";
    await as(mother, { "idempotency-key": "769-reason" }).attendance.giveReason({
      studentId: child,
      date,
      reason: secret,
    });
    expect(queued).toEqual([]);
    const s = t();
    for (const table of [s.notice, s.webhookDelivery, s.idempotentRequest, s.message])
      expect(JSON.stringify(await db().select().from(table))).not.toContain(secret);
    for (const who of [DEMO.office, DEMO.principal, mother])
      expect(JSON.stringify(await as(who).core.find({ query: secret }))).not.toContain(child);

    const files = await as(DEMO.principal).exports.full();
    expect(files["absence_reason.json"]).toContain(secret);
    expect(files["audit_entry.json"]).toContain(secret);
    // The same export by the child's other parent, who works there, holds none of it.
    await as(DEMO.principal).core.giveRole({
      personId: officeParent,
      roleId: "role-principal",
      scope: { kind: "school" },
    });
    const own = serverAs(() => app)(officeParent);
    await own.attendance.giveReason({ studentId: child, date, reason: "My own words" });
    const theirs = await own.exports.full();
    expect(theirs["absence_reason.json"]).toContain("My own words");
    expect(JSON.stringify(theirs)).not.toContain(secret);
    const audit = await import("./audit.ts");
    const [me] = await db()
      .select()
      .from(s.person)
      .where(inArray(s.person.id, [officeParent]));
    const { withAccess } = await import("./access.ts");
    const [viewer] = await withAccess(db(), [me!]);
    const log = JSON.stringify(await audit.read(db(), viewer!, ["absenceReason.given"]));
    expect(log).toContain("My own words");
    expect(log).not.toContain(secret);
  });
});
