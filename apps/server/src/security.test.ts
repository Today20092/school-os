// Needs PostgreSQL: set CONTROL_DATABASE_URL (CI does). Issue 122: every forbidden call is refused by
// the server over HTTP, with two schools in their own databases (docs/privacy.md, ADR 0004, ADR 0007).
import { ORPCError } from "@orpc/client";
import { Procedure } from "@orpc/server";
import {
  DEFAULT_GROUP_KINDS,
  hubDefaults,
  AuditEntry,
  IMPORT_COLUMNS,
  PersonId,
  SectionId,
  STARTER_ROLES,
  type ApiClient,
} from "@school-os/contract";
import { DEMO } from "@school-os/fake-data";
import { and, eq, getTableName, inArray, is, isNotNull, sql } from "drizzle-orm";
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
  let data: Awaited<ReturnType<typeof import("./db/seed.ts").seed>>;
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
    data = await seed({ hostname: A_HOST, databaseUrl: dbUrl("a") });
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
  // Each of these calls must also refuse a signed-in guardian. Keep valid arguments so a bad
  // request cannot be mistaken for protection of a staff record.
  const staffCalls: Record<string, (c: ApiClient) => Promise<unknown>> = {
    "staffHub.directory": (c) => c.staffHub.directory(),
    "staffHub.policy": (c) =>
      c.staffHub.policy({
        enabled: true,
        editMinutes: 20,
        holidays: [],
        anonymousMinimum: 5,
        allowForward: false,
        resolve: "managers",
      }),
    "staffHub.preferences": (c) => c.staffHub.preferences(hubDefaults),
    "staffHub.channel": (c) => c.staffHub.channel({ kind: "join", channelId: "staff", join: true }),
    "staffHub.inbox": (c) => c.staffHub.inbox({}),
    "staffHub.front": (c) => c.staffHub.front(),
    "staffHub.activity": (c) => c.staffHub.activity({ phrase: "courtyard" }),
    "staffHub.destinations": (c) =>
      c.staffHub.destinations({ addresses: [{ kind: "topic", topicId: "demo-cover" }] }),
    "staffHub.history": (c) => c.staffHub.history({ topicId: "demo-cover" }),
    "staffHub.resolutions": (c) => c.staffHub.resolutions({ topicId: "demo-cover" }),
    "staffHub.send": (c) =>
      c.staffHub.send({
        senderId: DEMO.teacher,
        clientId: crypto.randomUUID(),
        body: "Test",
        target: { kind: "direct", recipients: [DEMO.office] },
        poll: null,
        quote: null,
        files: [],
        mentions: [],
        everyone: false,
        silent: false,
        scheduledAt: null,
      }),
    "staffHub.organise": (c) =>
      c.staffHub.organise({ topicId: "demo-cover", action: { kind: "reopen" } }),
    "staffHub.act": (c) =>
      c.staffHub.act({ messageId: "demo-message-cover", action: { kind: "save", saved: true } }),
    "staffHub.state": (c) =>
      c.staffHub.state({ topicId: "demo-cover", action: { kind: "unread" } }),
    "staffHub.forward": (c) =>
      c.staffHub.forward({
        topicId: "demo-cover",
        audience: "old",
        messageIds: ["demo-message-cover"],
        clientId: crypto.randomUUID(),
      }),
    "staffHub.scheduled": (c) => c.staffHub.scheduled(),
    "staffHub.reschedule": (c) =>
      c.staffHub.reschedule({ clientId: crypto.randomUUID(), body: "", at: null }),
    "staffHub.reports": (c) => c.staffHub.reports(),
    "staffHub.inspect": (c) =>
      c.staffHub.inspect({
        messageId: "demo-message-cover",
        reason: "Investigate report",
        purpose: "review",
      }),
    "staffHub.review": (c) =>
      c.staffHub.review({ reportId: "unknown", reason: "Investigate report", decision: "dismiss" }),
    "staffHub.pulse": (c) => c.staffHub.pulse({ after: "", wait: false }),
  };
  const newId = "7f1c0f3e-5f0a-4c53-9c1e-0a4f6f3b2d10";
  const trip = {
    title: "Museum",
    place: "Town",
    date: "2026-12-22",
    leavesAt: "09:00",
    returnsAt: "14:00",
    answerBy: "2026-12-18",
    note: "",
  };
  const unauthenticated: Record<string, ((c: ApiClient) => Promise<unknown>) | "public"> = {
    ...staffCalls,
    "students.list": (c) => c.students.list({}),
    "students.get": (c) => c.students.get({ studentId: DEMO.student612 }),
    "students.leavingPreview": (c) =>
      c.students.leavingPreview({ studentId: DEMO.student612, lastDay: "2026-12-18" }),
    "students.setLeaving": (c) =>
      c.students.setLeaving({ studentId: DEMO.student612, lastDay: null }),
    "students.undoLeaving": (c) =>
      c.students.undoLeaving({ studentId: DEMO.student612, saveId: "none" }),
    "students.setNoContact": (c) =>
      c.students.setNoContact({
        studentId: DEMO.student612,
        guardianId: DEMO.parent,
        on: true,
        reason: "None given",
        was: null,
      }),
    "students.leavingGroupPreview": (c) =>
      c.students.leavingGroupPreview({ studentIds: [DEMO.student612], lastDay: "2026-12-18" }),
    "students.setLeavingGroup": (c) =>
      c.students.setLeavingGroup({
        students: [{ studentId: DEMO.student612, seen: { lastDay: null, reason: null } }],
        lastDay: "2026-12-18",
        saveId: crypto.randomUUID(),
      }),
    "students.undoLeavingGroup": (c) =>
      c.students.undoLeavingGroup({ saved: [{ studentId: DEMO.student612, saveId: "none" }] }),
    "core.me": (c) => c.core.me(),
    "core.viewers": "public", // The View as list: development viewers only, empty in production.
    "core.setLanguage": (c) => c.core.setLanguage({ language: "ar" }),
    "core.setSingleKeyShortcuts": (c) => c.core.setSingleKeyShortcuts({ on: false }),
    "core.setEnterToSend": (c) => c.core.setEnterToSend({ on: false }),
    "core.setQuietHours": (c) => c.core.setQuietHours({ kind: "off" }),
    "core.setHours": (c) => c.core.setHours({ quietHours: { kind: "off" } }),
    "core.setPrintSettings": (c) =>
      c.core.setPrintSettings({ paperSize: "a4", confidentialLine: false }),
    "core.setStaffAlerts": (c) => c.core.setStaffAlerts({ on: false }),
    "core.setNewsDays": (c) => c.core.setNewsDays({ days: 30 }),
    "core.sections": (c) => c.core.sections({}),
    "core.roster": (c) => c.core.roster({ sectionId: A.section }),
    "core.departed": (c) => c.core.departed({ sectionId: A.section }),
    "core.grantCover": (c) =>
      c.core.grantCover({
        sectionId: A.section,
        teacherId: DEMO.teacher,
        startsOn: "2026-12-01",
        endsOn: "2026-12-01",
      }),
    "core.covers": (c) => c.core.covers(),
    "core.takeCoverBack": (c) => c.core.takeCoverBack({ id: "cover-none" }),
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
    "core.search": (c) => c.core.search({ query: "Ma" }),
    "core.find": (c) => c.core.find({ query: "Ma" }),
    "core.answer": (c) => c.core.answer({ query: "Who teaches Geometry?" }),
    "core.names": (c) => c.core.names({ kind: "person", id: DEMO.teacher }),
    "core.changeName": (c) =>
      c.core.changeName({
        kind: "add",
        name: "Test",
        target: { kind: "person", id: DEMO.teacher },
      }),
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
    "attendance.myAbsence": (c) => c.attendance.myAbsence({ studentId: DEMO.student612 }),
    "attendance.giveReason": (c) =>
      c.attendance.giveReason({ studentId: DEMO.student612, date: "2026-12-09", reason: "x" }),
    "attendance.reasonChoices": (c) => c.attendance.reasonChoices(),
    "attendance.setReasonChoices": (c) => c.attendance.setReasonChoices({ choices: ["x"] }),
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
    "gradebook.classPage": (c) =>
      c.gradebook.classPage({ studentId: DEMO.student612, sectionId: A.section }),
    "gradebook.section": (c) => c.gradebook.section({ sectionId: A.section }),
    "gradebook.setFinalGrade": (c) =>
      c.gradebook.setFinalGrade({ sectionId: A.section, studentId: DEMO.student612, percent: 1 }),
    "gradebook.setGradingRules": (c) =>
      c.gradebook.setGradingRules({
        sectionId: A.section,
        latePercentPerDay: 10,
        missingPercent: 0,
        categories: [{ name: "Homework", weight: 1, dropLowest: 0 }],
        version: "",
        closedRules: "keep",
      }),
    "gradebook.gradingRules": (c) => c.gradebook.gradingRules({ sectionId: A.section }),
    "gradebook.standardCategories": (c) => c.gradebook.standardCategories(),
    "gradebook.setStandardCategories": (c) =>
      c.gradebook.setStandardCategories({ categories: [{ name: "x", weight: 1 }], version: "" }),
    "gradebook.setTeachersChangeCategories": (c) =>
      c.gradebook.setTeachersChangeCategories({ on: false }),
    "gradebook.closedGrades": (c) => c.gradebook.closedGrades(),
    "gradebook.setClosedGrades": (c) => c.gradebook.setClosedGrades({ scores: "noOne" }),
    "gradebook.closedAccess": (c) => c.gradebook.closedAccess({ sectionId: A.section }),
    "gradebook.setResult": (c) =>
      c.gradebook.setResult({ lineItemId: A.item, studentId: DEMO.student612, score: 1 }),
    "gradebook.trend": (c) => c.gradebook.trend({ studentId: DEMO.student612 }),
    "gradebook.glance": (c) => c.gradebook.glance({ sectionId: A.section }),
    "announcements.list": (c) => c.announcements.list({}),
    "announcements.reach": (c) => c.announcements.reach({ audience: { scope: "school" } }),
    "announcements.staffGroups": (c) => c.announcements.staffGroups(),
    "announcements.groups": (c) => c.announcements.groups(),
    "announcements.create": (c) =>
      c.announcements.create({ title: "x", body: "y", audience: { scope: "school" } }),
    "announcements.update": (c) =>
      c.announcements.update({ id: A.announcement, title: "x", body: "y" }),
    "announcements.delete": (c) => c.announcements.delete({ id: A.announcement }),
    "announcements.markRead": (c) => c.announcements.markRead({ id: A.announcement }),
    "announcements.readers": (c) => c.announcements.readers({ id: A.announcement }),
    "announcements.remind": (c) => c.announcements.remind({ id: A.announcement }),
    "memo.week": (c) => c.memo.week({}),
    "memo.add": (c) =>
      c.memo.add({
        weekOf: "2026-12-07",
        heading: "x",
        body: "y",
        audience: { scope: "school" as const, to: "both" as const },
      }),
    "memo.edit": (c) =>
      c.memo.edit({
        id: "memo-none",
        heading: "x",
        body: "y",
        audience: { scope: "school" as const, to: "both" as const },
      }),
    "memo.review": (c) => c.memo.review({ id: "memo-none", decision: { kind: "approve" } }),
    "memo.remove": (c) => c.memo.remove({ id: "memo-none" }),
    "memo.undo": (c) => c.memo.undo({ id: "memo-none", token: "none" }),
    "memo.needs": (c) => c.memo.needs(),
    "memo.publish": (c) => c.memo.publish({ weekOf: "2026-12-07" }),
    "memo.sendPlan": (c) => c.memo.sendPlan({ weekOf: "2026-12-07" }),
    "memo.preview": (c) => c.memo.preview({ weekOf: "2026-12-07", reader: "staff" }),
    "memo.settings": (c) => c.memo.settings(),
    "memo.setSettings": (c) => c.memo.setSettings({ auto: false }),
    "calendar.events": (c) => c.calendar.events({ from: "2026-12-01", to: "2026-12-02" }),
    "calendar.sections": (c) => c.calendar.sections(),
    "calendar.otherSections": (c) => c.calendar.otherSections(),
    "calendar.createPersonal": (c) => c.calendar.createPersonal({ title: "x", date: "2026-12-01" }),
    "calendar.audience": (c) => c.calendar.audience({ scope: "school" }),
    "calendar.event": (c) => c.calendar.event({ id: "event-science-fair" }),
    "calendar.updatePersonal": (c) =>
      c.calendar.updatePersonal({ id: "event-science-fair", title: "x", date: "2026-12-01" }),
    "calendar.restoreEvent": (c) => c.calendar.restoreEvent({ id: "event-science-fair" }),
    "calendar.saveSchoolEvent": (c) =>
      c.calendar.saveSchoolEvent({
        title: "x",
        kind: "event",
        startsAt: "2026-12-01T09:00:00",
        endsAt: "2026-12-01T10:00:00",
        allDay: false,
        audience: { scope: "school" },
      }),
    "calendar.deleteEvent": (c) => c.calendar.deleteEvent({ id: "event-science-fair" }),
    "calendar.feed": (c) => c.calendar.feed({ scope: "me" }),
    "calendar.feedLink": (c) => c.calendar.feedLink(),
    "calendar.resetFeed": (c) => c.calendar.resetFeed(),
    "calendar.feedSettings": (c) => c.calendar.feedSettings(),
    "calendar.setFeedSettings": (c) =>
      c.calendar.setFeedSettings({ enabled: true, offForRoles: [], publicFeed: true }),
    "messaging.threads": (c) => c.messaging.threads(),
    "messaging.inbox": (c) => c.messaging.inbox({}),
    "messaging.history": (c) => c.messaging.history({ threadId: A.thread }),
    "messaging.canStartFamily": (c) => c.messaging.canStartFamily(),
    "messaging.recipients": (c) => c.messaging.recipients(),
    "messaging.groupRecipients": (c) => c.messaging.groupRecipients({ groupId: "group-reading" }),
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
    "home.layout": (c) => c.home.layout({ home: "office" }),
    "home.setLayout": (c) =>
      c.home.setLayout({ home: "office", layout: { order: [], hidden: [], added: [] } }),
    "home.resetLayout": (c) => c.home.resetLayout({ home: "office" }),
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
    "lunch.menus": (c) => c.lunch.menus(),
    "lunch.order": (c) =>
      c.lunch.order({ personId: DEMO.studentK5, date: "2026-12-14", optionId: "lunch-1-1" }),
    "lunch.saveWeek": (c) =>
      c.lunch.saveWeek({ startsOn: "2030-01-07", deadline: "2030-01-04T12:00", options: [] }),
    "lunch.list": (c) => c.lunch.list({ startsOn: "2026-12-14" }),
    "lunch.settings": (c) => c.lunch.settings(),
    "lunch.saveSettings": (c) => c.lunch.saveSettings({ orderers: ["families"] }),
    "projects.list": (c) => c.projects.list(),
    "projects.delete": (c) => c.projects.delete({ id: "project-library-move" }),
    "projects.create": (c) => c.projects.create({ title: "x", ownerId: DEMO.teacher }),
    "projects.update": (c) => c.projects.update({ id: "project-library-move", title: "x" }),
    "projects.move": (c) => c.projects.move({ id: "project-library-move", stage: "done" }),
    "projects.comment": (c) => c.projects.comment({ id: "project-library-move", body: "x" }),
    "groups.list": (c) => c.groups.list(),
    "groups.get": (c) => c.groups.get({ id: "group-reading" }),
    "groups.save": (c) =>
      c.groups.save({
        name: "x",
        kindId: "activity",
        ownerId: DEMO.teacher,
        studentIds: [],
        staffIds: [],
        schedule: null,
      }),
    "groups.delete": (c) => c.groups.delete({ id: "group-hifdh" }),
    "groups.saveKinds": (c) =>
      c.groups.saveKinds({ kinds: [{ id: "x", name: "x", private: true }] }),
    "groups.restore": (c) => c.groups.restore({ id: "group-hifdh" }),
    "groups.candidates": (c) => c.groups.candidates({ id: "group-reading" }),
    "groups.changeStudents": (c) =>
      c.groups.changeStudents({
        id: "group-reading",
        changeId: "change-none-1",
        add: [],
        remove: [],
      }),
    "groups.undoStudents": (c) =>
      c.groups.undoStudents({ id: "group-reading", changeId: "change-none-1" }),
    "groups.callOffChoices": (c) => c.groups.callOffChoices({ id: "group-reading" }),
    "groups.callOff": (c) =>
      c.groups.callOff({ id: "group-reading", changeId: "change-none-1", date: "2026-01-01" }),
    "groups.putBack": (c) => c.groups.putBack({ id: "group-reading", changeId: "change-none-1" }),
    "groups.allowRunners": (c) => c.groups.allowRunners({ allowed: true }),
    "groups.allowAttendance": (c) => c.groups.allowAttendance({ allowed: true }),
    "groups.setAttendance": (c) => c.groups.setAttendance({ id: "group-soccer", on: true }),
    "attendance.groupToday": (c) => c.attendance.groupToday({ groupId: "group-soccer" }),
    "attendance.takeGroup": (c) =>
      c.attendance.takeGroup({ groupId: "group-soccer", entries: [], date: "2026-01-01" }),
    "alerts.audience": (c) => c.alerts.audience(),
    "alerts.send": (c) => c.alerts.send({ template: "custom", message: "Test", test: true }),
    "alerts.latest": (c) => c.alerts.latest(),
    "drills.list": (c) => c.drills.list(),
    "drills.record": (c) =>
      c.drills.record({
        kind: "fire",
        heldOn: "2026-12-01",
        startsAt: "10:00",
        ledBy: "x",
        minutes: 5,
        notes: "",
      }),
    "drills.mine": (c) => c.drills.mine(),
    "drills.mark": (c) =>
      c.drills.mark({ drillId: "drill-none", personId: DEMO.teacher, present: true }),
    "drills.followUp": (c) => c.drills.followUp({ drillId: "drill-none", followUp: "x" }),
    "drills.setSelfMark": (c) => c.drills.setSelfMark({ allowed: true }),
    "drills.change": (c) =>
      c.drills.change({
        kind: "fire",
        heldOn: "2026-12-01",
        startsAt: "10:00",
        ledBy: "x",
        minutes: 5,
        notes: "",
        drillId: "drill-none",
      }),
    "drills.remove": (c) => c.drills.remove({ drillId: "drill-none" }),
    "drills.renameKind": (c) => c.drills.renameKind({ kind: "fire", to: "x" }),
    "drills.removeKind": (c) => c.drills.removeKind({ kind: "fire" }),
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
    "links.list": (c) => c.links.list(),
    "links.create": (c) => c.links.create({ title: "x", url: "https://example.com" }),
    "links.delete": (c) => c.links.delete({ id: "any" }),
    "links.pin": (c) => c.links.pin({ id: "any", pinned: true }),
    "documents.list": (c) => c.documents.list(),
    "documents.create": (c) => c.documents.create({ ...trip, sectionId: A.section, newId }),
    "documents.revise": (c) => c.documents.revise({ ...trip, id: "any", revision: 1 }),
    "documents.remind": (c) => c.documents.remind({ id: "any", revision: 1 }),
    "documents.answer": (c) =>
      c.documents.answer({
        id: "any",
        revision: 1,
        childId: DEMO.student612,
        allow: true,
        signature: "Example Guardian",
      }),
    "documents.setRules": (c) => c.documents.setRules({ requireAll: false }),
    "surveys.list": (c) => c.surveys.list(),
    "surveys.create": (c) =>
      c.surveys.create({
        title: "x",
        audience: { kind: "staff" },
        questions: [{ kind: "short", text: "x" }],
        closesOn: "2030-01-01",
      }),
    "surveys.answer": (c) => c.surveys.answer({ id: "any", answers: [] }),
    "surveys.close": (c) => c.surveys.close({ id: "any" }),
    "surveys.results": (c) => c.surveys.results({ id: "any" }),
    "surveys.setRules": (c) => c.surveys.setRules({ youngestGrade: null, minGroup: 5 }),
    "standards.sets": (c) => c.standards.sets(),
    "standards.list": (c) => c.standards.list({ setId: "standards-math" }),
    "standards.preview": (c) => c.standards.preview({ source: { kind: "case", file: "{}" } }),
    "standards.import": (c) =>
      c.standards.import({ source: { kind: "case", file: "{}" }, fingerprint: "x" }),
    "standards.setActive": (c) => c.standards.setActive({ setId: "standards-math", active: false }),
    "standards.choices": (c) => c.standards.choices({ sectionId: "any" }),
    "standards.coverage": (c) => c.standards.coverage({ sectionId: "any" }),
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

  it("a changed role counts from its holders' next request, in its own school only (issue 449)", async () => {
    // School B gets an Office holder too: the same role ID as school A's, in another database.
    const B_OFFICE = PersonId.parse("b-office");
    const b = index.schoolDb(dbUrl("b"));
    const t = index.schoolSchema;
    await b
      .insert(t.person)
      .values({ id: B_OFFICE, schoolId: B, givenName: "Bo", familyName: "Test", roles: ["admin"] });
    await b
      .insert(t.roleGrant)
      .values({ roleId: "role-office", personId: B_OFFICE, scope: { kind: "school" } });
    const office = { ...STARTER_ROLES.office, abilities: [...STARTER_ROLES.office.abilities] };
    const registers = (c: ApiClient) => code(c.attendance.absencesToday());
    // School A's roles are read, and cached, before the change.
    expect(await registers(as(DEMO.office))).toBe("ok");
    await as(DEMO.principal).core.saveRole({
      ...office,
      abilities: office.abilities.filter((a) => a !== "keepRegister"),
    });
    expect(await registers(as(DEMO.office))).toBe("FORBIDDEN");
    // School A's roles are cached now; school B's Office still has its own.
    expect(await registers(as(B_OFFICE, B_HOST))).toBe("ok");

    await as(DEMO.principal).core.saveRole(office);
    expect(await registers(as(DEMO.office))).toBe("ok");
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
    await db.delete(t.category).where(inArray(t.category.sectionId, made));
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
    // Nor loosen the school's survey rules (issue 516).
    expect(await code(helper.surveys.setRules({ youngestGrade: null, minGroup: 5 }))).toBe(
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
      // Office manages shared calendar events (issue 360).
      ...(await read("0040_office_manages_calendar")),
      // Office adds staff links (issue 486).
      ...(await read("0042_staff_links")).filter((s) => /^UPDATE/m.test(s)),
      // Office manages lunch (issue 487).
      ...(await read("0046_lunch_orders")).filter((s) => /^UPDATE/m.test(s)),
      // Those who sent announcements keep posting to staff; the department head role (issue 566).
      ...(await read("0051_staff_posting")),
      // Office turns "No school contact" on and off (issue 789).
      ...(await read("0080_no_school_contact")).filter((s) => /^UPDATE "staff_role"/m.test(s)),
    ];
    expect(inserts).toHaveLength(10);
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

  it("the quiet hours migration keeps the hours saved in Staff Hub (issue 759)", async () => {
    const db = index.schoolDb(dbUrl("a"));
    const { person, hubProfile } = index.schoolSchema;
    const file = new URL("../drizzle/school/0087_quiet_hours.sql", import.meta.url);
    const copy = (await readFile(file, "utf8"))
      .split("--> statement-breakpoint")
      .filter((s) => /^UPDATE/m.test(s));
    expect(copy).toHaveLength(1);
    const undo = new Error("undo");
    await expect(
      db.transaction(async (tx) => {
        await tx.delete(hubProfile);
        // What the release before this one stored: hours, none, and the same time twice.
        for (const [personId, quietFrom, quietTo] of [
          [DEMO.teacher, "21:30", "06:45"],
          [DEMO.office, null, null],
          [DEMO.homeroomTeacher, "09:00", "09:00"],
        ] as const)
          await tx.execute(
            sql`insert into hub_profile (person_id, preferences) values (${personId}, ${JSON.stringify({ quietFrom, quietTo })}::jsonb)`,
          );
        await tx.execute(sql`insert into hub_profile (person_id) values (${DEMO.principal})`);
        for (const statement of copy) await tx.execute(sql.raw(statement));
        const kept = await tx
          .select({ id: person.id, quietHours: person.quietHours })
          .from(person)
          .where(isNotNull(person.quietHours));
        expect(kept).toEqual([
          { id: DEMO.teacher, quietHours: { kind: "daily", from: "21:30", to: "06:45" } },
        ]);
        throw undo;
      }),
    ).rejects.toBe(undo);
  });

  it("the Enter-sends migration keeps the choice saved in Staff Hub (issue 747)", async () => {
    const db = index.schoolDb(dbUrl("a"));
    const { person, hubProfile } = index.schoolSchema;
    const file = new URL("../drizzle/school/0065_enter_to_send.sql", import.meta.url);
    const copy = (await readFile(file, "utf8"))
      .split("--> statement-breakpoint")
      .filter((s) => /^UPDATE/m.test(s));
    expect(copy).toHaveLength(1);
    const undo = new Error("undo");
    await expect(
      db.transaction(async (tx) => {
        await tx.delete(hubProfile);
        // What the release before this one stored: turned off, left on, and never saved.
        for (const [personId, enterToSend] of [
          [DEMO.teacher, false],
          [DEMO.office, true],
        ] as const)
          await tx.execute(
            sql`insert into hub_profile (person_id, preferences) values (${personId}, ${JSON.stringify({ enterToSend })}::jsonb)`,
          );
        await tx.execute(sql`insert into hub_profile (person_id) values (${DEMO.principal})`);
        for (const statement of copy) await tx.execute(sql.raw(statement));
        const off = await tx
          .select({ id: person.id })
          .from(person)
          .where(eq(person.enterToSend, false));
        expect(off).toEqual([{ id: DEMO.teacher }]);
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
    for (const personId of [DEMO.parent, DEMO.student612, DEMO.billing])
      expect(await code(principal.core.setTeacher({ personId, teacher: true }))).toBe("NOT_FOUND");
  });

  it("gives the teacher role back to a teacher who is also a parent (issue 1090)", async () => {
    const principal = as(DEMO.principal);
    const personId = DEMO.teacherParent;
    const former = async () => (await principal.core.permissions()).formerTeachers.map((p) => p.id);
    const classes = async () => (await as(personId).core.sections({})).map((s) => s.id).sort();
    const before = await classes();
    expect(await former()).toEqual([]);
    expect((await principal.core.setTeacher({ personId, teacher: false })).roles).toEqual([
      "parent",
    ]);
    expect(await former()).toEqual([personId]);
    const back = await principal.core.setTeacher({ personId, teacher: true });
    expect([...back.roles].sort()).toEqual(["parent", "teacher"]);
    expect(await former()).toEqual([]);
    expect(await classes()).toEqual(before);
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
    "POST /auth/sign-out": {
      public: "Better Auth's sign-out, then this person's Staff Hub streams end",
    },
    "GET /classroom/connect": { request: "/classroom/connect?returnTo=/import" },
    "POST /files": { request: "/files" },
    "GET /files/:key": { request: "/files/x" },
    "GET /staff-hub/events": { request: "/staff-hub/events" },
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
      "/staff-hub/events",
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

  it("serves Staff Hub live events only to staff, uncached and without chat content", async () => {
    const open = async (personId?: string) => {
      const controller = new AbortController();
      const res = await app.fetch(
        new Request(`http://${A_HOST}/staff-hub/events`, {
          headers: personId ? { cookie: await on[A_HOST]!.cookie(personId) } : {},
          signal: controller.signal,
        }),
      );
      return { res, controller };
    };
    const cases = [
      ["signed out", undefined, 401],
      ["guardian", DEMO.parent, 403],
      ["student", DEMO.student612, 403],
      ["staff with no role", DEMO.newStaff, 403],
    ] as const;
    for (const [who, personId, status] of cases) {
      const { res, controller } = await open(personId);
      expect([who, res.status, res.headers.get("cache-control")]).toEqual([
        who,
        status,
        "private, no-store",
      ]);
      controller.abort();
      await res.body?.cancel();
    }
    const { res, controller } = await open(DEMO.teacher);
    expect([res.status, res.headers.get("cache-control")]).toEqual([200, "private, no-store"]);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toMatch(/^event: status\ndata: \{"kind":"updated"/);
    // Counts and IDs only: no message, title or file text.
    expect(
      Object.keys(
        z.record(z.string(), z.unknown()).parse(JSON.parse(first.split("data: ")[1]!)),
      ).toSorted(),
    ).toEqual([
      "alerts",
      "enabled",
      "kind",
      "latest",
      "reminder",
      "reminders",
      "unread",
      "version",
    ]);
    controller.abort();
    await reader.cancel();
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
    /** A memo item the principal added to a school-wide audience. */
    memoItem: string;
    /** A thread DEMO.teacher started with a class's families; the office isn't in it. */
    thread: string;
    /** A visible unit in notTaught, made by the principal. */
    unit: string;
    /** A discussion in notTaught, started by the principal. */
    discussion: string;
    /** A quiz in notTaught, set by the principal. */
    quiz: string;
    /** A survey only staff were asked. */
    survey: string;
    /** A drill the principal recorded. */
    drill: string;
    /** Another teacher's open conference time. */
    slot: string;
    /** A school event the principal added. */
    event: string;
  };
  /** A day per fixture: a teacher's times never overlap. */
  let offered = 0;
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
    const memoItem = await principal.memo.add({
      weekOf: "2026-12-07",
      heading: "Map check",
      body: "x",
      audience: { scope: "school", to: "both" },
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
    const survey = await principal.surveys.create({
      title: "Map check",
      audience: { kind: "staff" },
      questions: [{ kind: "short", text: "x" }],
      closesOn: "2030-01-01",
    });
    const [slot] = await as(DEMO.homeroomTeacher).conferences.offer({
      date: `2030-02-${String(++offered).padStart(2, "0")}`,
      time: "09:00",
      minutes: 15,
      count: 1,
    });
    const event = await principal.calendar.saveSchoolEvent({
      title: "Map check",
      kind: "event",
      startsAt: "2026-12-01T09:00:00",
      endsAt: "2026-12-01T10:00:00",
      allDay: false,
      audience: { scope: "school" },
    });
    await principal.drills.setSelfMark({ allowed: true });
    const drill = await principal.drills.record({
      kind: "fire",
      heldOn: "2026-12-01",
      startsAt: "10:00",
      ledBy: "x",
      minutes: 5,
      notes: "",
    });
    return {
      notTaught: { id: notTaught.id, student, assignment: item!.id },
      announcement: announcement.id,
      memoItem: memoItem.id,
      thread: thread!.id,
      unit: unit.id,
      discussion: discussion.id,
      quiz: quizWork.lineItem.id,
      survey: survey.id,
      drill: drill.id,
      slot: slot!.id,
      event: event.id,
    };
  };

  /** Who the table below asks as. The signed out and another school's Principal have their own tests. */
  const VIEWERS = {
    parent: DEMO.parent,
    student: DEMO.student612,
    teacher: DEMO.teacher,
    office: DEMO.office,
    billing: DEMO.billing,
    noRole: DEMO.newStaff,
  };
  type Viewer = keyof typeof VIEWERS;
  /** Refused, told there is no such record, or past the access check (whatever the input then does). */
  type Answers = Record<Viewer, "no" | "hidden" | "yes">;
  const nobody: Answers = {
    parent: "no",
    student: "no",
    teacher: "no",
    office: "no",
    billing: "no",
    noRole: "no",
  };
  const officeOnly: Answers = { ...nobody, office: "yes" };
  /** A calendar change nobody else may make says only that there is nothing of theirs to change. */
  const unchangeable: Answers = {
    ...nobody,
    parent: "hidden",
    student: "hidden",
    teacher: "hidden",
    office: "hidden",
    billing: "hidden",
  };
  /** Changing the private reading group's students: whoever can't see it is told it doesn't exist. */
  const unseenGroup: Answers = {
    ...nobody,
    teacher: "hidden",
    billing: "hidden",
    student: "hidden",
  };
  const staff: Answers = { ...officeOnly, teacher: "yes", billing: "yes" };
  /** For what only ever acts on the viewer's own records. Staff with no role yet still get nothing. */
  const everyone: Answers = { ...staff, parent: "yes", student: "yes" };

  // What each person gets from each served procedure, asking for a record that isn't theirs: another
  // family's child, a class they don't teach, a conversation they aren't in (issue 875). Compare a new
  // row with the table in docs/privacy.md. A procedure added to the router without a row here fails
  // the test; one without a call of its own is asked with the call in `unauthenticated`.
  const authorization: Record<
    string,
    [Answers, ((c: ApiClient, f: Fixture) => Promise<unknown>)?] | "public"
  > = {
    "core.me": [{ ...everyone, noRole: "yes" }],
    "core.viewers": "public",
    "students.list": [officeOnly, (c) => c.students.list({ query: "Ma" })],
    "students.get": [officeOnly, (c, f) => c.students.get({ studentId: f.notTaught.student })],
    "students.leavingPreview": [
      officeOnly,
      (c, f) =>
        c.students.leavingPreview({ studentId: f.notTaught.student, lastDay: "2026-12-18" }),
    ],
    // No last day set: nothing to clear, so these change nothing for the rows after them.
    "students.setLeaving": [
      officeOnly,
      (c, f) => c.students.setLeaving({ studentId: f.notTaught.student, lastDay: null }),
    ],
    "students.undoLeaving": [
      officeOnly,
      (c, f) => c.students.undoLeaving({ studentId: f.notTaught.student, saveId: "none" }),
    ],
    // Off already, so this changes nothing for the rows after it.
    "students.setNoContact": [
      officeOnly,
      (c, f) =>
        c.students.setNoContact({
          studentId: f.notTaught.student,
          guardianId: data.guardianships.find((g) => g.studentId === f.notTaught.student)!
            .guardianId,
          on: false,
          reason: "None given",
          was: "Order",
        }),
    ],
    "students.leavingGroupPreview": [
      officeOnly,
      (c, f) =>
        c.students.leavingGroupPreview({
          studentIds: [f.notTaught.student],
          lastDay: "2026-12-18",
        }),
    ],
    // A stale "seen" and an unknown save: the allowed are refused too, so nothing changes.
    "students.setLeavingGroup": [
      officeOnly,
      (c, f) =>
        c.students.setLeavingGroup({
          students: [
            { studentId: f.notTaught.student, seen: { lastDay: "2001-01-01", reason: null } },
          ],
          lastDay: "2026-12-18",
          saveId: crypto.randomUUID(),
        }),
    ],
    "students.undoLeavingGroup": [
      officeOnly,
      (c, f) =>
        c.students.undoLeavingGroup({
          saved: [{ studentId: f.notTaught.student, saveId: "none" }],
        }),
    ],
    "core.setLanguage": [{ ...everyone, noRole: "yes" }],
    "core.setSingleKeyShortcuts": [everyone],
    "core.setEnterToSend": [everyone],
    "core.setQuietHours": [everyone],
    // School settings (issue 672): the Principal and whoever the school gives changeSchoolSettings.
    "core.setPrintSettings": [
      nobody,
      (c) => c.core.setPrintSettings({ paperSize: "a4", confidentialLine: false }),
    ],
    "core.setStaffAlerts": [nobody, (c) => c.core.setStaffAlerts({ on: false })],
    "core.setNewsDays": [nobody, (c) => c.core.setNewsDays({ days: 30 })],
    "core.setHours": [nobody, (c) => c.core.setHours({ quietHours: { kind: "off" } })],
    "core.sections": [officeOnly, (c, f) => c.core.sections({ studentId: f.notTaught.student })],
    "core.roster": [officeOnly, (c, f) => c.core.roster({ sectionId: f.notTaught.id })],
    "core.departed": [officeOnly, (c, f) => c.core.departed({ sectionId: f.notTaught.id })],
    "core.grantCover": [officeOnly, (c, f) => c.core.grantCover(cover(f.notTaught.id))],
    "core.covers": [officeOnly, (c) => c.core.covers()],
    "core.takeCoverBack": [officeOnly, (c) => c.core.takeCoverBack({ id: "cover-none" })],
    "core.permissions": [nobody, (c) => c.core.permissions()],
    "core.saveRole": [
      nobody,
      (c) => c.core.saveRole({ name: "Mine", abilities: ["changeGrades"], confirmed: true }),
    ],
    "core.saveGroup": [
      nobody,
      (c) => c.core.saveGroup({ name: "Mine", members: { kind: "teachers" }, roles: [] }),
    ],
    "core.deleteGroup": [nobody, (c) => c.core.deleteGroup({ groupId: "group-none" })],
    "core.deleteRole": [nobody, (c) => c.core.deleteRole({ roleId: "role-billing" })],
    "core.giveRole": [
      nobody,
      (c) =>
        c.core.giveRole({
          roleId: "role-principal",
          personId: DEMO.office,
          scope: { kind: "school" },
        }),
    ],
    "core.takeRole": [
      nobody,
      (c) => c.core.takeRole({ roleId: "role-billing", personId: DEMO.billing }),
    ],
    "core.setTeacher": [
      nobody,
      (c) => c.core.setTeacher({ personId: DEMO.newStaff, teacher: true }),
    ],
    "core.teachers": [officeOnly, (c) => c.core.teachers()],
    "core.inbox": [everyone],
    "core.savePushSubscription": [everyone],
    // Filtered to who the viewer may open (search.test.ts); staff with no role are refused.
    "core.search": [everyone, (c) => c.core.search({ query: "Ma" })],
    "core.find": [everyone, (c) => c.core.find({ query: "Ma" })],
    "core.answer": [everyone, (c) => c.core.answer({ query: "Who teaches Geometry?" })],
    "core.names": [
      { ...officeOnly, teacher: "yes" },
      (c) => c.core.names({ kind: "person", id: DEMO.teacher }),
    ],
    "core.changeName": [
      { ...officeOnly, teacher: "yes" },
      (c) =>
        c.core.changeName({
          kind: "add",
          name: "Test",
          target: { kind: "person", id: DEMO.teacher },
        }),
    ],
    "assignments.todo": [
      officeOnly,
      (c, f) => c.assignments.todo({ studentId: f.notTaught.student }),
    ],
    "assignments.toGrade": [everyone],
    "assignments.list": [officeOnly, (c, f) => c.assignments.list({ sectionId: f.notTaught.id })],
    "assignments.get": [
      officeOnly,
      (c, f) =>
        c.assignments.get({
          assignmentId: f.notTaught.assignment,
          studentId: f.notTaught.student,
        }),
    ],
    "assignments.save": [
      nobody,
      (c, f) =>
        c.assignments.save({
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
    ],
    "assignments.submit": [
      nobody,
      (c, f) =>
        c.assignments.submit({
          assignmentId: f.notTaught.assignment,
          text: "x",
          attachments: [],
        }),
    ],
    "assignments.queue": [
      officeOnly,
      (c, f) => c.assignments.queue({ assignmentId: f.notTaught.assignment }),
    ],
    "assignments.grade": [
      nobody,
      (c, f) =>
        c.assignments.grade({
          assignmentId: f.notTaught.assignment,
          studentId: f.notTaught.student,
          score: 1,
        }),
    ],
    "assignments.setPosted": [
      nobody,
      (c, f) =>
        c.assignments.setPosted({
          assignmentId: f.notTaught.assignment,
          posted: true,
        }),
    ],
    "assignments.setDueDate": [
      nobody,
      (c, f) =>
        c.assignments.setDueDate({
          assignmentId: f.notTaught.assignment,
          studentId: f.notTaught.student,
          dueAt: "2026-12-20T23:59:00",
        }),
    ],
    "assignments.copy": [
      nobody,
      (c, f) =>
        c.assignments.copy({
          assignmentId: f.notTaught.assignment,
          sectionId: f.notTaught.id,
        }),
    ],
    "attendance.forStudent": [
      officeOnly,
      (c, f) => c.attendance.forStudent({ studentId: f.notTaught.student }),
    ],
    "attendance.sectionToday": [
      officeOnly,
      (c, f) => c.attendance.sectionToday({ sectionId: f.notTaught.id }),
    ],
    "attendance.take": [
      officeOnly,
      (c, f) =>
        c.attendance.take({
          sectionId: f.notTaught.id,
          entries: [],
          date: "2026-12-09",
        }),
    ],
    "attendance.absencesToday": [officeOnly, (c) => c.attendance.absencesToday()],
    // Only a child's own guardians (issue 769); who may is in absence-reasons.test.ts.
    "attendance.myAbsence": [
      nobody,
      (c, f) => c.attendance.myAbsence({ studentId: f.notTaught.student }),
    ],
    "attendance.giveReason": [
      nobody,
      (c, f) =>
        c.attendance.giveReason({
          studentId: f.notTaught.student,
          date: "2026-12-09",
          reason: "x",
        }),
    ],
    "attendance.reasonChoices": [nobody, (c) => c.attendance.reasonChoices()],
    "attendance.setReasonChoices": [
      nobody,
      (c) => c.attendance.setReasonChoices({ choices: ["x"] }),
    ],
    "attendance.correct": [
      officeOnly,
      (c, f) =>
        c.attendance.correct({
          studentId: f.notTaught.student,
          date: "2026-12-01",
          sectionId: null,
          status: "present",
          reason: "x",
        }),
    ],
    "attendance.register": [
      officeOnly,
      (c) => c.attendance.register({ from: "2026-12-01", to: "2026-12-01" }),
    ],
    "gradebook.studentGrades": [
      officeOnly,
      (c, f) => c.gradebook.studentGrades({ studentId: f.notTaught.student }),
    ],
    "gradebook.classPage": [
      officeOnly,
      (c, f) =>
        c.gradebook.classPage({
          studentId: f.notTaught.student,
          sectionId: f.notTaught.id,
        }),
    ],
    "gradebook.section": [officeOnly, (c, f) => c.gradebook.section({ sectionId: f.notTaught.id })],
    "gradebook.setFinalGrade": [
      nobody,
      (c, f) =>
        c.gradebook.setFinalGrade({
          sectionId: f.notTaught.id,
          studentId: f.notTaught.student,
          percent: 1,
        }),
    ],
    "gradebook.setGradingRules": [
      nobody,
      (c, f) =>
        c.gradebook.setGradingRules({
          sectionId: f.notTaught.id,
          latePercentPerDay: 10,
          missingPercent: 0,
          categories: [{ name: "Homework", weight: 1, dropLowest: 0 }],
          version: "",
          closedRules: "keep",
        }),
    ],
    "gradebook.gradingRules": [
      nobody,
      (c, f) => c.gradebook.gradingRules({ sectionId: f.notTaught.id }),
    ],
    // The school's grade categories (issue 861) are school settings.
    "gradebook.standardCategories": [nobody, (c) => c.gradebook.standardCategories()],
    "gradebook.setStandardCategories": [
      nobody,
      (c) =>
        c.gradebook.setStandardCategories({
          categories: [{ name: "x", weight: 1 }],
          version: "",
        }),
    ],
    "gradebook.setTeachersChangeCategories": [
      nobody,
      (c) => c.gradebook.setTeachersChangeCategories({ on: false }),
    ],
    // Who may change closed grades (issue 893) is a school setting; staff who read the class see whom to ask.
    "gradebook.closedGrades": [nobody, (c) => c.gradebook.closedGrades()],
    "gradebook.setClosedGrades": [nobody, (c) => c.gradebook.setClosedGrades({ scores: "noOne" })],
    "gradebook.closedAccess": [
      officeOnly,
      (c, f) => c.gradebook.closedAccess({ sectionId: f.notTaught.id }),
    ],
    "gradebook.setResult": [
      nobody,
      (c, f) =>
        c.gradebook.setResult({
          lineItemId: f.notTaught.assignment,
          studentId: f.notTaught.student,
          score: 1,
        }),
    ],
    "gradebook.trend": [
      officeOnly,
      (c, f) => c.gradebook.trend({ studentId: f.notTaught.student }),
    ],
    "gradebook.glance": [officeOnly, (c, f) => c.gradebook.glance({ sectionId: f.notTaught.id })],
    "announcements.list": [everyone],
    "announcements.reach": [
      officeOnly,
      (c) => c.announcements.reach({ audience: { scope: "school" } }),
    ],
    "announcements.staffGroups": [officeOnly, (c) => c.announcements.staffGroups()],
    "announcements.groups": [officeOnly, (c) => c.announcements.groups()],
    "announcements.create": [
      officeOnly,
      (c) =>
        c.announcements.create({
          title: "x",
          body: "y",
          audience: { scope: "school" },
        }),
    ],
    "announcements.update": [
      nobody,
      (c, f) => c.announcements.update({ id: f.announcement, title: "x", body: "y" }),
    ],
    "announcements.delete": [nobody, (c, f) => c.announcements.delete({ id: f.announcement })],
    // The fixture's notice is for families, so it keeps no read marks for anyone.
    "announcements.markRead": [
      {
        ...nobody,
        parent: "hidden",
        student: "hidden",
        teacher: "hidden",
        office: "hidden",
        billing: "hidden",
      },
      (c, f) => c.announcements.markRead({ id: f.announcement }),
    ],
    "announcements.readers": [nobody, (c, f) => c.announcements.readers({ id: f.announcement })],
    "announcements.remind": [nobody, (c, f) => c.announcements.remind({ id: f.announcement })],
    "memo.week": [everyone],
    "memo.add": [
      staff,
      (c) =>
        c.memo.add({
          weekOf: "2026-12-07",
          heading: "x",
          body: "y",
          audience: { scope: "school" as const, to: "both" as const },
        }),
    ],
    "memo.edit": [
      {
        ...nobody,
        parent: "hidden",
        student: "hidden",
        teacher: "hidden",
        office: "hidden",
        billing: "hidden",
      },
      (c, f) =>
        c.memo.edit({
          id: f.memoItem,
          heading: "x",
          body: "y",
          audience: { scope: "school" as const, to: "both" as const },
        }),
    ],
    "memo.review": [
      {
        ...nobody,
        parent: "hidden",
        student: "hidden",
        teacher: "hidden",
        office: "hidden",
        billing: "hidden",
      },
      (c, f) => c.memo.review({ id: f.memoItem, decision: { kind: "approve" } }),
    ],
    "memo.remove": [
      {
        ...nobody,
        parent: "hidden",
        student: "hidden",
        teacher: "hidden",
        office: "hidden",
        billing: "hidden",
      },
      (c, f) => c.memo.remove({ id: f.memoItem }),
    ],
    "memo.undo": [
      {
        ...nobody,
        parent: "hidden",
        student: "hidden",
        teacher: "hidden",
        office: "hidden",
        billing: "hidden",
      },
      (c, f) => c.memo.undo({ id: f.memoItem, token: "none" }),
    ],
    "memo.needs": [everyone],
    "memo.publish": [nobody, (c) => c.memo.publish({ weekOf: "2026-12-07" })],
    "memo.sendPlan": [nobody],
    "memo.preview": [nobody],
    "memo.settings": [nobody],
    "memo.setSettings": [nobody],
    "calendar.events": [everyone],
    "calendar.sections": [everyone],
    "calendar.otherSections": [{ ...nobody, teacher: "yes" }, (c) => c.calendar.otherSections()],
    "calendar.createPersonal": [everyone],
    "calendar.audience": [officeOnly, (c) => c.calendar.audience({ scope: "school" })],
    "calendar.saveSchoolEvent": [
      officeOnly,
      (c) =>
        c.calendar.saveSchoolEvent({
          title: "x",
          kind: "event",
          startsAt: "2026-12-01T09:00:00",
          endsAt: "2026-12-01T10:00:00",
          allDay: false,
          audience: { scope: "school" },
        }),
    ],
    "calendar.deleteEvent": [officeOnly, (c, f) => c.calendar.deleteEvent({ id: f.event })],
    "calendar.restoreEvent": [
      { ...unchangeable, office: "yes" },
      (c, f) => c.calendar.restoreEvent({ id: f.event }),
    ],
    // A school-wide event is everyone's to read, and nobody's own to change.
    "calendar.event": [everyone, (c, f) => c.calendar.event({ id: f.event })],
    "calendar.updatePersonal": [
      unchangeable,
      (c, f) => c.calendar.updatePersonal({ id: f.event, title: "x", date: "2026-12-01" }),
    ],
    "calendar.feed": [
      nobody,
      (c, f) => c.calendar.feed({ scope: "section", sectionId: f.notTaught.id }),
    ],
    "calendar.feedLink": [nobody, (c, f) => c.calendar.feedLink({ sectionId: f.notTaught.id })],
    "calendar.resetFeed": [nobody, (c, f) => c.calendar.resetFeed({ sectionId: f.notTaught.id })],
    "calendar.feedSettings": [nobody, (c) => c.calendar.feedSettings()],
    "calendar.setFeedSettings": [
      nobody,
      (c) =>
        c.calendar.setFeedSettings({
          enabled: true,
          offForRoles: [],
          publicFeed: true,
        }),
    ],
    "messaging.threads": [everyone],
    "messaging.inbox": [everyone],
    "messaging.history": [
      { ...staff, parent: "hidden", student: "hidden", office: "hidden", billing: "hidden" },
      (c, f) => c.messaging.history({ threadId: f.thread }),
    ],
    "staffHub.directory": [staff],
    "staffHub.policy": [nobody],
    "staffHub.preferences": [staff],
    "staffHub.channel": [nobody],
    "staffHub.inbox": [staff],
    "staffHub.front": [staff],
    "staffHub.activity": [staff],
    "staffHub.destinations": [staff],
    "staffHub.history": [{ ...staff, office: "hidden", billing: "hidden" }],
    "staffHub.resolutions": [staff],
    "staffHub.send": [{ ...nobody, teacher: "yes" }],
    "staffHub.organise": [{ ...staff, office: "hidden", billing: "hidden" }],
    "staffHub.act": [{ ...staff, office: "hidden", billing: "hidden" }],
    "staffHub.state": [{ ...staff, office: "hidden", billing: "hidden" }],
    "staffHub.forward": [nobody],
    "staffHub.scheduled": [staff],
    "staffHub.reschedule": [{ ...nobody, teacher: "hidden", office: "hidden", billing: "hidden" }],
    "staffHub.reports": [officeOnly],
    "staffHub.inspect": [{ ...nobody, office: "hidden" }],
    "staffHub.review": [{ ...nobody, office: "hidden" }],
    "staffHub.pulse": [staff],
    "messaging.canStartFamily": [everyone],
    "messaging.recipients": [everyone],
    "messaging.start": [
      officeOnly,
      (c, f) =>
        c.messaging.start({
          sectionId: f.notTaught.id,
          studentIds: [f.notTaught.student],
          subject: "x",
          body: "y",
        }),
    ],
    "messaging.send": [
      { ...staff, parent: "hidden", student: "hidden", office: "hidden", billing: "hidden" },
      (c, f) => c.messaging.send({ threadId: f.thread, body: "y" }),
    ],
    "messaging.update": [
      { ...staff, parent: "hidden", student: "hidden", office: "hidden", billing: "hidden" },
      (c, f) => c.messaging.update({ threadId: f.thread, starred: true }),
    ],
    "messaging.oversee": [
      officeOnly,
      (c, f) => c.messaging.oversee({ threadId: f.thread, reason: "check" }),
    ],
    "imports.preview": [officeOnly, (c) => c.imports.preview({ csv: "x" })],
    "imports.commit": [officeOnly, (c) => c.imports.commit({ csv: "x", decisions: {} })],
    // Office imports everything but grades (owner, 2026-12-10).
    "imports.previewRecords": [
      nobody,
      (c) => c.imports.previewRecords({ kind: "grades", csv: "x" }),
    ],
    "imports.commitRecords": [nobody, (c) => c.imports.commitRecords({ kind: "grades", csv: "x" })],
    // The teacher's own Classroom classes and access: theirs alone.
    "imports.classroomCourses": [
      { ...nobody, teacher: "yes" },
      (c) => c.imports.classroomCourses(),
    ],
    "imports.classroomConnect": [everyone],
    // A teacher imports their Classroom class only into a section they teach.
    "imports.previewClassroom": [
      nobody,
      (c, f) =>
        c.imports.previewClassroom({
          courseId: `gc-${f.notTaught.id}`,
          sectionId: SectionId.parse(f.notTaught.id),
        }),
    ],
    "imports.commitClassroom": [
      nobody,
      (c, f) =>
        c.imports.commitClassroom({
          courseId: `gc-${f.notTaught.id}`,
          sectionId: SectionId.parse(f.notTaught.id),
        }),
    ],
    "exports.oneRoster": [nobody, (c) => c.exports.oneRoster({ email: false, parents: false })],
    "exports.full": [nobody, (c) => c.exports.full()],
    "feedback.send": [everyone],
    "feedback.list": [nobody, (c) => c.feedback.list()],
    "feedback.setStatus": [nobody, (c) => c.feedback.setStatus({ id: "x", status: "resolved" })],
    "incidents.reportClient": [everyone],
    "home.student": [{ ...officeOnly, student: "yes" }],
    "home.teacher": [everyone],
    "home.layout": [everyone],
    "home.setLayout": [everyone],
    "home.resetLayout": [everyone],
    "units.list": [officeOnly, (c, f) => c.units.list({ sectionId: f.notTaught.id })],
    "units.save": [
      nobody,
      (c, f) =>
        c.units.save({
          sectionId: f.notTaught.id,
          title: "x",
          hidden: false,
          items: [],
        }),
    ],
    "units.move": [nobody, (c, f) => c.units.move({ id: f.unit, direction: "up" })],
    "units.delete": [nobody, (c, f) => c.units.delete({ id: f.unit })],
    "units.practice": [
      { ...nobody, office: "hidden" },
      (c, f) => c.units.practice({ id: f.unit, item: "any", questionIds: [], answers: [] }),
    ],
    "units.syllabus": [officeOnly, (c, f) => c.units.syllabus({ sectionId: f.notTaught.id })],
    "units.saveSyllabus": [
      nobody,
      (c, f) => c.units.saveSyllabus({ sectionId: f.notTaught.id, body: { type: "doc" } }),
    ],
    "rubrics.get": [
      officeOnly,
      (c, f) =>
        c.rubrics.get({
          assignmentId: f.notTaught.assignment,
          studentId: PersonId.parse(f.notTaught.student),
        }),
    ],
    "rubrics.save": [
      nobody,
      (c, f) => c.rubrics.save({ assignmentId: f.notTaught.assignment, criteria: [] }),
    ],
    "rubrics.assess": [
      nobody,
      (c, f) =>
        c.rubrics.assess({
          assignmentId: f.notTaught.assignment,
          studentId: PersonId.parse(f.notTaught.student),
          picks: [],
        }),
    ],
    "discussions.list": [officeOnly, (c, f) => c.discussions.list({ sectionId: f.notTaught.id })],
    "discussions.get": [officeOnly, (c, f) => c.discussions.get({ id: f.discussion })],
    "discussions.create": [
      nobody,
      (c, f) =>
        c.discussions.create({
          sectionId: f.notTaught.id,
          title: "x",
          prompt: { type: "doc" },
          minWords: 0,
          postFirst: false,
          graded: null,
        }),
    ],
    // The office reads a class's discussions, as it does the class's other work, and never posts.
    "discussions.reply": [
      nobody,
      (c, f) =>
        c.discussions.reply({
          id: f.discussion,
          body: { type: "doc", content: [{ type: "text", text: "Hello" }] },
          attachments: [],
        }),
    ],
    "quizzes.get": [officeOnly, (c, f) => c.quizzes.get({ assignmentId: f.quiz })],
    "quizzes.save": [nobody, (c, f) => c.quizzes.save(quizDraft(f.quiz))],
    "quizzes.take": [
      officeOnly,
      (c, f) =>
        c.quizzes.take({
          assignmentId: f.quiz,
          studentId: PersonId.parse(f.notTaught.student),
        }),
    ],
    "quizzes.start": [nobody, (c, f) => c.quizzes.start({ assignmentId: f.quiz })],
    "quizzes.submit": [nobody, (c, f) => c.quizzes.submit({ assignmentId: f.quiz, answers: [] })],
    "quizzes.log": [nobody, (c, f) => c.quizzes.log({ assignmentId: f.quiz, events: [leftTab] })],
    "quizzes.mark": [
      nobody,
      (c, f) => c.quizzes.mark(essayMark(f.quiz, PersonId.parse(f.notTaught.student))),
    ],
    "quizzes.stats": [officeOnly, (c, f) => c.quizzes.stats({ assignmentId: f.quiz })],
    // A parent sees and books only their own children's teachers' slots, and only for them.
    "conferences.list": [everyone],
    "conferences.offer": [
      { ...nobody, teacher: "yes" },
      (c) =>
        c.conferences.offer({
          date: "2030-01-01",
          time: "09:00",
          minutes: 15,
          count: 1,
        }),
    ],
    "conferences.book": [
      { ...nobody, student: "hidden", office: "hidden", billing: "hidden" },
      (c, f) =>
        c.conferences.book({
          slotId: "conference-1",
          studentId: PersonId.parse(f.notTaught.student),
        }),
    ],
    "conferences.cancel": [
      {
        ...nobody,
        parent: "hidden",
        student: "hidden",
        teacher: "hidden",
        office: "hidden",
        billing: "hidden",
      },
      (c, f) => c.conferences.cancel({ slotId: f.slot }),
    ],
    // Lunch: families and staff order only for their own; only people who manage lunch set it up.
    "lunch.menus": [everyone],
    "lunch.order": [
      nobody,
      (c, f) =>
        c.lunch.order({
          personId: PersonId.parse(f.notTaught.student),
          date: "2026-12-14",
          optionId: "lunch-1-1",
        }),
    ],
    "lunch.saveWeek": [
      officeOnly,
      (c) =>
        c.lunch.saveWeek({
          startsOn: "2030-01-07",
          deadline: "2030-01-04T12:00",
          options: [],
        }),
    ],
    "lunch.list": [officeOnly, (c) => c.lunch.list({ startsOn: "2026-12-14" })],
    "lunch.settings": [officeOnly, (c) => c.lunch.settings()],
    "lunch.saveSettings": [officeOnly, (c) => c.lunch.saveSettings({ orderers: [] })],
    // Projects are staff work; only the owner, helpers and Principal edit one, owner and Principal delete.
    "projects.list": [staff, (c) => c.projects.list()],
    "projects.delete": [nobody, (c) => c.projects.delete({ id: "project-winter-concert" })],
    "projects.create": [staff, (c) => c.projects.create({ title: "x", ownerId: DEMO.teacher })],
    "projects.update": [
      { ...nobody, teacher: "yes" },
      (c) => c.projects.update({ id: "project-science-fair", title: "x" }),
    ],
    "projects.move": [
      { ...nobody, teacher: "yes" },
      (c) => c.projects.move({ id: "project-science-fair", stage: "done" }),
    ],
    "projects.comment": [
      staff,
      (c) => c.projects.comment({ id: "project-science-fair", body: "x" }),
    ],
    // Groups that aren't classes: whoever holds manageGroups, by default only the Principal (issue 483).
    "groups.list": [everyone],
    // The private reading group: the parent's child is in it (and gets no families to message); the
    // teacher, the student and Billing aren't told it exists.
    "groups.get": [
      {
        ...nobody,
        parent: "yes",
        office: "yes",
        student: "hidden",
        teacher: "hidden",
        billing: "hidden",
      },
      (c) => c.groups.get({ id: "group-reading" }),
    ],
    "messaging.groupRecipients": [
      {
        ...nobody,
        parent: "yes",
        office: "yes",
        student: "hidden",
        teacher: "hidden",
        billing: "hidden",
      },
      (c) => c.messaging.groupRecipients({ groupId: "group-reading" }),
    ],
    "groups.save": [
      nobody,
      (c) =>
        c.groups.save({
          name: "x",
          kindId: "activity",
          ownerId: DEMO.teacher,
          studentIds: [],
          staffIds: [],
          schedule: null,
        }),
    ],
    "groups.delete": [nobody, (c) => c.groups.delete({ id: "group-reading" })],
    "groups.saveKinds": [
      nobody,
      (c) => c.groups.saveKinds({ kinds: [{ id: "x", name: "x", private: true }] }),
    ],
    // A group's students (issue 963): a private group's, only who manages groups.
    "groups.restore": [nobody, (c) => c.groups.restore({ id: "group-reading" })],
    "groups.candidates": [unseenGroup, (c) => c.groups.candidates({ id: "group-reading" })],
    "groups.changeStudents": [
      unseenGroup,
      (c) =>
        c.groups.changeStudents({
          id: "group-reading",
          changeId: "change-table-1",
          add: [],
          remove: [],
        }),
    ],
    "groups.undoStudents": [
      unseenGroup,
      (c) => c.groups.undoStudents({ id: "group-reading", changeId: "change-table-1" }),
    ],
    // Calling off a meeting (issue 964): who runs the group or manages groups. A past day, so
    // whoever may still changes nothing.
    "groups.callOffChoices": [unseenGroup, (c) => c.groups.callOffChoices({ id: "group-reading" })],
    "groups.callOff": [
      unseenGroup,
      (c) =>
        c.groups.callOff({ id: "group-reading", changeId: "change-table-1", date: "2026-01-01" }),
    ],
    "groups.putBack": [
      unseenGroup,
      (c) => c.groups.putBack({ id: "group-reading", changeId: "change-table-1" }),
    ],
    "groups.allowRunners": [nobody, (c) => c.groups.allowRunners({ allowed: true })],
    // Attendance in groups (issue 511): the school by managers, a group by its owner too, and the
    // register by the group's own staff, or the office for a child only their parent could mark.
    "groups.allowAttendance": [nobody, (c) => c.groups.allowAttendance({ allowed: true })],
    "groups.setAttendance": [
      nobody,
      (c) => c.groups.setAttendance({ id: "group-reading", on: false }),
    ],
    "attendance.groupToday": [
      { ...nobody, teacher: "hidden" },
      (c) => c.attendance.groupToday({ groupId: "group-soccer" }),
    ],
    "attendance.takeGroup": [
      { ...nobody, teacher: "hidden" },
      (c) =>
        c.attendance.takeGroup({
          groupId: "group-soccer",
          entries: [],
          date: "2026-12-09",
        }),
    ],
    // Alerts and webhooks: Principal only.
    "alerts.audience": [nobody, (c) => c.alerts.audience()],
    "alerts.send": [
      nobody,
      (c) => c.alerts.send({ template: "custom", message: "x", test: false }),
    ],
    "alerts.latest": [nobody, (c) => c.alerts.latest()],
    "drills.list": [nobody, (c) => c.drills.list()],
    "drills.record": [
      nobody,
      (c) =>
        c.drills.record({
          kind: "fire",
          heldOn: "2026-12-01",
          startsAt: "10:00",
          ledBy: "x",
          minutes: 5,
          notes: "",
        }),
    ],
    // Drill attendance (issue 541): staff only; marking someone else and the setting need recordDrills.
    "drills.mine": [staff, (c) => c.drills.mine()],
    "drills.mark": [
      officeOnly,
      (c, f) => c.drills.mark({ drillId: f.drill, personId: DEMO.office, present: true }),
    ],
    "drills.followUp": [staff, (c, f) => c.drills.followUp({ drillId: f.drill, followUp: "x" })],
    "drills.setSelfMark": [nobody, (c) => c.drills.setSelfMark({ allowed: false })],
    // Fixing or removing a drill and its kinds need recordDrills.
    "drills.change": [
      nobody,
      (c) =>
        c.drills.change({
          kind: "fire",
          heldOn: "2026-12-01",
          startsAt: "10:00",
          ledBy: "x",
          minutes: 5,
          notes: "",
          drillId: "drill-none",
        }),
    ],
    "drills.remove": [nobody, (c) => c.drills.remove({ drillId: "drill-none" })],
    "drills.renameKind": [nobody, (c) => c.drills.renameKind({ kind: "fire", to: "x" })],
    "drills.removeKind": [nobody, (c) => c.drills.removeKind({ kind: "fire" })],
    // Curriculum standard sets (issue 606): the Principal and whoever the school gives manageStandards.
    "standards.sets": [nobody, (c) => c.standards.sets()],
    "standards.list": [nobody, (c) => c.standards.list({ setId: "standards-math" })],
    "standards.preview": [
      nobody,
      (c) => c.standards.preview({ source: { kind: "case", file: "{}" } }),
    ],
    "standards.import": [
      nobody,
      (c) => c.standards.import({ source: { kind: "case", file: "{}" }, fingerprint: "x" }),
    ],
    "standards.setActive": [
      nobody,
      (c) => c.standards.setActive({ setId: "standards-math", active: false }),
    ],
    "standards.choices": [nobody, (c, f) => c.standards.choices({ sectionId: f.notTaught.id })],
    "standards.coverage": [
      officeOnly,
      (c, f) => c.standards.coverage({ sectionId: f.notTaught.id }),
    ],
    "webhooks.list": [nobody, (c) => c.webhooks.list()],
    "webhooks.create": [
      nobody,
      (c) =>
        c.webhooks.create({
          url: "https://example.com/hook",
          events: ["alert.sent"],
          allowPrivate: false,
        }),
    ],
    "webhooks.setPaused": [nobody, (c) => c.webhooks.setPaused({ id: "any", paused: true })],
    "webhooks.delete": [nobody, (c) => c.webhooks.delete({ id: "any" })],
    "webhooks.test": [nobody, (c) => c.webhooks.test({ id: "any" })],
    "webhooks.resend": [nobody, (c) => c.webhooks.resend({ deliveryId: "any" })],
    // Staff links are for staff; the Principal and Office add and remove them (issue 486).
    "links.list": [staff, (c) => c.links.list()],
    "links.create": [officeOnly, (c) => c.links.create({ title: "x", url: "https://example.com" })],
    "links.delete": [officeOnly, (c) => c.links.delete({ id: "link-lunch" })],
    "links.pin": [staff, (c) => c.links.pin({ id: "link-handbook", pinned: true })],
    // Each person sees only the surveys they were asked; a survey they weren't asked is NOT_FOUND.
    "documents.list": [{ ...nobody, parent: "yes", teacher: "yes" }],
    "documents.create": [
      nobody,
      (c, f) => c.documents.create({ ...trip, sectionId: f.notTaught.id, newId }),
    ],
    "documents.revise": [unchangeable],
    "documents.remind": [unchangeable],
    "documents.answer": [
      nobody,
      (c, f) =>
        c.documents.answer({
          id: "any",
          revision: 1,
          childId: f.notTaught.student,
          allow: true,
          signature: "Example Guardian",
        }),
    ],
    "documents.setRules": [nobody],
    "surveys.list": [everyone],
    "surveys.create": [
      nobody,
      (c) =>
        c.surveys.create({
          title: "x",
          audience: { kind: "staff" },
          questions: [{ kind: "short", text: "x" }],
          closesOn: "2030-01-01",
        }),
    ],
    "surveys.answer": [
      { ...staff, parent: "hidden", student: "hidden" },
      (c, f) => c.surveys.answer({ id: f.survey, answers: ["x"] }),
    ],
    "surveys.close": [nobody, (c) => c.surveys.close({ id: "any" })],
    "surveys.results": [nobody, (c) => c.surveys.results({ id: "any" })],
    "surveys.setRules": [nobody, (c) => c.surveys.setRules({ youngestGrade: null, minGroup: 5 })],
  };

  /** What a call's code says about access: a bad or clashing input got past the check. */
  const OUTCOME: Record<string, string> = {
    FORBIDDEN: "no",
    NOT_FOUND: "hidden",
    ok: "yes",
    BAD_REQUEST: "yes",
    CONFLICT: "yes",
  };

  it("every served procedure answers each person as the table says (issue 875)", async () => {
    expect(servedProcedures().toSorted()).toEqual(Object.keys(authorization).toSorted());
    const f = await fixture();
    const sections = await sectionsOf();
    const everyStudent = new Set(sections.flatMap((s) => s.studentIds));
    const inClassesOf = (id: PersonId) =>
      sections.filter((s) => [...s.teacherIds, ...s.studentIds].includes(id));
    // Whose IDs may appear in what each person gets back; the office may see everyone's.
    const { groups, kinds } = await as(DEMO.principal).groups.list();
    const openKinds = new Set(kinds.filter((k) => !k.private).map((k) => k.id));
    const maySee: Partial<Record<Viewer, PersonId[]>> = {
      parent: (await as(DEMO.parent).core.me()).students.map((s) => s.id),
      student: inClassesOf(DEMO.student612).flatMap((s) => s.studentIds),
      teacher: [
        ...inClassesOf(DEMO.teacher).flatMap((s) => s.studentIds),
        ...groups.filter((g) => openKinds.has(g.kindId)).flatMap((g) => g.studentIds),
      ],
      billing: [],
      noRole: [],
    };
    const wrong: string[] = [];
    const ask = async (who: Viewer, past: boolean) => {
      // Its own address, so the table doesn't spend the other tests' calls for the minute.
      const c = on[A_HOST]!(VIEWERS[who], { "x-forwarded-for": `table-${who}` });
      for (const [path, entry] of Object.entries(authorization)) {
        if (entry === "public" || (entry[0][who] === "yes") !== past) continue;
        const listed = unauthenticated[path];
        const call = entry[1] ?? (typeof listed === "function" ? listed : undefined);
        if (!call) throw new Error(`${path} has no call`);
        let answer = "";
        // One at a time, as one person's screens would: a later call can depend on an earlier one.
        const result = await code(
          call(c, f).then((value) => {
            answer = JSON.stringify(value) ?? "";
          }),
        );
        const got = OUTCOME[result] ?? result;
        if (got !== entry[0][who])
          wrong.push(`${path} as ${who}: ${got} (${result}), not ${entry[0][who]}`);
        const allowed = maySee[who];
        for (const id of allowed ? everyStudent : [])
          if (!allowed?.includes(id) && answer.includes(JSON.stringify(id)))
            wrong.push(`${path} as ${who}: names ${id}`);
      }
    };
    const viewers: Viewer[] = ["parent", "student", "teacher", "office", "billing", "noRole"];
    const before = await auditIds();
    // Refusals first and together: they change nothing, so they can't disturb each other.
    await Promise.all(viewers.map((who) => ask(who, false)));
    expect(wrong).toEqual([]);
    // A refused call leaves no entry: no change happened, and a refused read discloses nothing.
    expect([...(await auditIds())].filter((id) => !before.has(id))).toEqual([]);
    for (const who of viewers) await ask(who, true);
    expect(wrong).toEqual([]);
    // Over a thousand calls: about 5 s on CI, which is the default limit.
  }, 60_000);

  it("another family's child and another teacher's class stay closed for each kind of record (issue 875)", async () => {
    const { notTaught } = await fixture();
    const sectionId = SectionId.parse(notTaught.id);
    const studentId = PersonId.parse(notTaught.student);
    const principal = as(DEMO.principal);
    const section = (await sectionsOf()).find((s) => s.id === sectionId)!;
    const itsTeacher = section.teacherIds[0]!;
    const db = index.schoolDb(dbUrl("a"));
    const t = index.schoolSchema;
    const [guardian] = await db
      .select()
      .from(t.guardianship)
      .where(and(eq(t.guardianship.studentId, studentId), eq(t.guardianship.seesGrades, true)));

    // Another family's conversation, the class's own file and the child's handed-in file.
    const [thread] = await as(itsTeacher).messaging.start({
      sectionId,
      studentIds: [studentId],
      subject: "Reading at home",
      body: "x",
    });
    const threadId = thread!.id;
    const upload = async () => {
      const res = await app.fetch(
        new Request(`http://${A_HOST}/files`, {
          method: "POST",
          headers: { "content-type": "text/plain", cookie: await on[A_HOST]!.cookie(itsTeacher) },
          body: "hello",
        }),
      );
      const { key } = z.object({ key: z.string() }).parse(await res.json());
      return { kind: "file" as const, key, name: "work.txt", type: "text/plain" };
    };
    const [classFile, workFile] = [await upload(), await upload()];
    await db
      .update(t.lineItem)
      .set({ attachments: [classFile] })
      .where(eq(t.lineItem.id, notTaught.assignment));
    await db
      .insert(t.submission)
      .values({
        schoolId: schoolA,
        lineItemId: notTaught.assignment,
        studentId,
        text: "x",
        attachments: [workFile],
        submittedAt: "2026-12-08T09:00:00",
      })
      .onConflictDoUpdate({
        target: [t.submission.lineItemId, t.submission.studentId],
        set: { attachments: [workFile] },
      });
    const download = async (who: string, key: string, host = A_HOST) => {
      const cookie = await on[A_HOST]!.cookie(who);
      return (await app.fetch(new Request(`http://${host}/files/${key}`, { headers: { cookie } })))
        .status;
    };

    const range = { from: "2026-12-01", to: "2026-12-31" };
    const kinds: Record<string, (c: ApiClient) => Promise<unknown>> = {
      classes: (c) => c.core.sections({ studentId }),
      grades: (c) => c.gradebook.studentGrades({ studentId }),
      "grade trend": (c) => c.gradebook.trend({ studentId }),
      "class page": (c) => c.gradebook.classPage({ studentId, sectionId }),
      work: (c) => c.assignments.get({ assignmentId: notTaught.assignment, studentId }),
      "to-do list": (c) => c.assignments.todo({ studentId }),
      attendance: (c) => c.attendance.forStudent({ studentId }),
      messages: (c) => c.messaging.history({ threadId }),
      reply: (c) => c.messaging.send({ threadId, body: "x" }),
      calendar: (c) => c.calendar.events({ ...range, studentId }),
      announcements: (c) => c.announcements.list({ studentId }),
      "calendar link": (c) => c.calendar.feedLink({ sectionId }),
    };
    const exported: typeof kinds = {
      OneRoster: (c) => c.exports.oneRoster({ email: false, parents: false }),
      "full export": (c) => c.exports.full(),
      "class calendar file": (c) => c.calendar.feed({ scope: "section", sectionId }),
      "attendance register": (c) => c.attendance.register(range),
    };
    const refused = ["FORBIDDEN", "NOT_FOUND"];
    for (const who of [DEMO.parent, DEMO.student612, DEMO.teacher, DEMO.billing]) {
      for (const [kind, call] of Object.entries({ ...kinds, ...exported }))
        expect([who, kind, refused.includes(await code(call(as(who))))]).toEqual([who, kind, true]);
      for (const { key } of [classFile, workFile])
        expect([who, await download(who, key)]).toEqual([who, 404]);
    }
    // The records are real: the child's own guardian reads each of them.
    const own = guardian!.guardianId;
    for (const [kind, call] of Object.entries(kinds))
      expect([kind, await code(call(as(own)))]).toEqual([kind, "ok"]);
    for (const { key } of [classFile, workFile]) expect(await download(own, key)).toBe(200);

    // On the other school's address, the session, the file links and the calendar link do nothing.
    const bPrincipal = (await signIn(B_PRINCIPAL, B_HOST)).cookie;
    const { url } = await as(own).calendar.feedLink();
    const feed = async (host: string) => {
      const address = new URL(url);
      address.host = host;
      const headers = { "x-forwarded-for": "203.0.113.9" };
      return (await app.fetch(new Request(address, { headers }))).status;
    };
    expect([await feed(A_HOST), await feed(B_HOST)]).toEqual([200, 404]);
    expect(await code(clientOn(B_HOST, await on[A_HOST]!.cookie(own)).core.me())).toBe(
      "UNAUTHORIZED",
    );
    for (const { key } of [classFile, workFile]) {
      expect(await download(own, key, B_HOST)).toBe(401);
      const asB = new Request(`http://${B_HOST}/files/${key}`, { headers: { cookie: bPrincipal } });
      expect((await app.fetch(asB)).status).toBe(404);
    }
    expect((await principal.core.me()).school.id).toBe(schoolA);
  });

  it("a parent's or other teacher's view of a class never lists its students (issue 875)", async () => {
    const parent = as(DEMO.parent);
    const kids = (await parent.core.me()).students.map((s) => s.id);
    const studentId = DEMO.student612;
    const listed = async (c: ApiClient) => {
      const classes = await c.core.sections({ studentId });
      const grades = await c.gradebook.studentGrades({ studentId });
      const todo = await c.assignments.todo({ studentId });
      const work = await Promise.all(
        todo.map((x) => c.assignments.get({ assignmentId: x.lineItem.id, studentId })),
      );
      expect([classes.length, grades.length, todo.length].every((n) => n > 0)).toBe(true);
      return [classes, ...[grades, todo, work].map((rows) => rows.map((r) => r.section))].flat();
    };
    for (const s of await listed(parent))
      expect(s.studentIds.filter((id) => !kids.includes(id))).toEqual([]);
    // A teacher of one of the child's classes: that class whole, the others only the child.
    const seen = await listed(as(DEMO.teacher));
    const others = seen.filter((s) => !s.teacherIds.includes(DEMO.teacher));
    expect(others.length).toBeGreaterThan(0);
    for (const s of others) expect(s.studentIds).toEqual([studentId]);
    expect(seen.some((s) => s.studentIds.length > 1)).toBe(true);
    // A student's own classes keep their classmates, and the office sees every list.
    const office = await as(DEMO.office).core.sections({ studentId });
    expect(await as(studentId).core.sections({ studentId })).toEqual(office);
  });

  // What each served procedure leaves in the audit log: the entry it writes with audit.change, "read"
  // (it changes nothing), "self" (it changes only the viewer's own settings, events, messages or
  // hand-ins), or "not-logged" (it changes shared records that no rule asks an entry for yet). A new
  // procedure without an entry here fails the test: decide which it is.
  const audited: Record<string, AuditEntry["action"] | "read" | "self" | "not-logged"> = {
    "core.me": "read",
    "core.viewers": "read",
    "students.list": "read",
    "students.get": "read",
    "students.leavingPreview": "read",
    "students.setLeaving": "student.leaving",
    "students.undoLeaving": "student.leaving",
    "students.setNoContact": "student.noContact",
    "students.leavingGroupPreview": "read",
    "students.setLeavingGroup": "student.leaving",
    "students.undoLeavingGroup": "student.leaving",
    "core.setLanguage": "self",
    "core.setSingleKeyShortcuts": "self",
    "core.setEnterToSend": "self",
    "core.setQuietHours": "self",
    "core.setHours": "not-logged",
    "core.setPrintSettings": "not-logged",
    "core.setStaffAlerts": "not-logged",
    "core.setNewsDays": "not-logged",
    "core.sections": "read",
    "core.roster": "read",
    "core.departed": "read",
    "core.grantCover": "cover.granted",
    "core.covers": "read",
    "core.takeCoverBack": "cover.takenBack",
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
    "core.search": "read",
    "core.find": "read",
    "core.answer": "read",
    "core.names": "read",
    "core.changeName": "nickname.changed",
    "core.savePushSubscription": "self",
    "assignments.todo": "read",
    "assignments.toGrade": "read",
    "assignments.list": "read",
    "assignments.get": "read",
    "assignments.save": "not-logged", // In a closed grading period, closedWork.changed (closed-periods.test.ts).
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
    "attendance.myAbsence": "read",
    "attendance.giveReason": "absenceReason.given",
    "attendance.reasonChoices": "read",
    "attendance.setReasonChoices": "not-logged", // Like the other ready-made lists; no reason given changes.
    "attendance.correct": "attendance.changed",
    "attendance.register": "read",
    "gradebook.studentGrades": "read",
    "gradebook.classPage": "read",
    "gradebook.section": "read",
    "gradebook.setFinalGrade": "grade.overridden",
    "gradebook.setGradingRules": "gradingRules.changed",
    "gradebook.gradingRules": "read",
    "gradebook.standardCategories": "read",
    // Like the other school settings; they change no class that exists.
    "gradebook.setStandardCategories": "not-logged",
    "gradebook.setTeachersChangeCategories": "not-logged",
    "gradebook.closedGrades": "read",
    "gradebook.setClosedGrades": "closedGrades.changed",
    "gradebook.closedAccess": "read",
    "gradebook.setResult": "grade.changed",
    "gradebook.trend": "read",
    "gradebook.glance": "read",
    "announcements.list": "read",
    "announcements.reach": "read",
    "announcements.staffGroups": "read",
    "announcements.groups": "read",
    "announcements.create": "not-logged",
    "announcements.update": "not-logged",
    "announcements.delete": "not-logged",
    "announcements.markRead": "self",
    "announcements.readers": "read",
    "announcements.remind": "not-logged",
    "memo.week": "read",
    "memo.add": "not-logged",
    "memo.edit": "memo.itemChanged",
    "memo.review": "not-logged",
    "memo.remove": "memo.itemRemoved",
    "memo.undo": "memo.itemRestored",
    "memo.needs": "read",
    "memo.publish": "memo.sent",
    "memo.sendPlan": "read",
    "memo.preview": "read",
    "memo.settings": "read",
    "memo.setSettings": "memoSettings.changed",
    "calendar.events": "read",
    "calendar.audience": "read",
    "calendar.sections": "read",
    "calendar.otherSections": "read",
    "calendar.createPersonal": "self",
    "calendar.feed": "read",
    "calendar.feedLink": "self",
    "calendar.resetFeed": "self",
    "calendar.feedSettings": "read",
    "calendar.setFeedSettings": "feeds.changed",
    "calendar.saveSchoolEvent": "calendarEvent.saved",
    "calendar.deleteEvent": "calendarEvent.deleted",
    "calendar.restoreEvent": "calendarEvent.restored",
    "calendar.event": "read",
    "calendar.updatePersonal": "self",
    "messaging.threads": "read",
    "messaging.inbox": "read",
    "messaging.history": "read",
    "staffHub.directory": "read",
    "staffHub.pulse": "read",
    "staffHub.inbox": "read",
    "staffHub.destinations": "read",
    "staffHub.history": "read",
    "staffHub.resolutions": "read",
    "staffHub.activity": "read",
    "staffHub.front": "read",
    "staffHub.scheduled": "read",
    "staffHub.reports": "read",
    "staffHub.send": "self",
    "staffHub.state": "self",
    "staffHub.preferences": "self",
    "staffHub.reschedule": "self",
    // Exceptional access, supervision and shared changes have their own restricted audit trail.
    // The general school audit log must never include staff message content or review reasons.
    "staffHub.channel": "not-logged",
    "staffHub.policy": "not-logged",
    "staffHub.organise": "not-logged",
    "staffHub.act": "not-logged",
    "staffHub.forward": "not-logged",
    "staffHub.inspect": "not-logged",
    "staffHub.review": "not-logged",
    "messaging.canStartFamily": "read",
    "messaging.recipients": "read",
    "messaging.groupRecipients": "read",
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
    "standards.sets": "read",
    "standards.list": "read",
    "standards.preview": "read",
    "standards.import": "standards.imported",
    "standards.setActive": "standards.switched",
    "standards.choices": "read",
    "standards.coverage": "read",
    "exports.oneRoster": "records.exported",
    "exports.full": "records.exported",
    "feedback.send": "self",
    "feedback.list": "read",
    "feedback.setStatus": "not-logged",
    "incidents.reportClient": "not-logged", // Holds nothing about a person.
    "home.student": "read",
    "home.teacher": "read",
    "home.layout": "read",
    "home.setLayout": "self",
    "home.resetLayout": "self",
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
    "lunch.menus": "read",
    "lunch.order": "self", // The family's or staff member's own lunch; the row keeps who ordered.
    "lunch.saveWeek": "not-logged", // A menu, like a calendar event; no one's record changes.
    "lunch.list": "read",
    "lunch.settings": "read",
    "lunch.saveSettings": "not-logged", // A school setting, like the attendance codes.
    "projects.list": "read",
    "projects.delete": "project.deleted",
    "projects.create": "not-logged",
    "projects.update": "project.visibility", // Only a change to who can see it.
    "projects.move": "project.moved", // Only a change of stage; a reorder within one isn't logged.
    "projects.comment": "not-logged",
    "groups.list": "read",
    "groups.get": "read",
    "groups.save": "group.saved",
    "groups.delete": "group.deleted",
    "groups.saveKinds": "groupKinds.saved",
    "groups.restore": "group.restored",
    "groups.candidates": "read",
    "groups.changeStudents": "group.students",
    "groups.undoStudents": "group.students",
    "groups.callOffChoices": "read",
    "groups.callOff": "group.calledOff",
    "groups.putBack": "group.putBack",
    "groups.allowRunners": "groupRunners.allowed",
    "groups.allowAttendance": "groupAttendance.allowed",
    "groups.setAttendance": "group.saved",
    "attendance.groupToday": "read",
    "attendance.takeGroup": "attendance.changed", // The office's marks (issue 815); its own staff's are a class's first marks.
    "alerts.audience": "read",
    "alerts.send": "not-logged", // The alert itself is the record, with its report.
    "alerts.latest": "read",
    "drills.list": "read",
    "drills.record": "not-logged", // The drill itself is the record, with who recorded it.
    "drills.mine": "read",
    "drills.mark": "not-logged", // The mark is the record, with who marked it and when.
    "drills.followUp": "self",
    // shortcut: the self-marking switch leaves no entry; give it one if schools ask who turned it off.
    "drills.setSelfMark": "not-logged",
    // shortcut: a fixed drill keeps only its new details; log the old ones if schools ask who changed what.
    "drills.change": "not-logged",
    "drills.remove": "not-logged", // The hidden drill keeps who removed it and when.
    "drills.renameKind": "not-logged",
    "drills.removeKind": "not-logged",
    "webhooks.list": "read",
    "webhooks.create": "not-logged",
    "webhooks.setPaused": "not-logged",
    "webhooks.delete": "not-logged",
    "webhooks.test": "not-logged", // Logged as a delivery.
    "webhooks.resend": "not-logged",
    "links.list": "read",
    "links.create": "not-logged",
    "links.delete": "not-logged",
    "links.pin": "self",
    "documents.list": "read",
    "documents.create": "not-logged",
    "documents.revise": "not-logged",
    "documents.remind": "not-logged",
    "documents.answer": "not-logged",
    "documents.setRules": "tripRules.changed",
    "surveys.list": "read",
    "surveys.create": "not-logged",
    "surveys.answer": "not-logged", // Never logged: an entry would tie the person to the moment they answered.
    "surveys.close": "not-logged",
    "surveys.results": "read",
    "surveys.setRules": "surveyRules.changed",
  };

  it("every served procedure declares what it leaves in the audit log", () => {
    expect(servedProcedures().toSorted()).toEqual(Object.keys(audited).toSorted());
    // Every kind of entry has a writer: a served procedure above, or one outside the router.
    const elsewhere = [
      "closedWork.changed", // Every way work in a closed quarter changes (closed-periods.test.ts).
      "host.accessed", // The admin command line, with staffRole.given for grant-principal.
      "memo.changeNotified", // The memo sweep, when readers are told of a changed day.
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
      c.gradebook.classPage({ studentId, sectionId: mathClass.id }),
    ];
    const classReads = (c: ApiClient, sectionId: string) => [
      c.gradebook.section({ sectionId }),
      c.gradebook.glance({ sectionId }),
    ];
    const codes = (calls: Promise<unknown>[]) => Promise.all(calls.map(code));
    const refused = (n: number) => Array<string>(n).fill("FORBIDDEN");

    // Billing: no grades, no gradebooks, no grading.
    const billing = as(DEMO.billing);
    expect(await codes(studentReads(billing, DEMO.student612))).toEqual(refused(4));
    expect(await codes(classReads(billing, mathClass.id))).toEqual(refused(2));
    expect(await code(billing.gradebook.setResult(score(item!.id, DEMO.student612)))).toBe(
      "FORBIDDEN",
    );
    expect(await billing.assignments.toGrade()).toEqual([]);

    // A parent: only their own children, never a gradebook or a score.
    const parent = as(DEMO.parent);
    const [child] = (await parent.core.me()).students;
    expect(await codes(studentReads(parent, stranger))).toEqual(refused(4));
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
    expect(await codes(studentReads(noGrades, limited!.studentId))).toEqual(refused(4));

    // A class the child isn't in reads the same as one that doesn't exist (issue 799).
    const childsClasses = (await parent.core.sections({ studentId: child!.id })).map((s) => s.id);
    for (const sectionId of [notTaught.id, SectionId.parse("no-such-class")].filter(
      (id) => !childsClasses.includes(id),
    ))
      expect(await code(parent.gradebook.classPage({ studentId: child!.id, sectionId }))).toBe(
        "NOT_FOUND",
      );

    // A student: only themself; no class gradebook, no scores, nothing to grade.
    const student = as(DEMO.student612);
    expect(await codes(studentReads(student, stranger))).toEqual(refused(4));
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
    expect(await codes(studentReads(teacher, stranger))).toEqual(refused(4));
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
    const send = () =>
      code(fresh(DEMO.homeroomTeacher).feedback.send({ page: "/", note: `Loop ${run}` }));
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
    const { id: nickname } = await fresh(DEMO.principal).core.changeName({
      kind: "suggest",
      name: "School office contact",
      target: { kind: "person", id: DEMO.office },
    });
    const spareCover = await fresh(DEMO.office).core.grantCover(cover(covered.id, today));
    const spareWeek = "2027-03-01";
    await fresh(DEMO.principal).memo.add({
      weekOf: spareWeek,
      heading: "Audit check",
      body: "x",
      audience: { scope: "staff" },
    });
    const removable = await fresh(DEMO.principal).memo.add({
      weekOf: spareWeek,
      heading: "Audit removal",
      body: "x",
      audience: { scope: "staff" },
    });
    // Only a change to a sent part is logged, so this one goes out first, in a week of its own.
    const sentWeek = "2027-03-15";
    const sentPart = await fresh(DEMO.principal).memo.add({
      weekOf: sentWeek,
      heading: "Audit edit",
      body: "x",
      audience: { scope: "staff" },
    });
    await fresh(DEMO.principal).memo.publish({ weekOf: sentWeek });
    const ownChild = (await fresh(DEMO.teacherParent).core.me()).students[0]!.id;
    const leaver = taught.studentIds.at(-1)!;
    const writers: Record<string, Writer> = {
      "memo.edit": {
        actor: DEMO.principal,
        call: (c) =>
          c.memo.edit({
            id: sentPart.id,
            heading: "Edited",
            body: "x",
            audience: { scope: "staff" },
          }),
        subject: sentPart.id,
      },
      "memo.publish": {
        actor: DEMO.principal,
        call: (c) => c.memo.publish({ weekOf: spareWeek }),
        subject: schoolA,
      },
      "memo.remove": {
        actor: DEMO.principal,
        call: (c) => c.memo.remove({ id: removable.id }),
        subject: removable.id,
      },
      // Puts it back; an undo of a removal is what logs.
      "memo.undo": {
        actor: DEMO.principal,
        call: async (c) => {
          const [gone] = (await c.memo.week({ weekOf: spareWeek })).items.filter((i) => i.removed);
          return c.memo.undo({ id: gone!.id, token: gone!.undo! });
        },
        subject: removable.id,
      },
      "memo.setSettings": {
        actor: DEMO.principal,
        call: (c) => c.memo.setSettings({ time: "15:00" }),
        subject: schoolA,
      },
      "core.changeName": {
        actor: DEMO.principal,
        call: (c) => c.core.changeName({ kind: "approve", id: nickname }),
        subject: nickname,
      },
      "core.grantCover": {
        actor: DEMO.office,
        call: (c) => c.core.grantCover(cover(covered.id, "2026-12-03")),
        subject: DEMO.homeroomTeacher,
      },
      "core.takeCoverBack": {
        actor: DEMO.office,
        call: (c) => c.core.takeCoverBack({ id: spareCover.id }),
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
        call: (c) => c.core.saveGroup({ ...spareGroup, name: "Grade 6 audit team" }),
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
          // The first is refused if the day already holds another mark; either way it then holds one.
          const day = { studentId: student, date: yesterday, sectionId: null, reason: "Audit" };
          await c.attendance.correct({ ...day, status: "absent" }).catch(() => {});
          await c.attendance.correct(day);
        },
        subject: student,
      },
      "attendance.giveReason": {
        actor: DEMO.parent,
        call: async (c) => {
          const day = { studentId: DEMO.studentK5, date: today };
          await fresh(DEMO.office).attendance.correct({
            ...day,
            sectionId: null,
            status: "absent",
            reason: "Audit",
          });
          await c.attendance.giveReason({ ...day, reason: "Audit" });
        },
        subject: DEMO.studentK5,
      },
      "gradebook.setFinalGrade": {
        actor: DEMO.teacher,
        call: (c) => c.gradebook.setFinalGrade({ sectionId, studentId: student, percent: 77 }),
        subject: student,
      },
      "gradebook.setGradingRules": {
        actor: DEMO.teacher,
        call: async (c) => {
          const rules = await c.gradebook.gradingRules({ sectionId });
          return c.gradebook.setGradingRules({ ...rules, sectionId, latePercentPerDay: 7 });
        },
        subject: sectionId,
      },
      "gradebook.setClosedGrades": {
        actor: DEMO.principal,
        call: (c) => c.gradebook.setClosedGrades({ scores: "noOne" }),
        subject: schoolA,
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
      "calendar.saveSchoolEvent": {
        actor: DEMO.office,
        call: (c) =>
          c.calendar.saveSchoolEvent({
            id: "event-science-fair",
            title: "x",
            kind: "event",
            startsAt: "2026-12-01T09:00:00",
            endsAt: "2026-12-01T10:00:00",
            allDay: false,
            audience: { scope: "school" },
          }),
        subject: "event-science-fair",
      },
      "calendar.deleteEvent": {
        actor: DEMO.principal,
        call: (c) => c.calendar.deleteEvent({ id: "event-noon" }),
        subject: "event-noon",
      },
      "calendar.restoreEvent": {
        actor: DEMO.principal,
        call: (c) => c.calendar.restoreEvent({ id: "event-noon" }),
        subject: "event-noon",
      },
      "documents.setRules": {
        actor: DEMO.principal,
        call: (c) => c.documents.setRules({ requireAll: true }),
        subject: schoolA,
      },
      "surveys.setRules": {
        actor: DEMO.principal,
        call: (c) => c.surveys.setRules({ youngestGrade: null, minGroup: 5 }),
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
      // A classmate nothing else here grades: a last day limits what can be saved about them (#947).
      "students.setLeaving": {
        actor: DEMO.office,
        call: (c) => c.students.setLeaving({ studentId: leaver, lastDay: "2027-06-01" }),
        subject: leaver,
      },
      "students.undoLeaving": {
        actor: DEMO.office,
        call: async (c) => {
          const lastDay = "2027-06-02";
          const { saveId } = await c.students.setLeaving({ studentId: leaver, lastDay });
          await c.students.undoLeaving({ studentId: leaver, saveId: saveId! });
        },
        subject: leaver,
      },
      "students.setNoContact": {
        actor: DEMO.office,
        call: (c) =>
          c.students.setNoContact({
            studentId: leaver,
            guardianId: data.guardianships.find((g) => g.studentId === leaver)!.guardianId,
            on: true,
            reason: "Order on file",
            was: null,
          }),
        subject: leaver,
      },
      "students.setLeavingGroup": {
        actor: DEMO.office,
        call: async (c) => {
          const lastDay = "2027-06-03";
          const [row] = (await c.students.list({})).filter((r) => r.id === leaver);
          const seen = { lastDay: row!.lastDay ?? null, reason: row!.reason ?? null };
          await c.students.setLeavingGroup({
            students: [{ studentId: leaver, seen }],
            lastDay,
            saveId: crypto.randomUUID(),
          });
        },
        subject: leaver,
      },
      "students.undoLeavingGroup": {
        actor: DEMO.office,
        call: async (c) => {
          const [row] = (await c.students.list({})).filter((r) => r.id === leaver);
          const seen = { lastDay: row!.lastDay ?? null, reason: row!.reason ?? null };
          const { saved } = await c.students.setLeavingGroup({
            students: [{ studentId: leaver, seen }],
            lastDay: "2027-06-04",
            saveId: crypto.randomUUID(),
          });
          await c.students.undoLeavingGroup({ saved });
        },
        subject: leaver,
      },
      "projects.move": {
        actor: DEMO.principal,
        call: (c) => c.projects.move({ id: "project-science-fair", stage: "doing", nextStep: "x" }),
        subject: "project-science-fair",
      },
      "projects.update": {
        actor: DEMO.principal,
        call: (c) => c.projects.update({ id: "project-science-fair", visibility: "people" }),
        subject: "project-science-fair",
      },
      "projects.delete": {
        actor: DEMO.principal,
        call: (c) => c.projects.delete({ id: "project-library-move" }),
        subject: "project-library-move",
      },
      "groups.save": {
        actor: DEMO.principal,
        call: (c) =>
          c.groups.save({
            id: "group-hifdh",
            name: "Hifdh circle",
            kindId: "programme",
            ownerId: DEMO.teacher,
            studentIds: [DEMO.student612],
            staffIds: [DEMO.teacher],
            schedule: null,
          }),
        subject: "group-hifdh",
      },
      "groups.delete": {
        actor: DEMO.principal,
        call: (c) => c.groups.delete({ id: "group-hifdh" }),
        subject: "group-hifdh",
      },
      "groups.saveKinds": {
        actor: DEMO.principal,
        call: (c) => c.groups.saveKinds({ kinds: [...DEFAULT_GROUP_KINDS] }),
        subject: schoolA,
      },
      "groups.allowAttendance": {
        actor: DEMO.principal,
        call: (c) => c.groups.allowAttendance({ allowed: false }),
        subject: schoolA,
      },
      "groups.restore": {
        actor: DEMO.principal,
        call: async (c) => {
          const made = await c.groups.save({
            newId: "audited-restore",
            name: "Audited restore",
            kindId: "activity",
            ownerId: DEMO.teacher,
            staffIds: [],
            schedule: null,
          });
          await c.groups.delete({ id: made.id });
          await c.groups.restore({ id: made.id });
        },
        subject: "group-audited-restore",
      },
      "groups.changeStudents": {
        actor: DEMO.principal,
        call: (c) =>
          c.groups.changeStudents({
            id: "group-soccer",
            changeId: "change-audit-1",
            add: [],
            remove: [DEMO.student612],
          }),
        subject: "group-soccer",
      },
      "groups.callOff": {
        actor: DEMO.principal,
        call: async (c) => {
          const { meetings } = await c.groups.callOffChoices({ id: "group-soccer" });
          const date = meetings[0]!.date;
          await c.groups.callOff({ id: "group-soccer", changeId: "change-audit-off", date });
        },
        subject: "group-soccer",
      },
      "groups.putBack": {
        actor: DEMO.principal,
        call: async (c) => {
          const { meetings } = await c.groups.callOffChoices({ id: "group-soccer" });
          const date = meetings.at(-1)!.date;
          const changeId = "change-audit-on";
          await c.groups.callOff({ id: "group-soccer", changeId, date });
          await c.groups.putBack({ id: "group-soccer", changeId });
        },
        subject: "group-soccer",
      },
      "groups.undoStudents": {
        actor: DEMO.principal,
        call: async (c) => {
          const changeId = "change-audit-2";
          await c.groups.changeStudents({
            id: "group-soccer",
            changeId,
            add: [],
            remove: [PersonId.parse("student-3")],
          });
          await c.groups.undoStudents({ id: "group-soccer", changeId });
        },
        subject: "group-soccer",
      },
      "groups.allowRunners": {
        actor: DEMO.principal,
        call: (c) => c.groups.allowRunners({ allowed: true }),
        subject: schoolA,
      },
      // Only the office's marks, for a child only their own parent could mark (issue 815).
      "attendance.takeGroup": {
        actor: DEMO.office,
        call: async (c) => {
          const { groups } = fresh(DEMO.principal);
          await groups.allowAttendance({ allowed: true });
          const { id } = await groups.save({
            name: "Audited club",
            kindId: (await groups.list()).kinds[0]!.id,
            ownerId: PersonId.parse(DEMO.teacherParent),
            staffIds: [],
            studentIds: [ownChild],
            schedule: null,
          });
          await groups.setAttendance({ id, on: true });
          const { date } = await c.attendance.groupToday({ groupId: id });
          await c.attendance.takeGroup({
            groupId: id,
            date,
            entries: [{ studentId: ownChild, status: "present" }],
          });
        },
        subject: ownChild,
      },
      "groups.setAttendance": {
        actor: DEMO.teacher, // The soccer team's owner.
        call: (c) => c.groups.setAttendance({ id: "group-soccer", on: false }),
        subject: "group-soccer",
      },
      "standards.import": {
        actor: DEMO.principal,
        call: async (c) => {
          const change = {
            setId: "standards-islamic",
            source: {
              kind: "csv" as const,
              title: "Islamic Studies, grade 5",
              file: csv("code,text,subject,grade,parent_code", `AUD.${run},Audit,Fiqh,5,`),
            },
          };
          const preview = await c.standards.preview(change);
          if (preview.kind !== "ready") throw new Error(JSON.stringify(preview));
          return c.standards.import({ ...change, fingerprint: preview.fingerprint });
        },
        subject: "standards-islamic",
      },
      "standards.setActive": {
        actor: DEMO.principal,
        call: (c) => c.standards.setActive({ setId: "standards-math", active: false }),
        subject: "standards-math",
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
