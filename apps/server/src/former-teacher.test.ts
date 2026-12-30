// Needs PostgreSQL: set CONTROL_DATABASE_URL (CI does). Issue 1089: someone whose teacher role the
// principal took has no class any more, whatever other role they hold. The class list keeps naming
// them, so giving the role back brings the classes back.
import { ORPCError } from "@orpc/server";
import type { PersonId, SectionId } from "@school-os/contract";
import { DEMO, generateDataset } from "@school-os/fake-data";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { describePostgres } from "./testing.ts";
import { FAKE_SCHOOL_NOW, serverAs, suiteDatabases } from "./test-databases.ts";

const TODAY = "2026-12-09";

describePostgres("a former teacher (issue 1089)", () => {
  let app: typeof import("./app.ts").app;
  let index: typeof import("./db/index.ts");
  const dbs = suiteDatabases("former_teacher");
  const data = generateDataset();

  beforeAll(async () => {
    process.env["CONTROL_DATABASE_URL"] = dbs.url("control");
    (await import("./clock.ts")).setNow(FAKE_SCHOOL_NOW);
    index = await import("./db/index.ts");
    app = (await import("./app.ts")).app;
    const { seed } = await import("./db/seed.ts");
    await seed({ hostname: "localhost", databaseUrl: dbs.url("a") });
  }, 120_000);

  afterAll(async () => {
    await index.closeAll();
    await dbs.drop();
  }, 60_000);

  const as = serverAs(() => app);
  const db = () => index.schoolDb(dbs.url("a"));
  const code = (p: Promise<unknown>) =>
    p.then(
      () => "ok",
      (e: unknown) => (e instanceof ORPCError ? e.code : String(e)),
    );

  /** A class this person teaches, with a student who isn't their child, and one they don't teach. */
  const classesOf = (id: PersonId) => {
    const kids = data.guardianships.filter((g) => g.guardianId === id).map((g) => g.studentId);
    const stranger = (s: (typeof data.sections)[number]) =>
      s.studentIds.find((x) => !kids.includes(x));
    const own = data.sections.find((s) => s.teacherIds.includes(id) && stranger(s))!;
    const other = data.sections.find((s) => !s.teacherIds.includes(id) && stranger(s))!;
    return { own, other, student: stranger(own)! };
  };

  /** A class notice this person posted while they could. */
  const ownNotice = async (authorId: PersonId, sectionId: SectionId) => {
    const t = index.schoolSchema.announcement;
    const [some] = await db().select().from(t).limit(1);
    const id = crypto.randomUUID();
    await db()
      .insert(t)
      .values({
        id,
        schoolId: some!.schoolId,
        authorId,
        audience: { scope: "section", sectionId },
        title: "Mine",
        body: "Old text.",
        publishedAt: FAKE_SCHOOL_NOW,
        urgent: false,
      });
    return id;
  };

  /** What this person gets of a class, asked of the server as the app would. */
  const access = async (id: PersonId, sectionId: SectionId, studentId: PersonId, news: string) => {
    const me = as(id);
    const own = await ownNotice(id, sectionId);
    const [item] = data.lineItems.filter((x) => x.sectionId === sectionId);
    return {
      grades: await code(me.gradebook.section({ sectionId })),
      studentGrades: await code(me.gradebook.studentGrades({ studentId })),
      assignment: await code(me.assignments.queue({ assignmentId: item!.id })),
      roster: await code(me.core.roster({ sectionId })),
      discussions: await code(me.discussions.list({ sectionId })),
      units: await code(me.units.list({ sectionId })),
      news: (await me.announcements.list({})).some((a) => a.id === news),
      finalGrade: await code(me.gradebook.setFinalGrade({ sectionId, studentId, percent: 91 })),
      post: await code(
        me.announcements.create({
          audience: { scope: "section", sectionId },
          title: "From the class",
          body: "Bring a pencil.",
        }),
      ),
      editOwnPost: await code(
        me.announcements.update({
          id: own,
          title: "New",
          body: "New text.",
        }),
      ),
      deleteOwnPost: await code(me.announcements.delete({ id: own })),
      calendar: (await me.calendar.sections()).some((s) => s.id === sectionId),
    };
  };
  const everything = {
    grades: "ok",
    studentGrades: "ok",
    assignment: "ok",
    roster: "ok",
    discussions: "ok",
    units: "ok",
    news: true,
    finalGrade: "ok",
    post: "ok",
    editOwnPost: "ok",
    deleteOwnPost: "ok",
    calendar: true,
  };
  const nothing = {
    ...Object.fromEntries(Object.keys(everything).map((k) => [k, "FORBIDDEN"])),
    news: false,
    calendar: false,
  };

  const notice = async (sectionId: SectionId) =>
    (
      await as(DEMO.principal).announcements.create({
        audience: { scope: "section", sectionId },
        title: "Class news",
        body: "A trip on Friday.",
      })
    ).id;
  /** Left with no role at all, they would be refused everything anyway. */
  const makeParentToo = (personId: PersonId) =>
    db()
      .update(index.schoolSchema.person)
      .set({ roles: ["teacher", "parent"] })
      .where(eq(index.schoolSchema.person.id, personId));
  const setTeacher = (personId: PersonId, teacher: boolean) =>
    as(DEMO.principal).core.setTeacher({ personId, teacher });

  it("a parent who no longer teaches gets nothing of the class", async () => {
    const id = DEMO.homeroomTeacher;
    const { own, student } = classesOf(id);
    const news = await notice(own.id);
    await makeParentToo(id);
    expect(await access(id, own.id, student, news)).toEqual(everything);
    await setTeacher(id, false);
    expect(await access(id, own.id, student, news)).toEqual(nothing);
  });

  it("keeps, for a parent who taught their own child, only what any parent gets", async () => {
    const id = DEMO.teacherParent;
    const { own, student } = classesOf(id);
    const news = await notice(own.id);
    expect(await access(id, own.id, student, news)).toEqual(everything);
    await setTeacher(id, false);
    const child = data.guardianships
      .filter((g) => g.guardianId === id)
      .map((g) => g.studentId)
      .find((x) => own.studentIds.includes(x))!;
    expect(await access(id, own.id, student, news)).toEqual({
      ...nothing,
      units: "ok",
      news: true,
      calendar: true,
    });
    expect(await code(as(id).gradebook.studentGrades({ studentId: child }))).toBe("ok");
  });

  it("billing and office staff who no longer teach keep only what their staff role allows", async () => {
    const id = DEMO.teacher;
    const { own, student } = classesOf(id);
    const news = await notice(own.id);
    const principal = as(DEMO.principal);
    const scope = { kind: "school" as const };
    await principal.core.giveRole({ personId: id, roleId: "role-billing", scope });
    expect(await access(id, own.id, student, news)).toEqual(everything);
    await setTeacher(id, false);
    // Billing reads every notice, but no class.
    expect(await access(id, own.id, student, news)).toEqual({ ...nothing, news: true });
    expect(await access(DEMO.billing, own.id, student, news)).toEqual({ ...nothing, news: true });

    await principal.core.giveRole({ personId: id, roleId: "role-office", scope });
    const office = await access(DEMO.office, own.id, student, news);
    expect(office.finalGrade).toBe("FORBIDDEN");
    expect(await access(id, own.id, student, news)).toEqual(office);
    await principal.core.takeRole({ personId: id, roleId: "role-office" });
    await principal.core.takeRole({ personId: id, roleId: "role-billing" });

    await setTeacher(id, true);
    expect(await access(id, own.id, student, news)).toEqual(everything);
  });

  it("a substitute keeps a covered class only while they are a teacher", async () => {
    const id = DEMO.homeroomTeacher;
    const { other } = classesOf(id);
    await makeParentToo(id);
    const sectionId = other.id;
    await as(DEMO.principal).core.grantCover({
      sectionId,
      teacherId: id,
      startsOn: TODAY,
      endsOn: TODAY,
    });
    const covers = async () => [
      await code(as(id).core.roster({ sectionId })),
      await code(
        as(id).attendance.take({
          sectionId,
          date: TODAY,
          entries: [{ studentId: other.studentIds[0]!, status: "present" }],
        }),
      ),
      await code(as(id).gradebook.section({ sectionId })),
    ];
    expect(await covers()).toEqual(["ok", "ok", "FORBIDDEN"]);
    await setTeacher(id, false);
    expect(await covers()).toEqual(["FORBIDDEN", "FORBIDDEN", "FORBIDDEN"]);
  });

  it("leaves no child of theirs to the office in the class they no longer teach", async () => {
    const t = index.schoolSchema;
    const id = DEMO.teacherParent;
    const roles = (list: ("teacher" | "parent")[]) =>
      db().update(t.person).set({ roles: list }).where(eq(t.person.id, id));
    await roles(["teacher", "parent"]);
    const kids = data.guardianships.filter((g) => g.guardianId === id).map((g) => g.studentId);
    const section = data.sections.find(
      (s) =>
        s.days.includes(3) &&
        s.teacherIds.includes(id) &&
        s.studentIds.length > 1 &&
        s.studentIds.some((x) => kids.includes(x)),
    )!;
    const child = section.studentIds.find((x) => kids.includes(x))!;
    await db().delete(t.attendanceMark);
    await as(DEMO.office).attendance.take({
      sectionId: section.id,
      date: TODAY,
      entries: section.studentIds
        .filter((x) => x !== child)
        .map((studentId) => ({ studentId, status: "present" as const })),
    });
    const waiting = async () =>
      (await as(DEMO.office).attendance.absencesToday()).needsMark.map((n) => n.student.id);
    expect(await waiting()).toEqual([child]);
    // The class's teacher marks the child like any other, so its register isn't taken yet.
    await roles(["parent"]);
    expect(await waiting()).toEqual([]);
  });

  it("runs no group any more, while someone still staff does", async () => {
    const id = DEMO.homeroomTeacher;
    await makeParentToo(id);
    const reading = data.groups.find((g) => g.id === "group-reading")!;
    const week = { from: "2026-12-14", to: "2026-12-20" };
    const groupAccess = async () => {
      const [group] = (await as(id).groups.list()).groups.filter((g) => g.id === reading.id);
      return {
        students: group?.studentIds.length ?? 0,
        runs: group?.runs ?? false,
        meetings: (await as(id).calendar.events(week)).filter((e) =>
          e.id.startsWith("group-meeting-" + reading.id),
        ).length,
        callOff: await code(as(id).groups.callOffChoices({ id: reading.id })),
        attendance: await code(as(id).groups.setAttendance({ id: reading.id, on: false })),
      };
    };
    const all = { students: 4, runs: true, meetings: 2, callOff: "ok", attendance: "ok" };
    expect(await groupAccess()).toEqual(all);
    await setTeacher(id, false);
    const none = {
      students: 0,
      runs: false,
      meetings: 0,
      callOff: "NOT_FOUND",
      attendance: "FORBIDDEN",
    };
    expect(await groupAccess()).toEqual(none);

    // Named in a staff group, a parent is staff, so the group is theirs to run again.
    const team = await as(DEMO.principal).core.saveGroup({
      name: "Reading helpers",
      members: { kind: "people", personIds: [id] },
      roles: [],
    });
    expect(await groupAccess()).toEqual(all);
    await as(DEMO.principal).core.deleteGroup({ groupId: team.id });
    expect(await groupAccess()).toEqual(none);
  });

  it("sees no family's conference any more, and offers families no more times", async () => {
    const id = DEMO.homeroomTeacher;
    await makeParentToo(id);
    const { own } = classesOf(id);
    const booking = data.guardianships.find(
      (g) =>
        own.studentIds.includes(g.studentId) &&
        data.people.find((p) => p.id === g.guardianId)?.roles.join() === "parent",
    )!;
    const parent = as(booking.guardianId);
    const day = "2026-12-16";
    const slots = await as(id).conferences.offer({
      date: day,
      time: "13:00",
      minutes: 15,
      count: 2,
    });
    await parent.conferences.book({ slotId: slots[0]!.id, studentId: booking.studentId });
    const mine = async () => [
      (await as(id).conferences.list()).filter((s) => s.teacherId === id).length,
      (await as(id).calendar.events({ from: day, to: day })).filter((e) =>
        e.title.startsWith("Conference"),
      ).length,
    ];
    const offered = async () =>
      (await parent.conferences.list()).filter((s) => s.teacherId === id).map((s) => s.id);
    expect(await mine()).toEqual([2, 1]);
    expect((await offered()).sort()).toEqual(slots.map((s) => s.id).sort());
    await setTeacher(id, false);
    expect(await mine()).toEqual([0, 0]);
    expect(await code(as(id).conferences.cancel({ slotId: slots[0]!.id }))).toBe("NOT_FOUND");
    // The family keeps its own booking, to see and cancel.
    expect(await offered()).toEqual([slots[0]!.id]);
    expect(await code(parent.conferences.cancel({ slotId: slots[0]!.id }))).toBe("ok");
  });

  it("is not named among those who may change a closed quarter's grades", async () => {
    const id = DEMO.teacher;
    const { own } = classesOf(id);
    const principal = as(DEMO.principal);
    const scope = { kind: "school" as const };
    await principal.gradebook.setClosedGrades({ scores: "teachers" });
    await principal.core.giveRole({ personId: id, roleId: "role-billing", scope });
    const person = data.people.find((p) => p.id === id)!;
    const name = `${person.givenName} ${person.familyName}`;
    const names = async () =>
      (await principal.gradebook.closedAccess({ sectionId: own.id })).names.includes(name);
    expect(await names()).toBe(true);
    await setTeacher(id, false);
    expect(await names()).toBe(false);
  });
});
