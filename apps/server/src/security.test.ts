// Needs PostgreSQL: set CONTROL_DATABASE_URL (CI does). Issue 122: every forbidden call is refused by
// the server over HTTP, with two schools in their own databases (docs/privacy.md, ADR 0004, ADR 0007).
import { ORPCError } from "@orpc/client";
import { Procedure } from "@orpc/server";
import {
  AuditEntry,
  IMPORT_COLUMNS,
  PersonId,
  SectionId,
  type ApiClient,
} from "@school-os/contract";
import { DEMO } from "@school-os/fake-data";
import { and, eq, getTableName, inArray, is, sql } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import * as z from "zod";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { afterAll, beforeAll, expect, it } from "vitest";
import { FAKE_SCHOOL_NOW, serverAs, suiteDatabases } from "./test-databases.ts";
import { describePostgres } from "./testing.ts";

describePostgres("forbidden calls on PostgreSQL", () => {
  let app: typeof import("./app.ts").app;
  let router: typeof import("./app.ts").router;
  let signedIn: typeof import("./access.ts").signedIn;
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
  // School A's own records, so the calls below name real ones: refused without a session, and
  // found nowhere from School B (issue 312).
  const A = { section: "any", item: "any", thread: "any", announcement: "any" };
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
    ({ signedIn } = await import("./access.ts"));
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
    });
    await b
      .insert(t.roleGrant)
      .values({ roleId: "role-principal", personId: B_PRINCIPAL, scope: { kind: "school" } });
    const { teacherIds: _t, studentIds: _s, ...section } = data.sections[0]!;
    await b.insert(t.section).values({ ...section, id: B_SECTION, schoolId: B });
    const a = index.schoolDb(dbUrl("a"));
    A.section = section.id;
    A.item = (await a.select({ id: t.lineItem.id }).from(t.lineItem).limit(1))[0]!.id;
    A.thread = (await a.select({ id: t.messageThread.id }).from(t.messageThread).limit(1))[0]!.id;
    A.announcement = (
      await a.select({ id: t.announcement.id }).from(t.announcement).limit(1)
    )[0]!.id;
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
  /** The ids of every audit entry in school A. */
  const auditIds = async () =>
    new Set(
      (
        await index
          .schoolDb(dbUrl("a"))
          .select({ id: index.schoolSchema.auditEntry.id })
          .from(index.schoolSchema.auditEntry)
      ).map((e) => e.id),
    );
  const quizDraft = (assignmentId: string) => ({
    assignmentId,
    questions: [{ kind: "essay" as const, id: "q1", prompt: "Why?", points: 1 }],
    attempts: 1,
    accommodations: [],
  });
  const leftTab = { id: "e1", kind: "leftTab" as const, at: "2026-12-09T10:00:00Z" };
  const essayMark = (assignmentId: string, studentId: PersonId) => ({
    assignmentId,
    studentId,
    attempt: 0,
    points: [{ questionId: "q1", points: 1 }],
  });

  // One call per served procedure. A procedure added to the router without an entry here fails the
  // first test: write its forbidden cases below too.
  const unauthenticated: Record<string, ((c: ApiClient) => Promise<unknown>) | "public"> = {
    "core.me": (c) => c.core.me(),
    "core.viewers": "public", // The View as list: development viewers only, empty in production.
    "core.setLanguage": (c) => c.core.setLanguage({ language: "ar" }),
    "core.sections": (c) => c.core.sections({}),
    "core.roster": (c) => c.core.roster({ sectionId: A.section }),
    "core.grantCover": (c) =>
      c.core.grantCover({
        sectionId: A.section,
        teacherId: DEMO.teacher,
        startsOn: "2026-12-01",
        endsOn: "2026-12-01",
      }),
    "core.permissions": (c) => c.core.permissions(),
    "core.saveRole": (c) => c.core.saveRole({ name: "Anyone", abilities: ["viewStudents"] }),
    "core.saveGroup": (c) =>
      c.core.saveGroup({ name: "Anyone", members: { kind: "teachers" }, roles: [] }),
    "core.deleteGroup": (c) => c.core.deleteGroup({ groupId: "group-none" }),
    "core.deleteRole": (c) => c.core.deleteRole({ roleId: "role-billing" }),
    "core.giveRole": (c) =>
      c.core.giveRole({ roleId: "role-office", personId: DEMO.office, scope: { kind: "school" } }),
    "core.takeRole": (c) => c.core.takeRole({ roleId: "role-office", personId: DEMO.office }),
    "core.setTeacher": (c) => c.core.setTeacher({ personId: DEMO.newStaff, teacher: true }),
    "core.teachers": (c) => c.core.teachers(),
    "core.inbox": (c) => c.core.inbox(),
    "core.savePushSubscription": (c) =>
      c.core.savePushSubscription({
        endpoint: "https://fcm.googleapis.com/fcm/send/x",
        keys: { p256dh: "k", auth: "a" },
      }),
    "assignments.todo": (c) => c.assignments.todo({ studentId: DEMO.student612 }),
    "assignments.toGrade": (c) => c.assignments.toGrade(),
    "assignments.list": (c) => c.assignments.list({ sectionId: A.section }),
    "assignments.get": (c) => c.assignments.get({ assignmentId: A.item }),
    "assignments.save": (c) =>
      c.assignments.save({
        sectionId: A.section,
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
      c.assignments.submit({ assignmentId: A.item, text: "x", attachments: [] }),
    "assignments.queue": (c) => c.assignments.queue({ assignmentId: A.item }),
    "assignments.grade": (c) =>
      c.assignments.grade({ assignmentId: A.item, studentId: DEMO.student612, score: 1 }),
    "assignments.setPosted": (c) => c.assignments.setPosted({ assignmentId: A.item, posted: true }),
    "assignments.setDueDate": (c) =>
      c.assignments.setDueDate({ assignmentId: A.item, studentId: DEMO.student612, dueAt: null }),
    "assignments.copy": (c) => c.assignments.copy({ assignmentId: A.item, sectionId: A.section }),
    "attendance.forStudent": (c) => c.attendance.forStudent({ studentId: DEMO.student612 }),
    "attendance.sectionToday": (c) => c.attendance.sectionToday({ sectionId: A.section }),
    "attendance.take": (c) =>
      c.attendance.take({ sectionId: A.section, entries: [], date: "2026-01-01" }),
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
    "gradebook.section": (c) => c.gradebook.section({ sectionId: A.section }),
    "gradebook.setFinalGrade": (c) =>
      c.gradebook.setFinalGrade({ sectionId: A.section, studentId: DEMO.student612, percent: 1 }),
    "gradebook.setGradingRules": (c) =>
      c.gradebook.setGradingRules({
        sectionId: A.section,
        latePercentPerDay: 10,
        missingPercent: 0,
        dropLowest: {},
      }),
    "gradebook.setResult": (c) =>
      c.gradebook.setResult({ lineItemId: A.item, studentId: DEMO.student612, score: 1 }),
    "gradebook.trend": (c) => c.gradebook.trend({ studentId: DEMO.student612 }),
    "gradebook.glance": (c) => c.gradebook.glance({ sectionId: A.section }),
    "announcements.list": (c) => c.announcements.list({}),
    "announcements.reach": (c) => c.announcements.reach({ audience: { scope: "school" } }),
    "announcements.create": (c) =>
      c.announcements.create({ title: "x", body: "y", audience: { scope: "school" } }),
    "announcements.update": (c) =>
      c.announcements.update({ id: A.announcement, title: "x", body: "y" }),
    "announcements.delete": (c) => c.announcements.delete({ id: A.announcement }),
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
      c.messaging.start({
        sectionId: A.section,
        studentIds: [DEMO.student612],
        subject: "x",
        body: "y",
      }),
    "messaging.send": (c) => c.messaging.send({ threadId: A.thread, body: "y" }),
    "messaging.update": (c) => c.messaging.update({ threadId: A.thread, starred: true }),
    "messaging.oversee": (c) => c.messaging.oversee({ threadId: A.thread, reason: "check" }),
    "imports.preview": (c) => c.imports.preview({ csv: "x" }),
    "imports.commit": (c) => c.imports.commit({ csv: "x", decisions: {} }),
    "imports.previewRecords": (c) => c.imports.previewRecords({ kind: "staff", csv: "x" }),
    "imports.commitRecords": (c) => c.imports.commitRecords({ kind: "staff", csv: "x" }),
    "imports.classroomCourses": (c) => c.imports.classroomCourses(),
    "imports.classroomConnect": (c) => c.imports.classroomConnect({ returnTo: "/import" }),
    "imports.previewClassroom": (c) =>
      c.imports.previewClassroom({ courseId: "c", sectionId: SectionId.parse("s") }),
    "imports.commitClassroom": (c) =>
      c.imports.commitClassroom({ courseId: "c", sectionId: SectionId.parse("s") }),
    "exports.oneRoster": (c) => c.exports.oneRoster({ email: false, parents: false }),
    "exports.full": (c) => c.exports.full(),
    "feedback.send": (c) => c.feedback.send({ page: "/", note: "x" }),
    "feedback.list": (c) => c.feedback.list(),
    "feedback.setStatus": (c) => c.feedback.setStatus({ id: "x", status: "resolved" }),
    "incidents.reportClient": (c) =>
      c.incidents.reportClient({
        ref: "ERR-000000",
        route: "/",
        errorName: "Error",
        appVersion: "1",
      }),
    "home.student": (c) => c.home.student(),
    "home.teacher": (c) => c.home.teacher(),
    "units.list": (c) => c.units.list({ sectionId: "any" }),
    "units.save": (c) => c.units.save({ sectionId: "any", title: "x", hidden: false, items: [] }),
    "units.move": (c) => c.units.move({ id: "any", direction: "up" }),
    "units.delete": (c) => c.units.delete({ id: "any" }),
    "units.practice": (c) =>
      c.units.practice({ id: "any", item: "any", questionIds: [], answers: [] }),
    "units.syllabus": (c) => c.units.syllabus({ sectionId: "any" }),
    "units.saveSyllabus": (c) => c.units.saveSyllabus({ sectionId: "any", body: { type: "doc" } }),
    "rubrics.get": (c) => c.rubrics.get({ assignmentId: "any" }),
    "rubrics.save": (c) => c.rubrics.save({ assignmentId: "any", criteria: [] }),
    "rubrics.assess": (c) =>
      c.rubrics.assess({ assignmentId: "any", studentId: DEMO.student612, picks: [] }),
    "discussions.list": (c) => c.discussions.list({ sectionId: "any" }),
    "discussions.get": (c) => c.discussions.get({ id: "any" }),
    "discussions.create": (c) =>
      c.discussions.create({
        sectionId: "any",
        title: "x",
        prompt: { type: "doc" },
        minWords: 0,
        postFirst: false,
        graded: null,
      }),
    "discussions.reply": (c) =>
      c.discussions.reply({ id: "any", body: { type: "doc" }, attachments: [] }),
    "quizzes.get": (c) => c.quizzes.get({ assignmentId: "any" }),
    "quizzes.save": (c) => c.quizzes.save(quizDraft("any")),
    "quizzes.take": (c) => c.quizzes.take({ assignmentId: "any" }),
    "quizzes.start": (c) => c.quizzes.start({ assignmentId: "any" }),
    "quizzes.submit": (c) => c.quizzes.submit({ assignmentId: "any", answers: [] }),
    "quizzes.log": (c) => c.quizzes.log({ assignmentId: "any", events: [leftTab] }),
    "quizzes.mark": (c) => c.quizzes.mark(essayMark("any", DEMO.student612)),
    "quizzes.stats": (c) => c.quizzes.stats({ assignmentId: "any" }),
    "conferences.list": (c) => c.conferences.list(),
    "conferences.offer": (c) =>
      c.conferences.offer({ date: "2030-01-01", time: "09:00", minutes: 15, count: 1 }),
    "conferences.book": (c) =>
      c.conferences.book({ slotId: "conference-1", studentId: DEMO.student612 }),
    "conferences.cancel": (c) => c.conferences.cancel({ slotId: "conference-1" }),
    "projects.list": (c) => c.projects.list(),
    "projects.delete": (c) => c.projects.delete({ id: "project-library-move" }),
    "projects.create": (c) => c.projects.create({ title: "x", ownerId: DEMO.teacher }),
    "projects.update": (c) => c.projects.update({ id: "project-library-move", title: "x" }),
    "projects.move": (c) => c.projects.move({ id: "project-library-move", stage: "done" }),
    "projects.comment": (c) => c.projects.comment({ id: "project-library-move", body: "x" }),
    "alerts.audience": (c) => c.alerts.audience(),
    "alerts.send": (c) => c.alerts.send({ template: "custom", message: "Test", test: true }),
    "alerts.latest": (c) => c.alerts.latest(),
    "webhooks.list": (c) => c.webhooks.list(),
    "webhooks.create": (c) =>
      c.webhooks.create({
        url: "https://example.com/hook",
        events: ["student.enrolled"],
        allowPrivate: false,
      }),
    "webhooks.setPaused": (c) => c.webhooks.setPaused({ id: "any", paused: true }),
    "webhooks.delete": (c) => c.webhooks.delete({ id: "any" }),
    "webhooks.test": (c) => c.webhooks.test({ id: "any" }),
    "webhooks.resend": (c) => c.webhooks.resend({ deliveryId: "any" }),
  };

  it("uploads and downloads a file for signed-in people of this school only", async () => {
    const { cookie } = await signIn(DEMO.teacher);
    const upload = (host: string, type: string, withCookie = cookie, body = "hello") =>
      app.fetch(
        new Request(`http://${host}/files`, {
          method: "POST",
          headers: { "content-type": type, ...(withCookie ? { cookie: withCookie } : {}) },
          body,
        }),
      );
    expect((await upload(A_HOST, "text/plain", "")).status).toBe(401);
    expect((await upload(A_HOST, "text/html")).status).toBe(400);
    // A page or program declared as an allowed type is refused by its content.
    expect((await upload(A_HOST, "text/plain", cookie, "<html><script>x</script>")).status).toBe(
      400,
    );
    expect((await upload(A_HOST, "image/png", cookie, "<svg onload=x>")).status).toBe(400);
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

  it("offers no View as people in production", async () => {
    const { config } = await import("./config.ts");
    config.dev = false;
    try {
      expect(await clientOn(A_HOST).core.viewers()).toEqual([]);
    } finally {
      config.dev = true;
    }
  });

  it("the audit log: Principal reads cover grants, other staff are refused", async () => {
    const office = as(DEMO.office);
    const [section] = await sectionsOf();
    await office.core.grantCover(cover(section!.id));
    const { log } = await as(DEMO.principal).core.permissions();
    expect(log.some((e) => e.action === "cover.granted" && e.actorId === DEMO.office)).toBe(true);
    expect(await code(office.core.permissions())).toBe("FORBIDDEN");
  });

  it("only a Principal gives and takes roles; it's logged and the last Principal stays", async () => {
    const principal = as(DEMO.principal);
    const billing = { roleId: "role-billing", personId: DEMO.office };
    const school = { kind: "school" as const };
    expect(await code(as(DEMO.office).core.giveRole({ ...billing, scope: school }))).toBe(
      "FORBIDDEN",
    );
    expect(await code(as(DEMO.teacher).core.giveRole({ ...billing, scope: school }))).toBe(
      "FORBIDDEN",
    );
    await principal.core.giveRole({ ...billing, scope: school });
    const { log, grants } = await principal.core.permissions();
    expect(
      grants
        .filter((g) => g.personId === DEMO.office)
        .map((g) => g.roleId)
        .sort(),
    ).toEqual(["role-billing", "role-office"]);
    expect(log[0]).toMatchObject({
      action: "staffRole.given",
      subjectId: DEMO.office,
      actorId: DEMO.principal,
      roleName: "Billing",
      before: null,
    });
    await principal.core.takeRole(billing);
    expect(
      await code(principal.core.takeRole({ roleId: "role-principal", personId: DEMO.principal })),
    ).toBe("BAD_REQUEST");
    const [student] = (await sectionsOf())[0]!.studentIds;
    expect(
      await code(principal.core.giveRole({ ...billing, personId: student!, scope: school })),
    ).toBe("NOT_FOUND");
  });

  it("a role counts only in its classes or grades, and taking it ends access at once (issue 380)", async () => {
    const principal = as(DEMO.principal);
    const helper = as(DEMO.newStaff);
    const sections = await sectionsOf();
    const mine = sections[0]!;
    const other = sections.find((s) => s.gradeLevel !== mine.gradeLevel)!;
    const { today } = await principal.core.me();
    const role = await principal.core.saveRole({
      name: "Class helper",
      abilities: ["viewStudents", "takeAttendance"],
    });
    const held = { roleId: role.id, personId: DEMO.newStaff };
    await principal.core.giveRole({
      ...held,
      scope: { kind: "classes", sectionIds: [mine.id] },
    });
    expect((await helper.core.sections({})).map((s) => s.id)).toEqual([mine.id]);
    const roster = await helper.core.roster({ sectionId: mine.id });
    const marks = (sectionId: SectionId, studentId: PersonId) => ({
      sectionId,
      date: today,
      entries: [{ studentId, status: "present" as const }],
    });
    expect(await code(helper.attendance.take(marks(mine.id, roster[0]!.id)))).toBe("ok");
    expect(await code(helper.core.roster({ sectionId: other.id }))).toBe("FORBIDDEN");
    expect(await code(helper.attendance.take(marks(other.id, other.studentIds[0]!)))).toBe(
      "FORBIDDEN",
    );
    // What the role leaves out stays out, in their own class too.
    expect(await code(helper.gradebook.section({ sectionId: mine.id }))).toBe("FORBIDDEN");
    expect(await code(helper.gradebook.studentGrades({ studentId: roster[0]!.id }))).toBe(
      "FORBIDDEN",
    );
    expect(await helper.messaging.recipients()).toEqual([]);
    expect(await code(helper.attendance.absencesToday())).toBe("FORBIDDEN");

    await principal.core.giveRole({
      ...held,
      scope: { kind: "grades", gradeLevels: [other.gradeLevel] },
    });
    expect(new Set((await helper.core.sections({})).map((s) => s.gradeLevel))).toEqual(
      new Set([other.gradeLevel]),
    );
    expect(await code(helper.core.roster({ sectionId: other.id }))).toBe("ok");
    expect(await code(helper.core.roster({ sectionId: mine.id }))).toBe("FORBIDDEN");

    expect(await code(principal.core.deleteRole({ roleId: role.id }))).toBe("BAD_REQUEST");
    await principal.core.takeRole(held);
    expect((await helper.core.me()).person.roles).toEqual([]);
    expect(await code(helper.core.roster({ sectionId: other.id }))).toBe("FORBIDDEN");
    await principal.core.deleteRole({ roleId: role.id });
  });

  it("a teaching assistant works in their own class only, without grades or messages (issue 383)", async () => {
    const assistant = as(DEMO.assistant);
    const [mine, ...more] = await assistant.core.sections({});
    expect(more).toEqual([]);
    const other = (await sectionsOf()).find((s) => s.id !== mine!.id)!;
    const sectionId = mine!.id;
    const [student] = await assistant.core.roster({ sectionId });
    const { today } = await assistant.core.me();
    const take = (id: SectionId, studentId: PersonId) =>
      code(
        assistant.attendance.take({
          sectionId: id,
          date: today,
          entries: [{ studentId, status: "present" }],
        }),
      );
    const list = await assistant.assignments.list({ sectionId });
    const assignmentId = list.assignments[0]!.assignment.lineItem.id;
    expect(await take(sectionId, student!.id)).toBe("ok");
    expect(await code(assistant.units.list({ sectionId }))).toBe("ok");
    const refused = await Promise.all(
      [
        assistant.gradebook.section({ sectionId }),
        assistant.gradebook.studentGrades({ studentId: student!.id }),
        assistant.assignments.queue({ assignmentId }),
        assistant.assignments.setPosted({ assignmentId, posted: true }),
        assistant.core.roster({ sectionId: other.id }),
        assistant.assignments.list({ sectionId: other.id }),
        assistant.attendance.absencesToday(),
      ].map((call) => code(call)),
    );
    expect(new Set(refused)).toEqual(new Set(["FORBIDDEN"]));
    expect(await take(other.id, other.studentIds[0]!)).toBe("FORBIDDEN");
    expect(await assistant.messaging.recipients()).toEqual([]);
  });

  it("each teacher of a class with several has full teacher access (issue 383)", async () => {
    const db = index.schoolDb(dbUrl("a"));
    const t = index.schoolSchema;
    const second = as(DEMO.homeroomTeacher);
    const [section] = await as(DEMO.teacher).core.sections({});
    const sectionId = section!.id;
    expect(await code(second.gradebook.section({ sectionId }))).toBe("FORBIDDEN");
    const [first] = await db
      .select()
      .from(t.sectionMember)
      .where(
        and(eq(t.sectionMember.sectionId, sectionId), eq(t.sectionMember.personId, DEMO.teacher)),
      );
    const row = { ...first!, personId: DEMO.homeroomTeacher };
    await db.insert(t.sectionMember).values(row);
    const { assignments } = await second.assignments.list({ sectionId });
    const { lineItem, posted } = assignments[0]!.assignment;
    for (const c of [as(DEMO.teacher), second]) {
      expect(await code(c.core.roster({ sectionId }))).toBe("ok");
      expect(await code(c.gradebook.section({ sectionId }))).toBe("ok");
      expect(
        await code(c.assignments.setPosted({ assignmentId: lineItem.id, posted: posted ?? true })),
      ).toBe("ok");
    }
    expect((await second.messaging.recipients()).length).toBeGreaterThan(0);
    await db
      .delete(t.sectionMember)
      .where(
        and(
          eq(t.sectionMember.sectionId, sectionId),
          eq(t.sectionMember.personId, DEMO.homeroomTeacher),
        ),
      );
  });

  it("being in a group gives its roles, and leaving ends them on the next request (issue 382)", async () => {
    const principal = as(DEMO.principal);
    const helper = as(DEMO.newStaff);
    const school = { kind: "school" as const };
    const role = await principal.core.saveRole({ name: "Front desk", abilities: ["keepRegister"] });
    const roles = [{ roleId: role.id, scope: school }];
    const late = () => code(helper.attendance.absencesToday());
    expect(await late()).toBe("FORBIDDEN");

    // Filled by hand.
    const team = await principal.core.saveGroup({
      name: "Desk team",
      members: { kind: "people", personIds: [DEMO.newStaff] },
      roles,
    });
    expect(await late()).toBe("ok");
    expect(await code(principal.core.deleteRole({ roleId: role.id }))).toBe("BAD_REQUEST");
    await principal.core.saveGroup({ ...team, members: { kind: "people", personIds: [] } });
    expect(await late()).toBe("FORBIDDEN");
    expect((await helper.core.me()).person.roles).toEqual([]);

    // All teachers: someone made a teacher gets it with no other step.
    await principal.core.saveGroup({ ...team, members: { kind: "teachers" } });
    expect(await late()).toBe("FORBIDDEN");
    await principal.core.setTeacher({ personId: DEMO.newStaff, teacher: true });
    expect(await late()).toBe("ok");
    const listed = (await principal.core.permissions()).groups.find((g) => g.id === team.id);
    expect(listed?.memberIds).toContain(DEMO.newStaff);
    expect(listed?.memberIds).not.toContain(DEMO.office);

    // Teachers of a grade: only those who teach in it.
    const grade = async (gradeLevel: number) =>
      principal.core.saveGroup({
        ...team,
        members: { kind: "gradeTeachers", gradeLevels: [gradeLevel] },
      });
    const [taught] = await as(DEMO.teacher).core.sections({});
    const teacher = () => code(as(DEMO.teacher).attendance.absencesToday());
    await grade(taught!.gradeLevel);
    expect(await teacher()).toBe("ok");
    expect(await late()).toBe("FORBIDDEN");
    await grade(0);
    expect(await teacher()).toBe("FORBIDDEN");

    await principal.core.setTeacher({ personId: DEMO.newStaff, teacher: false });
    await principal.core.deleteGroup({ groupId: team.id });
    await principal.core.deleteRole({ roleId: role.id });
  });

  it("groups keep the limits on full access and on people who only manage roles (issue 382)", async () => {
    const principal = as(DEMO.principal);
    const helper = as(DEMO.newStaff);
    const scope = { kind: "school" as const };
    const people = (...personIds: PersonId[]) => ({ kind: "people" as const, personIds });
    const full = [{ roleId: "role-principal", scope }];
    const office = [{ roleId: "role-office", scope }];
    const save = (c: ApiClient, input: Parameters<ApiClient["core"]["saveGroup"]>[0]) =>
      code(c.core.saveGroup(input));
    // Nobody gets full access through a group.
    expect(await save(principal, { name: "Heads", members: people(), roles: full })).toBe(
      "BAD_REQUEST",
    );
    const [student] = (await sectionsOf())[0]!.studentIds;
    expect(await save(principal, { name: "Kids", members: people(student!), roles: [] })).toBe(
      "NOT_FOUND",
    );
    const manager = await principal.core.saveRole({
      name: "Role manager",
      abilities: ["manageRoles"],
      confirmed: true,
    });
    const managing = [{ roleId: manager.id, scope }];
    // Records fill this group, so whoever imports classes could join it.
    expect(
      await save(principal, { name: "T", members: { kind: "teachers" }, roles: managing }),
    ).toBe("BAD_REQUEST");
    const managers = await principal.core.saveGroup({
      name: "Managers",
      members: people(DEMO.newStaff),
      roles: managing,
    });
    const other = await principal.core.saveGroup({
      name: "Others",
      members: people(DEMO.teacher),
      roles: [],
    });

    // The helper manages roles through their group, and can give a group a role they may give.
    expect(await save(helper, { ...other, roles: office })).toBe("ok");
    // Not to a group they are in, join one, or hand out managing roles or everything.
    expect(await save(helper, { ...managers, roles: office })).toBe("FORBIDDEN");
    expect(await save(helper, { ...other, members: people(DEMO.newStaff), roles: office })).toBe(
      "FORBIDDEN",
    );
    expect(await save(helper, { ...other, roles: managing })).toBe("FORBIDDEN");
    expect(await save(helper, { ...other, roles: full })).toBe("FORBIDDEN");
    expect(await code(helper.core.deleteGroup({ groupId: managers.id }))).toBe("FORBIDDEN");
    // Nor change the role their group gives them.
    expect(
      await code(
        helper.core.saveRole({ ...manager, abilities: ["changeGrades"], confirmed: true }),
      ),
    ).toBe("FORBIDDEN");

    await principal.core.deleteGroup({ groupId: managers.id });
    await principal.core.deleteGroup({ groupId: other.id });
    await principal.core.deleteRole({ roleId: manager.id });
    expect(await code(helper.core.permissions())).toBe("FORBIDDEN");
  });

  it("a group never hides who has access, nor gives what it may not (issue 382)", async () => {
    const db = index.schoolDb(dbUrl("a"));
    const t = index.schoolSchema;
    const principal = as(DEMO.principal);
    const school = { kind: "school" as const };
    const taught = new Set((await as(DEMO.teacher).core.sections({})).map((s) => s.gradeLevel));
    const next = (await sectionsOf()).find((s) => !taught.has(s.gradeLevel))!;
    const role = await principal.core.saveRole({ name: "Desk", abilities: ["keepRegister"] });
    const roles = [{ roleId: role.id, scope: school }];
    const team = await principal.core.saveGroup({
      name: "Desk team",
      members: { kind: "people", personIds: [DEMO.parent, DEMO.newStaff] },
      roles,
    });

    // A parent with no staff role of their own still shows as staff through the group.
    const shown = await principal.core.permissions();
    expect(shown.staff.map((p) => p.id)).toContain(DEMO.parent);
    expect(shown.groups.find((g) => g.id === team.id)?.memberIds).toContain(DEMO.parent);

    // Staff through a group alone can own a project.
    const helper = as(DEMO.newStaff);
    expect((await helper.projects.list()).staff.map((p) => p.id)).toContain(DEMO.newStaff);
    const project = await helper.projects.create({ title: "Desk rota", ownerId: DEMO.newStaff });
    await principal.projects.delete({ id: project.id });

    // A role held by a group that fills itself can't start managing roles.
    await principal.core.saveGroup({ ...team, members: { kind: "teachers" } });
    const managing = { ...role, abilities: ["manageRoles" as const], confirmed: true };
    expect(await code(principal.core.saveRole(managing))).toBe("BAD_REQUEST");
    const desk = await principal.core.saveRole({ name: "Grade desk", abilities: ["keepRegister"] });

    // A role manager who will teach a grade can't prepare a role for its teachers.
    await principal.core.saveGroup({
      ...team,
      members: { kind: "gradeTeachers", gradeLevels: [next.gradeLevel] },
      roles: [{ roleId: desk.id, scope: school }],
    });
    await principal.core.saveRole(managing);
    await principal.core.giveRole({ roleId: role.id, personId: DEMO.teacher, scope: school });
    // Nor raise a role such a group already gives.
    const raise = () =>
      code(
        as(DEMO.teacher).core.saveRole({
          ...desk,
          abilities: ["keepRegister", "exportRecords"],
          confirmed: true,
        }),
      );
    const prepare = () =>
      code(
        as(DEMO.teacher).core.saveGroup({
          name: "Next year",
          members: { kind: "gradeTeachers", gradeLevels: [next.gradeLevel] },
          roles: [],
        }),
      );
    const [member] = await db
      .select()
      .from(t.sectionMember)
      .where(and(eq(t.sectionMember.personId, DEMO.teacher), eq(t.sectionMember.kind, "teacher")));
    await db
      .insert(t.sectionMember)
      .values({ ...member!, sectionId: next.id, startsOn: "2099-01-01", endsOn: null });
    expect(await prepare()).toBe("FORBIDDEN");
    expect(await raise()).toBe("FORBIDDEN");
    await db
      .delete(t.sectionMember)
      .where(
        and(eq(t.sectionMember.sectionId, next.id), eq(t.sectionMember.personId, DEMO.teacher)),
      );
    expect(await prepare()).toBe("ok");
    expect(await raise()).toBe("ok");

    const left = (await principal.core.permissions()).groups.find((g) => g.name === "Next year");
    await principal.core.deleteGroup({ groupId: left!.id });
    await principal.core.deleteGroup({ groupId: team.id });
    await principal.core.deleteRole({ roleId: desk.id });
    await principal.core.takeRole({ roleId: role.id, personId: DEMO.teacher });
    await principal.core.deleteRole({ roleId: role.id });
  });

  it("someone who manages roles can't import themselves as a class's teacher (issue 407)", async () => {
    const db = index.schoolDb(dbUrl("a"));
    const t = index.schoolSchema;
    const principal = as(DEMO.principal);
    const teacher = as(DEMO.teacher);
    const [me] = await db.select().from(t.person).where(eq(t.person.id, DEMO.teacher));
    const classes = (id: string, grade: number, email = me!.email) => ({
      kind: "sections" as const,
      csv: `section_id,course_name,subject,grade_level,room,days,starts_at,ends_at,teacher_email\n${id},Art ${grade},Art,${grade},3,Tue Thu,13:00,13:50,${email}`,
    });
    const role = await principal.core.saveRole({
      name: "Records and roles",
      abilities: ["manageRoles", "managePeople"],
      confirmed: true,
    });
    await principal.core.giveRole({
      roleId: role.id,
      personId: DEMO.teacher,
      scope: { kind: "school" },
    });
    const [other] = await db.select().from(t.person).where(eq(t.person.id, DEMO.homeroomTeacher));
    const load = (c: ApiClient, file: ReturnType<typeof classes>) =>
      code(c.imports.commitRecords(file));

    expect(await load(teacher, classes("X1", 8))).toBe("FORBIDDEN");
    // Refused whole: the class isn't there either.
    expect((await sectionsOf()).some((s) => s.courseName === "Art 8")).toBe(false);
    expect(await load(teacher, classes("X1", 8, other!.email))).toBe("ok");
    expect(await load(teacher, classes("X1", 8))).toBe("FORBIDDEN");
    // Full access gives them the class; they still can't move it to another grade.
    expect(await load(principal, classes("X1", 8))).toBe("ok");
    expect(await load(teacher, classes("X1", 8))).toBe("ok");
    expect(await load(teacher, classes("X1", 5))).toBe("FORBIDDEN");

    // Without role management, importing their own class works as before.
    await principal.core.saveRole({ ...role, abilities: ["managePeople"], confirmed: true });
    expect(await load(teacher, classes("X2", 8))).toBe("ok");

    const made = (await sectionsOf()).filter((s) => s.courseName === "Art 8").map((s) => s.id);
    await db.delete(t.importRef).where(inArray(t.importRef.recordId, made));
    await db.delete(t.sectionMember).where(inArray(t.sectionMember.sectionId, made));
    await db.delete(t.section).where(inArray(t.section.id, made));
    await principal.core.takeRole({ roleId: role.id, personId: DEMO.teacher });
    await principal.core.deleteRole({ roleId: role.id });
  });

  it("someone who only manages roles can't raise their own access or make a principal (issue 285)", async () => {
    const principal = as(DEMO.principal);
    const helper = as(DEMO.newStaff);
    const school = { kind: "school" as const };
    const itRole = { name: "IT", abilities: ["manageRoles" as const] };
    // Past the privacy table: asks first, then records what was confirmed.
    expect(await code(principal.core.saveRole(itRole))).toBe("BAD_REQUEST");
    const role = await principal.core.saveRole({ ...itRole, confirmed: true });
    expect((await principal.core.permissions()).log[0]).toMatchObject({
      action: "staffRole.saved",
      beyondPrivacy: ["manageRoles"],
    });
    await principal.core.giveRole({ roleId: role.id, personId: DEMO.newStaff, scope: school });
    const give = (roleId: string, personId: PersonId) =>
      code(helper.core.giveRole({ roleId, personId, scope: school }));
    expect(await give("role-billing", DEMO.teacher)).toBe("ok");
    expect(
      await code(helper.core.takeRole({ roleId: "role-billing", personId: DEMO.teacher })),
    ).toBe("ok");
    expect(await give("role-billing", DEMO.newStaff)).toBe("FORBIDDEN");
    expect(await give("role-principal", DEMO.teacher)).toBe("FORBIDDEN");
    expect(await give(role.id, DEMO.teacher)).toBe("FORBIDDEN");
    expect(
      await code(helper.core.takeRole({ roleId: "role-principal", personId: DEMO.principal })),
    ).toBe("FORBIDDEN");
    const save = (input: Parameters<ApiClient["core"]["saveRole"]>[0]) =>
      code(helper.core.saveRole({ ...input, confirmed: true }));
    expect(await save({ id: role.id, name: "IT", abilities: ["viewWork"] })).toBe("FORBIDDEN");
    expect(await save({ name: "IT 2", abilities: ["manageRoles"] })).toBe("FORBIDDEN");
    expect(await save({ id: "role-principal", name: "Nobody", abilities: [] })).toBe("FORBIDDEN");
    expect(await code(helper.core.setTeacher({ personId: DEMO.newStaff, teacher: true }))).toBe(
      "FORBIDDEN",
    );
    await principal.core.takeRole({ roleId: role.id, personId: DEMO.newStaff });
    await principal.core.deleteRole({ roleId: role.id });
  });

  it("the staff roles migration gives everyone the access they had (issue 380)", async () => {
    const db = index.schoolDb(dbUrl("a"));
    const t = index.schoolSchema;
    const read = async (name: string) =>
      (await readFile(new URL(`../drizzle/school/${name}.sql`, import.meta.url), "utf8")).split(
        "--> statement-breakpoint",
      );
    const inserts = [
      ...(await read("0035_staff_roles")).filter((s) => /^INSERT/m.test(s)),
      // Splits off seeing assignments and adds the assistant role (issue 383).
      ...(await read("0039_assistant_role")),
    ];
    expect(inserts).toHaveLength(4);
    const state = async (tx: Pick<typeof db, "select">) => ({
      roles: (await tx.select().from(t.staffRole))
        .map((r) => ({ ...r, abilities: r.abilities.toSorted() }))
        .toSorted((a, b) => a.id.localeCompare(b.id)),
      // The assistant's role is newer than the permission sets.
      grants: (await tx.select().from(t.roleGrant))
        .filter((g) => g.personId !== DEMO.assistant)
        .toSorted((a, b) => a.personId.localeCompare(b.personId)),
    });
    const undo = new Error("undo");
    await expect(
      db.transaction(async (tx) => {
        const seeded = await state(tx);
        await tx.delete(t.roleGrant);
        await tx.delete(t.staffRole);
        // The school as it was: permission sets on people, and one that never counted on a teacher.
        for (const [id, set] of [
          [DEMO.principal, "principal"],
          [DEMO.office, "office"],
          [DEMO.billing, "billing"],
          [DEMO.teacher, "principal"],
        ] as const)
          await tx
            .update(t.person)
            .set({ legacyPermissions: [set] })
            .where(eq(t.person.id, id));
        for (const statement of inserts) await tx.execute(sql.raw(statement));
        expect(await state(tx)).toEqual(seeded);
        throw undo;
      }),
    ).rejects.toBe(undo);
  });

  it("the full-access role can be renamed, never limited, reduced or deleted (issue 285)", async () => {
    const principal = as(DEMO.principal);
    const id = "role-principal";
    expect(
      await principal.core.saveRole({ id, name: "Head of School", abilities: [] }),
    ).toMatchObject({ name: "Head of School", full: true });
    expect(
      await code(principal.core.saveRole({ id, name: "Head of School", abilities: ["viewWork"] })),
    ).toBe("BAD_REQUEST");
    expect(await code(principal.core.deleteRole({ roleId: id }))).toBe("BAD_REQUEST");
    const scope = { kind: "grades" as const, gradeLevels: [1] };
    expect(await code(principal.core.giveRole({ roleId: id, personId: DEMO.office, scope }))).toBe(
      "BAD_REQUEST",
    );
    expect(await code(principal.core.saveRole({ name: "office", abilities: [] }))).toBe(
      "BAD_REQUEST",
    );
    await principal.core.saveRole({ id, name: "Principal", abilities: [] });
  });

  it("staff with no role see who they are and nothing else (issue 284)", async () => {
    const newStaff = as(DEMO.newStaff);
    expect((await newStaff.core.me()).person.roles).toEqual([]);
    expect(await newStaff.core.setLanguage({ language: "en" })).toEqual({ ok: true });
    // Structural: the one sign-in middleware refuses them every other procedure.
    for (const [path, call] of Object.entries(unauthenticated)) {
      if (call === "public" || path === "core.me" || path === "core.setLanguage") continue;
      expect([path, await code(call(newStaff))]).toEqual([path, "FORBIDDEN"]);
    }
  });

  it("only a Principal gives or takes the teacher role, and it's logged (issue 284)", async () => {
    const principal = as(DEMO.principal);
    const give = (c: ApiClient, teacher: boolean) =>
      c.core.setTeacher({ personId: DEMO.newStaff, teacher });
    expect(await code(give(as(DEMO.office), true))).toBe("FORBIDDEN");
    expect((await principal.core.permissions()).staff.map((p) => p.id)).toContain(DEMO.newStaff);
    expect((await give(principal, true)).roles).toEqual(["teacher"]);
    expect(await code(as(DEMO.newStaff).core.sections({}))).toBe("ok");
    expect((await give(principal, false)).roles).toEqual([]);
    const { log } = await principal.core.permissions();
    expect(log.slice(0, 2)).toMatchObject([
      { action: "role.removed", subjectId: DEMO.newStaff, role: "teacher" },
      { action: "role.granted", subjectId: DEMO.newStaff, role: "teacher" },
    ]);
    expect(await code(principal.core.setTeacher({ personId: DEMO.parent, teacher: true }))).toBe(
      "NOT_FOUND",
    );
  });

  it("anyone signed in sends feedback; only a Principal reads it, without the page's query string", async () => {
    const note = `Hard to find the roster ${run}`;
    await as(DEMO.parent).feedback.send({ page: "/messages?search=Haddad", note });
    expect(await code(as(DEMO.teacher).feedback.list())).toBe("FORBIDDEN");
    expect(await code(as(DEMO.office).feedback.list())).toBe("FORBIDDEN");
    const mine = (await as(DEMO.principal).feedback.list()).find((f) => f.note === note);
    expect(mine).toMatchObject({ personId: DEMO.parent, page: "/messages", status: "open" });

    const change = { id: mine!.id, status: "resolved" } as const;
    expect(await code(as(DEMO.office).feedback.setStatus(change))).toBe("FORBIDDEN");
    expect(await as(DEMO.principal).feedback.setStatus(change)).toEqual(change);
    expect(await code(as(DEMO.principal).feedback.setStatus({ ...change, id: "x" }))).toBe(
      "NOT_FOUND",
    );
    const after = (await as(DEMO.principal).feedback.list()).find((f) => f.id === mine!.id);
    expect(after?.status).toBe("resolved");
  });

  it("needs a word for an idea, not for something broken", async () => {
    const send = as(DEMO.teacher).feedback.send;
    expect(await code(send({ page: "/", note: " " }))).toBe("BAD_REQUEST");
    expect(await code(send({ page: "/", note: "", category: "broken" }))).toBe("ok");
  });

  it("drops notes after 90 days, and lists them for an agent without anyone's name or ID", async () => {
    const t = index.schoolSchema;
    const { db, schoolId } = await admin.connect((await as(DEMO.principal).core.me()).school.id);
    const people = await db.select().from(t.person);
    const named = people.find((p) => p.arabicName) ?? people[0]!;
    const old = (id: string, days: number) => ({
      id,
      schoolId,
      personId: named.id,
      page: "/",
      note: "x",
      at: new Date(Date.now() - days * 86_400_000).toISOString(),
    });
    await db.insert(t.feedback).values([old("f-old", 91), old("f-recent", 89)]);
    await as(DEMO.teacher).feedback.send({
      page: `/classes/section-1/${named.id}`,
      note: `${named.givenName}'s row (${named.arabicName}, ${named.id.toUpperCase()}) is gone. Ask dana@example.org or +1 (813) 555-0123. Code stays ${run}`,
    });
    const ids = (await db.select().from(t.feedback)).map((f) => f.id);
    expect(ids).not.toContain("f-old");
    expect(ids).toContain("f-recent");

    const lines: string[] = [];
    const argv = ["feedback", "--school", schoolId, "--anonymized", "--json"];
    expect(await admin.main(argv, (l) => lines.push(l))).toBe(0);
    const out = lines.join("\n");
    expect(out).toContain(`Code stays ${run}`);
    expect(out).not.toMatch(/dana@|555-0123|personName|personId/);
    const { notes } = JSON.parse(out);
    const texts = notes.flatMap((f: { note: string; page: string }) => [f.note, f.page]);
    const words = new Set<string>(
      texts.flatMap((text: string) => text.toLowerCase().split(/[^\p{L}\p{N}-]+/u)),
    );
    const secrets = people.flatMap((p) => [p.id, p.givenName, p.familyName, p.arabicName]);
    expect(secrets.filter((secret) => secret && words.has(secret.toLowerCase()))).toEqual([]);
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

  /** Every procedure the router serves, by path, and whether it runs the sign-in middleware. */
  const walkRouter = () => {
    const served: { path: string; signedIn: boolean }[] = [];
    const walk = (node: object, path: string[]) => {
      for (const [key, value] of Object.entries(node)) {
        if (value instanceof Procedure)
          served.push({
            path: [...path, key].join("."),
            signedIn: value["~orpc"].middlewares.includes(signedIn),
          });
        else if (value && typeof value === "object") walk(value, [...path, key]);
      }
    };
    walk(router, []);
    return served;
  };
  const servedProcedures = () => walkRouter().map((p) => p.path);

  it("refuses every served procedure without a session", async () => {
    const served = servedProcedures();
    const unguarded = walkRouter()
      .filter((p) => !p.signedIn)
      .map((p) => p.path);
    expect(served.toSorted()).toEqual(Object.keys(unauthenticated).toSorted());
    // Sign-in is structural (issue 149): every procedure but View as's list runs the one middleware.
    expect(unguarded).toEqual(["core.viewers"]);
    const anonymous = clientOn(A_HOST);
    for (const [path, call] of Object.entries(unauthenticated)) {
      if (call === "public") continue;
      expect([path, await code(call(anonymous))]).toEqual([path, "UNAUTHORIZED"]);
    }
  });

  // Every Hono route outside /rpc and /api (issue 318): the request that must answer 401 without a
  // session, or why the route is public. A route added to app.ts without an entry here fails the test.
  const routes: Record<string, { request: string } | { public: string }> = {
    "GET /health": { public: "Docker's health check, before any school is known" },
    "GET /sign-in-methods": { public: "the sign-in screen asks before anyone signs in" },
    "GET /calendar/public.ics": { public: "the school's public feed, only while it is on" },
    "GET /calendar/feed/:file": {
      public: "calendar apps can't sign in: the link's token is the key",
    },
    "GET /auth/*": { public: "sign-in itself (Better Auth checks its own sessions)" },
    "POST /auth/*": { public: "sign-in itself (Better Auth checks its own sessions)" },
    "GET /classroom/connect": { request: "/classroom/connect?returnTo=/import" },
    "POST /files": { request: "/files" },
    "GET /files/:key": { request: "/files/x" },
  };

  it("refuses every route outside /rpc and /api without a session, unless it is listed public", async () => {
    // app.use middleware is method ALL; /rpc and /api are covered procedure by procedure above.
    const onApp = new Set(
      app.routes.filter((r) => r.method !== "ALL").map((r) => `${r.method} ${r.path}`),
    );
    expect([...onApp].toSorted()).toEqual(Object.keys(routes).toSorted());
    // Any other method-ALL path (app.all, or a handler mounted with app.use) serves something,
    // so it needs a row in the list above, not a pass here.
    const middleware = new Set([
      "/*",
      "/rpc/*",
      "/api/*",
      "/auth/*",
      "/calendar/*",
      "/classroom/*",
      "/files",
      "/files/*",
    ]);
    const unlisted = app.routes.filter((r) => r.method === "ALL" && !middleware.has(r.path));
    expect(unlisted.map((r) => r.path)).toEqual([]);
    for (const [route, entry] of Object.entries(routes)) {
      if ("public" in entry) continue;
      const [method = "GET"] = route.split(" ");
      const res = await app.fetch(
        new Request(`http://${A_HOST}${entry.request}`, {
          method,
          headers: { "sec-fetch-site": "same-origin", "content-type": "text/plain" },
          ...(method === "POST" && { body: "hello" }),
        }),
      );
      expect([route, res.status]).toEqual([route, 401]);
    }
  });

  /** Records the forbidden cases below act on, made once. */
  type Fixture = {
    /**
     * A class neither DEMO.teacher teaches nor DEMO.parent's children attend, a student there whom
     * DEMO.teacher doesn't teach anywhere, and one of its assignments.
     */
    notTaught: { id: string; student: string; assignment: string };
    /** A school announcement the principal wrote. */
    announcement: string;
    /** A thread DEMO.teacher started with a class's families; the office isn't in it. */
    thread: string;
    /** A visible unit in notTaught, made by the principal. */
    unit: string;
    /** A discussion in notTaught, started by the principal. */
    discussion: string;
    /** A quiz in notTaught, set by the principal. */
    quiz: string;
  };
  const fixture = async (): Promise<Fixture> => {
    const sections = await sectionsOf();
    const principal = as(DEMO.principal);
    const kids = (await as(DEMO.parent).core.me()).students.map((s) => s.id);
    const taughtStudents = new Set(
      sections.filter((s) => s.teacherIds.includes(DEMO.teacher)).flatMap((s) => s.studentIds),
    );
    const notTaught = sections.find(
      (s) => !s.teacherIds.includes(DEMO.teacher) && !s.studentIds.some((id) => kids.includes(id)),
    )!;
    const student = notTaught.studentIds.find((id) => !taughtStudents.has(id))!;
    const book = await principal.gradebook.section({ sectionId: notTaught.id });
    const [item] = book.lineItems;
    const quizWork = await principal.assignments.save({
      sectionId: notTaught.id,
      categoryId: book.categories[0]!.id,
      title: "Map check",
      kind: "quiz",
      description: "",
      dueAt: "2030-01-01T23:59:00",
      pointsPossible: 1,
      submission: "quiz",
      attachments: [],
    });
    await principal.quizzes.save(quizDraft(quizWork.lineItem.id));
    const announcement = await principal.announcements.create({
      title: "Map check",
      body: "x",
      audience: { scope: "school" },
    });
    const taught = sections.find((s) => s.teacherIds.includes(DEMO.teacher))!;
    const [thread] = await as(DEMO.teacher).messaging.start({
      sectionId: taught.id,
      studentIds: [taught.studentIds[0]!],
      subject: "Map check",
      body: "x",
    });
    const unit = await principal.units.save({
      sectionId: notTaught.id,
      title: "Map check",
      hidden: false,
      items: [],
    });
    const discussion = await principal.discussions.create({
      sectionId: notTaught.id,
      title: "Map check",
      prompt: { type: "doc" },
      minWords: 0,
      postFirst: false,
      graded: null,
    });
    return {
      notTaught: { id: notTaught.id, student, assignment: item!.id },
      announcement: announcement.id,
      thread: thread!.id,
      unit: unit.id,
      discussion: discussion.id,
      quiz: quizWork.lineItem.id,
    };
  };

  // One forbidden case per served procedure, or "self-scoped" for one that only ever acts on the
  // viewer's own records (or "public" for View as's list). A procedure added to the router without an
  // entry here fails the test: give it a viewer it must refuse.
  const authorization: Record<
    string,
    ((f: Fixture) => Promise<unknown>) | "self-scoped" | "public"
  > = {
    "core.me": "self-scoped",
    "core.viewers": "public",
    "core.setLanguage": "self-scoped",
    "core.sections": (f) => as(DEMO.parent).core.sections({ studentId: f.notTaught.student }),
    "core.roster": (f) => as(DEMO.parent).core.roster({ sectionId: f.notTaught.id }),
    "core.grantCover": (f) => as(DEMO.teacher).core.grantCover(cover(f.notTaught.id)),
    "core.permissions": () => as(DEMO.teacher).core.permissions(),
    "core.saveRole": () =>
      as(DEMO.office).core.saveRole({ name: "Mine", abilities: ["changeGrades"], confirmed: true }),
    "core.saveGroup": () =>
      as(DEMO.office).core.saveGroup({ name: "Mine", members: { kind: "teachers" }, roles: [] }),
    "core.deleteGroup": () => as(DEMO.office).core.deleteGroup({ groupId: "group-none" }),
    "core.deleteRole": () => as(DEMO.office).core.deleteRole({ roleId: "role-billing" }),
    "core.giveRole": () =>
      as(DEMO.office).core.giveRole({
        roleId: "role-principal",
        personId: DEMO.office,
        scope: { kind: "school" },
      }),
    "core.takeRole": () =>
      as(DEMO.office).core.takeRole({ roleId: "role-billing", personId: DEMO.billing }),
    "core.setTeacher": () =>
      as(DEMO.office).core.setTeacher({ personId: DEMO.newStaff, teacher: true }),
    "core.teachers": () => as(DEMO.teacher).core.teachers(),
    "core.inbox": "self-scoped",
    "core.savePushSubscription": "self-scoped",
    "assignments.todo": (f) => as(DEMO.parent).assignments.todo({ studentId: f.notTaught.student }),
    "assignments.toGrade": "self-scoped",
    "assignments.list": (f) => as(DEMO.parent).assignments.list({ sectionId: f.notTaught.id }),
    "assignments.get": (f) =>
      as(DEMO.teacher).assignments.get({
        assignmentId: f.notTaught.assignment,
        studentId: f.notTaught.student,
      }),
    "assignments.save": (f) =>
      as(DEMO.teacher).assignments.save({
        sectionId: f.notTaught.id,
        categoryId: "any",
        title: "x",
        kind: "homework",
        description: "",
        dueAt: "2026-12-01T23:59:00",
        pointsPossible: 1,
        submission: "online",
        attachments: [],
      }),
    "assignments.submit": (f) =>
      as(DEMO.parent).assignments.submit({
        assignmentId: f.notTaught.assignment,
        text: "x",
        attachments: [],
      }),
    "assignments.queue": (f) =>
      as(DEMO.teacher).assignments.queue({ assignmentId: f.notTaught.assignment }),
    "assignments.grade": (f) =>
      as(DEMO.teacher).assignments.grade({
        assignmentId: f.notTaught.assignment,
        studentId: f.notTaught.student,
        score: 1,
      }),
    "assignments.setPosted": (f) =>
      as(DEMO.teacher).assignments.setPosted({
        assignmentId: f.notTaught.assignment,
        posted: true,
      }),
    "assignments.setDueDate": (f) =>
      as(DEMO.teacher).assignments.setDueDate({
        assignmentId: f.notTaught.assignment,
        studentId: f.notTaught.student,
        dueAt: "2026-12-20T23:59:00",
      }),
    "assignments.copy": (f) =>
      as(DEMO.teacher).assignments.copy({
        assignmentId: f.notTaught.assignment,
        sectionId: f.notTaught.id,
      }),
    "attendance.forStudent": (f) =>
      as(DEMO.parent).attendance.forStudent({ studentId: f.notTaught.student }),
    "attendance.sectionToday": (f) =>
      as(DEMO.teacher).attendance.sectionToday({ sectionId: f.notTaught.id }),
    "attendance.take": (f) =>
      as(DEMO.teacher).attendance.take({
        sectionId: f.notTaught.id,
        entries: [],
        date: "2026-12-09",
      }),
    "attendance.absencesToday": () => as(DEMO.teacher).attendance.absencesToday(),
    "attendance.correct": (f) =>
      as(DEMO.teacher).attendance.correct({
        studentId: f.notTaught.student,
        date: "2026-12-01",
        sectionId: null,
        status: "present",
        reason: "x",
      }),
    "attendance.register": () =>
      as(DEMO.teacher).attendance.register({ from: "2026-12-01", to: "2026-12-01" }),
    "gradebook.studentGrades": (f) =>
      as(DEMO.parent).gradebook.studentGrades({ studentId: f.notTaught.student }),
    "gradebook.section": (f) => as(DEMO.teacher).gradebook.section({ sectionId: f.notTaught.id }),
    "gradebook.setFinalGrade": (f) =>
      as(DEMO.teacher).gradebook.setFinalGrade({
        sectionId: f.notTaught.id,
        studentId: f.notTaught.student,
        percent: 1,
      }),
    "gradebook.setGradingRules": (f) =>
      as(DEMO.teacher).gradebook.setGradingRules({
        sectionId: f.notTaught.id,
        latePercentPerDay: 10,
        missingPercent: 0,
        dropLowest: {},
      }),
    "gradebook.setResult": (f) =>
      as(DEMO.teacher).gradebook.setResult({
        lineItemId: f.notTaught.assignment,
        studentId: f.notTaught.student,
        score: 1,
      }),
    "gradebook.trend": (f) => as(DEMO.parent).gradebook.trend({ studentId: f.notTaught.student }),
    "gradebook.glance": (f) => as(DEMO.teacher).gradebook.glance({ sectionId: f.notTaught.id }),
    "announcements.list": "self-scoped",
    "announcements.reach": () =>
      as(DEMO.parent).announcements.reach({ audience: { scope: "school" } }),
    "announcements.create": () =>
      as(DEMO.parent).announcements.create({
        title: "x",
        body: "y",
        audience: { scope: "school" },
      }),
    "announcements.update": (f) =>
      as(DEMO.teacher).announcements.update({ id: f.announcement, title: "x", body: "y" }),
    "announcements.delete": (f) => as(DEMO.teacher).announcements.delete({ id: f.announcement }),
    "calendar.events": "self-scoped",
    "calendar.sections": "self-scoped",
    "calendar.createPersonal": "self-scoped",
    "calendar.feed": (f) =>
      as(DEMO.parent).calendar.feed({ scope: "section", sectionId: f.notTaught.id }),
    "calendar.feedLink": (f) => as(DEMO.parent).calendar.feedLink({ sectionId: f.notTaught.id }),
    "calendar.resetFeed": (f) => as(DEMO.parent).calendar.resetFeed({ sectionId: f.notTaught.id }),
    "calendar.feedSettings": () => as(DEMO.teacher).calendar.feedSettings(),
    "calendar.setFeedSettings": () =>
      as(DEMO.teacher).calendar.setFeedSettings({
        enabled: true,
        offForRoles: [],
        publicFeed: true,
      }),
    "messaging.threads": "self-scoped",
    "messaging.recipients": "self-scoped",
    "messaging.start": (f) =>
      as(DEMO.teacher).messaging.start({
        sectionId: f.notTaught.id,
        studentIds: [f.notTaught.student],
        subject: "x",
        body: "y",
      }),
    "messaging.send": (f) => as(DEMO.office).messaging.send({ threadId: f.thread, body: "y" }),
    "messaging.update": (f) =>
      as(DEMO.office).messaging.update({ threadId: f.thread, starred: true }),
    "messaging.oversee": (f) =>
      as(DEMO.teacher).messaging.oversee({ threadId: f.thread, reason: "check" }),
    "imports.preview": () => as(DEMO.teacher).imports.preview({ csv: "x" }),
    "imports.commit": () => as(DEMO.teacher).imports.commit({ csv: "x", decisions: {} }),
    // Office imports everything but grades (owner, 2026-12-10).
    "imports.previewRecords": () =>
      as(DEMO.office).imports.previewRecords({ kind: "grades", csv: "x" }),
    "imports.commitRecords": () =>
      as(DEMO.office).imports.commitRecords({ kind: "grades", csv: "x" }),
    // The teacher's own Classroom classes and access: theirs alone.
    "imports.classroomCourses": () => as(DEMO.parent).imports.classroomCourses(),
    "imports.classroomConnect": "self-scoped",
    // A teacher imports their Classroom class only into a section they teach.
    "imports.previewClassroom": (f) =>
      as(DEMO.teacher).imports.previewClassroom({
        courseId: `gc-${f.notTaught.id}`,
        sectionId: SectionId.parse(f.notTaught.id),
      }),
    "imports.commitClassroom": (f) =>
      as(DEMO.teacher).imports.commitClassroom({
        courseId: `gc-${f.notTaught.id}`,
        sectionId: SectionId.parse(f.notTaught.id),
      }),
    "exports.oneRoster": () => as(DEMO.teacher).exports.oneRoster({ email: false, parents: false }),
    "exports.full": () => as(DEMO.office).exports.full(),
    "feedback.send": "self-scoped",
    "feedback.list": () => as(DEMO.teacher).feedback.list(),
    "feedback.setStatus": () =>
      as(DEMO.teacher).feedback.setStatus({ id: "x", status: "resolved" }),
    "incidents.reportClient": "self-scoped",
    "home.student": "self-scoped",
    "home.teacher": "self-scoped",
    "units.list": (f) => as(DEMO.parent).units.list({ sectionId: f.notTaught.id }),
    "units.save": (f) =>
      as(DEMO.teacher).units.save({
        sectionId: f.notTaught.id,
        title: "x",
        hidden: false,
        items: [],
      }),
    "units.move": (f) => as(DEMO.teacher).units.move({ id: f.unit, direction: "up" }),
    "units.delete": (f) => as(DEMO.office).units.delete({ id: f.unit }),
    "units.practice": (f) =>
      as(DEMO.parent).units.practice({ id: f.unit, item: "any", questionIds: [], answers: [] }),
    "units.syllabus": (f) => as(DEMO.parent).units.syllabus({ sectionId: f.notTaught.id }),
    "units.saveSyllabus": (f) =>
      as(DEMO.office).units.saveSyllabus({ sectionId: f.notTaught.id, body: { type: "doc" } }),
    "rubrics.get": (f) =>
      as(DEMO.parent).rubrics.get({
        assignmentId: f.notTaught.assignment,
        studentId: PersonId.parse(f.notTaught.student),
      }),
    "rubrics.save": (f) =>
      as(DEMO.teacher).rubrics.save({ assignmentId: f.notTaught.assignment, criteria: [] }),
    "rubrics.assess": (f) =>
      as(DEMO.office).rubrics.assess({
        assignmentId: f.notTaught.assignment,
        studentId: PersonId.parse(f.notTaught.student),
        picks: [],
      }),
    "discussions.list": (f) => as(DEMO.parent).discussions.list({ sectionId: f.notTaught.id }),
    "discussions.get": (f) => as(DEMO.teacher).discussions.get({ id: f.discussion }),
    "discussions.create": (f) =>
      as(DEMO.teacher).discussions.create({
        sectionId: f.notTaught.id,
        title: "x",
        prompt: { type: "doc" },
        minWords: 0,
        postFirst: false,
        graded: null,
      }),
    "discussions.reply": (f) =>
      as(DEMO.parent).discussions.reply({
        id: f.discussion,
        body: { type: "doc", content: [{ type: "text", text: "Hello" }] },
        attachments: [],
      }),
    "quizzes.get": (f) => as(DEMO.teacher).quizzes.get({ assignmentId: f.quiz }),
    "quizzes.save": (f) => as(DEMO.office).quizzes.save(quizDraft(f.quiz)),
    "quizzes.take": (f) =>
      as(DEMO.parent).quizzes.take({
        assignmentId: f.quiz,
        studentId: PersonId.parse(f.notTaught.student),
      }),
    "quizzes.start": (f) => as(DEMO.student612).quizzes.start({ assignmentId: f.quiz }),
    "quizzes.submit": (f) =>
      as(DEMO.student612).quizzes.submit({ assignmentId: f.quiz, answers: [] }),
    "quizzes.log": (f) =>
      as(DEMO.studentHigh).quizzes.log({ assignmentId: f.quiz, events: [leftTab] }),
    "quizzes.mark": (f) =>
      as(DEMO.office).quizzes.mark(essayMark(f.quiz, PersonId.parse(f.notTaught.student))),
    "quizzes.stats": (f) => as(DEMO.parent).quizzes.stats({ assignmentId: f.quiz }),
    // A parent sees and books only their own children's teachers' slots, and only for them.
    "conferences.list": "self-scoped",
    "conferences.offer": () =>
      as(DEMO.parent).conferences.offer({
        date: "2030-01-01",
        time: "09:00",
        minutes: 15,
        count: 1,
      }),
    "conferences.book": (f) =>
      as(DEMO.parent).conferences.book({
        slotId: "conference-1",
        studentId: PersonId.parse(f.notTaught.student),
      }),
    "conferences.cancel": () => as(DEMO.office).conferences.cancel({ slotId: "conference-1" }),
    // Projects are staff work; only the owner, helpers and Principal edit one, owner and Principal delete.
    "projects.list": () => as(DEMO.parent).projects.list(),
    "projects.delete": () => as(DEMO.teacher).projects.delete({ id: "project-winter-concert" }),
    "projects.create": () =>
      as(DEMO.student612).projects.create({ title: "x", ownerId: DEMO.teacher }),
    "projects.update": () =>
      as(DEMO.office).projects.update({ id: "project-science-fair", title: "x" }),
    "projects.move": () =>
      as(DEMO.office).projects.move({ id: "project-science-fair", stage: "done" }),
    "projects.comment": () =>
      as(DEMO.parent).projects.comment({ id: "project-science-fair", body: "x" }),
    // Alerts and webhooks: Principal only.
    "alerts.audience": () => as(DEMO.office).alerts.audience(),
    "alerts.send": () =>
      as(DEMO.office).alerts.send({ template: "custom", message: "x", test: false }),
    "alerts.latest": () => as(DEMO.teacher).alerts.latest(),
    "webhooks.list": () => as(DEMO.office).webhooks.list(),
    "webhooks.create": () =>
      as(DEMO.office).webhooks.create({
        url: "https://example.com/hook",
        events: ["alert.sent"],
        allowPrivate: false,
      }),
    "webhooks.setPaused": () => as(DEMO.office).webhooks.setPaused({ id: "any", paused: true }),
    "webhooks.delete": () => as(DEMO.office).webhooks.delete({ id: "any" }),
    "webhooks.test": () => as(DEMO.office).webhooks.test({ id: "any" }),
    "webhooks.resend": () => as(DEMO.office).webhooks.resend({ deliveryId: "any" }),
  };

  it("every served procedure declares a viewer it refuses, or that it is self-scoped", async () => {
    expect(servedProcedures().toSorted()).toEqual(Object.keys(authorization).toSorted());
    const f = await fixture();
    const before = await auditIds();
    const allowed: string[] = [];
    for (const [path, call] of Object.entries(authorization)) {
      if (typeof call === "string") continue;
      // A record the viewer may not know of is NOT_FOUND rather than FORBIDDEN (docs/privacy.md).
      const answer = await code(call(f));
      if (answer !== "FORBIDDEN" && answer !== "NOT_FOUND") allowed.push(`${path}: ${answer}`);
    }
    expect(allowed).toEqual([]);
    // A refused call leaves no entry: no change happened, and a refused read discloses nothing.
    expect([...(await auditIds())].filter((id) => !before.has(id))).toEqual([]);
  });

  // What each served procedure leaves in the audit log: the entry it writes with audit.change, "read"
  // (it changes nothing), "self" (it changes only the viewer's own settings, events, messages or
  // hand-ins), or "not-logged" (it changes shared records that no rule asks an entry for yet). A new
  // procedure without an entry here fails the test: decide which it is.
  const audited: Record<string, AuditEntry["action"] | "read" | "self" | "not-logged"> = {
    "core.me": "read",
    "core.viewers": "read",
    "core.setLanguage": "self",
    "core.sections": "read",
    "core.roster": "read",
    "core.grantCover": "cover.granted",
    "core.permissions": "read",
    "core.saveRole": "staffRole.saved",
    "core.deleteRole": "staffRole.deleted",
    "core.saveGroup": "staffGroup.saved",
    "core.deleteGroup": "staffGroup.deleted",
    "core.giveRole": "staffRole.given",
    "core.takeRole": "staffRole.taken",
    "core.setTeacher": "role.granted",
    "core.teachers": "read",
    "core.inbox": "read",
    "core.savePushSubscription": "self",
    "assignments.todo": "read",
    "assignments.toGrade": "read",
    "assignments.list": "read",
    "assignments.get": "read",
    "assignments.save": "not-logged",
    "assignments.submit": "self",
    "assignments.queue": "read",
    "assignments.grade": "grade.changed",
    "assignments.setPosted": "not-logged",
    "assignments.setDueDate": "dueDate.changed", // It feeds the late penalty.
    "assignments.copy": "not-logged", // Like creating an assignment.
    "attendance.forStudent": "read",
    "attendance.sectionToday": "read",
    "attendance.take": "not-logged", // The first marks of the day; corrections are logged.
    "attendance.absencesToday": "read",
    "attendance.correct": "attendance.changed",
    "attendance.register": "read",
    "gradebook.studentGrades": "read",
    "gradebook.section": "read",
    "gradebook.setFinalGrade": "grade.overridden",
    "gradebook.setGradingRules": "gradingRules.changed",
    "gradebook.setResult": "grade.changed",
    "gradebook.trend": "read",
    "gradebook.glance": "read",
    "announcements.list": "read",
    "announcements.reach": "read",
    "announcements.create": "not-logged",
    "announcements.update": "not-logged",
    "announcements.delete": "not-logged",
    "calendar.events": "read",
    "calendar.sections": "read",
    "calendar.createPersonal": "self",
    "calendar.feed": "read",
    "calendar.feedLink": "self",
    "calendar.resetFeed": "self",
    "calendar.feedSettings": "read",
    "calendar.setFeedSettings": "feeds.changed",
    "messaging.threads": "read",
    "messaging.recipients": "read",
    "messaging.start": "self",
    "messaging.send": "self",
    "messaging.update": "self",
    "messaging.oversee": "thread.opened",
    "imports.preview": "read",
    "imports.commit": "people.imported",
    "imports.previewRecords": "read",
    "imports.commitRecords": "records.imported",
    "imports.classroomCourses": "read",
    "imports.classroomConnect": "read",
    "imports.previewClassroom": "read",
    "imports.commitClassroom": "records.imported",
    "exports.oneRoster": "records.exported",
    "exports.full": "records.exported",
    "feedback.send": "self",
    "feedback.list": "read",
    "feedback.setStatus": "not-logged",
    "incidents.reportClient": "not-logged", // Holds nothing about a person.
    "home.student": "read",
    "home.teacher": "read",
    "units.list": "read",
    "units.save": "not-logged", // Like creating an assignment.
    "units.move": "not-logged",
    "units.delete": "not-logged",
    "units.practice": "read", // Practice stores nothing (issue 207).
    "units.syllabus": "read",
    "units.saveSyllabus": "not-logged",
    "rubrics.get": "read",
    "rubrics.save": "not-logged", // Like changing an assignment's points.
    "rubrics.assess": "not-logged", // Picks only fill the grading form; the saved score is grade.changed.
    "discussions.list": "read",
    "discussions.get": "read",
    "discussions.create": "not-logged", // Like creating an assignment.
    "discussions.reply": "self", // The viewer's own post, and their hand-in of a graded one.
    "quizzes.get": "read",
    "quizzes.save": "not-logged", // Like changing an assignment's points.
    "quizzes.take": "read",
    "quizzes.start": "self",
    "quizzes.submit": "self", // The student's own hand-in, marked by the quiz.
    "quizzes.log": "self",
    "quizzes.mark": "grade.changed",
    "quizzes.stats": "read",
    "conferences.list": "read",
    "conferences.offer": "self", // The teacher's own slots.
    "conferences.book": "self", // The family's own booking.
    "conferences.cancel": "self", // The teacher's own slot, or the family's own booking.
    "projects.list": "read",
    "projects.delete": "project.deleted",
    "projects.create": "not-logged",
    "projects.update": "not-logged",
    "projects.move": "project.moved", // Only a change of stage; a reorder within one isn't logged.
    "projects.comment": "not-logged",
    "alerts.audience": "read",
    "alerts.send": "not-logged", // The alert itself is the record, with its report.
    "alerts.latest": "read",
    "webhooks.list": "read",
    "webhooks.create": "not-logged",
    "webhooks.setPaused": "not-logged",
    "webhooks.delete": "not-logged",
    "webhooks.test": "not-logged", // Logged as a delivery.
    "webhooks.resend": "not-logged",
  };

  it("every served procedure declares what it leaves in the audit log", () => {
    expect(servedProcedures().toSorted()).toEqual(Object.keys(audited).toSorted());
    // Every kind of entry has a writer: a served procedure above, or one outside the router.
    const elsewhere = [
      "host.accessed", // The admin command line, with staffRole.given for grant-principal.
      "permissions.changed", // Written before staff roles replaced permission sets (issue 380).
      "role.removed", // core.setTeacher too, when it takes the role.
    ];
    const declared = new Set([...Object.values(audited), ...elsewhere]);
    const kinds = AuditEntry.options.map((o) => o.shape.action.value);
    expect(kinds.filter((k) => !declared.has(k))).toEqual([]);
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
    // Units and syllabi stay in their school too.
    expect(await code(b.units.list({ sectionId: aSection }))).toBe("NOT_FOUND");
    expect(await code(b.units.syllabus({ sectionId: aSection }))).toBe("NOT_FOUND");
    const page = { kind: "page" as const, title: "x", body: { type: "doc" as const } };
    const aUnit = await a.units.save({
      sectionId: aSection,
      title: "A",
      hidden: false,
      items: [page],
    });
    expect(await code(b.units.delete({ id: aUnit.id }))).toBe("NOT_FOUND");
    expect(
      await code(b.units.practice({ id: aUnit.id, item: "any", questionIds: [], answers: [] })),
    ).toBe("NOT_FOUND");
    expect(
      await code(b.units.save({ sectionId: aSection, title: "B", hidden: false, items: [] })),
    ).toBe("NOT_FOUND");
    expect(await code(a.units.list({ sectionId: B_SECTION }))).toBe("NOT_FOUND");
    await a.units.delete({ id: aUnit.id });
    // So do rubrics and their picks.
    const aWork = (await a.gradebook.section({ sectionId: aSection })).lineItems[0]!.id;
    const aStudent = (await a.core.sections({}))[0]!.studentIds[0]!;
    expect((await a.rubrics.get({ assignmentId: aWork })).picks).toBeNull();
    expect(await code(b.rubrics.get({ assignmentId: aWork }))).toBe("NOT_FOUND");
    expect(await code(b.rubrics.save({ assignmentId: aWork, criteria: [] }))).toBe("NOT_FOUND");
    expect(
      await code(b.rubrics.assess({ assignmentId: aWork, studentId: aStudent, picks: [] })),
    ).toBe("NOT_FOUND");
    // So do discussions and their replies.
    const aDiscussion = await a.discussions.create({
      sectionId: aSection,
      title: "A",
      prompt: { type: "doc" },
      minWords: 0,
      postFirst: false,
      graded: null,
    });
    const hello = { type: "doc" as const, content: [{ type: "text", text: "Hello" }] };
    expect(await code(b.discussions.list({ sectionId: aSection }))).toBe("NOT_FOUND");
    expect(await code(b.discussions.get({ id: aDiscussion.id }))).toBe("NOT_FOUND");
    expect(
      await code(b.discussions.reply({ id: aDiscussion.id, body: hello, attachments: [] })),
    ).toBe("NOT_FOUND");
    expect(
      await code(
        b.discussions.create({
          sectionId: aSection,
          title: "B",
          prompt: { type: "doc" },
          minWords: 0,
          postFirst: false,
          graded: null,
        }),
      ),
    ).toBe("NOT_FOUND");
    expect(await code(a.discussions.list({ sectionId: B_SECTION }))).toBe("NOT_FOUND");
    // So do quizzes, their attempts and marks.
    const geometry = (await a.core.sections({})).find((s) => s.courseName === "Geometry")!;
    const aQuiz = { assignmentId: `${geometry.id}-quiz-1` };
    expect((await a.quizzes.get(aQuiz))?.questions.length).toBeGreaterThan(0);
    expect(await code(b.quizzes.get(aQuiz))).toBe("NOT_FOUND");
    expect(await code(b.quizzes.take({ ...aQuiz, studentId: aStudent }))).toBe("NOT_FOUND");
    expect(await code(b.quizzes.stats(aQuiz))).toBe("NOT_FOUND");
    expect(
      await code(
        b.quizzes.mark({
          ...aQuiz,
          studentId: aStudent,
          attempt: 0,
          points: [{ questionId: "q7", points: 1 }],
        }),
      ),
    ).toBe("NOT_FOUND");
    // So do conference slots and their bookings.
    expect((await as(DEMO.teacher).conferences.list()).map((s) => s.id)).toContain("conference-1");
    expect(await b.conferences.list()).toEqual([]);
    expect(
      await code(b.conferences.book({ slotId: "conference-1", studentId: DEMO.student612 })),
    ).toBe("NOT_FOUND");
    expect(await code(b.conferences.cancel({ slotId: "conference-1" }))).toBe("NOT_FOUND");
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

  it("School B's Principal, naming School A's records in every procedure, reads and changes none of them (issue 312)", async () => {
    // Every table but sign-in's and the request log, which sign-ins elsewhere touch.
    const a = index.schoolDb(dbUrl("a"));
    const values: unknown[] = Object.values(index.schoolSchema);
    const tables = values.filter(
      (v): v is PgTable => is(v, PgTable) && !/^(auth_|idempotent)/.test(getTableName(v)),
    );
    const snapshot = async () =>
      Promise.all(
        tables.map(async (table) => [
          getTableName(table),
          (await a.select().from(table)).map((row) => JSON.stringify(row)).toSorted(),
        ]),
      );
    const before = await snapshot();
    const ofA = [
      schoolA,
      A.section,
      A.item,
      A.thread,
      A.announcement,
      DEMO.student612,
      DEMO.teacher,
    ];
    const b = as(B_PRINCIPAL, B_HOST);
    const leaks: string[] = [];
    for (const [path, call] of Object.entries(unauthenticated)) {
      if (call === "public") continue;
      const answer = await call(b).then(
        (value) => JSON.stringify(value) ?? "",
        (e: unknown) => (e instanceof ORPCError ? JSON.stringify([e.message, e.data]) : String(e)),
      );
      for (const id of ofA) if (answer.includes(id)) leaks.push(`${path} answered with ${id}`);
    }
    expect(leaks).toEqual([]);
    expect(await snapshot()).toEqual(before);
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
    // The class list says which classes they cover, also with a role that shows every class (issue 383).
    const covering = async () =>
      (await sub.core.sections({})).filter((s) => s.covering).map((s) => s.id);
    expect(await covering()).toEqual([notTaught.id]);
    const lists = await principal.core.saveRole({ name: "Lists", abilities: ["viewStudents"] });
    const held = { roleId: lists.id, personId: DEMO.homeroomTeacher };
    await principal.core.giveRole({ ...held, scope: { kind: "school" } });
    expect((await sub.core.sections({})).length).toBeGreaterThan(1);
    expect(await covering()).toEqual([notTaught.id]);
    await principal.core.takeRole(held);
    await principal.core.deleteRole({ roleId: lists.id });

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

  it("a teacher whose class ended can't message or announce to it, nor reach who left (issue 521)", async () => {
    const t = index.schoolSchema;
    const db = index.schoolDb(dbUrl("a"));
    const teacher = as(DEMO.teacher);
    const [mine] = await teacher.messaging.recipients();
    const student = mine!.students[0]!.student.id;
    const sectionId = SectionId.parse(mine!.section.id);
    const start = () =>
      teacher.messaging.start({ sectionId, studentIds: [student], subject: "x", body: "y" });
    const announce = () =>
      teacher.announcements.create({
        title: "x",
        body: "y",
        audience: { scope: "section", sectionId },
      });
    const member = (personId: PersonId) =>
      and(eq(t.sectionMember.sectionId, sectionId), eq(t.sectionMember.personId, personId));

    // Ends a membership yesterday for the check, then puts back what was seeded.
    const leftYesterday = async (personId: PersonId, check: () => Promise<void>) => {
      const [row] = await db.select().from(t.sectionMember).where(member(personId));
      await db.update(t.sectionMember).set({ endsOn: "2026-12-08" }).where(member(personId));
      try {
        await check();
      } finally {
        await db.update(t.sectionMember).set({ endsOn: row!.endsOn }).where(member(personId));
      }
    };

    // A student who left is no longer offered to message.
    await leftYesterday(student, async () => {
      const after = (await teacher.messaging.recipients()).find((r) => r.section.id === sectionId);
      expect(after?.students.map((s) => s.student.id)).not.toContain(student);
      expect(await code(start())).toBe("FORBIDDEN");
    });

    // The teacher's own membership ended: no new conversations or announcements.
    await leftYesterday(DEMO.teacher, async () => {
      expect(await code(start())).toBe("FORBIDDEN");
      expect(await code(announce())).toBe("FORBIDDEN");
    });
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

  // Issue 212: forged requests, caching on shared browsers, and abuse. Its own sign-ins, since the
  // revoke-sessions test above ends every earlier session.
  const fresh = serverAs(() => app);
  const post = (path: string, headers: Record<string, string> = {}, body: BodyInit = "{}") =>
    app.fetch(new Request(`http://${A_HOST}${path}`, { method: "POST", headers, body }));

  it("refuses changes sent from another site, a sibling subdomain included", async () => {
    const cookie = await fresh.cookie(DEMO.teacher);
    for (const path of ["/rpc/core/me", "/api/core/me", "/files"])
      for (const site of ["same-site", "cross-site"])
        expect((await post(path, { cookie, "sec-fetch-site": site })).status).toBe(403);
    const same = await post("/rpc/core/me", {
      cookie,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    });
    expect(same.status).toBe(200);
  });

  it("marks API, sign-in and file answers private and sends the CSP everywhere", async () => {
    const cookie = await fresh.cookie(DEMO.teacher);
    const rpc = await post("/rpc/core/me", { cookie, "content-type": "application/json" });
    const signInRes = await post(
      "/auth/dev/sign-in",
      { "content-type": "application/json" },
      JSON.stringify({ personId: DEMO.teacher }),
    );
    const file = await app.fetch(
      new Request(`http://${A_HOST}/files/missing.txt`, { headers: { cookie } }),
    );
    for (const res of [rpc, signInRes, file])
      expect(res.headers.get("cache-control")).toBe("private, no-store");
    const health = await app.fetch(new Request(`http://${A_HOST}/health`));
    expect(health.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(health.headers.get("permissions-policy")).toContain("camera=()");
    expect(health.headers.get("cross-origin-resource-policy")).toBe("same-origin");
  });

  it("parents can't upload, and a loop of uploads is stopped", async () => {
    const upload = async (personId: string) => {
      const headers = { cookie: await fresh.cookie(personId), "content-type": "text/plain" };
      return (await post("/files", headers, "hello")).status;
    };
    expect(await upload(DEMO.parent)).toBe(403);
    expect(await upload(DEMO.student612)).toBe(201);
    const { UPLOADS_PER_HOUR } = await import("./app.ts");
    for (let i = 0; i < UPLOADS_PER_HOUR; i++) expect(await upload(DEMO.homeroomTeacher)).toBe(201);
    expect(await upload(DEMO.homeroomTeacher)).toBe(429);
    await rm(filesDir, { recursive: true, force: true });
  });

  it("answers bursts of calls, feed fetches and feedback with 429", async () => {
    const { RPC_CALLS_PER_MINUTE, FEED_FETCHES_PER_MINUTE } = await import("./app.ts");
    const { FEEDBACK_NOTES_PER_HOUR } = await import("./feedback.ts");
    const fromAddress = { "x-forwarded-for": "203.0.113.7" };
    const statuses: number[] = [];
    for (let i = 0; i <= RPC_CALLS_PER_MINUTE; i++)
      statuses.push((await post("/rpc/no/such", fromAddress)).status);
    expect(statuses.slice(0, -1)).not.toContain(429);
    expect(statuses.at(-1)).toBe(429);
    const feed = () =>
      app.fetch(
        new Request(`http://${A_HOST}/calendar/feed/nope.ics`, {
          headers: { "x-forwarded-for": "203.0.113.8" },
        }),
      );
    for (let i = 0; i < FEED_FETCHES_PER_MINUTE; i++) expect((await feed()).status).toBe(404);
    expect((await feed()).status).toBe(429);
    const send = () => code(fresh(DEMO.billing).feedback.send({ page: "/", note: `Loop ${run}` }));
    for (let i = 0; i < FEEDBACK_NOTES_PER_HOUR; i++) expect(await send()).toBe("ok");
    expect(await send()).toBe("TOO_MANY_REQUESTS");
  });

  type Writer = {
    actor: PersonId;
    call: (c: ApiClient) => Promise<unknown>;
    /** The record the entry is about. */
    subject: string;
  };

  // Issue 311: running a procedure the audited map gives an entry writes that entry in PostgreSQL,
  // for this school, by the caller, about the right record. A procedure given an entry above with no
  // call here fails the test: add one that changes something. Last in the file, so its changes reach
  // no other test, and on fresh sign-ins.
  it("every procedure with an audit entry writes it, about the right record", async () => {
    const sections = await fresh(DEMO.principal).core.sections({});
    const taught = sections.find((s) => s.teacherIds.includes(DEMO.teacher))!;
    const covered = sections.find((s) => !s.teacherIds.includes(DEMO.homeroomTeacher))!;
    const sectionId = taught.id;
    const student = taught.studentIds[0]!;
    const [item] = (await fresh(DEMO.teacher).gradebook.section({ sectionId })).lineItems;
    const assignmentId = item!.id;
    const [thread] = await fresh(DEMO.teacher).messaging.start({
      sectionId,
      studentIds: [student],
      subject: "Audit check",
      body: "x",
    });
    const { today } = await fresh(DEMO.office).core.me();
    const yesterday = new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10);
    const { publicFeed } = await fresh(DEMO.principal).calendar.feedSettings();
    const csv = (...rows: string[]) => rows.join("\n");

    const spare = await fresh(DEMO.principal).core.saveRole({ name: "Spare", abilities: [] });
    const spareGroup = await fresh(DEMO.principal).core.saveGroup({
      name: "Spare group",
      members: { kind: "teachers" },
      roles: [],
    });
    const writers: Record<string, Writer> = {
      "core.grantCover": {
        actor: DEMO.office,
        call: (c) => c.core.grantCover(cover(covered.id, "2026-12-03")),
        subject: DEMO.homeroomTeacher,
      },
      "core.saveRole": {
        actor: DEMO.principal,
        call: (c) =>
          c.core.saveRole({ id: "role-billing", name: "Finance", abilities: ["readNotices"] }),
        subject: "role-billing",
      },
      "core.saveGroup": {
        actor: DEMO.principal,
        call: (c) => c.core.saveGroup({ ...spareGroup, name: "Grade 6 team" }),
        subject: spareGroup.id,
      },
      "core.deleteGroup": {
        actor: DEMO.principal,
        call: (c) => c.core.deleteGroup({ groupId: spareGroup.id }),
        subject: spareGroup.id,
      },
      "core.deleteRole": {
        actor: DEMO.principal,
        call: (c) => c.core.deleteRole({ roleId: spare.id }),
        subject: spare.id,
      },
      "core.giveRole": {
        actor: DEMO.principal,
        call: (c) =>
          c.core.giveRole({
            roleId: "role-billing",
            personId: DEMO.office,
            scope: { kind: "school" },
          }),
        subject: DEMO.office,
      },
      "core.takeRole": {
        actor: DEMO.principal,
        call: (c) => c.core.takeRole({ roleId: "role-billing", personId: DEMO.office }),
        subject: DEMO.office,
      },
      "core.setTeacher": {
        actor: DEMO.principal,
        call: (c) => c.core.setTeacher({ personId: DEMO.newStaff, teacher: true }),
        subject: DEMO.newStaff,
      },
      "assignments.grade": {
        actor: DEMO.teacher,
        call: (c) => c.assignments.grade({ assignmentId, studentId: student, score: 0.5 }),
        subject: student,
      },
      "assignments.setDueDate": {
        actor: DEMO.teacher,
        call: (c) =>
          c.assignments.setDueDate({
            assignmentId,
            studentId: student,
            dueAt: "2099-03-01T23:59:00",
          }),
        subject: student,
      },
      "attendance.correct": {
        actor: DEMO.office,
        call: async (c) => {
          // Two different marks, so one of them is a change whatever the day held.
          const day = { studentId: student, date: yesterday, sectionId: null, reason: "Audit" };
          await c.attendance.correct({ ...day, status: "excused" });
          await c.attendance.correct({ ...day, status: "absent" });
        },
        subject: student,
      },
      "gradebook.setFinalGrade": {
        actor: DEMO.teacher,
        call: (c) => c.gradebook.setFinalGrade({ sectionId, studentId: student, percent: 77 }),
        subject: student,
      },
      "gradebook.setGradingRules": {
        actor: DEMO.teacher,
        call: (c) =>
          c.gradebook.setGradingRules({
            sectionId,
            latePercentPerDay: 7,
            missingPercent: 0,
            dropLowest: {},
          }),
        subject: sectionId,
      },
      "gradebook.setResult": {
        actor: DEMO.teacher,
        call: (c) =>
          c.gradebook.setResult({ lineItemId: assignmentId, studentId: student, score: 0.25 }),
        subject: student,
      },
      "quizzes.mark": {
        actor: DEMO.teacher,
        // A one-essay quiz of its own, which the student takes before the teacher marks it.
        call: async (c) => {
          const quiz = await c.assignments.save({
            sectionId,
            categoryId: item!.categoryId,
            title: `Audit quiz ${run}`,
            kind: "quiz",
            description: "",
            dueAt: "2099-01-01T23:59:00",
            pointsPossible: 1,
            submission: "quiz",
            attachments: [],
          });
          const quizId = quiz.lineItem.id;
          await c.quizzes.save(quizDraft(quizId));
          const taker = fresh(student);
          await taker.quizzes.start({ assignmentId: quizId });
          await taker.quizzes.submit({
            assignmentId: quizId,
            answers: [{ kind: "essay", text: "x" }],
          });
          return c.quizzes.mark(essayMark(quizId, student));
        },
        subject: student,
      },
      "calendar.setFeedSettings": {
        actor: DEMO.principal,
        call: (c) =>
          c.calendar.setFeedSettings({ enabled: true, offForRoles: [], publicFeed: !publicFeed }),
        subject: schoolA,
      },
      "messaging.oversee": {
        actor: DEMO.office,
        call: (c) => c.messaging.oversee({ threadId: thread!.id, reason: "Audit check" }),
        subject: thread!.id,
      },
      "imports.commit": {
        actor: DEMO.office,
        call: (c) =>
          c.imports.commit({
            csv: csv(
              IMPORT_COLUMNS.join(","),
              `Audit,Pupil${run},4,Audit,Parent,audit.${run}@example.org,`,
            ),
            decisions: {},
          }),
        subject: schoolA,
      },
      "imports.commitRecords": {
        actor: DEMO.office,
        call: (c) =>
          c.imports.commitRecords({
            kind: "staff",
            csv: csv(
              "staff_id,given_name,family_name,email,phone,title",
              `AUD-${run},Audit,Staff,audit.staff.${run}@example.org,,`,
            ),
          }),
        subject: schoolA,
      },
      "imports.commitClassroom": {
        actor: DEMO.teacher,
        call: (c) =>
          c.imports.commitClassroom({
            courseId: `gc-${sectionId}`,
            sectionId,
            decisions: [
              { kind: "student", userId: `gu-new-${sectionId}`, choice: "create" },
              { kind: "skipCategory", categoryId: "gk-projects" },
            ],
          }),
        subject: sectionId,
      },
      "exports.oneRoster": {
        actor: DEMO.principal,
        call: (c) => c.exports.oneRoster({ email: false, parents: false }),
        subject: schoolA,
      },
      "exports.full": {
        actor: DEMO.principal,
        call: (c) => c.exports.full(),
        subject: schoolA,
      },
      "projects.move": {
        actor: DEMO.principal,
        call: (c) => c.projects.move({ id: "project-science-fair", stage: "doing", nextStep: "x" }),
        subject: "project-science-fair",
      },
      "projects.delete": {
        actor: DEMO.principal,
        call: (c) => c.projects.delete({ id: "project-library-move" }),
        subject: "project-library-move",
      },
    };

    const entries = Object.entries(audited).filter(
      (e): e is [string, AuditEntry["action"]] =>
        e[1] !== "read" && e[1] !== "self" && e[1] !== "not-logged",
    );
    expect(Object.keys(writers).toSorted()).toEqual(entries.map(([path]) => path).toSorted());
    const t = index.schoolSchema;
    const db = index.schoolDb(dbUrl("a"));
    const wrong: string[] = [];
    for (const [path, action] of entries) {
      const { actor, call, subject } = writers[path]!;
      const before = await auditIds();
      const answer = await code(call(fresh(actor)));
      const written = (await db.select().from(t.auditEntry).where(eq(t.auditEntry.action, action)))
        .filter((e) => !before.has(e.id))
        .map((e) => ({ schoolId: e.schoolId, actorId: e.actorId, subjectId: e.subjectId }));
      const want = { schoolId: schoolA, actorId: actor, subjectId: subject };
      if (
        answer !== "ok" ||
        written.length === 0 ||
        !written.every((e) => isDeepStrictEqual(e, want))
      )
        wrong.push(`${path} (${answer}): ${JSON.stringify(written)}`);
    }
    expect(wrong).toEqual([]);
  });
});
