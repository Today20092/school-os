// Needs PostgreSQL (CI sets CONTROL_DATABASE_URL). Issue 972: a second parent joined to a family for
// one of its children gets nothing about the others: conversations, notices, search, exports.
import { ORPCError } from "@orpc/client";
import { parseCsv, PersonId, type SectionId } from "@school-os/contract";
import { DEMO } from "@school-os/fake-data";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { DeliveryJob } from "./notifications.ts";
import { FAKE_SCHOOL_NOW, serverAs, suiteDatabases } from "./test-databases.ts";
import { describePostgres } from "./testing.ts";

describePostgres("a family whose parents don't share every child (issue 972)", () => {
  let app: typeof import("./app.ts").app;
  let index: typeof import("./db/index.ts");
  let data: Awaited<ReturnType<typeof import("./db/seed.ts").seed>>;
  let familyId: string;
  let math: SectionId;
  let geometry: SectionId;
  const dbs = suiteDatabases("sharedfamily");
  const emails: string[] = [];
  const pushes: string[] = [];
  /** While set, delivery jobs wait here instead of running. */
  let held: DeliveryJob[] | undefined;
  let deliver: (job: DeliveryJob) => Promise<void>;
  /** Nadia and her husband are parents of all three children; the two below only of Abdur-Rahman. */
  const [shared, notShared] = [DEMO.student612, DEMO.studentHigh];
  const daniel = PersonId.parse("staff-homeroom-4");
  const father = PersonId.parse("guardian-1");
  const second = PersonId.parse("guardian-972");
  /** Teaches at the school, and is in the family for the shared child only. */
  const staffParent = PersonId.parse("staff-972");

  const db = () => index.schoolDb(dbs.url("school"));
  const link = (guardianId: PersonId, studentId: PersonId) => ({
    id: `guardianship-${guardianId}-${studentId}`,
    schoolId: data.school.id,
    guardianId,
    studentId,
    seesGrades: true,
    receivesNotices: false,
    canPickUp: true,
    separateHousehold: false,
  });

  beforeAll(async () => {
    process.env["CONTROL_DATABASE_URL"] = dbs.url("control");
    (await import("./clock.ts")).setNow(FAKE_SCHOOL_NOW);
    index = await import("./db/index.ts");
    const appModule = await import("./app.ts");
    app = appModule.app;
    const { createNotifications } = await import("./notifications.ts");
    const notifications = createNotifications({
      schoolFor: index.schoolById,
      enqueue: async (batch) => {
        if (held) held.push(...batch);
        else for (const job of batch) await notifications.deliver(job);
      },
      push: async (sub) => void pushes.push(sub.endpoint),
      email: async (mail) => void emails.push(mail.to),
      signInLink: async () => "link",
    });
    appModule.setNotifications(notifications);
    deliver = (job) => notifications.deliver(job);
    const { seed } = await import("./db/seed.ts");
    data = await seed({ hostname: "localhost", databaseUrl: dbs.url("school") });
    const t = index.schoolSchema;
    familyId = data.families.find((f) => f.guardianIds.includes(DEMO.parent))!.id;
    const taught = (name: string) => data.sections.find((s) => s.courseName === name)!.id;
    [math, geometry] = [taught("Math 7"), taught("Geometry")];
    const person = (id: PersonId, givenName: string, roles: ("parent" | "teacher")[]) => ({
      id,
      schoolId: data.school.id,
      givenName,
      familyName: "Secondhome",
      roles,
      email: `${id}@example.com`,
    });
    await db()
      .insert(t.person)
      .values([
        person(second, "Yusuf", ["parent"]),
        person(staffParent, "Hana", ["parent", "teacher"]),
      ]);
    await db()
      .insert(t.familyMember)
      .values(
        [second, staffParent].map((personId) => ({
          familyId,
          personId,
          kind: "guardian" as const,
        })),
      );
    await db()
      .insert(t.guardianship)
      .values([link(second, shared), link(staffParent, shared)]);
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
  const start = (sectionId: SectionId, studentIds: PersonId[], subject: string) =>
    as(DEMO.teacher).messaging.start({
      sectionId,
      studentIds,
      subject,
      body: `${subject}, please.`,
    });
  const people = (...ids: PersonId[]) => ids.toSorted();
  const noticesOf = async (id: PersonId) => (await as(id).core.inbox()).length;

  /** Every way a person could come across this conversation. */
  async function finds(id: PersonId, threadId: string, subject: string) {
    const me = as(id);
    const [threads, inbox, hits, unfiltered] = await Promise.all([
      me.messaging.threads(),
      me.messaging.inbox({ phrase: subject }),
      me.core.find({ query: subject }),
      me.messaging.inbox({}),
    ]);
    return {
      threads: threads.some((th) => th.id === threadId),
      inbox: inbox.items.length > 0,
      search: hits.items.some((h) => h.kind === "thread"),
      unread: unfiltered.unread,
      history: await code(me.messaging.history({ threadId })),
      star: await code(me.messaging.update({ threadId, starred: false })),
    };
  }

  /** A conversation from before the rule, with everyone in the family in it. */
  async function oldThread(id: string, studentId: PersonId | undefined, sectionId: SectionId) {
    const t = index.schoolSchema;
    await db()
      .insert(t.messageThread)
      .values({ id, schoolId: data.school.id, subject: `Subject ${id}`, studentId, sectionId });
    await db()
      .insert(t.threadParticipant)
      .values(
        [DEMO.teacher, DEMO.parent, second, staffParent].map((personId, position) => ({
          threadId: id,
          personId,
          position,
        })),
      );
    await db()
      .insert(t.message)
      .values([
        {
          id: `${id}-m0`,
          threadId: id,
          authorId: second,
          body: "From Yusuf",
          sentAt: "2026-12-01T09:00:00",
        },
        {
          id: `${id}-m1`,
          threadId: id,
          authorId: DEMO.teacher,
          body: "Reply",
          sentAt: "2026-12-01T10:00:00",
        },
      ]);
  }

  it("sends a message about a child only to that child's own guardians", async () => {
    const before = { second: await noticesOf(second), staff: await noticesOf(staffParent) };
    emails.length = 0;
    const [layla] = await start(geometry, [notShared], "Compass borrowed");
    expect(layla!.participantIds).toEqual([DEMO.teacher, father, DEMO.parent]);
    expect(await finds(second, layla!.id, "Compass borrowed")).toEqual({
      threads: false,
      inbox: false,
      search: false,
      unread: 0,
      history: "NOT_FOUND",
      star: "NOT_FOUND",
    });
    expect(await noticesOf(second)).toBe(before.second);
    expect(await noticesOf(staffParent)).toBe(before.staff);
    expect(emails).toHaveLength(2);

    // The shared child's reaches all four, those without school notices too.
    const [home, ...more] = await start(math, [shared], "Protractor lost");
    expect(more).toEqual([]);
    expect(people(...home!.participantIds)).toEqual(
      people(DEMO.teacher, father, DEMO.parent, second, staffParent),
    );
    expect(await finds(second, home!.id, "Protractor lost")).toMatchObject({
      threads: true,
      inbox: true,
      search: true,
      unread: 1,
      history: "ok",
    });
    expect(await noticesOf(second)).toBe(before.second + 1);
  });

  it("shows staff only the guardians a message will reach", async () => {
    const offered = (await as(DEMO.teacher).messaging.recipients()).flatMap((c) => c.students);
    const guardians = (id: PersonId) =>
      people(...offered.find((r) => r.student.id === id)!.guardians.map((g) => g.id));
    expect(guardians(notShared)).toEqual(people(father, DEMO.parent));
    expect(guardians(shared)).toEqual(people(DEMO.parent, second, staffParent, father));
  });

  it("closes an old conversation to a guardian who isn't that child's, and follows the link at once", async () => {
    const t = index.schoolSchema;
    const id = "old-layla";
    await oldThread(id, notShared, geometry);
    const closed = {
      threads: false,
      inbox: false,
      search: false,
      history: "NOT_FOUND",
      star: "NOT_FOUND",
    };
    // The other parent, and one who is also staff: being staff doesn't keep them in.
    for (const who of [second, staffParent])
      expect(await finds(who, id, `Subject ${id}`)).toMatchObject(closed);
    expect((await as(second).messaging.inbox({})).classes.map((c) => c.id)).not.toContain(geometry);
    expect(await code(as(second).messaging.send({ threadId: id, body: "x" }))).toBe("NOT_FOUND");
    expect((await finds(DEMO.parent, id, `Subject ${id}`)).history).toBe("ok");

    // Staff see who a reply reaches, still see who wrote, and the reply tells only them.
    const before = await noticesOf(second);
    const seen = await as(DEMO.teacher).messaging.send({ threadId: id, body: "Thank you." });
    expect(seen.participantIds).toEqual([DEMO.teacher, DEMO.parent]);
    expect(seen.participants.map((p) => p.id)).toContain(second);
    expect(await noticesOf(second)).toBe(before);

    // A link added later opens it at the next request; removing the link closes it again.
    const added = link(second, notShared);
    await db().insert(t.guardianship).values(added);
    expect((await finds(second, id, `Subject ${id}`)).history).toBe("ok");
    await as(DEMO.teacher).messaging.send({ threadId: id, body: "Welcome." });
    expect(await noticesOf(second)).toBe(before + 1);
    await db().delete(t.guardianship).where(eq(t.guardianship.id, added.id));
    expect(await finds(second, id, `Subject ${id}`)).toMatchObject(closed);
  });

  it("leaves a conversation about no particular child as it was", async () => {
    await oldThread("old-general", undefined, geometry);
    for (const who of [DEMO.parent, second, staffParent])
      expect((await finds(who, "old-general", "Subject old-general")).history).toBe("ok");
    const [mine] = (await as(DEMO.teacher).messaging.threads()).filter(
      (x) => x.id === "old-general",
    );
    expect(mine!.participantIds).toEqual([DEMO.teacher, DEMO.parent, second, staffParent]);
  });

  it("gives brothers and sisters one conversation only when they have the same guardians", async () => {
    const t = index.schoolSchema;
    const joins = [DEMO.studentK5, notShared].map((personId) => ({
      sectionId: math,
      personId,
      kind: "student" as const,
    }));
    await db().insert(t.sectionMember).values(joins);
    try {
      const threads = (await start(math, [shared, ...joins.map((j) => j.personId)], "Trip money"))
        .filter((th) => th.participantIds.includes(DEMO.parent))
        .map((th) => ({ about: th.studentId, to: people(...th.participantIds) }));
      expect(threads).toHaveLength(2);
      expect(threads).toContainEqual({
        about: shared,
        to: people(DEMO.teacher, father, DEMO.parent, second, staffParent),
      });
      // Maryam and Layla have the same parents: one conversation, as before.
      expect(threads.find((th) => th.about !== shared)!.to).toEqual(
        people(DEMO.teacher, father, DEMO.parent),
      );
      // It names both, to the family and to staff, and is under each child's name (issue 760).
      const [sisters, brother] = [["Layla", "Maryam"], ["Abdur-Rahman"]];
      const under = async (who: PersonId, studentId?: PersonId) =>
        (await as(who).messaging.inbox({ phrase: "Trip money", studentId })).items
          .map((th) => th.about!.children.map((c) => c.givenName).toSorted())
          .toSorted((a, b) => a.length - b.length);
      for (const who of [DEMO.teacher, DEMO.parent]) {
        expect(await under(who)).toEqual(expect.arrayContaining([brother, sisters]));
        for (const one of [DEMO.studentK5, notShared])
          expect(await under(who, one)).toEqual([sisters]);
        expect(await under(who, shared)).toEqual([brother]);
      }
      // A child's name in the search finds it; their sister's never does for a parent of one only.
      const found = async (who: PersonId, phrase: string) =>
        (await as(who).messaging.inbox({ phrase })).items.map((th) => th.subject);
      expect(await found(DEMO.teacher, "maryam")).toContain("Trip money");
      expect(await found(second, "maryam")).toEqual([]);
      expect(await under(second, DEMO.studentK5)).toEqual([]);
    } finally {
      await db()
        .delete(t.sectionMember)
        .where(
          and(
            eq(t.sectionMember.sectionId, math),
            inArray(
              t.sectionMember.personId,
              joins.map((j) => j.personId),
            ),
          ),
        );
    }
  });

  /** Runs `check` while `guardianId` isn't `studentId`'s guardian. */
  async function without(guardianId: PersonId, studentId: PersonId, check: () => Promise<void>) {
    const { guardianship: g } = index.schoolSchema;
    const [row] = await db()
      .delete(g)
      .where(and(eq(g.guardianId, guardianId), eq(g.studentId, studentId)))
      .returning();
    try {
      await check();
    } finally {
      await db().insert(g).values(row!);
    }
  }
  /** Layla and Maryam have the same parents, so a message about both is one conversation. */
  async function aboutSisters(subject: string) {
    const { sectionMember: m } = index.schoolSchema;
    const sisters = [notShared, DEMO.studentK5];
    await db()
      .insert(m)
      .values(sisters.map((personId) => ({ sectionId: math, personId, kind: "student" as const })));
    try {
      const [thread, ...more] = await start(math, sisters, subject);
      expect(more).toEqual([]);
      return { ...thread!, other: sisters.find((id) => id !== thread!.studentId)! };
    } finally {
      await db()
        .delete(m)
        .where(and(eq(m.sectionId, math), inArray(m.personId, sisters)));
    }
  }

  it("closes a conversation about two sisters to a parent who loses the link to either", async () => {
    const subject = "Museum forms";
    const { id, studentId, other, participantIds } = await aboutSisters(subject);
    expect(participantIds).toEqual([DEMO.teacher, father, DEMO.parent]);
    expect((await finds(father, id, subject)).history).toBe("ok");
    for (const lost of [studentId!, other])
      await without(father, lost, async () => {
        expect(await finds(father, id, subject)).toMatchObject({
          threads: false,
          inbox: false,
          search: false,
          history: "NOT_FOUND",
          star: "NOT_FOUND",
        });
        emails.length = 0;
        const seen = await as(DEMO.teacher).messaging.send({ threadId: id, body: "One more." });
        expect(seen.participantIds).toEqual([DEMO.teacher, DEMO.parent]);
        expect(emails).toHaveLength(1);
        expect((await finds(DEMO.parent, id, subject)).history).toBe("ok");
      });
    expect((await finds(father, id, subject)).history).toBe("ok");
  });

  it("drops a message's stored notice, email and push once the link is gone", async () => {
    const { savePushSubscription } = await import("./notifications.ts");
    for (const who of [father, DEMO.parent])
      await savePushSubscription(db(), who, { endpoint: who, keys: { p256dh: "k", auth: "a" } });
    const { notice } = index.schoolSchema;
    const listed = async (who: PersonId, threadId: string) => {
      const [row] = await db()
        .select({ id: notice.id })
        .from(notice)
        .where(and(eq(notice.recipientId, who), eq(notice.path, `/inbox?c=${threadId}`)));
      return (await as(who).core.inbox()).some((n) => n.id === row!.id);
    };
    const other = "notice-972";
    const about = { schoolId: data.school.id, recipientId: father, path: "/calendar" };
    await db()
      .insert(notice)
      .values({ ...about, id: other, title: "Trip", body: "Thursday" });
    [emails.length, pushes.length] = [0, 0];
    held = [];
    try {
      const { id, other: sister } = await aboutSisters("Held back");
      expect(held).toHaveLength(2);
      expect(await listed(father, id)).toBe(true);
      await without(father, sister, async () => {
        expect(await listed(father, id)).toBe(false);
        expect(await listed(DEMO.parent, id)).toBe(true);
        // Notices about anything else stay.
        expect((await as(father).core.inbox()).map((n) => n.id)).toContain(other);
        for (const job of held!) await deliver(job);
      });
      expect(emails).toHaveLength(1);
      expect(pushes).toEqual([DEMO.parent]);
      expect(await listed(father, id)).toBe(true);
    } finally {
      held = undefined;
    }
  });

  it("still serves everyone else after a parent marks a conversation unread and loses the link", async () => {
    const { id } = await aboutSisters("Marked unread");
    expect((await as(father).messaging.update({ threadId: id, unread: true })).unread).toBe(true);
    const open = async () => {
      for (const who of [DEMO.teacher, DEMO.parent]) {
        expect(await code(as(who).messaging.inbox({}))).toBe("ok");
        const seen = await as(who).messaging.history({ threadId: id });
        // Nor when anyone read it (issue 760).
        expect(seen).not.toHaveProperty("readAt");
      }
    };
    await open();
    await without(father, notShared, open);
  });

  it("names only those a reply reaches once a parent's account is disabled, and keeps who wrote", async () => {
    const t = index.schoolSchema;
    const { id } = await aboutSisters("Disabled later");
    await as(father).messaging.send({ threadId: id, body: "From their father" });
    const his = eq(t.person.id, father);
    await db().update(t.person).set({ disabled: true }).where(his);
    try {
      const seen = await as(DEMO.teacher).messaging.history({ threadId: id });
      expect(seen.participantIds).toEqual([DEMO.teacher, DEMO.parent]);
      expect(seen.participants.map((p) => p.id)).toContain(father);
    } finally {
      await db().update(t.person).set({ disabled: false }).where(his);
    }
  });

  it("lets a teacher write to a class with their own child in it, without telling themself", async () => {
    const own = PersonId.parse("student-2");
    const me = as(daniel);
    const section = (await me.messaging.recipients()).find((c) => c.section.id === "section-20")!;
    const before = await noticesOf(daniel);
    const threads = await me.messaging.start({
      sectionId: section.section.id,
      studentIds: section.students.map((s) => s.student.id),
      subject: "Class trip",
      body: "On Thursday.",
    });
    expect(threads.map((th) => th.studentId)).toContain(own);
    for (const { participantIds } of threads) {
      expect(participantIds[0]).toBe(daniel);
      expect(new Set(participantIds).size).toBe(participantIds.length);
    }
    expect(await noticesOf(daniel)).toBe(before);
  });

  it("keeps staff whose only role comes from a group in the conversations they start", async () => {
    const { newStaff } = DEMO;
    const { core } = as(DEMO.principal);
    const scope = { kind: "school" as const };
    const role = await core.saveRole({ name: "Family contact", abilities: ["startConversations"] });
    const group = await core.saveGroup({
      name: "Family contacts",
      members: { kind: "people", personIds: [newStaff] },
      roles: [{ roleId: role.id, scope }],
    });
    try {
      const [thread] = await as(newStaff).messaging.start({
        sectionId: math,
        studentIds: [shared],
        subject: "Hello from Nura",
        body: "Welcome.",
      });
      const { id, participantIds } = thread!;
      expect(participantIds[0]).toBe(newStaff);
      const before = await noticesOf(newStaff);
      await as(DEMO.parent).messaging.send({ threadId: id, body: "Thank you." });
      expect(await noticesOf(newStaff)).toBe(before + 1);
      expect(await finds(newStaff, id, "Hello from Nura")).toMatchObject({
        threads: true,
        inbox: true,
        search: true,
        history: "ok",
        star: "ok",
      });
      expect(await code(as(newStaff).messaging.send({ threadId: id, body: "Bye." }))).toBe("ok");
    } finally {
      await core.deleteGroup({ groupId: group.id });
      await core.deleteRole({ roleId: role.id });
    }
  });

  it("agrees with withAccess on who is staff, whatever gave or took their role", async () => {
    const t = index.schoolSchema;
    const access = await import("./access.ts");
    const { startThreads } = await import("./messaging.ts");
    const schoolId = data.school.id;
    const school = { kind: "school" as const };
    const oneClass = { kind: "classes" as const, sectionIds: [math] };
    type Case = {
      roles: ("teacher" | "admin" | "parent")[];
      grant?: typeof school | typeof oneClass;
      group?: { members?: "teachers"; scopes: (typeof school | typeof oneClass)[] };
      person?: { disabled?: boolean; leftOn?: string };
      covers?: true;
      /** In it as a recipient, not as the one who started it. */
      recipient?: true;
      ownChild?: true;
      /** Could they read it on main, where being in it was enough? Can they now? */
      reads: { main: boolean; now: boolean };
    };
    const kept = { main: true, now: true };
    const refused = { main: false, now: false };
    // Allowed on main, and what issue 972 is about: no staff role left, and not their child.
    const closed = { main: true, now: false };
    const cases: Record<string, Case> = {
      "a teacher": { roles: ["teacher"], reads: kept },
      "a substitute": { roles: ["teacher"], covers: true, reads: kept },
      "own role, school-wide": { roles: ["admin"], grant: school, reads: kept },
      "own role, one class": { roles: ["admin"], grant: oneClass, reads: kept },
      "group role, school-wide": { roles: [], group: { scopes: [school] }, reads: kept },
      "group role, one class": { roles: [], group: { scopes: [oneClass] }, reads: kept },
      "a teacher in the teachers' group": {
        roles: ["teacher"],
        group: { members: "teachers", scopes: [school] },
        reads: kept,
      },
      "a teacher and parent": { roles: ["teacher", "parent"], reads: kept },
      "a parent with a group role": {
        roles: ["parent"],
        group: { scopes: [school] },
        reads: kept,
      },
      "a teacher with a leaving date": {
        roles: ["teacher"],
        person: { leftOn: "2026-12-01" },
        reads: kept,
      },
      "a disabled teacher": { roles: ["teacher"], person: { disabled: true }, reads: refused },
      "disabled, with a group role": {
        roles: [],
        group: { scopes: [school] },
        person: { disabled: true },
        reads: refused,
      },
      "last role removed": { roles: [], reads: refused },
      "in a group that gives no role": { roles: [], group: { scopes: [] }, reads: refused },
      "last role removed, still a parent": { roles: ["parent"], reads: closed },
      "a parent, while only teachers get a group role": {
        roles: ["parent"],
        group: { members: "teachers", scopes: [school] },
        reads: closed,
      },
      "last role removed, own child": { roles: ["parent"], ownChild: true, reads: kept },
      "a recipient, not a parent of the child": {
        roles: ["parent"],
        recipient: true,
        reads: closed,
      },
      "a recipient with a group role, not a parent of the child": {
        roles: ["parent"],
        group: { scopes: [school] },
        recipient: true,
        reads: closed,
      },
      "a recipient, own child": {
        roles: ["parent"],
        recipient: true,
        ownChild: true,
        reads: kept,
      },
    };
    await db().insert(t.staffRole).values({ id: "role-972", schoolId, name: "Role 972" });
    const found: Record<string, unknown> = {};
    const wanted: Record<string, unknown> = {};
    for (const [i, [name, c]] of Object.entries(cases).entries()) {
      const id = PersonId.parse(`case-${i}`);
      const [row] = await db()
        .insert(t.person)
        .values({
          ...{ id, schoolId, givenName: name, familyName: "Case", roles: c.roles },
          ...{ email: `${id}@example.com`, ...c.person },
        })
        .returning();
      if (c.grant)
        await db().insert(t.roleGrant).values({ roleId: "role-972", personId: id, scope: c.grant });
      if (c.group)
        await db()
          .insert(t.staffGroup)
          .values({
            id: "group-972",
            schoolId,
            name: "Group 972",
            members: c.group.members
              ? { kind: c.group.members }
              : { kind: "people", personIds: [id] },
            roles: c.group.scopes.map((scope) => ({ roleId: "role-972", scope })),
          });
      if (c.covers)
        await db()
          .insert(t.coverGrant)
          .values({
            ...{ id, schoolId, sectionId: geometry, teacherId: id, grantedBy: DEMO.principal },
            ...{ startsOn: "2026-01-01", endsOn: "2027-12-31" },
          });
      if (c.ownChild) await db().insert(t.guardianship).values(link(id, notShared));
      access.forgetSchoolWide(schoolId);

      const [teacher] = await db().select().from(t.person).where(eq(t.person.id, DEMO.teacher));
      const [started] = await startThreads(
        db(),
        c.recipient ? teacher! : row!,
        "2026-12-01T09:00:00",
        [
          {
            ...{ schoolId, subject: name, studentId: notShared, body: "Hello." },
            to: c.recipient ? [id, DEMO.parent] : [DEMO.parent],
          },
        ],
      );
      const threadId = started!.id;
      const reply = await as(DEMO.parent).messaging.send({ threadId, body: "A reply." });
      const read = (await code(as(id).messaging.history({ threadId }))) === "ok";
      const inbox = await as(id)
        .messaging.inbox({})
        .then(
          (r) => r.items.some((th) => th.id === threadId),
          () => false,
        );
      const [viewer] = await access.withAccess(db(), [row!]);
      const notices = await db().select().from(t.notice).where(eq(t.notice.recipientId, id));
      found[name] = {
        read,
        inbox,
        told: notices.length > 0,
        shown: reply.participantIds.includes(id),
      };
      // Someone past their leaving date is told nothing (issue 925), on main too.
      wanted[name] = {
        read: c.reads.now,
        inbox: c.reads.now,
        told: c.reads.now && !c.person?.leftOn,
        shown: c.reads.now,
      };
      // Whoever main let in and is staff today keeps what they started; nobody gains one.
      const staff = access.isStaff(viewer!) && !c.person?.disabled;
      const byStaff = c.recipient || c.ownChild ? c.reads.now : staff;
      expect([name, c.reads.now]).toEqual([name, byStaff]);
      expect([name, c.reads.now && !c.reads.main]).toEqual([name, false]);
      await db().delete(t.staffGroup).where(eq(t.staffGroup.id, "group-972"));
      await db().delete(t.guardianship).where(eq(t.guardianship.guardianId, id));
    }
    access.forgetSchoolWide(schoolId);
    expect(found).toEqual(wanted);
  });

  it("keeps a student's conversations open to their guardians after the student left", async () => {
    const t = index.schoolSchema;
    const id = "old-left";
    await oldThread(id, shared, math);
    const child = eq(t.person.id, shared);
    await db().update(t.person).set({ leftOn: "2026-12-01" }).where(child);
    try {
      expect((await finds(second, id, `Subject ${id}`)).history).toBe("ok");
      expect(await code(as(second).messaging.send({ threadId: id, body: "Records?" }))).toBe("ok");
    } finally {
      await db().update(t.person).set({ leftOn: null }).where(child);
    }
  });

  it("keeps the teacher who started it in, and tells only the child's guardians of a cancelled conference", async () => {
    const t = index.schoolSchema;
    // A parent of the shared child who teaches the other one writes as the teacher.
    await db()
      .insert(t.sectionMember)
      .values({ sectionId: geometry, personId: staffParent, kind: "teacher" });
    const [thread] = await as(staffParent).messaging.start({
      sectionId: geometry,
      studentIds: [notShared],
      subject: "Proofs",
      body: "Well done.",
    });
    expect(thread!.participantIds).toEqual([staffParent, father, DEMO.parent]);
    expect((await as(staffParent).messaging.history({ threadId: thread!.id })).id).toBe(thread!.id);

    const before = await noticesOf(second);
    await as(DEMO.parent).conferences.book({ slotId: "conference-1", studentId: notShared });
    await as(DEMO.teacher).conferences.cancel({ slotId: "conference-1" });
    const told = (await as(DEMO.teacher).messaging.threads()).filter((th) =>
      /Conference cancelled: |أُلغي لقاء /.test(th.subject),
    );
    expect(people(...told.flatMap((th) => th.participantIds.slice(1)))).toEqual(
      people(father, DEMO.parent),
    );
    expect(await noticesOf(second)).toBe(before);
  });

  it("names only a student's own guardians in the OneRoster export", async () => {
    const files = await as(DEMO.principal).exports.oneRoster({ email: false, parents: true });
    const [header, ...rows] = parseCsv(files["users.csv"]!);
    const cell = (id: PersonId) =>
      rows.find((r) => r[header!.indexOf("sourcedId")] === id)![
        header!.indexOf("agentSourcedIds")
      ]!;
    expect(
      people(
        ...cell(notShared)
          .split(",")
          .map((id) => PersonId.parse(id)),
      ),
    ).toEqual(people(father, DEMO.parent));
    expect(cell(shared).split(",")).toEqual(expect.arrayContaining([DEMO.parent, second]));
  });
});
