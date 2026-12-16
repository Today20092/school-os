// Needs PostgreSQL: set CONTROL_DATABASE_URL (CI does). Issue 131: messages, announcements and the
// calendar with its iCal feeds (#36), served from PostgreSQL, and refusing what docs/privacy.md
// forbids. The seeded school's answers are snapshots (see server.test.ts).
import { ORPCError } from "@orpc/client";
import type { ApiClient } from "@school-os/contract";
import { DEMO } from "@school-os/fake-data";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { describePostgres } from "./testing.ts";
import { FAKE_SCHOOL_NOW, serverAs, suiteDatabases } from "./test-databases.ts";

describePostgres("communication on PostgreSQL", () => {
  let app: typeof import("./app.ts").app;
  let index: typeof import("./db/index.ts");
  let data: Awaited<ReturnType<typeof import("./db/seed.ts").seed>>;
  const dbs = suiteDatabases("comms");
  const dbUrl = dbs.url;
  const emails: { to: string; subject: string; text: string }[] = [];
  let onEmail = async () => {};
  const HOST = "localhost";

  beforeAll(async () => {
    // Its own control database, created by hand before db code reads the URL.
    // Its own control database, which seed creates through the maintenance database.
    process.env["CONTROL_DATABASE_URL"] = dbUrl("control");
    // The fake school's fixed day, so "today" and "late" don't depend on when this runs.
    (await import("./clock.ts")).setNow(FAKE_SCHOOL_NOW);
    index = await import("./db/index.ts");
    const appModule = await import("./app.ts");
    app = appModule.app;
    const { createNotifications } = await import("./notifications.ts");
    // Deliver straight away, as the job queue would, so email copies can be checked.
    const notifications = createNotifications({
      schoolFor: index.schoolById,
      enqueue: async (batch) => {
        for (const job of batch) await notifications.deliver(job);
      },
      email: async (mail) => {
        emails.push(mail);
        await onEmail();
      },
      signInLink: async () => "",
    });
    appModule.setNotifications(notifications);
    const { seed } = await import("./db/seed.ts");
    data = await seed({ hostname: HOST, databaseUrl: dbUrl("school") });
  }, 120_000);

  afterAll(async () => {
    await index.closeAll();
    await dbs.drop();
  }, 60_000);

  const as = serverAs(() => app, HOST);
  const code = (p: Promise<unknown>) =>
    p.then(
      () => "ok",
      (e: unknown) => (e instanceof ORPCError ? e.code : String(e)),
    );
  const fetchFeed = (url: string) =>
    app.fetch(new Request(url.replace(/^https?:\/\/[^/]+/, `http://${HOST}`)));

  it("serves the seeded announcements, calendar and threads before any change", async () => {
    for (const id of Object.values(DEMO).filter((p) => p !== DEMO.newStaff)) {
      const got = as(id);
      expect(await got.announcements.list({})).toMatchSnapshot(`announcements as ${id}`);
      const range = { from: "2026-11-01", to: "2027-01-31" };
      // Events at the same time come in no particular order.
      const byTime = <T extends { startsAt: string; id: string }>(es: T[]) =>
        es.toSorted((a, b) => a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id));
      expect(byTime(await got.calendar.events(range))).toMatchSnapshot(`events as ${id}`);
      const byId = <T extends { id: string }>(xs: T[]) =>
        xs.toSorted((a, b) => a.id.localeCompare(b.id));
      expect(byId(await got.calendar.sections())).toMatchSnapshot(`calendar sections as ${id}`);
      expect(await got.messaging.threads()).toMatchSnapshot(`threads as ${id}`);
      // Students with the same family name, and their guardians, come in no particular order.
      const guardiansById = (cs: Awaited<ReturnType<ApiClient["messaging"]["recipients"]>>) =>
        cs
          .toSorted((a, b) => a.section.id.localeCompare(b.section.id))
          .map((c) => ({
            ...c,
            students: c.students
              .toSorted((a, b) => a.student.id.localeCompare(b.student.id))
              .map((s) => ({ ...s, guardians: byId(s.guardians) })),
          }));
      const recipients = guardiansById(await got.messaging.recipients());
      // In full for the teacher (what a teacher sees of families); as IDs for the rest, since the
      // office's and the Principal's lists are the whole school.
      expect(
        id === DEMO.teacher
          ? recipients
          : recipients.map((c) => ({
              ...c,
              students: c.students.map((s) => [s.student.id, s.guardians.map((g) => g.id)]),
            })),
      ).toMatchSnapshot(`recipients as ${id}`);
    }
  });

  it("lets only teachers opt into other section events in the in-app calendar", async () => {
    const teacher = as(DEMO.teacher);
    const taught = new Set(
      data.sections.filter((s) => s.teacherIds.includes(DEMO.teacher)).map((s) => s.id),
    );
    const taughtGrades = new Set(
      data.sections.filter((s) => s.teacherIds.includes(DEMO.teacher)).map((s) => s.gradeLevel),
    );
    const range = { from: "2026-12-07", to: "2027-01-17" };
    const otherEvent = data.events.find((e) => {
      const { audience } = e;
      if (audience.scope !== "section") return false;
      const section = data.sections.find((s) => s.id === audience.sectionId);
      return (
        section !== undefined &&
        !taught.has(section.id) &&
        !taughtGrades.has(section.gradeLevel) &&
        e.startsAt.slice(0, 10) >= range.from &&
        e.startsAt.slice(0, 10) <= range.to
      );
    });
    if (!otherEvent) throw new Error("Expected an event in another teacher's section");

    expect((await teacher.calendar.events(range)).map((e) => e.id)).not.toContain(otherEvent.id);
    expect(
      (await teacher.calendar.events({ ...range, includeOtherSections: true })).map((e) => e.id),
    ).toContain(otherEvent.id);
    expect(
      await code(as(DEMO.parent).calendar.events({ ...range, includeOtherSections: true })),
    ).toBe("FORBIDDEN");

    const feed = await teacher.calendar.feed({ scope: "me" });
    expect(feed.ics).not.toContain(`UID:${otherEvent.id}@`);
  });

  it("delivers a class announcement to its families' inboxes and refuses other classes", async () => {
    const teacher = as(DEMO.teacher);
    const [mine] = await teacher.calendar.sections();
    const other = data.sections.find((s) => !s.teacherIds.includes(DEMO.teacher))!;
    const audience = { scope: "section" as const, sectionId: other.id };
    expect(await code(teacher.announcements.create({ title: "x", body: "y", audience }))).toBe(
      "FORBIDDEN",
    );
    expect(
      await code(
        teacher.announcements.create({
          title: "Urgent",
          body: "y",
          urgent: true,
          audience: { scope: "section", sectionId: mine!.id },
        }),
      ),
    ).toBe("FORBIDDEN");
    const card = await teacher.announcements.create({
      title: "Field trip Friday",
      body: "Bring a packed lunch.",
      audience: { scope: "section", sectionId: mine!.id },
    });
    const studentId = data.sections.find((s) => s.id === mine!.id)!.studentIds[0]!;
    const guardian = data.guardianships.find(
      (g) => g.studentId === studentId && g.receivesNotices,
    )!;
    const parent = as(guardian.guardianId);
    expect((await parent.announcements.list({})).map((a) => a.id)).toContain(card.id);
    expect((await parent.core.inbox()).map((n) => n.title)).toContain("Field trip Friday");
    const email = data.people.find((x) => x.id === guardian.guardianId)?.email;
    expect(emails.some((m) => m.to === email && m.subject.includes("Field trip Friday"))).toBe(
      true,
    );
    const classAudience = { audience: { scope: "section" as const, sectionId: mine!.id } };
    // The seeded families of the teacher's first class, less the student who moved away (issue 521).
    expect(await teacher.announcements.reach(classAudience)).toEqual({ families: 4 });
    const edited = await teacher.announcements.update({
      id: card.id,
      title: "Field trip Monday",
      body: card.body,
    });
    expect((await parent.announcements.list({})).find((a) => a.id === card.id)?.title).toBe(
      edited.title,
    );
    expect(await code(as(DEMO.parent).announcements.delete({ id: card.id }))).toBe("FORBIDDEN");
    expect(await teacher.announcements.delete({ id: card.id })).toEqual({ ok: true });
    expect((await parent.announcements.list({})).map((a) => a.id)).not.toContain(card.id);
  });

  it("starts one thread per household, so a separate-household guardian is alone with the teacher", async () => {
    const t = index.schoolSchema;
    const db = index.schoolDb(dbUrl("school"));
    const teacher = as(DEMO.teacher);
    const classes = await teacher.messaging.recipients();
    const split = await db
      .select()
      .from(t.guardianship)
      .where(eq(t.guardianship.separateHousehold, true));
    const target = classes
      .flatMap((c) => c.students.map((s) => ({ c, s })))
      .find(({ s }) => split.some((g) => g.studentId === s.student.id));
    expect(target).toBeDefined();
    const { c, s } = target!;
    const threads = await teacher.messaging.start({
      sectionId: c.section.id,
      studentIds: [s.student.id],
      subject: "Reading log",
      body: "How is reading going at home?",
    });
    const lone = split.find((g) => g.studentId === s.student.id)!.guardianId;
    const its = threads.find((th) => th.participantIds.includes(lone))!;
    expect(its.participantIds.toSorted((a, b) => a.localeCompare(b))).toEqual(
      [DEMO.teacher, lone].toSorted((a, b) => a.localeCompare(b)),
    );
    expect(threads.length).toBeGreaterThan(1);
    // The guardian is told, and replies; someone outside the thread can't even find it.
    const guardian = as(lone);
    expect((await guardian.core.inbox()).some((n) => n.title.includes("Reading log"))).toBe(true);
    const replied = await guardian.messaging.send({ threadId: its.id, body: "Going well." });
    expect(replied.messages.map((m) => m.body)).toEqual([
      "How is reading going at home?",
      "Going well.",
    ]);
    // Replies sent at the same moment all save, each with its own message.
    const burst = ["1", "2", "3", "4", "5", "6"];
    await Promise.all(
      burst.map((body, i) =>
        (i % 2 ? teacher : guardian).messaging.send({ threadId: its.id, body }),
      ),
    );
    const all = (await guardian.messaging.threads()).find((x) => x.id === its.id);
    expect(
      all?.messages
        .map((m) => m.body)
        .slice(2)
        .toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(burst);
    // From the offline queue (an idempotency key), the notice goes out once, after the reply commits.
    const committed: boolean[] = [];
    onEmail = async () => {
      const saved = await db.select().from(t.message).where(eq(t.message.body, "Queued reply"));
      committed.push(saved.length > 0);
    };
    const queued = as(lone, { "idempotency-key": `reply-${crypto.randomUUID()}` });
    for (let i = 0; i < 2; i++)
      await queued.messaging.send({ threadId: its.id, body: "Queued reply" });
    onEmail = async () => {};
    expect(committed).toEqual([true]);
    expect(await code(as(DEMO.parent).messaging.send({ threadId: its.id, body: "hi" }))).toBe(
      "NOT_FOUND",
    );
    const marked = await teacher.messaging.update({ threadId: its.id, starred: true });
    expect(marked.starred).toBe(true);
    // Office oversight needs a reason, and is recorded; a teacher can't oversee.
    expect(
      await code(as(DEMO.homeroomTeacher).messaging.oversee({ threadId: its.id, reason: "check" })),
    ).toBe("FORBIDDEN");
    const seen = await as(DEMO.office).messaging.oversee({
      threadId: its.id,
      reason: "Parent complaint follow-up",
    });
    expect(seen.messages).toHaveLength(9);
    const log = await db
      .select()
      .from(t.auditEntry)
      .where(and(eq(t.auditEntry.action, "thread.opened"), eq(t.auditEntry.subjectId, its.id)));
    expect(log.map((e) => [e.actorId, e.details["reason"]])).toEqual([
      [DEMO.office, "Parent complaint follow-up"],
    ]);
  });

  it("serves private feeds by secret link, kills a reset link, and names no students publicly", async () => {
    const parent = as(DEMO.parent);
    const link = await parent.calendar.feedLink();
    const res = await fetchFeed(link.url);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/calendar");
    const ics = await res.text();
    expect(ics).toMatch(/^BEGIN:VCALENDAR\r\n/);
    const child = (await parent.core.me()).students[0]!;
    expect(ics).toContain(`${child.givenName}: `);
    expect((await parent.calendar.feedLink()).url).toBe(link.url);
    const fresh = await parent.calendar.resetFeed();
    expect(fresh.url).not.toBe(link.url);
    expect((await fetchFeed(link.url)).status).toBe(404);
    expect((await fetchFeed(fresh.url)).status).toBe(200);
    expect((await fetchFeed(`http://${HOST}/calendar/feed/nope.ics`)).status).toBe(404);

    // The public feed is off until an admin turns it on.
    expect((await fetchFeed(`http://${HOST}/calendar/public.ics`)).status).toBe(404);
    const principal = as(DEMO.principal);
    expect(await principal.calendar.feedSettings()).toEqual({
      enabled: true,
      offForRoles: [],
      publicFeed: false,
    });
    expect(
      await code(
        as(DEMO.office).calendar.setFeedSettings({
          enabled: true,
          offForRoles: [],
          publicFeed: true,
        }),
      ),
    ).toBe("FORBIDDEN");
    await principal.calendar.setFeedSettings({ enabled: true, offForRoles: [], publicFeed: true });
    const { auditEntry } = index.schoolSchema;
    const changed = await index
      .schoolDb(dbUrl("school"))
      .select()
      .from(auditEntry)
      .where(eq(auditEntry.action, "feeds.changed"));
    expect(changed.map((e) => [e.actorId, e.details])).toEqual([
      [
        DEMO.principal,
        {
          before: { enabled: true, offForRoles: [], publicFeed: false },
          after: { enabled: true, offForRoles: [], publicFeed: true },
        },
      ],
    ]);
    const pub = await (await fetchFeed(`http://${HOST}/calendar/public.ics`)).text();
    expect(pub).toMatch(/^BEGIN:VCALENDAR/);
    for (const p of data.people.filter((x) => x.roles.includes("student")))
      expect(pub).not.toContain(`${p.givenName} ${p.familyName}`);
    expect(pub).not.toContain(`${child.givenName}: `);

    // A class feed only for people in the class.
    const other = data.sections.find((s) => !s.teacherIds.includes(DEMO.teacher))!;
    expect(
      await code(as(DEMO.teacher).calendar.feed({ scope: "section", sectionId: other.id })),
    ).toBe("FORBIDDEN");
    expect(await code(as(DEMO.teacher).calendar.feedLink({ sectionId: other.id }))).toBe(
      "FORBIDDEN",
    );
  });

  it("revokes a feed link when its owner loses the teacher role (issue 284)", async () => {
    const principal = as(DEMO.principal);
    await principal.core.setTeacher({ personId: DEMO.newStaff, teacher: true });
    const link = await as(DEMO.newStaff).calendar.feedLink();
    expect((await fetchFeed(link.url)).status).toBe(200);
    await principal.core.setTeacher({ personId: DEMO.newStaff, teacher: false });
    expect((await fetchFeed(link.url)).status).toBe(404);
    // Getting the role back doesn't bring the old link back.
    await principal.core.setTeacher({ personId: DEMO.newStaff, teacher: true });
    expect((await fetchFeed(link.url)).status).toBe(404);
    await principal.core.setTeacher({ personId: DEMO.newStaff, teacher: false });
  });

  it("keeps a personal event to the person who added it", async () => {
    const teacher = as(DEMO.teacher);
    const event = await teacher.calendar.createPersonal({ title: "Dentist", date: "2026-12-11" });
    const range = { from: "2026-12-10", to: "2026-12-12" };
    expect((await teacher.calendar.events(range)).map((e) => e.id)).toContain(event.id);
    expect((await as(DEMO.office).calendar.events(range)).map((e) => e.id)).not.toContain(event.id);
  });

  it("gives each class feed its own secret link, with its own reset", async () => {
    const teacher = as(DEMO.teacher);
    const section = data.sections.find((s) => s.teacherIds.includes(DEMO.teacher))!;
    const mine = await teacher.calendar.feedLink();
    const cls = await teacher.calendar.feedLink({ sectionId: section.id });
    expect(cls.url).not.toBe(mine.url);
    const ics = await (await fetchFeed(cls.url)).text();
    expect(ics).toContain(`NAME:${section.courseName}`);
    const fresh = await teacher.calendar.resetFeed({ sectionId: section.id });
    expect((await fetchFeed(cls.url)).status).toBe(404);
    expect((await fetchFeed(fresh.url)).status).toBe(200);
    expect((await teacher.calendar.feedLink()).url).toBe(mine.url);
  });

  it("lets the principal turn feeds off school-wide or by role", async () => {
    const principal = as(DEMO.principal);
    const studentLink = await as(DEMO.studentHigh).calendar.feedLink();
    const parentLink = await as(DEMO.parent).calendar.feedLink();
    try {
      await principal.calendar.setFeedSettings({
        enabled: true,
        offForRoles: ["student"],
        publicFeed: false,
      });
      expect((await fetchFeed(studentLink.url)).status).toBe(404);
      expect(await code(as(DEMO.studentHigh).calendar.feedLink())).toBe("FORBIDDEN");
      expect((await fetchFeed(parentLink.url)).status).toBe(200);
      await principal.calendar.setFeedSettings({
        enabled: false,
        offForRoles: [],
        publicFeed: true,
      });
      expect((await fetchFeed(parentLink.url)).status).toBe(404);
      expect((await fetchFeed(`http://${HOST}/calendar/public.ics`)).status).toBe(200);
    } finally {
      await principal.calendar.setFeedSettings({
        enabled: true,
        offForRoles: [],
        publicFeed: false,
      });
    }
    expect((await fetchFeed(studentLink.url)).status).toBe(200);
  });

  it("drops a class from the feed once the student has left it", async () => {
    const db = index.schoolDb(dbUrl("school"));
    const t = index.schoolSchema;
    const student = DEMO.studentHigh;
    const sectionIds = new Set(
      data.sections.filter((s) => s.studentIds.includes(student)).map((s) => s.id),
    );
    const feed = async () => (await as(student).calendar.feed({ scope: "me" })).ics;
    const first = await feed();
    const classEvent = data.events.find(
      (e) =>
        e.audience.scope === "section" &&
        sectionIds.has(e.audience.sectionId) &&
        first.includes(`UID:${e.id}@`),
    )!;
    expect(classEvent).toBeDefined();
    const mine = and(eq(t.sectionMember.personId, student), eq(t.sectionMember.kind, "student"));
    const before = await db.select().from(t.sectionMember).where(mine);
    await db
      .update(t.sectionMember)
      .set({ startsOn: "2000-01-01", endsOn: "2000-01-01" })
      .where(mine);
    try {
      expect(await feed()).not.toContain(`UID:${classEvent.id}@`);
    } finally {
      for (const m of before)
        await db
          .update(t.sectionMember)
          .set({ startsOn: m.startsOn, endsOn: m.endsOn })
          .where(and(mine, eq(t.sectionMember.sectionId, m.sectionId)));
    }
  });

  it("puts each child's work on their own due date, siblings in one class too (issue 309)", async () => {
    // The personal feed starts 30 days back, so the work is due after this.
    const range = { from: "2026-11-10", to: "2027-01-17" };
    // Two children of one parent in one class, and posted work there due inside the range.
    const pairs = data.guardianships.flatMap((g) =>
      data.sections.flatMap((section) => {
        const [a, b] = data.guardianships
          .filter((x) => x.guardianId === g.guardianId && section.studentIds.includes(x.studentId))
          .map((x) => x.studentId);
        const work = data.lineItems.find(
          (li) =>
            li.sectionId === section.id &&
            li.kind !== "test" &&
            li.assignedAt.slice(0, 10) <= data.today &&
            li.dueAt.slice(0, 10) >= range.from &&
            li.dueAt.slice(0, 10) <= "2027-01-10" &&
            data.events.some((e) => e.id === `due-${li.id}`),
        );
        return a && b && work ? [{ parent: g.guardianId, a, b, section, work }] : [];
      }),
    );
    const { parent, a, b, section, work } = pairs[0]!;
    const classDay = work.dueAt.slice(0, 10);
    // The older child gets a later date; the younger keeps the class's.
    await as(section.teacherIds[0]).assignments.setDueDate({
      assignmentId: work.id,
      studentId: a,
      dueAt: "2027-01-14T23:59:00",
    });
    const days = async (studentId?: string) =>
      (await as(parent).calendar.events({ ...range, studentId }))
        .filter((e) => e.id.startsWith(`due-${work.id}`))
        .map((e) => e.startsAt.slice(0, 10))
        .toSorted();
    expect(await days()).toEqual([classDay, "2027-01-14"].toSorted());
    // Each copy says which child it is for, so the calendar files it under that child only.
    const forWhom = (await as(parent).calendar.events(range))
      .filter((e) => e.id.startsWith(`due-${work.id}`))
      .map((e) => [e.startsAt.slice(0, 10), e.studentIds]);
    expect(Object.fromEntries(forWhom)).toEqual({ [classDay]: [b], "2027-01-14": [a] });
    expect(await days(a)).toEqual(["2027-01-14"]);
    expect(await days(b)).toEqual([classDay]);
    const ids = (await as(parent).calendar.events(range)).map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);

    // A teacher whose own child is in their class still sees the class's date.
    const kids = data.guardianships
      .filter((g) => g.guardianId === DEMO.teacherParent)
      .map((g) => g.studentId);
    const own = data.sections.find(
      (s) =>
        s.teacherIds.includes(DEMO.teacherParent) && s.studentIds.some((id) => kids.includes(id)),
    )!;
    const kid = kids.find((id) => own.studentIds.includes(id))!;
    const ownWork = data.lineItems.find(
      (li) =>
        li.sectionId === own.id &&
        li.assignedAt.slice(0, 10) <= data.today &&
        li.dueAt.slice(0, 10) >= range.from &&
        li.dueAt.slice(0, 10) <= "2027-01-10" &&
        data.events.some((e) => e.id === `due-${li.id}`),
    )!;
    await as(DEMO.principal).assignments.setDueDate({
      assignmentId: ownWork.id,
      studentId: kid,
      dueAt: "2027-01-14T23:59:00",
    });
    const teacherCopies = (await as(DEMO.teacherParent).calendar.events(range))
      .filter((e) => e.id.startsWith(`due-${ownWork.id}`))
      .map((e) => [e.startsAt.slice(0, 10), e.studentIds]);
    // The class's date is for none of the teacher's children; the child's own date names the child.
    expect(Object.fromEntries(teacherCopies)).toEqual({
      [ownWork.dueAt.slice(0, 10)]: [],
      "2027-01-14": [kid],
    });

    // The parent's feed names each child on their own day; feed times are UTC, so compare days.
    const name = (id: string) => data.people.find((p) => p.id === id)!.givenName;
    const ics = await (await fetchFeed((await as(parent).calendar.feedLink()).url)).text();
    const events = ics
      .replaceAll(/\r\n[ \t]/g, "")
      .split("BEGIN:VEVENT")
      .slice(1);
    const dayOf = (id: string) =>
      events
        .filter((e) => new RegExp(`UID:due-${work.id}[:-]`).test(e))
        .filter((e) => e.includes(`SUMMARY:${name(id)}: `))
        .map((e) => /DTSTART[^:]*:(\d{8})/.exec(e)?.[1]);
    const [aDay, ...aMore] = dayOf(a);
    const [bDay, ...bMore] = dayOf(b);
    expect([aMore, bMore]).toEqual([[], []]);
    expect(aDay! > bDay!).toBe(true);
  });

  it("puts a booked conference on both calendars, and a teacher's cancelling messages each guardian (issue 303)", async () => {
    const [teacher, parent, otherGuardian] = [as(DEMO.teacher), as(DEMO.parent), as("guardian-1")];
    const slotId = "conference-1"; // Seeded open, 2026-12-11 13:00.
    const day = { from: "2026-12-11", to: "2026-12-11" };
    const meeting = async (c: ApiClient) =>
      (await c.calendar.events(day)).filter((e) => e.id === `event-${slotId}`).map((e) => e.title);
    await parent.conferences.book({ slotId, studentId: DEMO.student612 });
    const child = data.people.find((p) => p.id === DEMO.student612)!;
    const title = `Conference: ${child.givenName} ${child.familyName} with `;
    expect((await meeting(parent))[0]).toContain(title);
    expect((await meeting(teacher))[0]).toContain(title);
    // Another family never sees it, nor does the office.
    expect(await meeting(as("guardian-2"))).toEqual([]);
    expect(await meeting(as(DEMO.office))).toEqual([]);

    // In the guardian's language, English or Arabic.
    const cancelled = /Conference cancelled: |أُلغي لقاء /;
    const told = async (c: ApiClient) => ({
      threads: (await c.messaging.threads())
        .filter((th) => cancelled.test(th.subject))
        .map((th) => ({
          studentId: th.studentId,
          people: th.participants.map((p) => p.id).toSorted(),
        })),
      notices: (await c.core.inbox()).filter((n) => cancelled.test(n.title)).length,
    });
    expect(await told(parent)).toEqual({ threads: [], notices: 0 });
    expect(await told(otherGuardian)).toEqual({ threads: [], notices: 0 });
    await teacher.conferences.cancel({ slotId });
    // One conversation from the teacher, and one notice, for each of the child's guardians.
    for (const [guardian, client] of [
      [DEMO.parent, parent],
      ["guardian-1", otherGuardian],
    ] as const)
      expect(await told(client)).toEqual({
        threads: [{ studentId: DEMO.student612, people: [DEMO.teacher, guardian].toSorted() }],
        notices: 1,
      });
    expect(await meeting(parent)).toEqual([]);
    expect(await code(parent.conferences.cancel({ slotId }))).toBe("NOT_FOUND");
  });
});
