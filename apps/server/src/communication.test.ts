// Needs PostgreSQL: set CONTROL_DATABASE_URL (CI does). Issue 131: messages, announcements and the
// calendar with its iCal feeds (#36), served from PostgreSQL, matching the fake school and refusing
// what docs/privacy.md forbids.
import { ORPCError } from "@orpc/client";
import type { ApiClient } from "@school-os/contract";
import { createFakeClient, DEMO } from "@school-os/fake-data";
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
      enqueue: async (job) => notifications.deliver(job),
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
  const fake = (viewerId: string) => createFakeClient({ getViewerId: () => viewerId });
  const code = (p: Promise<unknown>) =>
    p.then(
      () => "ok",
      (e: unknown) => (e instanceof ORPCError ? e.code : String(e)),
    );
  const fetchFeed = (url: string) =>
    app.fetch(new Request(url.replace(/^https?:\/\/[^/]+/, `http://${HOST}`)));

  it("serves the same announcements, calendar and threads as the fake school before any change", async () => {
    for (const id of Object.values(DEMO)) {
      const [got, want] = [as(id), fake(id)];
      expect([id, await got.announcements.list({})]).toEqual([
        id,
        await want.announcements.list({}),
      ]);
      const range = { from: "2026-11-01", to: "2027-01-31" };
      // Events at the same time come in no particular order.
      const byTime = <T extends { startsAt: string; id: string }>(es: T[]) =>
        es.toSorted((a, b) => a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id));
      expect([id, byTime(await got.calendar.events(range))]).toEqual([
        id,
        byTime(await want.calendar.events(range)),
      ]);
      const byId = <T extends { id: string }>(xs: T[]) =>
        xs.toSorted((a, b) => a.id.localeCompare(b.id));
      expect([id, byId(await got.calendar.sections())]).toEqual([
        id,
        byId(await want.calendar.sections()),
      ]);
      expect([id, await got.messaging.threads()]).toEqual([id, await want.messaging.threads()]);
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
      expect([id, guardiansById(await got.messaging.recipients())]).toEqual([
        id,
        guardiansById(await want.messaging.recipients()),
      ]);
    }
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
    expect(await teacher.announcements.reach(classAudience)).toEqual(
      await fake(DEMO.teacher).announcements.reach(classAudience),
    );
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
    expect(its.participantIds.toSorted()).toEqual([DEMO.teacher, lone].toSorted());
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
        .toSorted(),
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
    await db.update(t.sectionMember).set({ endsOn: "2000-01-01" }).where(mine);
    try {
      expect(await feed()).not.toContain(`UID:${classEvent.id}@`);
    } finally {
      for (const m of before)
        await db
          .update(t.sectionMember)
          .set({ endsOn: m.endsOn })
          .where(and(mine, eq(t.sectionMember.sectionId, m.sectionId)));
    }
  });
});
