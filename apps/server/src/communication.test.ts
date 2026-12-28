// Needs PostgreSQL: set CONTROL_DATABASE_URL (CI does). Issue 131: messages, announcements and the
// calendar with its iCal feeds (#36), served from PostgreSQL, and refusing what docs/privacy.md
// forbids. The seeded school's answers are snapshots (see server.test.ts).
import { ORPCError } from "@orpc/client";
import {
  type AnnouncementAudience,
  type ApiClient,
  isSchoolEvent,
  type MemoAudience,
  type MessageCursor,
  type PersonId,
  SectionId,
  STARTER_ROLES,
} from "@school-os/contract";
import { DEMO } from "@school-os/fake-data";
import { and, eq, inArray, sql } from "drizzle-orm";
import { readFile } from "node:fs/promises";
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
      signInLink: async (_school, _email, path) => `link:${path ?? "/"}`,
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
      (
        await teacher.calendar.events({
          ...range,
          includeOtherSections: true,
          otherSectionIds: [],
        })
      ).map((e) => e.id),
    ).not.toContain(otherEvent.id);
    expect(
      (await teacher.calendar.events({ ...range, includeOtherSections: true })).map((e) => e.id),
    ).toContain(otherEvent.id);
    const otherSection = data.sections.find(
      (s) =>
        s.id === (otherEvent.audience.scope === "section" ? otherEvent.audience.sectionId : ""),
    );
    if (!otherSection) throw new Error("Expected the other event's class");
    expect(
      (
        await teacher.calendar.events({
          ...range,
          includeOtherSections: true,
          otherSectionIds: [otherSection.id],
        })
      ).map((e) => e.id),
    ).toContain(otherEvent.id);
    const otherClassEvent = data.events.find((e) => {
      if (e.audience.scope !== "section") return false;
      return e.audience.sectionId !== otherSection.id && !taught.has(e.audience.sectionId);
    });
    if (!otherClassEvent) throw new Error("Expected an event in another class");
    expect(
      (
        await teacher.calendar.events({
          ...range,
          includeOtherSections: true,
          otherSectionIds: [otherSection.id],
        })
      ).map((e) => e.id),
    ).not.toContain(otherClassEvent.id);
    expect(
      (await teacher.calendar.otherSections()).every((section) => !taught.has(section.id)),
    ).toBe(true);
    // Only other teachers' existing classes may be asked for.
    const [ownId] = taught;
    if (!ownId) throw new Error("Expected a class the teacher teaches");
    for (const sectionId of [ownId, SectionId.parse("no-such-class")])
      expect(
        await code(
          teacher.calendar.events({
            ...range,
            includeOtherSections: true,
            otherSectionIds: [sectionId],
          }),
        ),
      ).toBe("FORBIDDEN");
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
    expect(await teacher.announcements.reach(classAudience)).toEqual({ families: 4, staff: 0 });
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

  it("tells no guardian who left the school anything, and counts only current families (issue 537)", async () => {
    const t = index.schoolSchema;
    const db = index.schoolDb(dbUrl("school"));
    const teacher = as(DEMO.teacher);
    const [mine] = await teacher.calendar.sections();
    const audience = { scope: "section" as const, sectionId: mine!.id };
    // One family of the class whose guardians all left, and one guardian who stays.
    const studentIds = data.sections.find((s) => s.id === mine!.id)!.studentIds;
    const [goneFamily] = await db
      .select({ id: t.familyMember.familyId })
      .from(t.familyMember)
      .where(and(eq(t.familyMember.kind, "student"), eq(t.familyMember.personId, studentIds[0]!)));
    const gone = (
      await db
        .select({ id: t.familyMember.personId })
        .from(t.familyMember)
        .where(
          and(eq(t.familyMember.familyId, goneFamily!.id), eq(t.familyMember.kind, "guardian")),
        )
    ).map((g) => g.id);
    const stays = data.guardianships.find(
      (g) => g.studentId !== studentIds[0] && studentIds.includes(g.studentId) && g.receivesNotices,
    )!.guardianId;
    expect(gone.length).toBeGreaterThan(0);
    expect(gone).not.toContain(stays);
    // At least one of them would hear about the child, so each check below can fail.
    expect(
      data.guardianships.some(
        (g) => g.studentId === studentIds[0] && gone.includes(g.guardianId) && g.receivesNotices,
      ),
    ).toBe(true);
    const goneEmails = data.people.filter((p) => gone.includes(p.id)).map((p) => p.email);
    const noticesToGone = async () =>
      (
        await db
          .select({ id: t.notice.id })
          .from(t.notice)
          .where(inArray(t.notice.recipientId, gone))
      ).length;
    const emailsToGone = () => emails.filter((m) => goneEmails.includes(m.to)).length;
    const principal = as(DEMO.principal);
    // A conversation with the family from before they left.
    const [earlier] = await teacher.messaging.start({
      sectionId: mine!.id,
      studentIds: [studentIds[0]!],
      subject: "Reading at home",
      body: "How is reading going?",
    });
    expect(earlier!.participantIds).toEqual(expect.arrayContaining(gone));
    const before = {
      reach: (await teacher.announcements.reach({ audience })).families,
      phones: (await principal.alerts.audience()).phones,
      notices: await noticesToGone(),
      emails: emailsToGone(),
    };
    const left = inArray(t.person.id, gone);
    await db.update(t.person).set({ disabled: true }).where(left);
    const title = "Picture day moved (issue 537)";
    try {
      // The announcement's reach line and the emergency text's audience both drop them.
      expect((await teacher.announcements.reach({ audience })).families).toBe(before.reach - 1);
      expect((await principal.alerts.audience()).phones).toBeLessThan(before.phones);
      await teacher.announcements.create({ title, body: "Now on Thursday.", audience });
      // An absence alert for their child reaches none of them.
      const today = await teacher.attendance.sectionToday({ sectionId: mine!.id });
      await teacher.attendance.take({
        sectionId: mine!.id,
        date: today.date,
        entries: [{ studentId: studentIds[0]!, status: "absent" }],
      });
      // The office isn't told to call them about the absence.
      const away = (await as(DEMO.office).attendance.absencesToday()).absences.find(
        (a) => a.student.id === studentIds[0],
      )!;
      for (const g of away.guardians) expect(gone).not.toContain(g.id);
      // A reply in the earlier conversation tells none of them.
      await teacher.messaging.send({ threadId: earlier!.id, body: "Thursday works for us." });
      // With nobody left to write to, the teacher sees only that, never why (issue 789), and can't
      // start one.
      const offered = (await teacher.messaging.recipients())
        .find((r) => r.section.id === mine!.id)!
        .students.find((r) => r.student.id === studentIds[0]);
      expect(offered).toMatchObject({ guardians: [] });
      expect(offered!.unreachable.map((g) => g.id)).toEqual(expect.arrayContaining(gone));
      expect(
        await code(
          teacher.messaging.start({
            sectionId: mine!.id,
            studentIds: [studentIds[0]!],
            subject: "Picture day",
            body: "Is Thursday all right?",
          }),
        ),
      ).toBe("FORBIDDEN");
    } finally {
      await db.update(t.person).set({ disabled: false }).where(left);
    }
    expect(await noticesToGone()).toBe(before.notices);
    expect(emailsToGone()).toBe(before.emails);
    const sentTo = (
      await db.select({ id: t.notice.recipientId }).from(t.notice).where(eq(t.notice.title, title))
    ).map((n) => n.id);
    expect(sentTo).toContain(stays);
    expect(emails.some((m) => m.subject.includes(title))).toBe(true);
  });

  it("sends a staff notice only to staff, and a group notice only to that group today (issue 492)", async () => {
    const t = index.schoolSchema;
    const db = index.schoolDb(dbUrl("school"));
    const principal = as(DEMO.principal);
    const teacher = as(DEMO.teacher);
    const outsider = as(DEMO.homeroomTeacher);
    const staff = { scope: "staff" as const };
    // Only those who post school-wide post to staff, and only they list the groups.
    for (const id of [DEMO.teacher, DEMO.parent, DEMO.student612])
      expect(
        await code(as(id).announcements.create({ title: "x", body: "y", audience: staff })),
      ).toBe("FORBIDDEN");
    expect(await code(teacher.announcements.staffGroups())).toBe("FORBIDDEN");

    // Staff who left the school are neither counted nor sent staff news.
    const everyone = (await principal.announcements.reach({ audience: staff })).staff;
    const left = eq(t.person.id, DEMO.assistant);
    await db.update(t.person).set({ disabled: true }).where(left);
    const notice = await (async () => {
      try {
        expect((await principal.announcements.reach({ audience: staff })).staff).toBe(everyone - 1);
        return await principal.announcements.create({
          title: "Staff meeting moved",
          body: "Library, not the gym.",
          audience: staff,
        });
      } finally {
        await db.update(t.person).set({ disabled: false }).where(left);
      }
    })();
    const leftNotices = await db
      .select()
      .from(t.notice)
      .where(and(eq(t.notice.recipientId, DEMO.assistant), eq(t.notice.title, notice.title)));
    expect(leftNotices).toEqual([]);
    const ids = async (id: string, studentId?: string) =>
      (await as(id).announcements.list(studentId ? { studentId } : {})).map((a) => a.id);
    expect(await ids(DEMO.teacher)).toContain(notice.id);
    expect((await teacher.core.inbox()).map((n) => n.title)).toContain("Staff meeting moved");
    for (const id of [DEMO.parent, DEMO.student612, DEMO.studentK5]) {
      expect(await ids(id)).not.toContain(notice.id);
      expect((await as(id).core.inbox()).map((n) => n.title)).not.toContain("Staff meeting moved");
    }
    // A teacher who is also a parent sees it as staff, never in their child's view.
    const child = data.guardianships.find((g) => g.guardianId === DEMO.teacherParent)!.studentId;
    expect(await ids(DEMO.teacherParent)).toContain(notice.id);
    expect(await ids(DEMO.teacherParent, child)).not.toContain(notice.id);
    expect(await ids(DEMO.parent, DEMO.student612)).not.toContain(notice.id);
    expect((await principal.announcements.reach({ audience: staff })).families).toBe(0);

    // A grade-teachers group: whoever teaches that grade today, and nobody else.
    const grade = data.sections.find((s) => s.teacherIds.includes(DEMO.teacher))!.gradeLevel;
    const section = data.sections.find(
      (s) => s.gradeLevel === grade && !s.teacherIds.includes(DEMO.homeroomTeacher),
    )!;
    expect(
      data.sections.some(
        (s) => s.gradeLevel === grade && s.teacherIds.includes(DEMO.homeroomTeacher),
      ),
    ).toBe(false);
    const group = await principal.core.saveGroup({
      name: `Grade ${grade} teachers`,
      members: { kind: "gradeTeachers", gradeLevels: [grade] },
      roles: [],
    });
    expect(await principal.announcements.staffGroups()).toContainEqual(
      expect.objectContaining({ id: group.id, name: group.name }),
    );
    const audience = { scope: "staffGroup" as const, groupId: group.id };
    const before = await principal.announcements.reach({ audience });
    expect(before.families).toBe(0);
    expect(before.staff).toBeGreaterThan(0);
    const toGroup = await principal.announcements.create({
      title: "Exam proctoring",
      body: "The rota is on the board.",
      audience,
    });
    expect(toGroup.groupName).toBe(group.name);
    expect(await ids(DEMO.teacher)).toContain(toGroup.id);
    expect((await teacher.core.inbox()).map((n) => n.title)).toContain("Exam proctoring");
    expect(await ids(DEMO.homeroomTeacher)).not.toContain(toGroup.id);
    expect((await outsider.core.inbox()).map((n) => n.title)).not.toContain("Exam proctoring");
    expect(await ids(DEMO.parent)).not.toContain(toGroup.id);
    // Only the group's members mark it read (issue 613).
    expect(await teacher.announcements.markRead({ id: toGroup.id })).toEqual({ ok: true });
    for (const id of [DEMO.homeroomTeacher, DEMO.parent])
      expect(await code(as(id).announcements.markRead({ id: toGroup.id }))).toBe("NOT_FOUND");
    // Starting to teach the grade today brings the notice; a class that has ended does not.
    const membership = { sectionId: section.id, personId: DEMO.homeroomTeacher };
    await db
      .insert(t.sectionMember)
      .values({ ...membership, kind: "teacher", startsOn: "2026-12-01" });
    try {
      expect(await ids(DEMO.homeroomTeacher)).toContain(toGroup.id);
      expect(await outsider.announcements.markRead({ id: toGroup.id })).toEqual({ ok: true });
      expect((await principal.announcements.reach({ audience })).staff).toBe(before.staff + 1);
      await db
        .update(t.sectionMember)
        .set({ endsOn: "2026-12-08" })
        .where(
          and(
            eq(t.sectionMember.sectionId, section.id),
            eq(t.sectionMember.personId, DEMO.homeroomTeacher),
          ),
        );
      expect(await ids(DEMO.homeroomTeacher)).not.toContain(toGroup.id);
    } finally {
      await db
        .delete(t.sectionMember)
        .where(
          and(
            eq(t.sectionMember.sectionId, section.id),
            eq(t.sectionMember.personId, DEMO.homeroomTeacher),
          ),
        );
    }
    // A deleted group's notice reaches nobody new and can't be posted to.
    await principal.core.deleteGroup({ groupId: group.id });
    const historical = { id: toGroup.id };
    expect(await principal.announcements.readers(historical)).toEqual({ read: [], unread: [] });
    expect(await principal.announcements.remind(historical)).toEqual({ reminded: 0 });
    expect(
      (await principal.announcements.update({ ...historical, title: "Old rota", body: "Archived" }))
        .title,
    ).toBe("Old rota");
    expect(await principal.announcements.delete(historical)).toEqual({ ok: true });
    expect(await code(principal.announcements.create({ title: "x", body: "y", audience }))).toBe(
      "NOT_FOUND",
    );
  });

  it("posts to staff only as the school grants: all staff, or a head's own groups (issue 566)", async () => {
    const t = index.schoolSchema;
    const db = index.schoolDb(dbUrl("school"));
    const principal = as(DEMO.principal);
    const office = as(DEMO.office);
    const head = as(DEMO.teacher);
    const member = as(DEMO.homeroomTeacher);
    const post = (who: ApiClient, audience: AnnouncementAudience, urgent = false) =>
      code(who.announcements.create({ title: "Dept meeting", body: "Room 4.", audience, urgent }));
    const people = (...personIds: PersonId[]) => ({ kind: "people" as const, personIds });
    const science = await principal.core.saveGroup({
      name: "Science department",
      members: people(DEMO.teacher, DEMO.homeroomTeacher),
      roles: [],
    });
    const maths = await principal.core.saveGroup({
      name: "Maths department",
      members: people(DEMO.homeroomTeacher),
      roles: [],
    });
    const toScience = { scope: "staffGroup" as const, groupId: science.id };
    const toMaths = { scope: "staffGroup" as const, groupId: maths.id };
    const [club] = await db.select({ id: t.studentGroup.id }).from(t.studentGroup).limit(1);
    const toClubStaff = { scope: "group" as const, groupId: club!.id, to: "staff" as const };

    // Being in a group gives no right to publish to it; only the school's grant does.
    expect(await post(member, toScience)).toBe("FORBIDDEN");
    expect(await code(member.announcements.staffGroups())).toBe("FORBIDDEN");

    // A new school's Department head role posts to the head's own groups, nowhere else.
    await principal.core.giveRole({
      roleId: STARTER_ROLES.head.id,
      personId: DEMO.teacher,
      scope: { kind: "school" },
    });
    try {
      expect(await head.announcements.staffGroups()).toEqual([
        { id: "demo-grade-six", name: "Grade 6 team", member: true },
        { id: science.id, name: science.name, member: true },
      ]);
      expect((await head.announcements.reach({ audience: toScience })).staff).toBe(2);
      for (const audience of [
        toMaths,
        { scope: "staff" as const },
        { scope: "school" as const },
        toClubStaff,
      ]) {
        expect(await post(head, audience)).toBe("FORBIDDEN");
        expect(await code(head.announcements.reach({ audience }))).toBe("FORBIDDEN");
      }
      expect(await code(head.announcements.groups())).toBe("FORBIDDEN");
      // Urgent stays with those who send to families school-wide.
      expect(await post(head, toScience, true)).toBe("FORBIDDEN");
      const { id } = await head.announcements.create({
        title: "Dept meeting",
        body: "Room 4.",
        audience: toScience,
      });
      const correction = { id, title: "Correction", body: "Room 5." };
      const cannotManage = async () => {
        expect(await code(head.announcements.update(correction))).toBe("FORBIDDEN");
        expect(await code(head.announcements.readers({ id }))).toBe("FORBIDDEN");
        expect(await code(head.announcements.remind({ id }))).toBe("FORBIDDEN");
        expect(await code(head.announcements.delete({ id }))).toBe("FORBIDDEN");
        expect((await member.announcements.list({})).find((row) => row.id === id)?.body).toBe(
          "Room 4.",
        );
      };
      expect((await member.announcements.list({})).map((a) => a.title)).toContain("Dept meeting");

      // Leaving the group ends the right at once; the role alone posts nowhere.
      await principal.core.saveGroup({ ...science, members: people(DEMO.homeroomTeacher) });
      expect(await post(head, toScience)).toBe("FORBIDDEN");
      expect(await head.announcements.staffGroups()).toEqual([
        { id: "demo-grade-six", name: "Grade 6 team", member: true },
      ]);
      await cannotManage();
      // The author regains membership but loses the grant. The old link still confers no rights.
      await principal.core.saveGroup(science);
      await principal.core.takeRole({ roleId: STARTER_ROLES.head.id, personId: DEMO.teacher });
      await cannotManage();
      await principal.core.giveRole({
        roleId: STARTER_ROLES.head.id,
        personId: DEMO.teacher,
        scope: { kind: "school" },
      });
      expect(await code(head.announcements.update(correction))).toBe("ok");
    } finally {
      await principal.core.takeRole({ roleId: STARTER_ROLES.head.id, personId: DEMO.teacher });
    }
    expect(await post(head, toScience)).toBe("FORBIDDEN");

    // Office posts to all staff and any group by default; without the grant it keeps families only.
    expect(await post(office, toMaths)).toBe("ok");
    const role = { ...STARTER_ROLES.office, abilities: [...STARTER_ROLES.office.abilities] };
    await principal.core.saveRole({
      id: role.id,
      name: role.name,
      abilities: role.abilities.filter((a) => a !== "postAllStaff"),
    });
    try {
      for (const audience of [{ scope: "staff" as const }, toMaths, toClubStaff])
        expect(await post(office, audience)).toBe("FORBIDDEN");
      expect(await post(office, { scope: "school" })).toBe("ok");
      expect(await code(office.announcements.groups())).toBe("ok");
    } finally {
      await principal.core.saveRole({ id: role.id, name: role.name, abilities: role.abilities });
    }
    await principal.core.deleteGroup({ groupId: science.id });
    await principal.core.deleteGroup({ groupId: maths.id });
  });

  it("takes news off Home when it is old, and keeps it in the full list (issue 771)", async () => {
    const { setNow } = await import("./clock.ts");
    const principal = as(DEMO.principal);
    const parent = as(DEMO.parent);
    const post = (title: string, lastDay?: string) =>
      principal.announcements.create({ title, body: "y", audience: { scope: "school" }, lastDay });
    const ids: string[] = [];
    const onHome = async (who: ApiClient) =>
      (await who.announcements.list({ onHome: true }))
        .map((a) => a.id)
        .filter((id) => ids.includes(id));
    try {
      const plain = await post("Follows the school");
      const short = await post("Today only", "2026-12-09");
      const long = await post("Until January", "2027-01-15");
      ids.push(plain.id, short.id, long.id);
      expect([plain.lastDay, short.lastDay]).toEqual([undefined, "2026-12-09"]);
      expect((await onHome(parent)).toSorted()).toEqual(ids.toSorted());
      expect(await code(post("Over", "2026-12-08"))).toBe("BAD_REQUEST");

      // The school's day decides, not the server's: it is still December 9, then 22, in New York.
      setNow("2026-12-10T04:30:00Z");
      expect(await onHome(parent)).toContain(short.id);
      setNow("2026-12-10T05:30:00Z");
      expect(await onHome(parent)).not.toContain(short.id);
      setNow("2026-12-23T04:30:00Z");
      expect(await onHome(parent)).toContain(plain.id);
      setNow("2026-12-23T05:30:00Z");
      expect(await onHome(parent)).toEqual([long.id]);

      // Still in the full list, in pages, and behind its link.
      const all = await parent.announcements.list({});
      expect(all.map((a) => a.id)).toEqual(expect.arrayContaining(ids));
      const paged: string[] = [];
      let before: { id: string; publishedAt: string } | undefined;
      do {
        const page = await parent.announcements.list({ before, limit: 2 });
        paged.push(...page.map((a) => a.id));
        before =
          page.length === 2
            ? page[1] && { id: page[1].id, publishedAt: page[1].publishedAt }
            : undefined;
      } while (before);
      expect(paged).toEqual(all.map((a) => a.id));
      expect(await parent.announcements.list({ announcementId: plain.id })).toHaveLength(1);

      // The school keeps news longer, and only who may change its settings decides that.
      expect(await code(parent.core.setNewsDays({ days: 30 }))).toBe("FORBIDDEN");
      expect(await code(principal.core.setNewsDays({ days: 0 }))).toBe("BAD_REQUEST");
      await principal.core.setNewsDays({ days: 15 });
      expect(await onHome(parent)).toContain(plain.id);

      // An old day may stay when only the text changes; a new one can't be over already.
      const text = { id: short.id, title: "Corrected", body: "y" };
      expect((await principal.announcements.update(text)).lastDay).toBe("2026-12-09");
      expect(await code(principal.announcements.update({ ...text, lastDay: "2026-12-10" }))).toBe(
        "BAD_REQUEST",
      );
      expect(
        (await principal.announcements.update({ ...text, lastDay: null })).lastDay,
      ).toBeUndefined();
      expect(await onHome(parent)).toContain(short.id);
    } finally {
      setNow(FAKE_SCHOOL_NOW);
      await principal.core.setNewsDays({ days: 14 });
      for (const id of ids) await principal.announcements.delete({ id });
    }
  });

  it("shows a staff notice's sender who has read it, and reminds only the rest (issue 470)", async () => {
    const t = index.schoolSchema;
    const db = index.schoolDb(dbUrl("school"));
    const principal = as(DEMO.principal);
    const notice = await principal.announcements.create({
      title: "Receive students in classrooms",
      body: "Rain: students go straight to class.",
      audience: { scope: "staff" },
    });
    // Only staff the notice reaches mark it read; for anyone else it isn't there.
    expect(await as(DEMO.teacher).announcements.markRead({ id: notice.id })).toEqual({ ok: true });
    expect(await as(DEMO.teacher).announcements.markRead({ id: notice.id })).toEqual({ ok: true });
    for (const id of [DEMO.parent, DEMO.student612])
      expect(await code(as(id).announcements.markRead({ id: notice.id }))).toBe("NOT_FOUND");
    // Only the sender, or who may change any notice, sees the marks or sends a reminder.
    for (const id of [DEMO.teacher, DEMO.parent]) {
      expect(await code(as(id).announcements.readers({ id: notice.id }))).toBe("FORBIDDEN");
      expect(await code(as(id).announcements.remind({ id: notice.id }))).toBe("FORBIDDEN");
    }
    const { read, unread } = await principal.announcements.readers({ id: notice.id });
    expect(read.map((p) => p.id)).toEqual([DEMO.teacher]);
    const unreadIds = unread.map((p) => p.id);
    expect(unreadIds).toContain(DEMO.homeroomTeacher);
    expect(unreadIds).not.toContain(DEMO.principal);
    expect(unreadIds).not.toContain(DEMO.parent);
    expect(read[0]).not.toHaveProperty("roles");

    const sent = async (id: PersonId) =>
      (
        await db
          .select()
          .from(t.notice)
          .where(and(eq(t.notice.recipientId, id), eq(t.notice.title, notice.title)))
      ).length;
    const [readerBefore, otherBefore] = [
      await sent(DEMO.teacher),
      await sent(DEMO.homeroomTeacher),
    ];
    expect(await principal.announcements.remind({ id: notice.id })).toEqual({
      reminded: unread.length,
    });
    expect(await sent(DEMO.teacher)).toBe(readerBefore);
    expect(await sent(DEMO.homeroomTeacher)).toBe(otherBefore + 1);

    // Another last day on Home keeps the read marks, and doesn't say the text was edited (issue 771).
    const moved = await principal.announcements.update({
      id: notice.id,
      title: notice.title,
      body: notice.body,
      lastDay: "2026-12-20",
    });
    expect([moved.lastDay, moved.editedAt]).toEqual(["2026-12-20", undefined]);
    expect((await principal.announcements.readers({ id: notice.id })).read).toHaveLength(1);

    // A correction makes everyone unread again, so a reminder reaches them all.
    await principal.announcements.update({
      id: notice.id,
      title: notice.title,
      body: "Rain: be at your door by 7:30.",
    });
    expect((await principal.announcements.readers({ id: notice.id })).read).toEqual([]);
    await as(DEMO.teacher).announcements.markRead({ id: notice.id });

    // Family notices keep no read marks, and deleting a notice deletes its marks.
    const family = await principal.announcements.create({
      title: "x",
      body: "y",
      audience: { scope: "school" },
    });
    expect(await code(principal.announcements.readers({ id: family.id }))).toBe("NOT_FOUND");
    expect(await code(as(DEMO.parent).announcements.markRead({ id: family.id }))).toBe("NOT_FOUND");
    await principal.announcements.delete({ id: notice.id });
    expect(
      await db
        .select()
        .from(t.announcementRead)
        .where(eq(t.announcementRead.announcementId, notice.id)),
    ).toEqual([]);
  });

  it("runs the weekly memo through review, and each reader gets only their items (issue 481)", async () => {
    const principal = as(DEMO.principal);
    const coach = as(DEMO.homeroomTeacher);
    const week = "2026-12-07";
    const titles = async (id: string, weekOf = week) =>
      (await as(id).memo.week({ weekOf })).items.map((i) => i.heading).toSorted();
    const inbox = async (id: string) => (await as(id).core.inbox()).map((n) => n.title);
    const grade = (await as(DEMO.parent).core.me()).students.find(
      (s) => s.id === DEMO.student612,
    )!.gradeLevel!;
    const item = (heading: string, audience: MemoAudience) => ({
      weekOf: "2026-12-09",
      heading,
      body: "Text.",
      audience,
    });

    // Only this test's items, not the fake school's.
    await index.schoolDb(dbUrl("school")).delete(index.schoolSchema.memoItem);
    // A school that names who contributes (issue 857): nobody else does.
    await principal.memo.setSettings({ allStaff: false });
    for (const id of [DEMO.teacher, DEMO.parent, DEMO.student612])
      expect(await code(as(id).memo.add(item("x", { scope: "school", to: "both" })))).toBe(
        "FORBIDDEN",
      );
    const role = await principal.core.saveRole({
      name: "Memo contributor",
      abilities: ["contributeToMemo"],
      confirmed: true,
    });
    await principal.core.giveRole({
      roleId: role.id,
      personId: DEMO.homeroomTeacher,
      scope: { kind: "school" },
    });
    expect(await coach.memo.week({})).toMatchObject({ mayContribute: true, mayReview: false });
    const uniforms = await coach.memo.add(
      item("Uniforms", { scope: "grade", gradeLevel: grade, to: "both" }),
    );
    const rota = await coach.memo.add(item("Exam rota", { scope: "staff" }));
    expect(uniforms).toMatchObject({ weekOf: week, status: "submitted" });

    // Before publishing, items reach only their author and the reviewer.
    expect(await titles(DEMO.homeroomTeacher)).toEqual(["Exam rota", "Uniforms"]);
    for (const id of [DEMO.teacher, DEMO.parent, DEMO.student612])
      expect(await titles(id)).toEqual([]);
    expect(await titles(DEMO.principal)).toEqual(["Exam rota", "Uniforms"]);

    // Only a reviewer reviews; the author can't approve their own item.
    const approve = { kind: "approve" as const };
    expect(await code(coach.memo.review({ id: uniforms.id, decision: approve }))).toBe("FORBIDDEN");
    expect(await code(as(DEMO.teacher).memo.review({ id: uniforms.id, decision: approve }))).toBe(
      "NOT_FOUND",
    );
    expect(
      await code(
        as(DEMO.teacher).memo.edit({
          id: uniforms.id,
          ...item("x", { scope: "school", to: "both" }),
        }),
      ),
    ).toBe("NOT_FOUND");
    const sentBack = await principal.memo.review({
      id: rota.id,
      decision: { kind: "sendBack", note: "Add the room numbers." },
    });
    expect(sentBack).toMatchObject({ status: "returned", note: "Add the room numbers." });
    const fixed = await coach.memo.edit({
      id: rota.id,
      ...item("Exam rota, rooms 4 and 5", { scope: "staff" }),
    });
    expect(fixed.status).toBe("submitted");
    await principal.memo.review({ id: uniforms.id, decision: approve });
    const moved = await principal.memo.review({ id: rota.id, decision: { kind: "nextWeek" } });
    expect(moved.weekOf).toBe("2026-12-14");
    // Approved means the author can no longer change it unreviewed.
    expect(
      await code(
        coach.memo.edit({ id: uniforms.id, ...item("x", { scope: "school", to: "both" }) }),
      ),
    ).toBe("FORBIDDEN");

    // Publishing sends the approved items; each reader sees only theirs, without a review note.
    expect(await principal.memo.publish({ weekOf: week })).toEqual({ published: 1, moved: 0 });
    for (const id of [DEMO.parent, DEMO.student612]) expect(await titles(id)).toEqual(["Uniforms"]);
    expect(await titles(DEMO.studentK5)).toEqual([]);
    expect(await inbox(DEMO.parent)).toContain(`Memo, week of ${week}`);
    expect(await inbox(DEMO.teacher)).not.toContain(`Memo, week of ${week}`);
    await principal.memo.review({ id: rota.id, decision: approve });
    expect(await principal.memo.publish({ weekOf: "2026-12-14" })).toEqual({
      published: 1,
      moved: 0,
    });
    expect(await titles(DEMO.teacher, "2026-12-14")).toEqual(["Exam rota, rooms 4 and 5"]);
    expect(await titles(DEMO.parent, "2026-12-14")).toEqual([]);
    expect(
      (await as(DEMO.teacher).memo.week({ weekOf: "2026-12-14" })).items[0],
    ).not.toHaveProperty("note");

    // A published item changes only through a reviewer, and then shows as updated.
    expect(await code(principal.memo.review({ id: uniforms.id, decision: approve }))).toBe(
      "FORBIDDEN",
    );
    const corrected = await principal.memo.edit({
      id: uniforms.id,
      ...item("Uniforms from Monday", { scope: "grade", gradeLevel: grade, to: "both" }),
    });
    expect(corrected).toMatchObject({ status: "published", editedAt: expect.any(String) });

    // Taking the role away ends the author's changes, even to an item still in the queue.
    const late = await coach.memo.add(item("Late item", { scope: "school", to: "both" }));
    await principal.core.takeRole({ roleId: role.id, personId: DEMO.homeroomTeacher });
    expect(
      await code(coach.memo.edit({ id: late.id, ...item("y", { scope: "school", to: "both" }) })),
    ).toBe("FORBIDDEN");
  });

  /** Publishes the principal's own parts (approved as added) in a week of their own. */
  async function memoWeek(weekOf: string, parts: [heading: string, audience: MemoAudience][]) {
    const principal = as(DEMO.principal);
    for (const [heading, audience] of parts)
      await principal.memo.add({ weekOf, heading, body: "Text.", audience });
    await principal.memo.publish({ weekOf });
    return async (id: string) =>
      (await as(id).memo.week({ weekOf })).items.map((i) => i.heading).toSorted();
  }

  it("sends each role only the memo parts meant for them (issue 856)", async () => {
    const grade = (await as(DEMO.parent).core.me()).students.find(
      (s) => s.id === DEMO.student612,
    )!.gradeLevel!;
    const titles = await memoWeek("2026-12-21", [
      ["school parents", { scope: "school", to: "parents" }],
      ["school students", { scope: "school", to: "students" }],
      ["school both", { scope: "school", to: "both" }],
      ["grade parents", { scope: "grade", gradeLevel: grade, to: "parents" }],
      ["grade students", { scope: "grade", gradeLevel: grade, to: "students" }],
      ["grade both", { scope: "grade", gradeLevel: grade, to: "both" }],
      ["staff", { scope: "staff" }],
    ]);
    expect(await titles(DEMO.parent)).toEqual([
      "grade both",
      "grade parents",
      "school both",
      "school parents",
    ]);
    expect(await titles(DEMO.student612)).toEqual([
      "grade both",
      "grade students",
      "school both",
      "school students",
    ]);
    // A teacher gets what reaches the whole school and staff, never a parents' or students' part.
    expect(await titles(DEMO.teacher)).toEqual(["school both", "staff"]);

    const inbox = async (id: string) => (await as(id).core.inbox()).map((n) => n.title);
    await memoWeek("2026-12-28", [["only parents", { scope: "school", to: "parents" }]]);
    await memoWeek("2027-01-04", [["only students", { scope: "school", to: "students" }]]);
    expect(await inbox(DEMO.parent)).toContain("Memo, week of 2026-12-28");
    expect(await inbox(DEMO.student612)).not.toContain("Memo, week of 2026-12-28");
    expect(await inbox(DEMO.student612)).toContain("Memo, week of 2027-01-04");
    expect(await inbox(DEMO.parent)).not.toContain("Memo, week of 2027-01-04");
  });

  it("reads a linked event's day from the calendar, only for those who see it (issue 856)", async () => {
    const principal = as(DEMO.principal);
    const grade = (await as(DEMO.parent).core.me()).students.find(
      (s) => s.id === DEMO.student612,
    )!.gradeLevel!;
    const event = {
      title: "Concert",
      kind: "event" as const,
      startsAt: "2027-01-21T17:30:00",
      endsAt: "2027-01-21T19:00:00",
      allDay: false,
      audience: { scope: "grade" as const, gradeLevel: grade },
    };
    const { id: eventId } = await principal.calendar.saveSchoolEvent(event);
    const weekOf = "2027-01-11";
    const part = {
      weekOf,
      heading: "Winter concert",
      body: "Come early.",
      audience: { scope: "school" as const, to: "both" as const },
      when: { kind: "event" as const, eventId },
    };
    const added = await principal.memo.add(part);
    await principal.memo.publish({ weekOf });
    const read = async (id: string) => (await as(id).memo.week({ weekOf })).items[0]!;
    const times = { startsAt: event.startsAt, endsAt: event.endsAt, allDay: false };
    expect((await read(DEMO.parent)).when).toEqual({ kind: "event", eventId, event: times });
    // A teacher doesn't see this grade's event, so gets the words with no day and no event.
    expect(await read(DEMO.teacher)).not.toHaveProperty("when");

    // Moved on the calendar, moved in the memo.
    const moved = { startsAt: "2027-01-22T17:30:00", endsAt: "2027-01-22T19:00:00" };
    await principal.calendar.saveSchoolEvent({ ...event, ...moved, id: eventId });
    expect((await read(DEMO.parent)).when).toMatchObject({ event: moved });

    // Deleted: the part stays, without a day; its writer keeps the link and can still change it.
    await principal.calendar.deleteEvent({ id: eventId });
    expect(await read(DEMO.parent)).not.toHaveProperty("when");
    expect((await read(DEMO.principal)).when).toEqual({ kind: "event", eventId });
    const { weekOf: _weekOf, ...change } = part;
    await principal.memo.edit({ ...change, id: added.id, body: "Changed." });

    // Only a shared event the writer sees can be linked.
    const own = await principal.calendar.createPersonal({ title: "Mine", date: "2026-12-17" });
    for (const other of [own.id, "event-none"])
      expect(
        await code(principal.memo.add({ ...part, when: { kind: "event", eventId: other } })),
      ).toBe("NOT_FOUND");
  });

  it("shows a memo button only to those who can use its page (issue 856)", async () => {
    const principal = as(DEMO.principal);
    const weekOf = "2027-01-18";
    for (const button of ["lunch", "conferences", "surveys"] as const)
      await principal.memo.add({
        weekOf,
        heading: button,
        body: "Text.",
        audience: { scope: "school", to: "both" },
        button,
      });
    await principal.memo.publish({ weekOf });
    const buttons = async (id: string) =>
      Object.fromEntries(
        (await as(id).memo.week({ weekOf })).items.map((i) => [i.heading, i.button?.usable]),
      );
    expect(await buttons(DEMO.parent)).toEqual({ lunch: true, conferences: true, surveys: true });
    // A student gets no lunch or conference button at all.
    expect(await buttons(DEMO.student612)).toEqual({ surveys: true });
    // A reviewer keeps one they can't use, so changing the part doesn't drop it.
    expect(await buttons(DEMO.principal)).toMatchObject({ conferences: false, surveys: true });
  });

  it("the memo migration keeps who an old family part reached (issue 856)", async () => {
    const db = index.schoolDb(dbUrl("school"));
    const file = new URL("../drizzle/school/0070_memo_letter.sql", import.meta.url);
    const update = (await readFile(file, "utf8"))
      .split("--> statement-breakpoint")
      .filter((s) => /^UPDATE/m.test(s));
    expect(update).toHaveLength(1);
    const { memoItem } = index.schoolSchema;
    const undo = new Error("undo");
    await expect(
      db.transaction(async (tx) => {
        await tx.delete(memoItem);
        const old = [{ scope: "school" }, { scope: "grade", gradeLevel: 7 }, { scope: "staff" }];
        for (const [i, audience] of old.entries())
          await tx.execute(
            sql`insert into memo_item (id, school_id, week_of, author_id, heading, body, audience, status, created_at)
                select ${`memo-old-${i}`}, id, '2026-12-07', ${DEMO.principal}, 'h', 'b',
                ${JSON.stringify(audience)}::jsonb, 'published', '2026-12-07T00:00:00' from school`,
          );
        for (const statement of update) await tx.execute(sql.raw(statement));
        const rows = await tx.select().from(memoItem).orderBy(memoItem.id);
        expect(rows.map((r) => r.audience)).toEqual([
          { scope: "school", to: "both" },
          { scope: "grade", gradeLevel: 7, to: "both" },
          { scope: "staff" },
        ]);
        throw undo;
      }),
    ).rejects.toBe(undo);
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
    // Each household's conversation names only its own guardians, never the other home's.
    for (const th of threads) {
      expect(th.about?.guardianIds.length).toBeGreaterThan(0);
      expect(th.about?.guardianIds.every((id) => th.participantIds.includes(id))).toBe(true);
    }
    // The guardian is told, and replies; someone outside the thread can't even find it.
    const guardian = as(lone);
    // The notice and its email name only the sender: no subject, child or message words (issue 790).
    const [{ email, language } = { email: null, language: null }] = await db
      .select({ email: t.person.email, language: t.person.language })
      .from(t.person)
      .where(eq(t.person.id, lone));
    const { givenName, familyName, arabicName } = data.people.find((p) => p.id === DEMO.teacher)!;
    const { noticeText } = await import("./notice-text.ts");
    const said = noticeText.newMessage({ givenName, familyName, arabicName: arabicName ?? null });
    expect(said).toMatchObject({
      title: `New message from ${givenName} ${familyName}`,
      body: "Sign in to read and reply.",
      translations: {
        ar: {
          title: `رسالة جديدة من ${arabicName || `${givenName} ${familyName}`}`,
          body: "سجّل الدخول لقراءتها والرد عليها.",
        },
      },
    });
    const notice = language === "ar" ? said.translations.ar : said;
    expect(
      (await guardian.core.inbox()).map((n) => ({ title: n.title, body: n.body })),
    ).toContainEqual({ title: notice.title, body: notice.body });
    expect(emails.filter((m) => m.to === email).at(-1)).toEqual({
      to: email,
      subject: notice.title,
      text: `${notice.body}\n\nOpen it in the school app: link:/inbox?c=${its.id}\n`,
    });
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

  it("lets the office add, change and delete a shared event its audience alone sees (issue 360)", async () => {
    const office = as(DEMO.office);
    const section = data.sections.find((s) => s.teacherIds.includes(DEMO.teacher))!;
    const range = { from: "2026-12-14", to: "2026-12-14" };
    const ids = async (who: (typeof DEMO)[keyof typeof DEMO]) =>
      (await as(who).calendar.events(range)).map((e) => e.id);

    // All day keeps only the dates.
    const exam = await office.calendar.saveSchoolEvent({
      title: "Unit exam",
      kind: "exam",
      startsAt: "2026-12-14T09:30:00",
      endsAt: "2026-12-14T11:00:00",
      allDay: true,
      audience: { scope: "section", sectionId: section.id },
    });
    expect([exam.startsAt, exam.endsAt]).toEqual(["2026-12-14T00:00:00", "2026-12-14T23:59:00"]);
    expect(await ids(DEMO.teacher)).toContain(exam.id);
    expect(await ids(DEMO.parent)).not.toContain(exam.id);
    // Whoever added it still sees it, so they can change it; Billing, with no class, doesn't.
    expect(await ids(DEMO.office)).toContain(exam.id);
    expect(await ids(DEMO.billing)).not.toContain(exam.id);
    const link = await as(DEMO.teacher).calendar.feedLink();
    expect(await (await fetchFeed(link.url)).text()).toContain("Unit exam");

    // Made school-wide, everyone sees it, and the public feed carries it.
    await office.calendar.saveSchoolEvent({
      id: exam.id,
      title: "School exam day",
      kind: "exam",
      startsAt: "2026-12-14T09:00:00",
      endsAt: "2026-12-14T12:00:00",
      allDay: false,
      audience: { scope: "school" },
    });
    expect(await ids(DEMO.parent)).toContain(exam.id);
    const { calendarEvent, auditEntry } = index.schoolSchema;
    const db = index.schoolDb(dbUrl("school"));
    const [row] = await db.select().from(calendarEvent).where(eq(calendarEvent.id, exam.id));
    expect(row?.public).toBe(true);

    await office.calendar.deleteEvent({ id: exam.id });
    expect(await ids(DEMO.teacher)).not.toContain(exam.id);
    const logged = await db.select().from(auditEntry).where(eq(auditEntry.subjectId, exam.id));
    expect(logged.map((e) => e.action).toSorted()).toEqual([
      "calendarEvent.deleted",
      "calendarEvent.saved",
      "calendarEvent.saved",
    ]);

    // Only hand-added shared events: not work from the gradebook, nor someone's personal event.
    const personal = await as(DEMO.teacher).calendar.createPersonal({
      title: "Dentist",
      date: "2026-12-14",
    });
    const work = (await as(DEMO.teacher).calendar.events({ from: "2026-12-01", to: "2026-12-31" }))
      .filter((e) => e.workKind)
      .at(0);
    // Deleting again, as after a lost answer, is already done rather than an error (issue 819).
    expect(await code(office.calendar.deleteEvent({ id: exam.id }))).toBe("ok");
    for (const id of [personal.id, work?.id ?? "event-missing", "event-never"])
      expect(await code(office.calendar.deleteEvent({ id }))).toBe("NOT_FOUND");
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
      (await c.calendar.events(day))
        .filter((e) => e.id === `conference-${slotId}`)
        .map((e) => e.title);
    await parent.conferences.book({ slotId, studentId: DEMO.student612 });
    // A booking is a slot, not a stored event: nobody changes it from the calendar (issue 360).
    const booked = (await parent.calendar.events(day)).filter(
      (e) => e.id === `conference-${slotId}`,
    );
    expect(booked.map(isSchoolEvent)).toEqual([false]);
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
      // A message notice doesn't carry the subject (issue 790), so all of them count.
      notices: (await c.core.inbox()).length,
    });
    const before = { parent: await told(parent), other: await told(otherGuardian) };
    expect([before.parent.threads, before.other.threads]).toEqual([[], []]);
    await teacher.conferences.cancel({ slotId });
    // One conversation from the teacher, and one notice, for each of the child's guardians.
    for (const [guardian, client, had] of [
      [DEMO.parent, parent, before.parent.notices],
      ["guardian-1", otherGuardian, before.other.notices],
    ] as const)
      expect(await told(client)).toEqual({
        threads: [{ studentId: DEMO.student612, people: [DEMO.teacher, guardian].toSorted() }],
        notices: had + 1,
      });
    expect(await meeting(parent)).toEqual([]);
    expect(await code(parent.conferences.cancel({ slotId }))).toBe("NOT_FOUND");

    // That was two days ahead, so its notice may wait for quiet hours; today's never does (issue 759).
    const { notice } = index.schoolSchema;
    const urgent = async () =>
      (
        await index
          .schoolDb(dbUrl("school"))
          .select()
          .from(notice)
          .where(and(eq(notice.recipientId, DEMO.parent), eq(notice.atOnce, true)))
      ).length;
    const already = await urgent();
    const { setNow } = await import("./clock.ts");
    const startsAt = "2026-12-10T16:00:00";
    await teacher.conferences.offer({ date: "2026-12-10", time: "16:00", count: 2, minutes: 20 });
    const cancelNext = async () => {
      const slot = (await parent.conferences.list()).find((x) => x.startsAt >= startsAt);
      await parent.conferences.book({ slotId: slot!.id, studentId: DEMO.student612 });
      await teacher.conferences.cancel({ slotId: slot!.id });
    };
    try {
      await cancelNext();
      expect(await urgent()).toBe(already);
      setNow("2026-12-10T13:00:00Z");
      await cancelNext();
      expect(await urgent()).toBe(already + 1);
    } finally {
      setNow(FAKE_SCHOOL_NOW);
    }
  });
  it("shows only the staff member which family waits for a reply, until they answer or mark it (issue 760)", async () => {
    const teacher = as(DEMO.teacher).messaging;
    const parent = as(DEMO.parent).messaging;
    const section = data.sections.find((s) => s.courseName === "Math 7")!;
    const phrase = "Forgotten lunch box";
    const [started] = await teacher.start({
      sectionId: section.id,
      studentIds: [DEMO.student612],
      subject: phrase,
      body: "It is in room 12.",
    });
    const { id } = started!;
    const inbox = (who: typeof teacher) => who.inbox({});
    const row = async (who: typeof teacher) => (await inbox(who)).items.find((th) => th.id === id)!;
    const before = (await inbox(teacher)).needsReply;
    const waits = async () => {
      const { needsReply, items } = await inbox(teacher);
      return [needsReply - before, items.find((th) => th.id === id)!.needsReply];
    };
    expect(await waits()).toEqual([0, false]);

    // The family writes: it waits, on top of the starred ones, and reading it changes nothing.
    const lastOf = (th: { messages: { id: string }[] }) => th.messages.at(-1)!.id;
    const asked = lastOf(await parent.send({ threadId: id, body: "Who can bring it?" }));
    await teacher.update({ threadId: id, unread: false });
    expect(await waits()).toEqual([1, true]);
    expect((await teacher.history({ threadId: id })).needsReply).toBe(true);
    await teacher.update({ threadId: "thread-geometry", starred: true });
    const order = (await inbox(teacher)).items.map((th) => [th.needsReply, th.starred]);
    expect(order).toEqual(
      order.toSorted((a, b) => Number(b[0]) - Number(a[0]) || Number(b[1]) - Number(a[1])),
    );
    expect(order.some(([needs, starred]) => !needs && starred)).toBe(true);
    await teacher.update({ threadId: "thread-geometry", starred: false });
    // The count goes with what was asked for, not with the whole inbox.
    expect((await teacher.inbox({ phrase })).needsReply).toBe(1);
    expect((await teacher.inbox({ phrase, folder: "archived" })).needsReply).toBe(0);

    // The family sees nothing of it, and can't mark it: not the words, nor when staff read it.
    const familySees = async () => [await parent.history({ threadId: id }), await row(parent)];
    const seen = await familySees();
    for (const th of seen) expect(th).toMatchObject({ needsReply: false });
    expect(JSON.stringify(seen)).not.toMatch(/readAt|noReply/i);
    expect((await inbox(parent)).needsReply).toBe(0);
    expect(await code(parent.update({ threadId: id, noReplyTo: asked }))).toBe("FORBIDDEN");
    expect(await waits()).toEqual([1, true]);

    // Marked, taken back, and marked again: the family's view stays the same to the letter.
    await teacher.update({ threadId: id, noReplyTo: asked });
    expect(await waits()).toEqual([0, false]);
    expect(await familySees()).toEqual(seen);
    await teacher.update({ threadId: id, noReplyTo: null });
    expect(await waits()).toEqual([1, true]);
    await teacher.update({ threadId: id, noReplyTo: asked });
    // A new message brings it back, also when the teacher marks the one before it a moment later.
    await parent.send({ threadId: id, body: "Never mind, I will come." });
    expect(await waits()).toEqual([1, true]);
    await teacher.update({ threadId: id, noReplyTo: asked });
    expect(await waits()).toEqual([1, true]);
    await teacher.send({ threadId: id, body: "Thank you." });
    expect(await waits()).toEqual([0, false]);

    // Staff who are the parent in a conversation are the family there, though the teacher wrote last.
    const father = as(DEMO.teacherParent).messaging;
    const own = (await father.threads()).find((th) =>
      th.about?.guardianIds.includes(DEMO.teacherParent),
    )!;
    expect(own.messages.at(-1)!.authorId).not.toBe(DEMO.teacherParent);
    expect(own.needsReply).toBe(false);
    expect(await code(father.update({ threadId: own.id, noReplyTo: null }))).toBe("FORBIDDEN");
  });

  it("pages beyond 100 household threads and 200 simultaneous replies, rejecting outsider cursors", async () => {
    const t = index.schoolSchema;
    const db = index.schoolDb(dbUrl("school"));
    const firstClass = data.sections[0]!;
    const secondClass = data.sections[1]!;
    const conversations = Array.from({ length: 113 }, (_, i) => ({
      id: "page-" + String(i).padStart(3, "0"),
      schoolId: data.school.id,
      subject: "Archive exercise " + i,
      sectionId: i === 0 ? firstClass.id : secondClass.id,
    }));
    const sentAt = "2026-11-30T14:05:30.000Z";
    const target = "page-000";
    await db.insert(t.messageThread).values(conversations);
    await db.insert(t.threadParticipant).values(
      conversations.flatMap((thread) =>
        [DEMO.teacher, DEMO.parent].map((personId, position) => ({
          personId,
          position,
          threadId: thread.id,
        })),
      ),
    );
    const messages = conversations.flatMap(({ id }) =>
      Array.from({ length: id === target ? 225 : 1 }, (_, i) => ({
        id: id + "-m" + String(i).padStart(3, "0"),
        threadId: id,
        authorId: id === target && i === 0 ? DEMO.parent : DEMO.teacher,
        sentAt,
        body: id === target && i === 0 ? "دفتر الحساب المفقود" : "Older conversation",
      })),
    );
    await db.insert(t.message).values(messages);
    const parent = as(DEMO.parent).messaging;
    await parent.update({ threadId: target, starred: true });
    await parent.update({ threadId: "page-001", starred: true });
    let before: MessageCursor | undefined;
    const found: string[] = [];
    for (let i = 0; i < 4; i++) {
      const page = await parent.inbox({ before, phrase: "archive exercise" });
      expect(page.unread).toBeGreaterThanOrEqual(113);
      expect(page.items.length).toBeLessThanOrEqual(50);
      found.push(...page.items.map((item) => item.id));
      if (!page.next) break;
      before = page.next;
    }
    expect(found.toSorted()).toEqual(conversations.map((talk) => talk.id));
    expect(found.slice(0, 3)).toEqual(["page-001", target, "page-112"]);
    const match = await parent.inbox({ phrase: "الحساب المفقود" });
    expect(match.items.map((thread) => thread.id)).toEqual([target]);
    expect(match.items[0]?.messages).toHaveLength(1);
    // Class choices do not disappear as search and folders narrow the visible rows.
    expect(match.classes).toEqual(
      expect.arrayContaining([
        { id: firstClass.id, name: firstClass.courseName },
        { id: secondClass.id, name: secondClass.courseName },
      ]),
    );
    expect(new Set(match.classes.map((c) => c.id)).size).toBe(match.classes.length);
    const named = await parent.inbox({ phrase: "SARA MANSOUR", sectionId: firstClass.id });
    expect(named.items.map((thread) => thread.id)).toContain(target);
    const child = data.people.find((p) => p.arabicName)!;
    await db
      .insert(t.threadParticipant)
      .values({ threadId: target, personId: child.id, position: 2 });
    expect((await parent.inbox({ phrase: child.arabicName! })).items.map((x) => x.id)).toContain(
      target,
    );
    expect((await parent.inbox({ phrase: "No such generated phrase" })).items).toEqual([]);
    expect(
      (await parent.inbox({ phrase: "Archive exercise", sectionId: firstClass.id })).items.map(
        (x) => x.id,
      ),
    ).toEqual([target]);
    expect(
      (await parent.inbox({ folder: "sent", phrase: "archive exercise" })).items.map((x) => x.id),
    ).toEqual([target]);
    // Save and archive an older conversation. A new page still starts with the remaining star.
    await parent.update({ threadId: target, archived: true });
    await parent.update({ threadId: "page-001", unread: false });
    const inFolder = async (folder: "starred" | "archived" | "unread" | "inbox") =>
      (await parent.inbox({ folder, phrase: "archive exercise" })).items.map((row) => row.id);
    expect(await inFolder("starred")).toEqual(["page-001", target]);
    expect(await inFolder("archived")).toEqual([target]);
    expect((await inFolder("inbox")).slice(0, 2)).toEqual(["page-001", "page-112"]);
    expect((await inFolder("unread"))[0]).toBe("page-112");
    expect(
      (await as(DEMO.teacher).messaging.inbox({ folder: "starred", phrase: "archive exercise" }))
        .items,
    ).toEqual([]);
    const all: string[] = [];
    before = undefined;
    for (let i = 0; i < 6; i++) {
      const page = await parent.history({ threadId: target, before });
      all.unshift(...page.messages.map((message) => message.id));
      if (!page.hasOlder) break;
      const first = page.messages[0]!;
      before = { id: first.id, sentAt: first.sentAt };
    }
    expect(all).toEqual(messages.filter((row) => row.threadId === target).map((row) => row.id));
    expect((await as(DEMO.office).messaging.inbox({ phrase: "archive exercise" })).items).toEqual(
      [],
    );
    expect(await code(as(DEMO.office).messaging.history({ threadId: target, before }))).toBe(
      "NOT_FOUND",
    );
    expect(
      (
        await as(DEMO.principal).messaging.oversee({
          threadId: target,
          before,
          reason: "Investigating a reported older reply",
        })
      ).messages[0]?.body,
    ).toBe("دفتر الحساب المفقود");
  });
});
