// Teacher Home (issue 766) and a parent's (issue 768), each in one call.
import { CONFERENCE_EVENT, PersonId, type ParentHomeData } from "@school-os/contract";
import { DEMO } from "@school-os/fake-data";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { describePostgres } from "./testing.ts";
import { FAKE_SCHOOL_NOW, serverAs, suiteDatabases } from "./test-databases.ts";

describePostgres("Home in one call", () => {
  const dbs = suiteDatabases("home");
  let app: typeof import("./app.ts").app;
  let index: typeof import("./db/index.ts");
  const as = serverAs(() => app);

  beforeAll(async () => {
    process.env["CONTROL_DATABASE_URL"] = dbs.url("control");
    (await import("./clock.ts")).setNow(FAKE_SCHOOL_NOW);
    index = await import("./db/index.ts");
    ({ app } = await import("./app.ts"));
    const { seed } = await import("./db/seed.ts");
    await seed({ databaseUrl: dbs.url("school") });
  }, 120_000);
  afterAll(async () => {
    await index.closeAll();
    await dbs.drop();
  }, 60000);

  const registerOf = async (sectionId: string) => {
    const { meetings } = await as(DEMO.teacher).home.teacher();
    return meetings.flatMap((m) =>
      m.kind === "class" && m.section.id === sectionId ? [m.register] : [],
    )[0];
  };

  it("counts a register as taken once every student has a mark, and lists the groups they run", async () => {
    const teacher = as(DEMO.teacher);
    const { meetings, now } = await teacher.home.teacher();
    expect(now).toMatch(/^2026-12-09T\d\d:\d\d:\d\d$/);
    expect(meetings.some((m) => m.kind === "group" && m.title.startsWith("Soccer team"))).toBe(
      true,
    );
    // The seeded school has already taken the day's first two registers.
    const first = meetings.find((m) => m.kind === "class" && m.register === "missing");
    if (first?.kind !== "class") throw new Error("Expected a class without a register");
    const sectionId = first.section.id;
    expect(await registerOf(sectionId)).toBe("missing");
    const { entries, date } = await teacher.attendance.sectionToday({ sectionId });
    await teacher.attendance.take({
      sectionId,
      date,
      entries: entries.map((e) => ({ studentId: e.student.id, status: "present" })),
    });
    expect(await registerOf(sectionId)).toBe("taken");
  });

  it("gives unread family conversations and what needs them in Staff Hub, and nothing else", async () => {
    const { messages } = await as(DEMO.teacher).home.teacher();
    const families = messages.filter((m) => m.kind === "family");
    expect(families.length).toBeGreaterThan(0);
    const threads = await as(DEMO.teacher).messaging.threads();
    expect(families.map((m) => m.threadId)).toEqual(
      threads.filter((th) => th.unread && !th.archived).map((th) => th.id),
    );
    expect(families.every((m) => m.role === "parent")).toBe(true);
    expect(families.find((m) => m.from.givenName === "Elif")?.about?.givenName).toBe("Mariam");
    const topics = messages.flatMap((m) => (m.kind === "staffHub" ? [m.topicId] : []));
    // A mention, a direct message and a reply to their own conversation; the same as Staff Hub.
    expect(topics).toEqual(
      expect.arrayContaining(["demo-tests-six", "demo-chat-elif", "demo-math-january"]),
    );
    expect(topics).toEqual((await as(DEMO.teacher).staffHub.front()).items.map((i) => i.topicId));
  });

  it("gives a family conversation only to the staff who take part in it", async () => {
    const familiesOf = async (id: PersonId) =>
      (await as(id).home.teacher()).messages.flatMap((m) =>
        m.kind === "family" ? [m.threadId] : [],
      );
    const mine = await familiesOf(DEMO.teacher);
    expect(mine.length).toBeGreaterThan(0);
    const others = await familiesOf(DEMO.homeroomTeacher);
    expect(others.filter((id) => mine.includes(id))).toEqual([]);
  });

  it("shows the words of a message forwarded to them", async () => {
    const { hubMessage } = index.schoolSchema;
    const db = index.schoolDb(dbs.url("school"));
    const inTopic = async (topicId: string) =>
      (await db.select().from(hubMessage).where(eq(hubMessage.topicId, topicId))).filter(
        (m) => m.senderId !== DEMO.teacher && m.body,
      )[0]!;
    const source = await inTopic("demo-tests-six");
    const { senderId } = await inTopic("demo-chat-elif");
    await db.insert(hubMessage).values({
      id: "home-forward",
      clientId: "home-forward",
      topicId: "demo-chat-elif",
      senderId,
      authorId: source.authorId,
      body: "",
      forwardedFrom: source.id,
      sentAt: source.sentAt,
    });
    const { messages } = await as(DEMO.teacher).home.teacher();
    const row = messages.find((m) => m.kind === "staffHub" && m.messageId === "home-forward");
    expect(row?.excerpt).toBeTruthy();
  });

  it("shows the same rows as Staff Hub when the writer has left the staff list (issue 848)", async () => {
    const teacher = as(DEMO.teacher);
    const before = (await teacher.staffHub.front()).items;
    const { person } = index.schoolSchema;
    const db = index.schoolDb(dbs.url("school"));
    const writer = before[0]!.authorId;
    await db.update(person).set({ disabled: true }).where(eq(person.id, writer));
    const rows = (await teacher.staffHub.front()).items;
    expect(rows.map((i) => i.authorId)).toContain(writer);
    const home = (await teacher.home.teacher()).messages.filter((m) => m.kind === "staffHub");
    expect(home.map((m) => m.topicId)).toEqual(rows.map((i) => i.topicId));
    // Named no further than Staff Hub names them.
    expect(home.find((m) => m.messageId === before[0]!.messageId)?.from).toBeUndefined();
    await db.update(person).set({ disabled: false }).where(eq(person.id, writer));
  });

  it("keeps to their own classes for a teacher whose staff role shows every class", async () => {
    await as(DEMO.principal).core.giveRole({
      roleId: "role-office",
      personId: DEMO.teacher,
      scope: { kind: "school" },
    });
    const teacher = as(DEMO.teacher);
    const everyClass = await teacher.core.sections({});
    expect(everyClass.some((s) => !s.teacherIds.includes(DEMO.teacher))).toBe(true);
    const { meetings } = await teacher.home.teacher();
    const classes = meetings.flatMap((m) => (m.kind === "class" ? [m.section] : []));
    expect(classes.length).toBeGreaterThan(0);
    expect(classes.every((s) => s.teacherIds.includes(DEMO.teacher))).toBe(true);
  });

  const MARYAM = DEMO.studentK5;
  const RAHMAN = DEMO.student612;
  const parentHome = () => as(DEMO.parent).home.parent();
  const childIn = (home: ParentHomeData, id: string) => {
    const child = home.children.find((c) => c.studentId === id);
    if (!child) throw new Error(`Expected ${id} on this parent's Home`);
    return child;
  };

  it("gives a parent every child, as the screens it links to show them", async () => {
    const parent = as(DEMO.parent);
    const home = await parent.home.parent();
    const { students, today } = await parent.core.me();
    expect(home.children.map((c) => c.studentId).toSorted()).toEqual(
      students.map((s) => s.id).toSorted(),
    );
    for (const { id: studentId } of students) {
      const child = childIn(home, studentId);
      const [todo, grades, attendance] = await Promise.all([
        parent.assignments.todo({ studentId }),
        parent.gradebook.studentGrades({ studentId }),
        parent.attendance.forStudent({ studentId }),
      ]);
      expect(child.attendance).toEqual(attendance.summary);
      expect(child.work?.missing.map((m) => [m.sectionId, m.count])).toEqual(
        grades.filter((g) => g.missingCount > 0).map((g) => [g.section.id, g.missingCount]),
      );
      const due = child.work?.due.map((d) => d.lineItem) ?? [];
      expect(due.length).toBeGreaterThan(0);
      for (const item of due) {
        expect(todo.map((x) => x.lineItem.id)).toContain(item.id);
        expect(item.dueAt >= today && item.dueAt.slice(0, 10) <= "2026-12-16").toBe(true);
      }
      expect([...new Set(grades.flatMap((g) => g.letter ?? []))].toSorted()).toEqual(
        child.work?.letters.toSorted(),
      );
    }
    expect(childIn(home, MARYAM).absence?.status).toBe("absent");
    expect(childIn(home, RAHMAN).absence?.status ?? null).toBeNull();
    // Theirs alone, and the school's for all three.
    const event = (title: string) => home.events.find((e) => e.event.title.startsWith(title));
    expect(event("Reading intervention")?.studentIds).toEqual([MARYAM]);
    expect(event("Soccer team")?.studentIds).toEqual([RAHMAN]);
    expect(event("Parent–teacher conferences")?.studentIds).toHaveLength(3);
    expect(home.events.some((e) => e.event.workKind)).toBe(false);
  });

  it("names every child of theirs that an unread message is about, and knows the office's", async () => {
    const { messages } = await parentHome();
    expect(messages.find((m) => m.threadId === "thread-office-absence")).toMatchObject({
      studentIds: [MARYAM],
      officeToday: true,
    });
    expect(messages.find((m) => m.threadId === "thread-missing-work")).toMatchObject({
      studentIds: [RAHMAN],
      officeToday: false,
    });
    const { messageThread: th } = index.schoolSchema;
    const db = index.schoolDb(dbs.url("school"));
    const shared = async (otherStudentIds: PersonId[]) => {
      await db.update(th).set({ otherStudentIds }).where(eq(th.id, "thread-missing-work"));
      return (await parentHome()).messages.find((m) => m.threadId === "thread-missing-work");
    };
    expect((await shared([MARYAM]))?.studentIds.toSorted()).toEqual([MARYAM, RAHMAN].toSorted());
    await shared([]);
  });

  it("asks for a conference until that child has one", async () => {
    const parent = as(DEMO.parent);
    const waiting = async () =>
      (await parentHome()).children.filter((c) => c.conferencesFrom).map((c) => c.studentId);
    expect(await waiting()).toEqual([RAHMAN, DEMO.studentHigh]);
    const slot = (await parent.conferences.list()).find((s) => !s.booking)!;
    await parent.conferences.book({ slotId: slot.id, studentId: RAHMAN });
    const home = await parentHome();
    expect(childIn(home, RAHMAN)).not.toHaveProperty("conferencesFrom");
    expect(childIn(home, DEMO.studentHigh).conferencesFrom).toBeDefined();
    // The booked time is about the child it is for.
    expect(home.events.find((e) => e.event.id === `${CONFERENCE_EVENT}${slot.id}`)).toMatchObject({
      studentIds: [RAHMAN],
    });
    await parent.conferences.cancel({ slotId: slot.id });
    expect(await waiting()).toEqual([RAHMAN, DEMO.studentHigh]);
    // A child who has changed class keeps a booking with a teacher who no longer teaches them.
    const { conferenceSlot } = index.schoolSchema;
    await index
      .schoolDb(dbs.url("school"))
      .insert(conferenceSlot)
      .values({
        id: "conference-old-teacher",
        schoolId: slot.schoolId,
        teacherId: PersonId.parse("staff-homeroom-3"),
        studentId: DEMO.studentHigh,
        startsAt: "2026-12-10T13:00:00",
        endsAt: "2026-12-10T13:15:00",
      });
    expect((await parent.conferences.list()).some((s) => s.id === "conference-old-teacher")).toBe(
      false,
    );
    expect(
      (await parentHome()).events.find((e) => e.event.id.endsWith("conference-old-teacher")),
    ).toMatchObject({ studentIds: [DEMO.studentHigh] });
    await index
      .schoolDb(dbs.url("school"))
      .delete(conferenceSlot)
      .where(eq(conferenceSlot.id, "conference-old-teacher"));
    // Once it was held, the days of conferences still to come ask for no second one.
    await index.schoolDb(dbs.url("school")).insert(conferenceSlot).values({
      id: "conference-held",
      schoolId: slot.schoolId,
      teacherId: slot.teacherId,
      studentId: RAHMAN,
      startsAt: "2026-12-08T13:00:00",
      endsAt: "2026-12-08T13:15:00",
    });
    expect(await waiting()).toEqual([DEMO.studentHigh]);
  });

  it("leaves a child's work and grades out for a guardian who may not see them", async () => {
    const { guardianship: g } = index.schoolSchema;
    const db = index.schoolDb(dbs.url("school"));
    const about = and(eq(g.guardianId, DEMO.parent), eq(g.studentId, RAHMAN));
    await db.update(g).set({ seesGrades: false }).where(about);
    const home = await parentHome();
    await db.update(g).set({ seesGrades: true }).where(about);
    expect(childIn(home, RAHMAN)).not.toHaveProperty("work");
    expect(childIn(home, RAHMAN).attendance).toBeDefined();
    expect(childIn(home, MARYAM).work).toBeDefined();
    const sections = await as(DEMO.principal).core.sections({ studentId: RAHMAN });
    const his = new Set<string>(sections.map((s) => s.id));
    expect(home.children.some((c) => c.work?.due.some((d) => his.has(d.section.id)))).toBe(false);
  });

  it("asks nothing about a child who has left", async () => {
    const { person } = index.schoolSchema;
    const db = index.schoolDb(dbs.url("school"));
    const leftOn = (on: string | null) =>
      db.update(person).set({ leftOn: on }).where(eq(person.id, MARYAM));
    await leftOn("2026-12-01");
    const child = childIn(await parentHome(), MARYAM);
    await leftOn(null);
    expect(child).not.toHaveProperty("absence");
    expect(child).not.toHaveProperty("conferencesFrom");
    expect(child.work).toMatchObject({ missing: [], due: [] });
  });

  it("is for parents only", async () => {
    await expect(as(DEMO.studentHigh).home.parent()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(as(DEMO.office).home.parent()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
