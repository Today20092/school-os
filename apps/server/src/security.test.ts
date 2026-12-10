// Needs PostgreSQL: set CONTROL_DATABASE_URL (CI does). Issue 122: every forbidden call is refused by
// the server over HTTP, with two schools in their own databases (docs/privacy.md, ADR 0004, ADR 0007).
import { ORPCError } from "@orpc/client";
import { PersonId, SectionId, type ApiClient } from "@school-os/contract";
import { DEMO } from "@school-os/fake-data";
import { and, eq } from "drizzle-orm";
import * as z from "zod";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { FAKE_SCHOOL_NOW, serverAs, suiteDatabases } from "./test-databases.ts";
import { describePostgres } from "./testing.ts";

describePostgres("forbidden calls on PostgreSQL", () => {
  let app: typeof import("./app.ts").app;
  let router: typeof import("./app.ts").router;
  let index: typeof import("./db/index.ts");
  let admin: typeof import("./admin.ts");
  let schoolA: string;
  const dbs = suiteDatabases("security");
  const dbUrl = dbs.url;
  const run = `${process.pid}_${Date.now().toString(36)}`;
  const A_HOST = "localhost";
  const B_HOST = "school-b.test";
  const B = `school-b-${run}`;
  const B_PRINCIPAL = PersonId.parse("b-principal");
  const B_SECTION = SectionId.parse("b-section");
  const filesDir = join(tmpdir(), `school-os-files-${run}`);

  beforeAll(async () => {
    // Its own control database, so other test files' schools and revoke-sessions don't race it.
    // Seed creates it through the maintenance database.
    process.env["CONTROL_DATABASE_URL"] = dbUrl("control");
    process.env["FILE_STORAGE_DIR"] = filesDir;
    // The fake school's fixed day, so "today" and "late" don't depend on when this runs.
    (await import("./clock.ts")).setNow(FAKE_SCHOOL_NOW);
    index = await import("./db/index.ts");
    admin = await import("./admin.ts");
    ({ app, router } = await import("./app.ts"));
    const { seed } = await import("./db/seed.ts");
    const data = await seed({ hostname: A_HOST, databaseUrl: dbUrl("a") });
    schoolA = data.school.id;
    await admin.addSchool({ id: B, hostname: B_HOST, name: "School B", databaseUrl: dbUrl("b") });
    const b = index.schoolDb(dbUrl("b"));
    const t = index.schoolSchema;
    await b.insert(t.person).values({
      id: B_PRINCIPAL,
      schoolId: B,
      givenName: "Bea",
      familyName: "Test",
      roles: ["admin"],
      permissions: ["principal"],
    });
    const { teacherIds: _t, studentIds: _s, ...section } = data.sections[0]!;
    await b.insert(t.section).values({ ...section, id: B_SECTION, schoolId: B });
  }, 120_000);

  afterAll(async () => {
    await index.closeAll();
    await dbs.drop();
  }, 60_000);

  const on: Record<string, ReturnType<typeof serverAs>> = {
    [A_HOST]: serverAs(() => app, A_HOST),
    [B_HOST]: serverAs(() => app, B_HOST),
  };
  const signIn = (personId: string, host = A_HOST) => on[host]!.signIn(personId);
  const clientOn = (host: string, cookie?: string) =>
    on[host]!(undefined, cookie ? { cookie } : {});
  const as = (personId: string, host = A_HOST) => on[host]!(personId);
  const code = (p: Promise<unknown>) =>
    p.then(
      () => "ok",
      (e: unknown) => (e instanceof ORPCError ? e.code : String(e)),
    );
  const sectionsOf = async () => as(DEMO.principal).core.sections({});

  // One call per served procedure. A procedure added to the router without an entry here fails the
  // first test: write its forbidden cases below too.
  const unauthenticated: Record<string, ((c: ApiClient) => Promise<unknown>) | "public"> = {
    "core.me": (c) => c.core.me(),
    "core.viewers": "public", // The View as list: development viewers only, empty in production.
    "core.setLanguage": (c) => c.core.setLanguage({ language: "ar" }),
    "core.sections": (c) => c.core.sections({}),
    "core.roster": (c) => c.core.roster({ sectionId: "any" }),
    "core.grantCover": (c) =>
      c.core.grantCover({
        sectionId: "any",
        teacherId: DEMO.teacher,
        startsOn: "2026-12-01",
        endsOn: "2026-12-01",
      }),
    "core.permissions": (c) => c.core.permissions(),
    "core.setPermissions": (c) =>
      c.core.setPermissions({ personId: DEMO.office, permissions: ["office"] }),
    "core.teachers": (c) => c.core.teachers(),
    "core.inbox": (c) => c.core.inbox(),
    "core.savePushSubscription": (c) =>
      c.core.savePushSubscription({
        endpoint: "https://fcm.googleapis.com/fcm/send/x",
        keys: { p256dh: "k", auth: "a" },
      }),
    "assignments.todo": (c) => c.assignments.todo({ studentId: DEMO.student612 }),
    "assignments.toGrade": (c) => c.assignments.toGrade(),
    "assignments.list": (c) => c.assignments.list({ sectionId: "any" }),
    "assignments.get": (c) => c.assignments.get({ assignmentId: "any" }),
    "assignments.save": (c) =>
      c.assignments.save({
        sectionId: "any",
        categoryId: "any",
        title: "x",
        kind: "homework",
        description: "",
        dueAt: "2026-12-01T23:59:00",
        pointsPossible: 1,
        submission: "online",
        attachments: [],
      }),
    "assignments.submit": (c) =>
      c.assignments.submit({ assignmentId: "any", text: "x", attachments: [] }),
    "assignments.queue": (c) => c.assignments.queue({ assignmentId: "any" }),
    "assignments.grade": (c) =>
      c.assignments.grade({ assignmentId: "any", studentId: "any", score: 1 }),
    "assignments.setPosted": (c) => c.assignments.setPosted({ assignmentId: "any", posted: true }),
    "attendance.forStudent": (c) => c.attendance.forStudent({ studentId: DEMO.student612 }),
    "attendance.sectionToday": (c) => c.attendance.sectionToday({ sectionId: "any" }),
    "attendance.take": (c) =>
      c.attendance.take({ sectionId: "any", entries: [], date: "2026-01-01" }),
    "attendance.absencesToday": (c) => c.attendance.absencesToday(),
    "attendance.correct": (c) =>
      c.attendance.correct({
        studentId: DEMO.student612,
        date: "2026-12-01",
        sectionId: null,
        status: "present",
        reason: "x",
      }),
    "attendance.register": (c) => c.attendance.register({ from: "2026-12-01", to: "2026-12-01" }),
    "gradebook.studentGrades": (c) => c.gradebook.studentGrades({ studentId: DEMO.student612 }),
    "gradebook.section": (c) => c.gradebook.section({ sectionId: "any" }),
    "gradebook.setResult": (c) =>
      c.gradebook.setResult({ lineItemId: "any", studentId: "any", score: 1 }),
    "gradebook.trend": (c) => c.gradebook.trend({ studentId: DEMO.student612 }),
    "gradebook.glance": (c) => c.gradebook.glance({ sectionId: "any" }),
    "announcements.list": (c) => c.announcements.list({}),
    "announcements.reach": (c) => c.announcements.reach({ audience: { scope: "school" } }),
    "announcements.create": (c) =>
      c.announcements.create({ title: "x", body: "y", audience: { scope: "school" } }),
    "announcements.update": (c) => c.announcements.update({ id: "any", title: "x", body: "y" }),
    "announcements.delete": (c) => c.announcements.delete({ id: "any" }),
    "calendar.events": (c) => c.calendar.events({ from: "2026-12-01", to: "2026-12-02" }),
    "calendar.sections": (c) => c.calendar.sections(),
    "calendar.createPersonal": (c) => c.calendar.createPersonal({ title: "x", date: "2026-12-01" }),
    "calendar.feed": (c) => c.calendar.feed({ scope: "me" }),
    "calendar.feedLink": (c) => c.calendar.feedLink(),
    "calendar.resetFeed": (c) => c.calendar.resetFeed(),
    "calendar.feedSettings": (c) => c.calendar.feedSettings(),
    "calendar.setFeedSettings": (c) =>
      c.calendar.setFeedSettings({ enabled: true, offForRoles: [], publicFeed: true }),
    "messaging.threads": (c) => c.messaging.threads(),
    "messaging.recipients": (c) => c.messaging.recipients(),
    "messaging.start": (c) =>
      c.messaging.start({ sectionId: "any", studentIds: ["any"], subject: "x", body: "y" }),
    "messaging.send": (c) => c.messaging.send({ threadId: "any", body: "y" }),
    "messaging.update": (c) => c.messaging.update({ threadId: "any", starred: true }),
    "messaging.oversee": (c) => c.messaging.oversee({ threadId: "any", reason: "check" }),
    "imports.preview": (c) => c.imports.preview({ csv: "x" }),
    "imports.commit": (c) => c.imports.commit({ csv: "x", decisions: {} }),
    "exports.oneRoster": (c) => c.exports.oneRoster({ email: false, parents: false }),
    "feedback.send": (c) => c.feedback.send({ page: "/", note: "x" }),
    "feedback.list": (c) => c.feedback.list(),
  };

  it("uploads and downloads a file for signed-in people of this school only", async () => {
    const { cookie } = await signIn(DEMO.teacher);
    const upload = (host: string, type: string, withCookie = cookie) => {
      const form = new FormData();
      form.set("file", new File(["hello"], "note.txt", { type }));
      return app.fetch(
        new Request(`http://${host}/files`, {
          method: "POST",
          headers: withCookie ? { cookie: withCookie } : {},
          body: form,
        }),
      );
    };
    expect((await upload(A_HOST, "text/plain", "")).status).toBe(401);
    expect((await upload(A_HOST, "text/html")).status).toBe(400);
    const res = await upload(A_HOST, "text/plain");
    expect(res.status).toBe(201);
    const { key } = z.object({ key: z.string() }).parse(await res.json());
    const get = (host: string, withCookie = cookie) =>
      app.fetch(new Request(`http://${host}/files/${key}`, { headers: { cookie: withCookie } }));
    // A file downloads only through a record that links it (server.test.ts covers the linked case).
    expect((await get(A_HOST)).status).toBe(404);
    expect((await get(A_HOST, "")).status).toBe(401);
    // School B has no such file, even for its own principal.
    expect((await get(B_HOST, (await signIn(B_PRINCIPAL, B_HOST)).cookie)).status).toBe(404);
    const getKey = (k: string) =>
      app.fetch(new Request(`http://${A_HOST}/files/${k}`, { headers: { cookie } }));
    expect((await getKey("missing.txt")).status).toBe(404);
    expect((await getKey("bad%20key")).status).toBe(404);
    // An unlinked key is refused before storage is read; storage.test.ts covers a disk failure.
    await rm(filesDir, { recursive: true, force: true });
  });

  it("answers 404 for a host name with no school, on every school route", async () => {
    for (const path of ["/rpc/core/me", "/auth/get-session", "/files/x", "/calendar/public.ics"]) {
      const res = await app.fetch(new Request(`http://no-school.invalid${path}`));
      expect([path, res.status]).toEqual([path, 404]);
    }
  });

  it("lists teachers for cover to the office and Principal only", async () => {
    const teachers = await as(DEMO.office).core.teachers();
    expect(teachers.map((p) => p.id)).toContain(DEMO.homeroomTeacher);
    expect(teachers.every((p) => p.roles.includes("teacher"))).toBe(true);
    for (const who of [DEMO.teacher, DEMO.billing, DEMO.parent])
      expect([who, await code(as(who).core.teachers())]).toEqual([who, "FORBIDDEN"]);
  });

  it("offers no View as people in production", async () => {
    const { config } = await import("./config.ts");
    config.dev = false;
    try {
      expect(await clientOn(A_HOST).core.viewers()).toEqual([]);
    } finally {
      config.dev = true;
    }
  });

  it("a teacher stops seeing a student once their enrolment ends", async () => {
    const t = index.schoolSchema;
    const teacher = as(DEMO.teacher);
    const mine = await teacher.core.sections({});
    const counts = new Map<string, number>();
    for (const s of mine) for (const id of s.studentIds) counts.set(id, (counts.get(id) ?? 0) + 1);
    const section = mine.find((s) => s.studentIds.some((id) => counts.get(id) === 1))!;
    const studentId = section.studentIds.find((id) => counts.get(id) === 1)!;
    expect(await code(teacher.core.sections({ studentId }))).toBe("ok");
    const { today } = await teacher.core.me();
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    await index
      .schoolDb(dbUrl("a"))
      .update(t.sectionMember)
      .set({ endsOn: d.toISOString().slice(0, 10) })
      .where(
        and(eq(t.sectionMember.sectionId, section.id), eq(t.sectionMember.personId, studentId)),
      );
    expect(await code(teacher.core.sections({ studentId }))).toBe("FORBIDDEN");
  });

  it("the audit log: Principal reads cover grants, other staff are refused", async () => {
    const office = as(DEMO.office);
    const [section] = await sectionsOf();
    await office.core.grantCover(cover(section!.id));
    const { log } = await as(DEMO.principal).core.permissions();
    expect(log.some((e) => e.action === "cover.granted" && e.actorId === DEMO.office)).toBe(true);
    expect(await code(office.core.permissions())).toBe("FORBIDDEN");
  });

  it("only a Principal changes permissions; it's logged and the last Principal stays", async () => {
    const principal = as(DEMO.principal);
    const set = (c: ApiClient, permissions: ("principal" | "office" | "billing")[]) =>
      c.core.setPermissions({ personId: DEMO.office, permissions });
    expect(await code(set(as(DEMO.office), ["office", "principal"]))).toBe("FORBIDDEN");
    expect(await code(set(as(DEMO.teacher), ["office"]))).toBe("FORBIDDEN");
    const updated = await set(principal, ["office", "billing", "office"]);
    expect(updated.permissions).toEqual(["billing", "office"]);
    const { log } = await principal.core.permissions();
    expect(
      log.some(
        (e) =>
          e.action === "permissions.changed" &&
          e.subjectId === DEMO.office &&
          e.actorId === DEMO.principal,
      ),
    ).toBe(true);
    await set(principal, ["office"]);
    expect(
      await code(
        principal.core.setPermissions({ personId: DEMO.principal, permissions: ["office"] }),
      ),
    ).toBe("BAD_REQUEST");
    expect(
      await code(principal.core.setPermissions({ personId: DEMO.parent, permissions: ["office"] })),
    ).toBe("NOT_FOUND");
  });

  it("anyone signed in sends feedback; only a Principal reads it, without the page's query string", async () => {
    const note = `Hard to find the roster ${run}`;
    await as(DEMO.parent).feedback.send({ page: "/messages?search=Haddad", note });
    expect(await code(as(DEMO.teacher).feedback.list())).toBe("FORBIDDEN");
    expect(await code(as(DEMO.office).feedback.list())).toBe("FORBIDDEN");
    const mine = (await as(DEMO.principal).feedback.list()).find((f) => f.note === note);
    expect(mine).toMatchObject({ personId: DEMO.parent, page: "/messages" });
  });

  it("only a Principal exports OneRoster, with email and parents only when asked, and it's logged", async () => {
    const opts = { email: false, parents: false };
    expect(await code(as(DEMO.office).exports.oneRoster(opts))).toBe("FORBIDDEN");
    expect(await code(as(DEMO.teacher).exports.oneRoster(opts))).toBe("FORBIDDEN");
    const principal = as(DEMO.principal);
    const plain = await principal.exports.oneRoster(opts);
    expect(Object.keys(plain)).toEqual(
      expect.arrayContaining(["users.csv", "classes.csv", "enrollments.csv", "manifest.csv"]),
    );
    expect(plain["users.csv"]).not.toContain("@");
    expect(plain["users.csv"]).not.toContain(",parent,");
    const full = await principal.exports.oneRoster({ email: true, parents: true });
    expect(full["users.csv"]).toContain("@");
    const rows = await index
      .schoolDb(dbUrl("a"))
      .select()
      .from(index.schoolSchema.auditEntry)
      .where(eq(index.schoolSchema.auditEntry.action, "records.exported"));
    expect(rows.map((r) => r.details["includes"])).toEqual(
      expect.arrayContaining([[], ["email", "parents"]]),
    );
  });

  it("a person reads only their own inbox and saves a push subscription", async () => {
    const parent = as(DEMO.parent);
    await parent.core.savePushSubscription({
      endpoint: `https://fcm.googleapis.com/fcm/send/${run}`,
      keys: { p256dh: "k", auth: "a" },
    });
    const t = index.schoolSchema;
    const a = index.schoolDb(dbUrl("a"));
    const subs = await a
      .select()
      .from(t.pushSubscription)
      .where(eq(t.pushSubscription.personId, DEMO.parent));
    expect(subs.map((s) => s.endpoint)).toContain(`https://fcm.googleapis.com/fcm/send/${run}`);
    await a.insert(t.notice).values({
      id: `n-${run}`,
      schoolId: schoolA,
      recipientId: DEMO.parent,
      title: "Trip",
      body: "Bring lunch",
    });
    expect((await parent.core.inbox()).map((n) => n.title)).toContain("Trip");
    expect((await as(DEMO.teacher).core.inbox()).map((n) => n.id)).not.toContain(`n-${run}`);
  });

  it("refuses every served procedure without a session", async () => {
    const served: string[] = [];
    const walk = (node: object, path: string[]) => {
      for (const [key, value] of Object.entries(node)) {
        if (value && typeof value === "object" && "~orpc" in value)
          served.push([...path, key].join("."));
        else if (value && typeof value === "object") walk(value, [...path, key]);
      }
    };
    walk(router, []);
    expect(served.toSorted()).toEqual(Object.keys(unauthenticated).toSorted());
    const anonymous = clientOn(A_HOST);
    for (const [path, call] of Object.entries(unauthenticated)) {
      if (call === "public") continue;
      expect([path, await code(call(anonymous))]).toEqual([path, "UNAUTHORIZED"]);
    }
  });

  it("keeps schools apart: no sign-in, session or record crosses to another school", async () => {
    const aPrincipal = (await signIn(DEMO.principal)).cookie;
    // A's session means nothing on B's host, and B's people can't sign in on A's.
    expect(await code(clientOn(B_HOST, aPrincipal).core.me())).toBe("UNAUTHORIZED");
    expect((await signIn(B_PRINCIPAL, A_HOST)).status).toBe(404);
    expect((await signIn(DEMO.principal, B_HOST)).status).toBe(404);
    // Each principal sees only their own school's classes.
    const a = clientOn(A_HOST, aPrincipal);
    const b = as(B_PRINCIPAL, B_HOST);
    expect((await b.core.me()).school.id).toBe(B);
    expect((await b.core.sections({})).map((s) => s.id)).toEqual([B_SECTION]);
    expect((await a.core.sections({})).map((s) => s.id)).not.toContain(B_SECTION);
    const aSection = (await a.core.sections({}))[0]!.id;
    expect(await code(b.core.roster({ sectionId: aSection }))).toBe("NOT_FOUND");
    expect(await code(a.core.roster({ sectionId: B_SECTION }))).toBe("NOT_FOUND");
    // A's student doesn't exist in B: B's principal gets nothing back.
    expect(await b.core.sections({ studentId: DEMO.student612 })).toEqual([]);
    // B can't hand cover in its school to A's teacher.
    const grant = {
      sectionId: B_SECTION,
      teacherId: DEMO.teacher,
      startsOn: "2026-12-01",
      endsOn: "2026-12-01",
    };
    expect(await code(b.core.grantCover(grant))).toBe("BAD_REQUEST");
  });

  it("parents see only their own children, and a second home sees no custody note", async () => {
    const parent = as(DEMO.parent);
    const children = (await parent.core.me()).students.map((s) => s.id);
    const sections = await sectionsOf();
    const stranger = sections.flatMap((s) => s.studentIds).find((id) => !children.includes(id))!;
    expect(await code(parent.core.sections({ studentId: stranger }))).toBe("FORBIDDEN");
    expect(await code(parent.core.roster({ sectionId: sections[0]!.id }))).toBe("FORBIDDEN");
    expect(
      await code(parent.core.grantCover({ ...cover(sections[0]!.id), teacherId: DEMO.teacher })),
    ).toBe("FORBIDDEN");

    // The split household: the second home's guardian has only that child, and a teacher gets the
    // flag, never the court note.
    const t = index.schoolSchema;
    const db = index.schoolDb(dbUrl("a"));
    const [split] = await db
      .select()
      .from(t.guardianship)
      .where(eq(t.guardianship.separateHousehold, true));
    const second = as(split!.guardianId);
    expect((await second.core.me()).students.map((s) => s.id)).toEqual([split!.studentId]);
    expect(await code(second.core.sections({ studentId: stranger }))).toBe("FORBIDDEN");
    const theirClass = sections.find((s) => s.studentIds.includes(split!.studentId))!;
    const teacher = as(theirClass.teacherIds[0]!);
    const roster = await teacher.core.roster({ sectionId: theirClass.id });
    expect(roster.find((p) => p.id === split!.studentId)).toMatchObject({ custody: "askOffice" });
    expect(JSON.stringify(roster)).not.toContain("Court order");
  });

  const cover = (sectionId: string, startsOn = "2026-12-01", endsOn = startsOn) => ({
    sectionId,
    teacherId: DEMO.homeroomTeacher,
    startsOn,
    endsOn,
  });

  it("staff stay inside their role and permission set", async () => {
    const sections = await sectionsOf();
    const notTaught = sections.find((s) => !s.teacherIds.includes(DEMO.teacher))!;
    const someStudent = notTaught.studentIds[0]!;
    const teacher = as(DEMO.teacher);
    expect(await code(teacher.core.roster({ sectionId: notTaught.id }))).toBe("FORBIDDEN");
    expect(await code(teacher.core.grantCover(cover(notTaught.id)))).toBe("FORBIDDEN");
    // Billing sees no class lists, rosters or students' classes.
    const billing = as(DEMO.billing);
    expect(await billing.core.sections({})).toEqual([]);
    expect(await code(billing.core.roster({ sectionId: notTaught.id }))).toBe("FORBIDDEN");
    expect(await code(billing.core.sections({ studentId: someStudent }))).toBe("FORBIDDEN");
    expect(await code(billing.core.grantCover(cover(notTaught.id)))).toBe("FORBIDDEN");
    // Students read no rosters and no one else's classes.
    const student = as(DEMO.student612);
    expect(await code(student.core.roster({ sectionId: notTaught.id }))).toBe("FORBIDDEN");
    const other = notTaught.studentIds.find((id) => id !== DEMO.student612)!;
    expect(await code(student.core.sections({ studentId: other }))).toBe("FORBIDDEN");
  });

  it("a teacher-parent gets no staff powers over their child's other classes", async () => {
    const teacherParent = as(DEMO.teacherParent);
    const children = (await teacherParent.core.me()).students.map((s) => s.id);
    expect(children.length).toBeGreaterThan(0);
    const sections = await sectionsOf();
    const childsOther = sections.find(
      (s) =>
        s.studentIds.some((id) => children.includes(id)) &&
        !s.teacherIds.includes(DEMO.teacherParent),
    )!;
    expect(await code(teacherParent.core.roster({ sectionId: childsOther.id }))).toBe("FORBIDDEN");
    const notTaught = sections.find(
      (s) =>
        !s.teacherIds.includes(DEMO.teacherParent) &&
        !s.studentIds.some((id) => children.includes(id)),
    )!;
    expect(await code(teacherParent.core.roster({ sectionId: notTaught.id }))).toBe("FORBIDDEN");
    expect(await code(teacherParent.core.grantCover(cover(notTaught.id)))).toBe("FORBIDDEN");
  });

  it("a substitute loses the roster when the cover ends, and has none before it starts", async () => {
    const office = as(DEMO.office);
    const { today } = await office.core.me();
    const day = (n: number) => {
      const d = new Date(`${today}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + n);
      return d.toISOString().slice(0, 10);
    };
    const sections = await sectionsOf();
    const [expired, future] = sections.filter((s) => !s.teacherIds.includes(DEMO.homeroomTeacher));
    await office.core.grantCover(cover(expired!.id, day(-3), day(-1)));
    await office.core.grantCover(cover(future!.id, day(1), day(3)));
    const sub = as(DEMO.homeroomTeacher);
    expect(await code(sub.core.roster({ sectionId: expired!.id }))).toBe("FORBIDDEN");
    expect(await code(sub.core.roster({ sectionId: future!.id }))).toBe("FORBIDDEN");
    const own = (await sub.core.sections({})).map((s) => s.id);
    expect(own).not.toContain(expired!.id);
    expect(own).not.toContain(future!.id);
  });

  it("the gradebook, grades, to-do and to-grade refuse everyone outside the rules (issue 129)", async () => {
    const sections = await sectionsOf();
    const principal = as(DEMO.principal);
    const mathClass = sections.find(
      (s) => s.teacherIds.includes(DEMO.teacher) && s.studentIds.includes(DEMO.student612),
    )!;
    const parentsKids = (await as(DEMO.parent).core.me()).students.map((s) => s.id);
    const taughtStudents = new Set(
      sections.filter((s) => s.teacherIds.includes(DEMO.teacher)).flatMap((s) => s.studentIds),
    );
    // A class neither the teacher nor the substitute below teaches, and a student there whom
    // neither the teacher nor the parent has any link to.
    const notTaught = sections.find(
      (s) =>
        !s.teacherIds.includes(DEMO.teacher) &&
        !s.teacherIds.includes(DEMO.homeroomTeacher) &&
        s.studentIds.some((id) => !taughtStudents.has(id) && !parentsKids.includes(id)),
    )!;
    const stranger = notTaught.studentIds.find(
      (id) => !taughtStudents.has(id) && !parentsKids.includes(id),
    )!;
    const [item] = (await principal.gradebook.section({ sectionId: mathClass.id })).lineItems;
    const [otherItem] = (await principal.gradebook.section({ sectionId: notTaught.id })).lineItems;
    const score = (lineItemId: string, studentId: string) => ({ lineItemId, studentId, score: 1 });
    /** Every read of one student's grades and work. */
    const studentReads = (c: ApiClient, studentId: string) => [
      c.gradebook.studentGrades({ studentId }),
      c.gradebook.trend({ studentId }),
      c.assignments.todo({ studentId }),
    ];
    const classReads = (c: ApiClient, sectionId: string) => [
      c.gradebook.section({ sectionId }),
      c.gradebook.glance({ sectionId }),
    ];
    const codes = (calls: Promise<unknown>[]) => Promise.all(calls.map(code));
    const refused = (n: number) => Array<string>(n).fill("FORBIDDEN");

    // Billing: no grades, no gradebooks, no grading.
    const billing = as(DEMO.billing);
    expect(await codes(studentReads(billing, DEMO.student612))).toEqual(refused(3));
    expect(await codes(classReads(billing, mathClass.id))).toEqual(refused(2));
    expect(await code(billing.gradebook.setResult(score(item!.id, DEMO.student612)))).toBe(
      "FORBIDDEN",
    );
    expect(await billing.assignments.toGrade()).toEqual([]);

    // A parent: only their own children, never a gradebook or a score.
    const parent = as(DEMO.parent);
    const [child] = (await parent.core.me()).students;
    expect(await codes(studentReads(parent, stranger))).toEqual(refused(3));
    expect(await codes(classReads(parent, mathClass.id))).toEqual(refused(2));
    expect(await code(parent.gradebook.setResult(score(item!.id, child!.id)))).toBe("FORBIDDEN");

    // A guardian without seesGrades: the child's classes, but no grades or work (docs/privacy.md).
    const t = index.schoolSchema;
    const db = index.schoolDb(dbUrl("a"));
    const [limited] = await db
      .select()
      .from(t.guardianship)
      .where(eq(t.guardianship.seesGrades, false));
    const noGrades = as(limited!.guardianId);
    expect(await code(noGrades.core.sections({ studentId: limited!.studentId }))).toBe("ok");
    expect(await codes(studentReads(noGrades, limited!.studentId))).toEqual(refused(3));

    // A student: only themself; no class gradebook, no scores, nothing to grade.
    const student = as(DEMO.student612);
    expect(await codes(studentReads(student, stranger))).toEqual(refused(3));
    expect(await codes(classReads(student, mathClass.id))).toEqual(refused(2));
    expect(await code(student.gradebook.setResult(score(item!.id, DEMO.student612)))).toBe(
      "FORBIDDEN",
    );
    expect(await student.assignments.toGrade()).toEqual([]);

    // A teacher: only their own classes and students.
    const teacher = as(DEMO.teacher);
    expect(await codes(classReads(teacher, notTaught.id))).toEqual(refused(2));
    expect(await code(teacher.gradebook.setResult(score(otherItem!.id, stranger)))).toBe(
      "FORBIDDEN",
    );
    expect(await codes(studentReads(teacher, stranger))).toEqual(refused(3));
    // The office reads every gradebook but changes no score.
    const office = as(DEMO.office);
    expect(await codes(classReads(office, notTaught.id))).toEqual(["ok", "ok"]);
    expect(await code(office.gradebook.setResult(score(otherItem!.id, stranger)))).toBe(
      "FORBIDDEN",
    );

    // A teacher-parent never scores their own child, even in a class they teach.
    const teacherParent = as(DEMO.teacherParent);
    const ownKids = (await teacherParent.core.me()).students.map((s) => s.id);
    const ownClass = sections.find(
      (s) =>
        s.teacherIds.includes(DEMO.teacherParent) &&
        s.studentIds.some((id) => ownKids.includes(id)),
    )!;
    const kid = ownClass.studentIds.find((id) => ownKids.includes(id))!;
    const [ownItem] = (await principal.gradebook.section({ sectionId: ownClass.id })).lineItems;
    expect(await code(teacherParent.gradebook.setResult(score(ownItem!.id, kid)))).toBe(
      "FORBIDDEN",
    );

    // A substitute covering a class today gets its roster, not its gradebook (issue 121).
    const { today } = await office.core.me();
    await office.core.grantCover(cover(notTaught.id, today, today));
    const sub = as(DEMO.homeroomTeacher);
    expect(await code(sub.core.roster({ sectionId: notTaught.id }))).toBe("ok");
    expect(await codes(classReads(sub, notTaught.id))).toEqual(refused(2));
    expect(await code(sub.gradebook.setResult(score(otherItem!.id, stranger)))).toBe("FORBIDDEN");

    // Unknown classes, work and students are not found, and nothing crosses to another school.
    expect(await code(principal.gradebook.section({ sectionId: "no-such-class" }))).toBe(
      "NOT_FOUND",
    );
    expect(await code(principal.gradebook.setResult(score("no-such-work", stranger)))).toBe(
      "NOT_FOUND",
    );
    expect(await code(principal.gradebook.setResult(score(item!.id, stranger)))).toBe("NOT_FOUND");
    const b = as(B_PRINCIPAL, B_HOST);
    expect(await codes(classReads(b, mathClass.id))).toEqual(["NOT_FOUND", "NOT_FOUND"]);
    expect(await code(b.gradebook.setResult(score(item!.id, DEMO.student612)))).toBe("NOT_FOUND");
    expect(await b.gradebook.studentGrades({ studentId: DEMO.student612 })).toEqual([]);
    expect(await b.assignments.todo({ studentId: DEMO.student612 })).toEqual([]);
  });

  it("held scores and other classes' work stay with their teachers (review of PR 142)", async () => {
    const sections = await sectionsOf();
    const principal = as(DEMO.principal);
    const { today } = await principal.core.me();
    const newWork = async (sectionId: string, submission: "online" | "paper" = "online") => {
      const { categories } = await principal.assignments.list({ sectionId });
      const saved = await principal.assignments.save({
        sectionId,
        categoryId: categories[0]!.id,
        title: "Review check",
        kind: "homework",
        description: "",
        dueAt: `${today}T23:00:00`,
        pointsPossible: 10,
        submission,
        attachments: [],
      });
      return saved.lineItem.id;
    };

    // A teacher reads a student's grades only in the classes they teach.
    const teacher = as(DEMO.teacher);
    const taught = new Set(
      sections.filter((s) => s.teacherIds.includes(DEMO.teacher)).map((s) => s.id),
    );
    const grades = await teacher.gradebook.studentGrades({ studentId: DEMO.student612 });
    expect(grades.length).toBeGreaterThan(0);
    expect(grades.every((g) => taught.has(g.section.id))).toBe(true);
    const trend = await teacher.gradebook.trend({ studentId: DEMO.student612 });
    expect(trend.every((g) => taught.has(g.sectionId))).toBe(true);
    const otherClass = sections.find(
      (s) => s.studentIds.includes(DEMO.student612) && !taught.has(s.id),
    )!;
    const otherWork = await newWork(otherClass.id);
    expect(
      await code(teacher.assignments.get({ assignmentId: otherWork, studentId: DEMO.student612 })),
    ).toBe("FORBIDDEN");

    // A teacher-parent sees their own child's held score only as a parent would: not at all.
    const teacherParent = as(DEMO.teacherParent);
    const ownKids = (await teacherParent.core.me()).students.map((s) => s.id);
    const ownClass = sections.find(
      (s) =>
        s.teacherIds.includes(DEMO.teacherParent) &&
        s.studentIds.some((id) => ownKids.includes(id)),
    )!;
    const kid = ownClass.studentIds.find((id) => ownKids.includes(id))!;
    const held = await newWork(ownClass.id, "paper");
    await principal.gradebook.setResult({ lineItemId: held, studentId: kid, score: 7 });
    const asParent = await teacherParent.assignments.get({ assignmentId: held, studentId: kid });
    expect(asParent.result).toMatchObject({ score: null });
    const kidsGrades = await teacherParent.gradebook.studentGrades({ studentId: kid });
    expect(JSON.stringify(kidsGrades)).not.toContain(held);
    const todo = await teacherParent.assignments.todo({ studentId: kid });
    expect(todo.find((x) => x.lineItem.id === held)?.result?.score ?? null).toBeNull();
    const asPrincipal = await principal.assignments.get({ assignmentId: held, studentId: kid });
    expect(asPrincipal.result).toMatchObject({ score: 7 });
  });

  it("only students from grade 6 enrolled today hand in, and late work is marked late", async () => {
    const t = index.schoolSchema;
    const db = index.schoolDb(dbUrl("a"));
    const { setNow } = await import("./clock.ts");
    const sections = await sectionsOf();
    const principal = as(DEMO.principal);
    const { today } = await principal.core.me();
    const newWork = async (sectionId: string) => {
      const { categories } = await principal.assignments.list({ sectionId });
      const saved = await principal.assignments.save({
        sectionId,
        categoryId: categories[0]!.id,
        title: "Hand-in check",
        kind: "homework",
        description: "",
        dueAt: `${today}T23:00:00`,
        pointsPossible: 10,
        submission: "online",
        attachments: [],
      });
      return saved.lineItem.id;
    };
    const handIn = (who: ApiClient, assignmentId: string) =>
      who.assignments.submit({ assignmentId, text: "Done", attachments: [] });

    // Grades K–5 hand in on paper (issue 128).
    const k5Class = sections.find((s) => s.studentIds.includes(DEMO.studentK5))!;
    expect(await code(handIn(as(DEMO.studentK5), await newWork(k5Class.id)))).toBe("FORBIDDEN");

    // On time, then handed in again after the due date: late, by the server's clock.
    const high = as(DEMO.studentHigh);
    const highClass = sections.find((s) => s.studentIds.includes(DEMO.studentHigh))!;
    const work = await newWork(highClass.id);
    expect((await handIn(high, work)).result.status).toBe("submitted");
    setNow("2026-12-10T15:00:00Z");
    try {
      expect((await handIn(high, work)).result.status).toBe("late");
    } finally {
      setNow(FAKE_SCHOOL_NOW);
    }

    // A student whose enrolment ended yesterday hands in nothing more.
    const mine = and(
      eq(t.sectionMember.sectionId, SectionId.parse(highClass.id)),
      eq(t.sectionMember.personId, DEMO.studentHigh),
    );
    await db.update(t.sectionMember).set({ endsOn: "2026-12-08" }).where(mine);
    try {
      expect(await code(handIn(high, work))).toBe("FORBIDDEN");
    } finally {
      await db.update(t.sectionMember).set({ endsOn: null }).where(mine);
    }
  });

  it("refuses a session created before revoke-sessions, and accepts a new one", async () => {
    const before = (await signIn(DEMO.teacher)).cookie;
    const otherSchool = (await signIn(B_PRINCIPAL, B_HOST)).cookie;
    expect(await code(clientOn(A_HOST, before).core.me())).toBe("ok");
    await admin.revokeSessions({ school: schoolA });
    expect(await code(clientOn(A_HOST, before).core.me())).toBe("UNAUTHORIZED");
    // The other school's sessions are untouched.
    expect(await code(clientOn(B_HOST, otherSchool).core.me())).toBe("ok");
    // A fresh sign-in, not a session cached from earlier tests.
    expect(await code(serverAs(() => app)(DEMO.teacher).core.me())).toBe("ok");
  });
});
