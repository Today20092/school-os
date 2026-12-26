// Needs PostgreSQL: set CONTROL_DATABASE_URL (CI does). Seeds the fake school, then checks the
// server's answers over HTTP. The seeded school's read answers are snapshots in __snapshots__,
// recorded when the server still matched the old in-browser fake school (issue 305); after an
// intended change, check the diff and re-record them with `vitest -u`.
import { ORPCError } from "@orpc/client";
import {
  hasRole,
  HOME_LIMITS,
  PersonId,
  SectionId,
  starterAccess,
  unitSources,
} from "@school-os/contract";
import type { ApiClient, Section } from "@school-os/contract";
import { DEMO, generateDataset } from "@school-os/fake-data";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as z from "zod";
import { cookieOf, FAKE_SCHOOL_NOW, serverAs, suiteDatabases } from "./test-databases.ts";
import { describePostgres } from "./testing.ts";

describePostgres("server on PostgreSQL", () => {
  let app: typeof import("./app.ts").app;
  let closeAll: () => Promise<void>;
  // Its own control and school databases per run: seeding points the fake school at its host, so
  // runs sharing a control database would sign in to each other's school.
  const dbs = suiteDatabases("server");
  const seedUrl = process.env["SEED_DATABASE_URL"] ?? dbs.url("school");

  beforeAll(async () => {
    process.env["CONTROL_DATABASE_URL"] = dbs.url("control");
    // The fake school's fixed day, so "today" and "late" don't depend on when this runs.
    (await import("./clock.ts")).setNow(FAKE_SCHOOL_NOW);
    ({ app } = await import("./app.ts"));
    ({ closeAll } = await import("./db/index.ts"));
    const { seed } = await import("./db/seed.ts");
    await seed({ hostname: "localhost", databaseUrl: seedUrl });
  }, 60_000);
  afterAll(async () => {
    await closeAll();
    // Drops only the databases this run named, never a SEED_DATABASE_URL the caller chose.
    await dbs.drop();
  }, 60_000);

  const post = (path: string, body: unknown) =>
    app.fetch(
      new Request(`http://localhost${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  const server = serverAs(() => app);
  const { signIn } = server;
  const clientWith = (headers: Record<string, string>) => server(undefined, headers);
  // Order of classes and of IDs inside a class isn't part of the contract.
  const byId = (sections: Section[]) =>
    sections
      .map((s) => ({
        ...s,
        teacherIds: s.teacherIds.toSorted(),
        studentIds: s.studentIds.toSorted(),
      }))
      .toSorted((a, b) => a.id.localeCompare(b.id));

  it.each(Object.entries(DEMO).filter(([, id]) => id !== DEMO.newStaff))(
    "me, sections and a roster of the seeded school as %s",
    async (_, id) => {
      const got = server(id);
      const { today, ...me } = await got.core.me();
      expect(today).toBe("2026-12-09");
      const sections = byId(await got.core.sections({}));
      const childSections = [];
      for (const studentId of me.students.map((s) => s.id))
        childSections.push(byId(await got.core.sections({ studentId })));
      // Students may not read rosters; everyone else here reads their first class's.
      const first = hasRole(me.person, "student") ? undefined : (await got.core.sections({}))[0];
      const roster = first && (await got.core.roster({ sectionId: first.id }));
      expect({ me, sections, childSections, roster }).toMatchSnapshot();
    },
  );

  it("offers the seeded View as people", async () => {
    expect(await server(DEMO.teacher).core.viewers()).toMatchSnapshot();
  });

  // contract-suite.test.ts holds the core refusals.
  it("no longer trusts the old development header", async () => {
    await expect(clientWith({ "x-viewer-id": DEMO.principal }).core.me()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });

  it("the development picker signs in only people of this school", async () => {
    expect((await signIn("someone-else")).status).toBe(404);
    const { status, cookie } = await signIn(DEMO.teacher);
    expect(status).toBe(200);
    const res = await app.fetch(
      new Request("http://localhost/auth/get-session", { headers: { cookie } }),
    );
    expect(await res.json()).toMatchObject({ user: { personId: DEMO.teacher } });
  });

  it("serves only the school on the request's host", async () => {
    const res = await app.request("http://other-school.example/rpc/core/me", { method: "POST" });
    expect(res.status).toBe(404);
  });

  it("signs in a parent by email link, and only people of this school", async () => {
    const { devOutbox } = await import("./auth.ts");
    const { person } = await server(DEMO.parent).core.me();
    const linkFor = async (email: string) => {
      const res = await post("/auth/sign-in/magic-link", { email });
      expect(res.status).toBe(200);
      return devOutbox.findLast((m) => m.email === email)!.url;
    };
    const follow = async (url: string) => {
      const res = await app.fetch(
        new Request(url.replace(/^https?:\/\/[^/]+/, "http://localhost")),
      );
      return cookieOf(res);
    };
    const cookie = await follow(await linkFor(person.email!.toUpperCase()));
    expect((await clientWith({ cookie }).core.me()).person.id).toBe(DEMO.parent);
    // A stranger's address gets the same answer but no email, so the form can't relay the school's mail.
    const res = await post("/auth/sign-in/magic-link", { email: "stranger@example.com" });
    expect(res.status).toBe(200);
    expect(devOutbox.some((m) => m.email === "stranger@example.com")).toBe(false);
  });

  it("refuses an oversized request before reading it", async () => {
    const res = await post("/rpc/core/me", { padding: "x".repeat(2 * 1024 * 1024) });
    expect(res.status).toBe(413);
  });

  it("grades of one new cell at once each audit the score they replaced", async () => {
    const { schoolDb, schoolSchema: t } = await import("./db/index.ts");
    const audit = await import("./audit.ts");
    const db = schoolDb(seedUrl);
    const teacher = server(DEMO.teacher);
    const [section] = await teacher.core.sections({});
    const roster = await teacher.core.roster({ sectionId: section!.id });
    // A copy of one of the class's line items, so none of its cells has a result yet.
    const [item] = await db.select().from(t.lineItem).where(eq(t.lineItem.sectionId, section!.id));
    const lineItemId = `line-item-race-${crypto.randomUUID()}`;
    await db.insert(t.lineItem).values({ ...item!, id: lineItemId });
    const cell = { lineItemId, studentId: roster[0]!.id };
    const scores = [1, 2, 3, 4];
    try {
      await Promise.all(scores.map((score) => teacher.gradebook.setResult({ ...cell, score })));
    } finally {
      // Later tests compare the seeded school with its snapshots, so the copy goes again.
      await db.delete(t.result).where(eq(t.result.lineItemId, lineItemId));
      await db.delete(t.lineItem).where(eq(t.lineItem.id, lineItemId));
    }
    const [principal] = await db.select().from(t.person).where(eq(t.person.id, DEMO.principal));
    const changes = (
      await audit.read(db, { ...principal!, access: [starterAccess("principal")] })
    ).flatMap((e) =>
      e.action === "grade.changed" &&
      e.assignmentId === cell.lineItemId &&
      e.subjectId === cell.studentId
        ? [e]
        : [],
    );
    expect(changes).toHaveLength(scores.length);
    // Taking turns, the first replaced no score and no score was replaced twice.
    const replaced = changes.map((e) => e.before);
    expect(new Set(replaced).size).toBe(scores.length);
    expect(replaced).toContain(null);
  });

  it("shows a teacher's final grade as the student's grade, and audits setting and clearing it", async () => {
    const { schoolDb, schoolSchema: t } = await import("./db/index.ts");
    const audit = await import("./audit.ts");
    const db = schoolDb(seedUrl);
    const teacher = server(DEMO.teacher);
    const student = server(DEMO.student612);
    const [grade] = await student.gradebook.studentGrades({ studentId: DEMO.student612 });
    const sectionId = grade!.section.id;
    const grader = grade!.section.teacherIds.includes(DEMO.teacher)
      ? teacher
      : server(DEMO.principal);
    const input = { sectionId, studentId: DEMO.student612 };
    await expect(
      server(DEMO.parent).gradebook.setFinalGrade({ ...input, percent: 99 }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    // A grading period the school doesn't have is refused, not saved (issue 524).
    await expect(
      grader.gradebook.setFinalGrade({ ...input, gradingPeriodId: "no-such-period", percent: 91 }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await grader.gradebook.setFinalGrade({ ...input, percent: 91 });
    try {
      const shown = await student.gradebook.studentGrades({ studentId: DEMO.student612 });
      expect(shown.find((g) => g.section.id === sectionId)).toMatchObject({ percent: 91 });
      const book = await grader.gradebook.section({ sectionId });
      expect(book.overrides).toEqual({ [DEMO.student612]: 91 });
      expect(book.averages[DEMO.student612]).toBe(grade!.percent);
      const trend = await student.gradebook.trend({ studentId: DEMO.student612 });
      const points = trend.find((s) => s.sectionId === sectionId)?.points ?? [];
      expect(points.length).toBeGreaterThan(1);
      expect(points.every((p) => p.percent === 91)).toBe(true);
    } finally {
      // Later tests compare the seeded school with its snapshots, so the override goes again.
      await grader.gradebook.setFinalGrade({ ...input, percent: null });
    }
    const after = await student.gradebook.studentGrades({ studentId: DEMO.student612 });
    expect(after.find((g) => g.section.id === sectionId)?.percent).toBe(grade!.percent);
    const [principal] = await db.select().from(t.person).where(eq(t.person.id, DEMO.principal));
    const entries = (
      await audit.read(db, { ...principal!, access: [starterAccess("principal")] }, [
        "grade.overridden",
      ])
    ).flatMap((e) =>
      e.action === "grade.overridden" && e.sectionId === sectionId
        ? [{ before: e.before, after: e.after }]
        : [],
    );
    expect(entries).toEqual(
      expect.arrayContaining([
        { before: null, after: 91 },
        { before: 91, after: null },
      ]),
    );
  });

  it("gives a class page only posted results, and never a 0 before anything counts (issue 799)", async () => {
    const teacher = server(DEMO.teacher);
    const student = server(DEMO.student612);
    const studentId = DEMO.student612;
    const [math] = (await teacher.core.sections({})).filter((c) =>
      c.studentIds.includes(studentId),
    );
    const sectionId = math!.id;
    const page = () => student.gradebook.classPage({ studentId, sectionId });
    const nameOf = async (who: typeof teacher) => {
      const { person } = await who.core.me();
      return `${person.givenName} ${person.familyName}`;
    };
    const author = await nameOf(teacher);
    const before = await page();
    expect(before.scores.length).toBeGreaterThan(0);
    const { lineItem } = before.scores[0]!;
    const assignmentId = lineItem.id;
    // Later tests compare the seeded school with its snapshots, so the row goes back exactly.
    const { schoolDb, schoolSchema: t } = await import("./db/index.ts");
    const db = schoolDb(seedUrl);
    const cell = and(eq(t.result.lineItemId, assignmentId), eq(t.result.studentId, studentId));
    const [seeded] = await db.select().from(t.result).where(cell);
    await teacher.assignments.grade({ assignmentId, studentId, score: 1, comment: "See me" });
    try {
      expect((await page()).scores).toContainEqual(
        expect.objectContaining({ score: 1, comment: { text: "See me", by: author } }),
      );
      // The comment stays its writer's when someone else changes only the score; new words are theirs.
      const office = server(DEMO.principal);
      const commentNow = async () =>
        (await page()).scores.find((s) => s.lineItem.id === assignmentId)?.comment;
      await office.assignments.grade({ assignmentId, studentId, score: 2, comment: "See me" });
      expect(await commentNow()).toEqual({ text: "See me", by: author });
      await office.assignments.grade({ assignmentId, studentId, score: 2, comment: "Well done" });
      expect(await commentNow()).toEqual({ text: "Well done", by: await nameOf(office) });
      // An older or imported comment has no known writer, so the page names nobody.
      await db.update(t.result).set({ commentBy: null }).where(cell);
      expect(await commentNow()).toEqual({ text: "Well done", by: null });
      await teacher.assignments.grade({ assignmentId, studentId, score: 1, comment: "See me" });
      // Held: neither the score nor the comment shows, and the grade is worked out without it.
      await teacher.assignments.setPosted({ assignmentId, posted: false });
      const held = await page();
      expect(held.scores.map((s) => s.lineItem.id)).not.toContain(assignmentId);
      // The gradebook tells the class's staff which work that is (issue 918).
      const heldWork = async () => (await teacher.gradebook.section({ sectionId })).held;
      expect(await heldWork()).toEqual([assignmentId]);
      expect(JSON.stringify(held)).not.toContain("See me");
      const [grade] = (await student.gradebook.studentGrades({ studentId })).filter(
        (g) => g.section.id === sectionId,
      );
      expect(held.percent).toBe(grade!.percent);
      // Missing work shows even while held, without its comment.
      await teacher.assignments.grade({ assignmentId, studentId, score: null, status: "missing" });
      expect((await page()).missing).toContainEqual(
        expect.objectContaining({ comment: null, turnIn: expect.any(String) }),
      );
      // Nothing posted: no grade and no letter, never 0.
      const inClass = and(eq(t.lineItem.sectionId, sectionId), eq(t.lineItem.posted, true));
      const posted = await db.update(t.lineItem).set({ posted: false }).where(inClass).returning();
      try {
        expect(await page()).toMatchObject({ percent: null, letter: null, scores: [] });
      } finally {
        await db
          .update(t.lineItem)
          .set({ posted: true })
          .where(
            inArray(
              t.lineItem.id,
              posted.map((p) => p.id),
            ),
          );
      }
      // The family sees the same page.
      expect(await server(DEMO.parent).gradebook.classPage({ studentId, sectionId })).toEqual(
        await page(),
      );
    } finally {
      await db.update(t.result).set(seeded!).where(cell);
      await teacher.assignments.setPosted({ assignmentId, posted: true });
    }
  });

  it("doesn't offer turning in online once the student has left the class (issue 799)", async () => {
    const { schoolDb, schoolSchema: t } = await import("./db/index.ts");
    const db = schoolDb(seedUrl);
    const studentId = PersonId.parse("student-demo-10");
    const student = server(studentId);
    const sectionId = SectionId.parse("section-55");
    const page = () => student.gradebook.classPage({ studentId, sectionId });
    const missing = (await page()).missing;
    expect(missing.map((m) => m.turnIn)).toContain("online");
    const membership = and(
      eq(t.sectionMember.sectionId, sectionId),
      eq(t.sectionMember.personId, studentId),
    );
    const [seeded] = await db.select().from(t.sectionMember).where(membership);
    await db.update(t.sectionMember).set({ endsOn: "2026-12-01" }).where(membership);
    try {
      const left = (await page()).missing;
      expect(left).toHaveLength(missing.length);
      expect(left.map((m) => m.turnIn)).not.toContain("online");
    } finally {
      await db.update(t.sectionMember).set(seeded!).where(membership);
    }
  });

  it("grades by a class's late and missing rules and drop-lowest counts, and audits changing them", async () => {
    const { schoolDb, schoolSchema: t } = await import("./db/index.ts");
    const audit = await import("./audit.ts");
    const db = schoolDb(seedUrl);
    const teacher = server(DEMO.teacher);
    const [mine] = await teacher.core.sections({});
    const sectionId = mine!.id;
    const book = await teacher.gradebook.section({ sectionId });
    expect(book.rules).toEqual({ latePercentPerDay: 0, missingPercent: 0 });
    const missing = book.results.find((r) => r.status === "missing" && r.score === null);
    if (!missing) throw new Error("The seeded class has no missing work.");
    const rules = await teacher.gradebook.gradingRules({ sectionId });
    const { version, categories } = rules;
    await expect(
      server(DEMO.parent).gradebook.setGradingRules({ ...rules, sectionId }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    try {
      await teacher.gradebook.setGradingRules({
        sectionId,
        latePercentPerDay: 0,
        missingPercent: 100,
        categories: categories.map((c, i) => ({ ...c, dropLowest: i === 0 ? 1 : 0 })),
        version,
        closedRules: rules.closedRules,
      });
      const after = await teacher.gradebook.section({ sectionId });
      expect(after.rules).toEqual({ latePercentPerDay: 0, missingPercent: 100 });
      expect(after.categories.map((c) => c.dropLowest)).toEqual([1, 0, 0]);
      expect(after.averages[missing.studentId]).toBeGreaterThan(
        book.averages[missing.studentId] ?? 0,
      );
    } finally {
      // Later tests compare the seeded school with its snapshots, so the rules go back.
      const now = await teacher.gradebook.gradingRules({ sectionId });
      await teacher.gradebook.setGradingRules({ ...rules, sectionId, version: now.version });
    }
    const [principal] = await db.select().from(t.person).where(eq(t.person.id, DEMO.principal));
    const entries = (
      await audit.read(db, { ...principal!, access: [starterAccess("principal")] }, [
        "gradingRules.changed",
      ])
    ).filter((e) => e.subjectId === sectionId);
    expect(entries.length).toBeGreaterThanOrEqual(2);
  });

  it("lets an import's CSV through the size limit", async () => {
    // A 1.5 MB CSV reaches the handler, which refuses a teacher, instead of the 413 other calls get.
    const csv = "x".repeat(1_500_000);
    const reached = await server(DEMO.teacher)
      .imports.preview({ csv })
      .then(
        () => "ok",
        (e: unknown) => (e instanceof ORPCError ? e.code : String(e)),
      );
    expect(reached).toBe("FORBIDDEN");
    expect((await post("/rpc/core/me", { padding: csv })).status).toBe(413);
  });

  it("each home screen's one call shows what the separate calls do, cut to what it shows (issue 445)", async () => {
    const student = server(DEMO.student612);
    const studentId = DEMO.student612;
    const home = await student.home.student();
    expect(home.todo).toEqual(await student.assignments.todo({ studentId }));
    const announcements = await student.announcements.list({ studentId });
    expect(home.announcements).toEqual(announcements.slice(0, HOME_LIMITS.announcements));
    const recent = (await student.gradebook.studentGrades({ studentId })).flatMap((g) => g.recent);
    expect(recent.length).toBeGreaterThan(HOME_LIMITS.grades);
    expect(home.recentGrades).toHaveLength(HOME_LIMITS.grades);

    const teacher = server(DEMO.teacher);
    const day = await teacher.home.teacher();
    expect(day.meetings.length).toBeGreaterThan(0);
    const toGrade = await teacher.assignments.toGrade();
    expect(day.grading.waiting).toBe(toGrade.reduce((n, g) => n + g.waiting, 0));
    expect(day.grading.oldest?.lineItem.id).toBe(toGrade[0]?.lineItem.id);
    const threads = await teacher.messaging.threads();
    expect(day.messages.flatMap((m) => (m.kind === "family" ? [m.threadId] : []))).toEqual(
      threads.filter((th) => th.unread && !th.archived).map((th) => th.id),
    );
    // The student home is only the student's own.
    const refused = await teacher.home.student().then(
      () => "ok",
      (e: unknown) => (e instanceof ORPCError ? e.code : String(e)),
    );
    expect(refused).toBe("FORBIDDEN");
  });

  it("saves the viewer's language, only one the school offers", async () => {
    const client = server(DEMO.office);
    await client.core.setLanguage({ language: "ar" });
    expect((await client.core.me()).person.language).toBe("ar");

    const { schoolDb, schoolSchema } = await import("./db/index.ts");
    const db = schoolDb(seedUrl);
    await db.update(schoolSchema.school).set({ languages: ["en"] });
    try {
      const refused = await client.core.setLanguage({ language: "ar" }).then(
        () => "ok",
        (e: unknown) => (e instanceof ORPCError ? e.code : String(e)),
      );
      expect(refused).toBe("BAD_REQUEST");
      await client.core.setLanguage({ language: "en" });
    } finally {
      await db.update(schoolSchema.school).set({ languages: ["en", "ar"] });
    }
  });

  it("starts people with the school's quiet hours until they choose their own (issue 759)", async () => {
    const { schoolDb, schoolSchema } = await import("./db/index.ts");
    const db = schoolDb(seedUrl);
    const principal = server(DEMO.principal);
    const [parent, student] = [server(DEMO.parent), server(DEMO.student612)];
    const hours = async (who: typeof parent) => (await who.core.me()).quietHours;
    const night = { kind: "daily", from: "21:00", to: "07:00" } as const;
    const early = { kind: "daily", from: "20:00", to: "06:30" } as const;
    expect(await hours(parent)).toEqual({ kind: "off" });
    try {
      await principal.core.setHours({ quietHours: night });
      expect([await hours(parent), await hours(student)]).toEqual([night, night]);
      await parent.core.setQuietHours({ kind: "off" });
      await principal.core.setHours({ quietHours: early });
      // Turned off is a choice too.
      expect([await hours(parent), await hours(student)]).toEqual([{ kind: "off" }, early]);
      await student.core.setQuietHours(night);
      await principal.core.setHours({ schoolHours: null });
      expect(await hours(student)).toEqual(night);
      const { school } = await principal.core.me();
      expect([school.quietHours, school.schoolHours]).toEqual([early, null]);
      for (const wrong of [
        parent.core.setQuietHours({ ...night, to: "21:00" }),
        principal.core.setHours({ schoolHours: { from: "15:00", to: "08:00" } }),
      ])
        await expect(wrong).rejects.toMatchObject({ code: "BAD_REQUEST" });
    } finally {
      const { school, person } = schoolSchema;
      await db.update(person).set({ quietHours: null });
      await db.update(school).set({
        quietHours: { kind: "off" },
        schoolHours: generateDataset().school.schoolHours,
      });
    }
  });

  it("saves the viewer's single-key shortcuts switch, on by default, for them alone (issue 475)", async () => {
    const office = server(DEMO.office);
    expect((await office.core.me()).enterToSend).toBe(true);
    await office.core.setEnterToSend({ on: false });
    try {
      expect((await office.core.me()).enterToSend).toBe(false);
      expect((await server(DEMO.teacher).core.me()).enterToSend).toBe(true);
    } finally {
      await office.core.setEnterToSend({ on: true });
    }
    expect((await office.core.me()).singleKeyShortcuts).toBe(true);
    await office.core.setSingleKeyShortcuts({ on: false });
    try {
      expect((await office.core.me()).singleKeyShortcuts).toBe(false);
      expect((await server(DEMO.teacher).core.me()).singleKeyShortcuts).toBe(true);
    } finally {
      await office.core.setSingleKeyShortcuts({ on: true });
    }
  });

  describe("gradebook and family grades (issue 129)", () => {
    /**
     * Same answer or same refusal. The order of classes, of IDs inside a class and of a book's
     * results and categories isn't part of the contract; every other list's order is.
     */
    const outcome = (p: Promise<unknown>, unordered = false) =>
      p.then(
        (value) => {
          const v = canon(value);
          return { value: unordered && Array.isArray(v) ? v.toSorted(byKey) : v };
        },
        (e: unknown) => ({ code: e instanceof ORPCError ? e.code : String(e) }),
      );
    const unorderedKeys = ["teacherIds", "studentIds", "teacherNames", "results", "categories"];
    const canon = (v: unknown, key = ""): unknown => {
      if (Array.isArray(v)) {
        const items = v.map((x) => canon(x));
        return unorderedKeys.includes(key) ? items.toSorted(byKey) : items;
      }
      if (!v || typeof v !== "object") return v;
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, canon(x, k)]));
    };
    const byKey = (a: unknown, b: unknown) => JSON.stringify(a).localeCompare(JSON.stringify(b));

    it.each(Object.entries(DEMO).filter(([, id]) => id !== DEMO.newStaff))(
      "grades, trend, to-do, gradebook, glance and to-grade of the seeded school as %s",
      async (_, id) => {
        const got = server(id);
        const me = await got.core.me();
        const [first] = await got.core.sections({});
        const studentIds = me.students.length
          ? me.students.map((s) => s.id)
          : first && !hasRole(me.person, "student")
            ? (await got.core.roster({ sectionId: first.id })).slice(0, 3).map((s) => s.id)
            : [];
        const calls: [(c: ApiClient) => Promise<unknown>, boolean][] = studentIds.flatMap(
          (studentId) => [
            [(c: ApiClient) => c.gradebook.studentGrades({ studentId }), true],
            [
              (c: ApiClient) => c.gradebook.studentGrades({ studentId, gradingPeriodId: "q1" }),
              true,
            ],
            [(c: ApiClient) => c.gradebook.trend({ studentId }), true],
            [(c: ApiClient) => c.assignments.todo({ studentId }), false],
          ],
        );
        if (first)
          calls.push(
            [(c) => c.gradebook.section({ sectionId: first.id }), false],
            [(c) => c.gradebook.section({ sectionId: first.id, gradingPeriodId: "q1" }), false],
            [(c) => c.gradebook.glance({ sectionId: first.id }), false],
          );
        const gotAll = await Promise.all(calls.map(([call, u]) => outcome(call(got), u)));
        expect({ studentIds, answers: gotAll }).toMatchSnapshot("answers");
        expect(await outcome(got.assignments.toGrade())).toMatchSnapshot("to grade");
        // Everyone but Billing and the assistant reads some real grades here, so the comparison isn't of two refusals.
        const graded = JSON.stringify(gotAll).includes('"status":"graded"');
        expect(graded).toBe(id !== DEMO.billing && id !== DEMO.assistant);
      },
    );
  });

  describe("units, syllabus and practice quizzes (issue 299)", () => {
    const code = (p: Promise<unknown>) =>
      p.then(
        () => "ok",
        (e: unknown) => (e instanceof ORPCError ? e.code : String(e)),
      );
    const student = "student-demo-10"; // In the demo teacher's Geometry class.
    const course = async (name: string) =>
      (await server(DEMO.teacher).core.sections({})).find((s) => s.courseName === name)!;

    it("lists the seeded units, practice quizzes and syllabus", async () => {
      const geometry = await course("Geometry");
      for (const who of [DEMO.teacher, DEMO.principal, DEMO.office, student, DEMO.parent]) {
        const got = server(who);
        const sectionId = geometry.id;
        expect(await got.units.list({ sectionId })).toMatchSnapshot(`units as ${who}`);
        expect(await got.units.syllabus({ sectionId })).toMatchSnapshot(`syllabus as ${who}`);
      }
      const [unit] = await server(student).units.list({ sectionId: geometry.id });
      const practice = unit!.items.find((i) => i.kind === "practice");
      if (practice?.kind !== "practice") throw new Error("no practice quiz");
      // Students never get the answer key.
      expect(JSON.stringify(unit)).not.toContain("correct");
      const answers = [
        { kind: "choice" as const, picked: [1] },
        { kind: "trueFalse" as const, value: true },
        { kind: "matching" as const, picked: [0, 1, 2] },
      ];
      const questionIds = practice.shown.map((q) => q.id);
      const call = { id: unit!.id, item: practice.id, questionIds, answers };
      expect(await server(student).units.practice(call)).toMatchSnapshot("practice marked");
      for (const bad of [{ answers: [] }, { questionIds: questionIds.toReversed() }])
        expect(await code(server(student).units.practice({ ...call, ...bad }))).toBe("BAD_REQUEST");
      expect(await code(server(student).units.practice({ ...call, item: "nope" }))).toBe(
        "NOT_FOUND",
      );
      expect(await code(server(DEMO.student612).units.practice(call))).toBe("FORBIDDEN");
    });

    it("lets only the class's teacher and the Principal change units, and moves keep one order", async () => {
      const geometry = await course("Geometry");
      const teacher = server(DEMO.teacher);
      const page = {
        kind: "page" as const,
        title: "Notes",
        body: {
          type: "doc" as const,
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "Measure the" },
                { type: "text", text: "altitude", marks: [{ type: "bold" }] },
                { type: "text", text: "of the triangle." },
              ],
            },
          ],
        },
      };
      const draft = { sectionId: geometry.id, title: "Review", hidden: true, items: [page] };
      for (const who of [student, DEMO.parent, DEMO.office, DEMO.billing])
        expect([who, await code(server(who).units.save(draft))]).toEqual([who, "FORBIDDEN"]);
      const added = await teacher.units.save(draft);
      const extra = await server(DEMO.principal).units.save({ ...draft, title: "Extra" });
      const titles = async (who: string = DEMO.teacher) =>
        (await server(who).units.list({ sectionId: geometry.id })).map((u) => u.title);
      expect((await titles()).slice(-2)).toEqual(["Review", "Extra"]);
      // Hidden units stay with staff.
      expect(await titles(student)).not.toContain("Review");
      const phrase = { query: 'type:document "the altitude of"' };
      expect((await server(student).core.find(phrase)).items).toEqual([]);

      // Many moves at once still leave one unit per place.
      await Promise.all(
        (["up", "down", "up", "down"] as const).map((direction) =>
          teacher.units.move({ id: added.id, direction }),
        ),
      );
      expect((await titles()).toSorted()).toEqual(
        ["Unit 4: Triangles and congruence", "Unit 5: Similarity", "Review", "Extra"].toSorted(),
      );
      const order = async () =>
        (await teacher.units.list({ sectionId: geometry.id })).map((u) => u.id);
      const [a, b, c, d] = await order();
      await teacher.units.move({ id: a!, direction: "up" });
      await teacher.units.move({ id: d!, direction: "down" });
      expect(await order()).toEqual([a, b, c, d]);
      await teacher.units.move({ id: d!, direction: "up" });
      expect(await order()).toEqual([a, b, d, c]);

      await teacher.units.save({
        ...draft,
        id: added.id,
        title: "Final review",
        hidden: false,
        items: [
          { kind: "discussion", discussionId: "disc-geometry-congruent" },
          { ...page, title: "Proof checklist" },
        ],
      });
      expect(await titles(student)).toContain("Final review");
      // The parent has no discussion link. Both readers must land on the same page.
      for (const who of [student, DEMO.parent]) {
        const viewer = server(who);
        const shown = (await viewer.units.list({ sectionId: geometry.id })).find(
          (u) => u.id === added.id,
        )!;
        expect(shown.items[0]?.kind).toBe(who === student ? "discussion" : "page");
        const { anchor } = unitSources(shown).find((row) => row.item.kind === "page")!;
        const result = await viewer.core.find({ query: "type:document Proof checklist" });
        expect(result.items.map((row) => row.href.split("#")[1])).toEqual([anchor]);
        expect((await viewer.core.find(phrase)).items).toMatchObject([
          {
            title: "Proof checklist",
            detail: "Measure the altitude of the triangle.",
            href: result.items[0]!.href,
          },
        ]);
      }
      for (const who of [student, DEMO.office]) {
        expect(await code(server(who).units.move({ id: added.id, direction: "up" }))).toBe(
          "FORBIDDEN",
        );
        expect(await code(server(who).units.delete({ id: added.id }))).toBe("FORBIDDEN");
      }
      const algebra = await course("Algebra I");
      expect(
        await code(teacher.units.save({ ...draft, id: added.id, sectionId: algebra.id })),
      ).toBe("BAD_REQUEST");
      const otherWork = (await teacher.assignments.list({ sectionId: algebra.id })).assignments[0]!
        .assignment.lineItem.id;
      expect(
        await code(
          teacher.units.save({
            ...draft,
            items: [{ kind: "assignment", assignmentId: otherWork }],
          }),
        ),
      ).toBe("BAD_REQUEST");
      await teacher.units.delete({ id: added.id });
      await teacher.units.delete({ id: extra.id });
      expect(await titles()).toEqual(["Unit 4: Triangles and congruence", "Unit 5: Similarity"]);

      const body = { type: "doc" as const, content: [{ type: "paragraph" }] };
      expect(await code(server(student).units.saveSyllabus({ sectionId: geometry.id, body }))).toBe(
        "FORBIDDEN",
      );
      await teacher.units.saveSyllabus({ sectionId: geometry.id, body });
      expect(await server(DEMO.parent).units.syllabus({ sectionId: geometry.id })).toEqual({
        body,
      });
    });

    it("serves a unit's file to whoever reads the unit, and units to students enrolled today", async () => {
      const geometry = await course("Geometry");
      const teacher = server(DEMO.teacher);
      const cookie = await server.cookie(DEMO.teacher);
      const res = await app.fetch(
        new Request("http://localhost/files", {
          method: "POST",
          body: "After the cedar demonstration, plot the triangle.",
          headers: { cookie, "content-type": "text/plain" },
        }),
      );
      const key = z.object({ key: z.string() }).parse(await res.json()).key;
      const download = async (who: string) =>
        (
          await app.fetch(
            new Request(`http://localhost/files/${key}`, {
              headers: { cookie: await server.cookie(who) },
            }),
          )
        ).status;
      const file = { kind: "file" as const, key, name: "notes.txt", type: "text/plain" };
      const draft = {
        sectionId: geometry.id,
        title: "Files",
        hidden: true,
        items: [{ kind: "attachment" as const, attachment: file }],
      };
      const unit = await teacher.units.save(draft);
      const searchFile = (who: string) =>
        server(who).core.find({ query: "type:document cedar demonstration" });
      const found = {
        kind: "FOUND",
        items: [
          { title: "notes.txt", detail: "After the cedar demonstration, plot the triangle." },
        ],
      };
      const absent = { kind: "NOT_FOUND", items: [], next: "refine" };
      expect(await searchFile(DEMO.teacher)).toMatchObject(found);
      expect(await searchFile(student)).toEqual(absent);
      expect(await download(DEMO.teacher)).toBe(200);
      expect(await download(student)).toBe(404);
      await teacher.units.save({ ...draft, id: unit.id, hidden: false });
      expect(await download(student)).toBe(200);
      expect(await download(DEMO.parent)).toBe(200);
      expect(await download(DEMO.student612)).toBe(404);
      expect(await searchFile(student)).toMatchObject(found);
      expect(await searchFile(DEMO.parent)).toMatchObject(found);
      expect(await searchFile(DEMO.student612)).toEqual(absent);

      // A student whose enrolment ended reads the class's units no more.
      const { schoolDb, schoolSchema: t } = await import("./db/index.ts");
      const ended = and(
        eq(t.sectionMember.sectionId, geometry.id),
        eq(t.sectionMember.personId, PersonId.parse(student)),
      );
      const db = schoolDb(seedUrl);
      const [was] = await db.select().from(t.sectionMember).where(ended);
      // Both dates move, since the table checks that an enrolment starts on or before it ends.
      await db
        .update(t.sectionMember)
        .set({ startsOn: "2020-01-01", endsOn: "2020-01-01" })
        .where(ended);
      try {
        expect(await searchFile(student)).toEqual(absent);
        expect(await code(server(student).units.list({ sectionId: geometry.id }))).toBe(
          "FORBIDDEN",
        );
        expect(await download(student)).toBe(404);
      } finally {
        await db
          .update(t.sectionMember)
          .set({ startsOn: was!.startsOn, endsOn: was!.endsOn })
          .where(ended);
        await teacher.units.delete({ id: unit.id });
      }
    });
  });

  describe("rubrics (issue 300)", () => {
    const outcome = (p: Promise<unknown>) =>
      p.catch((e: unknown) => (e instanceof ORPCError ? e.code : String(e)));
    const layla = DEMO.studentHigh; // In the demo teacher's Geometry class; DEMO.parent's child.
    const workOf = async () => {
      const geometry = (await server(DEMO.teacher).core.sections({})).find(
        (s) => s.courseName === "Geometry",
      )!;
      // The seeded rubric is on Geometry's "Graphing" homework, posted, worth 10 points.
      return `${geometry.id}-item-10`;
    };
    const criteria = [
      {
        title: "Accuracy",
        levels: [
          { title: "All", points: 6 },
          { title: "Some", points: 2 },
        ],
      },
      {
        title: "Neatness",
        levels: [
          { title: "Neat", points: 4 },
          { title: "Messy", points: 0 },
        ],
      },
    ];

    it("reads the seeded rubrics", async () => {
      const assignmentId = await workOf();
      for (const who of [
        DEMO.teacher,
        DEMO.principal,
        DEMO.office,
        layla,
        DEMO.parent,
        DEMO.student612,
        DEMO.billing,
      ])
        for (const input of [{ assignmentId }, { assignmentId, studentId: layla }])
          expect(await outcome(server(who).rubrics.get(input))).toMatchSnapshot(
            `${who} reads ${input.studentId ? "Layla's" : "the"} rubric`,
          );
      expect((await server(layla).rubrics.get({ assignmentId })).rubric?.criteria).toHaveLength(3);
    });

    it("holds picks until posted, and drops those a new rubric no longer fits", async () => {
      const assignmentId = await workOf();
      const teacher = server(DEMO.teacher);
      const seeded = (await teacher.rubrics.get({ assignmentId })).rubric!;
      const assess = (picks: (number | null)[]) =>
        teacher.rubrics.assess({ assignmentId, studentId: layla, picks });
      const picksFor = async (who: string) =>
        (await server(who).rubrics.get({ assignmentId, studentId: layla })).picks;
      try {
        expect(await assess([0, 1, null])).toEqual([0, 1, null]);
        for (const who of [DEMO.teacher, layla, DEMO.parent])
          expect([who, await picksFor(who)]).toEqual([who, [0, 1, null]]);
        await teacher.assignments.setPosted({ assignmentId, posted: false });
        for (const who of [layla, DEMO.parent])
          expect([who, await picksFor(who)]).toEqual([who, null]);
        expect(await picksFor(DEMO.teacher)).toEqual([0, 1, null]);
        await teacher.assignments.setPosted({ assignmentId, posted: true });

        // Picks must name one level of each criterion.
        for (const bad of [
          [0, 1],
          [0, 1, 3],
          [0, 1, null, 0],
        ])
          expect([bad, await outcome(assess(bad))]).toEqual([bad, "BAD_REQUEST"]);
        await assess([2, 2, 2]);
        expect(await teacher.rubrics.save({ assignmentId, criteria })).toMatchObject({
          assignmentId,
          criteria,
        });
        const { assignment } = await teacher.assignments.get({ assignmentId });
        expect(assignment.lineItem.pointsPossible).toBe(10);
        expect(await picksFor(DEMO.teacher)).toBeNull();

        // No criteria removes the rubric, and its picks with it.
        await assess([0, 1]);
        expect(await teacher.rubrics.save({ assignmentId, criteria: [] })).toBeNull();
        expect(await teacher.rubrics.get({ assignmentId, studentId: layla })).toEqual({
          rubric: null,
          picks: null,
        });
        expect(await outcome(assess([0, 1]))).toBe("NOT_FOUND");
        const nothing = criteria.map((c) => ({
          ...c,
          levels: c.levels.map((l) => ({ ...l, points: 0 })),
        }));
        expect(await outcome(teacher.rubrics.save({ assignmentId, criteria: nothing }))).toBe(
          "BAD_REQUEST",
        );
      } finally {
        // Later tests compare the seeded school with its snapshots.
        await teacher.assignments.setPosted({ assignmentId, posted: true });
        await server(DEMO.principal).rubrics.save({ ...seeded, version: undefined });
        const { schoolDb, schoolSchema: t } = await import("./db/index.ts");
        await schoolDb(seedUrl)
          .delete(t.rubricPicks)
          .where(eq(t.rubricPicks.lineItemId, assignmentId));
      }
    });

    it("lets only the class's graders change rubrics, never on quizzes or closed periods", async () => {
      const assignmentId = await workOf();
      const save = { assignmentId, criteria };
      for (const who of [layla, DEMO.parent, DEMO.office, DEMO.billing]) {
        expect([who, await outcome(server(who).rubrics.save(save))]).toEqual([who, "FORBIDDEN"]);
        expect([
          who,
          await outcome(server(who).rubrics.assess({ assignmentId, studentId: layla, picks: [] })),
        ]).toEqual([who, "FORBIDDEN"]);
      }
      // Not in the class: nothing to assess.
      expect(
        await outcome(
          server(DEMO.teacher).rubrics.assess({
            assignmentId,
            studentId: DEMO.student612,
            picks: [0, 0, 0],
          }),
        ),
      ).toBe("NOT_FOUND");
      expect(await outcome(server(DEMO.teacher).rubrics.get({ assignmentId: "nope" }))).toBe(
        "NOT_FOUND",
      );

      const { schoolDb, schoolSchema: t } = await import("./db/index.ts");
      const db = schoolDb(seedUrl);
      // The seed has neither a quiz (quizzes reach the server in issue 302) nor work in the closed
      // Quarter 1, so this assignment plays each in turn and is put back after.
      const item = eq(t.lineItem.id, assignmentId);
      const [was] = await db.select().from(t.lineItem).where(item);
      const before = (await server(DEMO.principal).rubrics.get({ assignmentId })).rubric;
      try {
        await db.update(t.lineItem).set({ submission: "quiz" }).where(item);
        expect(await outcome(server(DEMO.principal).rubrics.save({ ...save, assignmentId }))).toBe(
          "BAD_REQUEST",
        );
        await db.update(t.lineItem).set({ submission: was!.submission }).where(item);

        // Quarter 1 ended on 2026-10-23: its points stay, and so does the rubric.
        await db.update(t.lineItem).set({ gradingPeriodId: "q1", pointsPossible: 50 }).where(item);
        expect(await outcome(server(DEMO.teacher).rubrics.save({ ...save, assignmentId }))).toBe(
          "FORBIDDEN",
        );
        const [after] = await db.select().from(t.lineItem).where(item);
        expect(after!.pointsPossible).toBe(50);
        expect((await server(DEMO.principal).rubrics.get({ assignmentId })).rubric).toEqual(before);
      } finally {
        await db
          .update(t.lineItem)
          .set({
            submission: was!.submission,
            gradingPeriodId: was!.gradingPeriodId,
            pointsPossible: was!.pointsPossible,
          })
          .where(item);
      }
    });
  });

  describe("assignments (issue 128)", () => {
    const code = (p: Promise<unknown>) =>
      p.then(
        () => "ok",
        (e: unknown) => (e instanceof ORPCError ? e.code : String(e)),
      );
    const student = DEMO.student612;
    const upload = async (who: string, body = "hello") => {
      const cookie = await server.cookie(who);
      const res = await app.fetch(
        new Request("http://localhost/files", {
          method: "POST",
          body,
          headers: { cookie, "content-type": "text/plain" },
        }),
      );
      return z.object({ key: z.string() }).parse(await res.json()).key;
    };
    const download = async (who: string, key: string) => {
      const cookie = await server.cookie(who);
      return (
        await app.fetch(new Request(`http://localhost/files/${key}`, { headers: { cookie } }))
      ).status;
    };

    it("lists a class's seeded work", async () => {
      const [section] = await server(DEMO.teacher).core.sections({});
      expect(
        await server(DEMO.teacher).assignments.list({ sectionId: section!.id }),
      ).toMatchSnapshot();
    });

    it("gives one student their own due date for the queue, their page and late marking (issue 197)", async () => {
      const teacher = server(DEMO.teacher);
      const section = (await teacher.core.sections({})).find((s) =>
        s.studentIds.includes(student),
      )!;
      const { categories } = await teacher.assignments.list({ sectionId: section.id });
      // Work in a closed quarter is for the people the school picks (issue 893).
      const { assignments } = server(DEMO.principal);
      const { lineItem } = await assignments.save({
        sectionId: section.id,
        categoryId: categories[0]!.id,
        title: "Long overdue",
        kind: "homework",
        description: "",
        dueAt: "2020-01-01T23:59:00",
        pointsPossible: 10,
        submission: "online",
        attachments: [],
      });
      const assignmentId = lineItem.id;
      // Due before Quarter 1 starts, so it belongs to Quarter 1, not the last period (issue 524).
      expect(lineItem.gradingPeriodId).toBe("q1");
      const own = "2099-01-01T23:59:00";
      await expect(
        server(student).assignments.setDueDate({ assignmentId, studentId: student, dueAt: own }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(
        await assignments.setDueDate({ assignmentId, studentId: student, dueAt: own }),
      ).toEqual({
        dueAt: own,
      });
      const { entries } = await teacher.assignments.queue({ assignmentId });
      expect(entries.find((e) => e.student.id === student)?.dueAt).toBe(own);
      expect(entries.find((e) => e.student.id !== student)?.dueAt).toBe(lineItem.dueAt);
      expect(
        (await server(student).assignments.get({ assignmentId })).assignment.lineItem.dueAt,
      ).toBe(own);
      const handIn = await server(student).assignments.submit({
        assignmentId,
        text: "a",
        attachments: [],
      });
      expect(handIn.result.status).toBe("submitted");
      // The gradebook counts the late penalty from the same date (issue 265).
      const book = await teacher.gradebook.section({
        sectionId: section.id,
        gradingPeriodId: "q1",
      });
      expect(book.dueDates).toContainEqual({
        lineItemId: assignmentId,
        studentId: student,
        dueAt: own,
      });

      expect(
        await assignments.setDueDate({ assignmentId, studentId: student, dueAt: null }),
      ).toEqual({ dueAt: lineItem.dueAt });
      const again = await server(student).assignments.submit({
        assignmentId,
        text: "b",
        attachments: [],
      });
      expect(again.result.status).toBe("late");

      // Each change feeds the late penalty, so it is audited (issue 152).
      const { schoolDb, schoolSchema: t } = await import("./db/index.ts");
      const audit = await import("./audit.ts");
      const db = schoolDb(seedUrl);
      const [principal] = await db.select().from(t.person).where(eq(t.person.id, DEMO.principal));
      const logged = (
        await audit.read(db, { ...principal!, access: [starterAccess("principal")] }, [
          "dueDate.changed",
        ])
      ).filter((e) => e.action === "dueDate.changed" && e.assignmentId === assignmentId);
      expect(logged).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ subjectId: student, before: null, after: own }),
          expect.objectContaining({ subjectId: student, before: own, after: null }),
        ]),
      );
    });

    it("counts a teacher's final grade in the class at a glance (issue 309)", async () => {
      const [section] = await server(DEMO.teacher).core.sections({});
      const sectionId = section!.id;
      const before = await server(DEMO.teacher).gradebook.glance({ sectionId });
      // A student doing fine, given a failing final grade: flagged, and counted at the lowest letter.
      const fine = section!.studentIds.find(
        (id) => !before.struggling.some((s) => s.student.id === id),
      )!;
      const final = { sectionId, studentId: fine };
      await server(DEMO.teacher).gradebook.setFinalGrade({ ...final, percent: 10 });
      const after = await server(DEMO.teacher).gradebook.glance({ sectionId });
      expect(after.struggling.find((s) => s.student.id === fine)?.percent).toBe(10);
      expect(after.distribution.at(-1)!.count).toBe(before.distribution.at(-1)!.count + 1);
      // Later tests compare grades with their snapshots, so take it back.
      await server(DEMO.teacher).gradebook.setFinalGrade({ ...final, percent: null });
    });

    it("hides scheduled work from families until its day, and copies work to another class (issue 198)", async () => {
      const teacher = server(DEMO.teacher);
      const sections = await teacher.core.sections({});
      const section = sections.find((s) => s.studentIds.includes(student))!;
      const { categories } = await teacher.assignments.list({ sectionId: section.id });
      const draft = {
        sectionId: section.id,
        categoryId: categories[0]!.id,
        title: "Next week",
        kind: "homework" as const,
        description: "",
        dueAt: "2099-01-01T23:59:00",
        pointsPossible: 10,
        submission: "online" as const,
        attachments: [],
        assignedAt: "2099-01-01T00:00:00",
      };
      const { lineItem } = await teacher.assignments.save(draft);
      const assignmentId = lineItem.id;
      expect(lineItem.assignedAt).toBe(draft.assignedAt);
      for (const who of [student, DEMO.parent]) {
        expect(await code(server(who).assignments.get({ assignmentId, studentId: student }))).toBe(
          "NOT_FOUND",
        );
        const todo = await server(who).assignments.todo({ studentId: student });
        expect(todo.map((t) => t.lineItem.id)).not.toContain(assignmentId);
      }
      expect(
        await code(
          server(student).assignments.submit({ assignmentId, text: "a", attachments: [] }),
        ),
      ).toBe("NOT_FOUND");
      await teacher.assignments.grade({ assignmentId, studentId: student, score: 5 });
      await teacher.assignments.setPosted({ assignmentId, posted: true });
      const grades = await server(student).gradebook.studentGrades({ studentId: student });
      expect(grades.flatMap((g) => g.recent.map((r) => r.lineItem.id))).not.toContain(assignmentId);

      const shown = await teacher.assignments.save({
        ...draft,
        id: assignmentId,
        assignedAt: null,
      });
      expect(shown.lineItem.assignedAt.slice(0, 10) < "2099-01-01").toBe(true);
      expect(await code(server(student).assignments.get({ assignmentId }))).toBe("ok");

      await teacher.assignments.setDueDate({
        assignmentId,
        studentId: student,
        dueAt: "2099-02-01T23:59:00",
      });
      const other = sections.find((s) => s.id !== section.id)!;
      const copy = await teacher.assignments.copy({ assignmentId, sectionId: other.id });
      expect(copy).toMatchObject({ posted: false, submission: "online" });
      expect(copy.lineItem).toMatchObject({ sectionId: other.id, title: "Next week" });
      const { entries } = await teacher.assignments.queue({ assignmentId: copy.lineItem.id });
      expect(entries.every((e) => e.dueAt === draft.dueAt && !e.result)).toBe(true);
      const notMine = (await server(DEMO.principal).core.sections({})).find(
        (s) => !s.teacherIds.includes(DEMO.teacher),
      )!;
      expect(await code(teacher.assignments.copy({ assignmentId, sectionId: notMine.id }))).toBe(
        "FORBIDDEN",
      );
    });

    it("creates, hands in, grades on one screen, holds and posts, with file access per record", async () => {
      const teacher = server(DEMO.teacher);
      const section = (await teacher.core.sections({})).find((s) =>
        s.studentIds.includes(student),
      )!;
      const { categories } = await teacher.assignments.list({ sectionId: section.id });
      const sheet = await upload(DEMO.teacher);
      const created = await teacher.assignments.save({
        sectionId: section.id,
        categoryId: categories[0]!.id,
        title: "Fractions practice",
        kind: "homework",
        description: "Do page 12.",
        dueAt: "2099-01-10T23:59:00",
        pointsPossible: 20,
        submission: "online",
        attachments: [{ kind: "file", key: sheet, name: "sheet.txt", type: "text/plain" }],
      });
      const assignmentId = created.lineItem.id;
      expect(created).toMatchObject({ posted: false, lineItem: { source: "assignments" } });
      expect(
        (await teacher.assignments.list({ sectionId: section.id })).assignments.map(
          (a) => a.assignment.lineItem.id,
        ),
      ).toContain(assignmentId);

      const work = await upload(student, "Graph the cedar seedling heights.");
      const handIn = await server(student).assignments.submit({
        assignmentId,
        text: "My answers",
        attachments: [{ kind: "file", key: work, name: "answers.txt", type: "text/plain" }],
      });
      expect(handIn.result.status).toBe("submitted");
      expect(await download(student, sheet)).toBe(200);
      expect(await download(DEMO.teacher, work)).toBe(200);
      expect(await download(DEMO.billing, work)).toBe(404);
      const classmate = section.studentIds.find((id) => id !== student)!;
      expect(await download(classmate, work)).toBe(404);
      const input = { query: "type:document cedar seedling" };
      const byName = { query: "type:document answers.txt" };
      expect((await teacher.core.find(byName)).items.map((item) => item.id)).toContain(
        "attachment:" + work,
      );
      expect((await server(classmate).core.find(byName)).items).toEqual([]);
      const recent = [{ kind: "document", id: "attachment:" + work }] as const;
      expect((await teacher.core.find(input)).items).toMatchObject([
        {
          title: "answers.txt",
          detail: "Graph the cedar seedling heights.",
          href: "/work/" + assignmentId + "?student=" + student,
        },
      ]);
      expect(
        (await server(student).core.find({ query: "", recent: [...recent] })).items.map(
          (item) => item.id,
        ),
      ).toEqual([recent[0].id]);
      expect((await server(classmate).core.find(input)).items).toEqual([]);
      expect((await server(classmate).core.find({ query: "", recent: [...recent] })).items).toEqual(
        [],
      );
      // A former teacher, left with no role, downloads nothing (issue 284).
      const principal = server(DEMO.principal);
      await principal.core.setTeacher({ personId: DEMO.teacher, teacher: false });
      expect(await download(DEMO.teacher, sheet)).toBe(404);
      await principal.core.setTeacher({ personId: DEMO.teacher, teacher: true });

      const queue = await teacher.assignments.queue({ assignmentId });
      expect(queue.entries.find((e) => e.student.id === student)?.submission?.text).toBe(
        "My answers",
      );
      await teacher.assignments.grade({
        assignmentId,
        studentId: student,
        score: 18,
        comment: "Good work",
      });
      expect((await server(student).assignments.get({ assignmentId })).result).toMatchObject({
        score: null,
        status: "submitted",
      });
      await teacher.assignments.setPosted({ assignmentId, posted: true });
      expect((await server(student).assignments.get({ assignmentId })).result).toMatchObject({
        score: 18,
        status: "graded",
        comment: "Good work",
      });

      await teacher.assignments.save({
        id: assignmentId,
        sectionId: section.id,
        categoryId: categories[0]!.id,
        title: "Fractions, part 2",
        kind: "homework",
        description: "",
        dueAt: "2099-01-10T23:59:00",
        pointsPossible: 25,
        submission: "paper",
        attachments: [],
      });
      const after = await server(student).assignments.get({ assignmentId });
      expect(after.assignment).toMatchObject({
        posted: true,
        submission: "paper",
        lineItem: { title: "Fractions, part 2", pointsPossible: 25 },
      });
      expect(
        await code(server(student).assignments.submit({ assignmentId, text: "", attachments: [] })),
      ).toBe("BAD_REQUEST");
      expect(
        await code(
          server(DEMO.office).assignments.grade({ assignmentId, studentId: student, score: 1 }),
        ),
      ).toBe("FORBIDDEN");
      expect(await code(server(student).assignments.queue({ assignmentId }))).toBe("FORBIDDEN");
      expect(
        await code(server(DEMO.billing).assignments.get({ assignmentId, studentId: student })),
      ).toBe("FORBIDDEN");
    });
  });

  it("families see a grade only once posted, and every score change is audited (issue 129)", async () => {
    const teacher = server(DEMO.teacher);
    const student = DEMO.student612;
    const section = (await teacher.core.sections({})).find((x) => x.studentIds.includes(student));
    expect(section).toBeDefined();
    const { today } = await teacher.core.me();
    const { categories } = await teacher.assignments.list({ sectionId: section!.id });
    const created = await teacher.assignments.save({
      sectionId: section!.id,
      categoryId: categories[0]!.id,
      title: "Held quiz",
      kind: "quiz",
      description: "",
      dueAt: `${today}T08:00:00`,
      pointsPossible: 10,
      submission: "paper",
      attachments: [],
    });
    const lineItemId = created.lineItem.id;
    // New work is on the student's to-do list before anyone hands it in or grades it.
    const fresh = await server(student).assignments.todo({ studentId: student });
    expect(fresh.find((x) => x.lineItem.id === lineItemId)).toMatchObject({
      result: null,
      state: "dueToday",
    });
    await teacher.gradebook.setResult({ lineItemId, studentId: student, score: 3 });
    await teacher.gradebook.setResult({ lineItemId, studentId: student, score: 4 });
    const recentIds = async (who: string) =>
      (await server(who).gradebook.studentGrades({ studentId: student }))
        .find((g) => g.section.id === section!.id)!
        .recent.map((r) => r.lineItem.id);
    // Held: the teacher sees it, the student does not, nor in the trend.
    expect(await recentIds(DEMO.teacher)).toContain(lineItemId);
    expect(await recentIds(student)).not.toContain(lineItemId);
    const todo = await server(student).assignments.todo({ studentId: student });
    expect(todo.find((x) => x.lineItem.id === lineItemId)?.result).toMatchObject({ score: null });
    await teacher.assignments.setPosted({ assignmentId: lineItemId, posted: true });
    expect(await recentIds(student)).toContain(lineItemId);
    // The gradebook's book, the student's grade and the queue all read one result.
    const book = await teacher.gradebook.section({ sectionId: section!.id });
    expect(book.results.find((r) => r.lineItemId === lineItemId)).toMatchObject({
      studentId: student,
      score: 4,
      status: "graded",
    });
    // Missing counts as zero, excused drops out.
    await teacher.gradebook.setResult({
      lineItemId,
      studentId: student,
      score: null,
      status: "missing",
    });
    const missing = (await server(student).gradebook.studentGrades({ studentId: student })).find(
      (g) => g.section.id === section!.id,
    )!;
    expect(missing.missingCount).toBeGreaterThan(0);
    await teacher.gradebook.setResult({
      lineItemId,
      studentId: student,
      score: null,
      status: "excused",
    });

    const { schoolDb, schoolSchema } = await import("./db/index.ts");
    const db = schoolDb(seedUrl);
    const entries = await db
      .select()
      .from(schoolSchema.auditEntry)
      .where(eq(schoolSchema.auditEntry.action, "grade.changed"));
    const mine = entries
      .filter((e) => (e.details as { assignmentId?: string }).assignmentId === lineItemId)
      .map((e) => [e.actorId, e.subjectId, e.details]);
    // Score and status changes are both audited (issue 129: late, missing and excused count too).
    const graded = { before: null, after: "graded" };
    expect(mine).toEqual(
      expect.arrayContaining([
        [
          DEMO.teacher,
          student,
          { assignmentId: lineItemId, before: null, after: 3, status: graded },
        ],
        [DEMO.teacher, student, { assignmentId: lineItemId, before: 3, after: 4 }],
        [
          DEMO.teacher,
          student,
          {
            assignmentId: lineItemId,
            before: 4,
            after: null,
            status: { before: "graded", after: "missing" },
          },
        ],
        [
          DEMO.teacher,
          student,
          {
            assignmentId: lineItemId,
            before: null,
            after: null,
            status: { before: "missing", after: "excused" },
          },
        ],
      ]),
    );
    expect(mine).toHaveLength(4);
  });

  // Last in the file: the graded discussion these add is Geometry work the parity cases above compare.
  describe("discussions (issue 301)", () => {
    const outcome = (p: Promise<unknown>) =>
      p.catch((e: unknown) => (e instanceof ORPCError ? e.code : String(e)));
    const layla = DEMO.studentHigh; // In Geometry; DEMO.parent's child. Hasn't answered its graded discussion.
    const course = async (name: string) =>
      (await server(DEMO.principal).core.sections({})).find((s) => s.courseName === name)!;
    const text = (words: number) => ({
      type: "doc" as const,
      content: [{ type: "paragraph", content: [{ type: "text", text: "word ".repeat(words) }] }],
    });

    it("lists and opens the seeded discussions, and units link them", async () => {
      const [geometry, algebra] = [await course("Geometry"), await course("Algebra I")];
      const viewers = [
        DEMO.teacher,
        DEMO.principal,
        DEMO.office,
        DEMO.parent,
        DEMO.billing,
        layla,
        geometry.studentIds.find((id) => id !== layla)!,
        algebra.studentIds[0]!,
      ];
      for (const sectionId of [geometry.id, algebra.id]) {
        const [discussion] = await server(DEMO.teacher).discussions.list({ sectionId });
        for (const who of viewers) {
          const got = server(who);
          const same = async (what: string, call: (c: ApiClient) => Promise<unknown>) =>
            expect(await outcome(call(got))).toMatchSnapshot(`${what} as ${who}`);
          await same("list", (c) => c.discussions.list({ sectionId }));
          await same("get", (c) => c.discussions.get({ id: discussion!.id }));
          // A unit's discussion link shows to people who may open the discussion; parents get none.
          await same("units", (c) => c.units.list({ sectionId }));
        }
      }
    });

    it("refuses students whose enrolment ended", async () => {
      const geometry = await course("Geometry");
      const [discussion] = await server(DEMO.teacher).discussions.list({ sectionId: geometry.id });
      const { schoolDb, schoolSchema: t } = await import("./db/index.ts");
      const ended = and(
        eq(t.sectionMember.sectionId, geometry.id),
        eq(t.sectionMember.personId, layla),
      );
      const db = schoolDb(seedUrl);
      const [was] = await db.select().from(t.sectionMember).where(ended);
      // Both dates move, since the table checks that an enrolment starts on or before it ends.
      await db
        .update(t.sectionMember)
        .set({ startsOn: "2020-01-01", endsOn: "2020-01-01" })
        .where(ended);
      try {
        const student = server(layla);
        expect(await outcome(student.discussions.list({ sectionId: geometry.id }))).toBe(
          "FORBIDDEN",
        );
        expect(await outcome(student.discussions.get({ id: discussion!.id }))).toBe("FORBIDDEN");
        const answer = { id: discussion!.id, body: text(100), attachments: [] };
        expect(await outcome(student.discussions.reply(answer))).toBe("FORBIDDEN");
      } finally {
        await db
          .update(t.sectionMember)
          .set({ startsOn: was!.startsOn, endsOn: was!.endsOn })
          .where(ended);
      }
    });

    it("starts a graded discussion whose answers hand it in, and checks what a reply links", async () => {
      const geometry = await course("Geometry");
      const teacher = server(DEMO.teacher);
      const { categories } = await teacher.gradebook.section({ sectionId: geometry.id });
      const draft = {
        sectionId: geometry.id,
        title: "Angles at home",
        prompt: text(5),
        minWords: 3,
        postFirst: true,
        graded: { categoryId: categories[0]!.id, pointsPossible: 5, dueAt: "2030-01-01T23:59:00" },
      };
      expect(
        await outcome(
          teacher.discussions.create({ ...draft, graded: { ...draft.graded, categoryId: "nope" } }),
        ),
      ).toBe("BAD_REQUEST");
      const discussion = await teacher.discussions.create(draft);
      const assignmentId = discussion.assignmentId!;
      const work = await teacher.assignments.get({ assignmentId });
      expect([work.assignment.submission, work.assignment.posted]).toEqual(["discussion", true]);

      // Files follow the stored-file rules: allowed types, at most 10 MB.
      const answer = { id: discussion.id, body: text(4), attachments: [] };
      for (const file of [
        { name: "run.exe", size: 10, mimeType: "application/x-msdownload" },
        { name: "big.pdf", size: 11 * 1024 * 1024, mimeType: "application/pdf" },
      ])
        expect(
          await outcome(server(layla).discussions.reply({ ...answer, attachments: [file] })),
        ).toBe("BAD_REQUEST");
      const file = { name: "angles.png", size: 1000, mimeType: "image/png" };
      const reply = await server(layla).discussions.reply({ ...answer, attachments: [file] });
      expect(reply.attachments).toEqual([file]);
      const handedIn = await teacher.assignments.get({ assignmentId, studentId: layla });
      expect(handedIn.submission?.text.trim()).toBe("word word word word");
      expect(handedIn.result?.status).toBe("submitted");
      // A teacher's reply hands nothing in.
      await teacher.discussions.reply({ ...answer, parentId: reply.id });
      expect((await server(layla).discussions.get({ id: discussion.id })).replies).toHaveLength(2);

      // A unit links only its own class's discussions.
      const algebra = await course("Algebra I");
      const [other] = await teacher.discussions.list({ sectionId: algebra.id });
      const link = (discussionId: string) => ({
        sectionId: geometry.id,
        title: "Talk",
        hidden: false,
        items: [{ kind: "discussion" as const, discussionId }],
      });
      expect(await outcome(teacher.units.save(link(other!.id)))).toBe("BAD_REQUEST");
      const unit = await teacher.units.save(link(discussion.id));
      const items = async (who: string) =>
        (await server(who).units.list({ sectionId: geometry.id })).find((u) => u.id === unit.id)!
          .items;
      expect(await items(layla)).toEqual([
        { kind: "discussion", discussionId: discussion.id, title: "Angles at home" },
      ]);
      expect(await items(DEMO.parent)).toEqual([]);
      await teacher.units.delete({ id: unit.id });
    });
  });

  describe("quizzes (issue 302)", () => {
    const outcome = (p: Promise<unknown>) =>
      p.catch((e: unknown) => (e instanceof ORPCError ? e.code : String(e)));
    const layla = DEMO.studentHigh; // In Geometry; DEMO.parent's child.
    const course = async (name: string) =>
      (await server(DEMO.principal).core.sections({})).find((s) => s.courseName === name)!;
    /** The clock `minutes` after the fake school's now. */
    const at = (minutes: number) => new Date(Date.parse(FAKE_SCHOOL_NOW) + minutes * 60_000);

    it("reads the seeded quizzes, and never shows families the answers", async () => {
      const geometry = await course("Geometry");
      const assignmentId = `${geometry.id}-quiz-1`;
      const viewers = [
        DEMO.teacher,
        DEMO.principal,
        DEMO.office,
        DEMO.parent,
        DEMO.billing,
        layla,
        geometry.studentIds.find((id) => id !== layla)!,
        (await course("Algebra I")).studentIds[0]!,
      ];
      for (const who of viewers) {
        const got = server(who);
        const same = async (what: string, call: (c: ApiClient) => Promise<unknown>) =>
          expect(await outcome(call(got))).toMatchSnapshot(`${what} as ${who}`);
        await same("get", (c) => c.quizzes.get({ assignmentId }));
        await same("take", (c) => c.quizzes.take({ assignmentId }));
        await same("take Layla's", (c) => c.quizzes.take({ assignmentId, studentId: layla }));
        await same("stats", (c) => c.quizzes.stats({ assignmentId }));
      }
      for (const who of [layla, DEMO.parent]) {
        const seen = JSON.stringify(
          await server(who).quizzes.take({ assignmentId, studentId: layla }),
        );
        expect(seen).not.toContain("prompt");
        expect(seen).not.toContain("hypotenuse");
      }
      // Other work isn't a quiz.
      const [homework] = (await server(DEMO.teacher).gradebook.section({ sectionId: geometry.id }))
        .lineItems;
      expect(await outcome(server(DEMO.teacher).quizzes.get({ assignmentId: homework!.id }))).toBe(
        "NOT_FOUND",
      );
    });

    it("starts one attempt at a time and keeps it, with codes, limits, accommodations, the log and marks", async () => {
      const { setNow } = await import("./clock.ts");
      const [geometry, algebra] = [await course("Geometry"), await course("Algebra I")];
      const other = geometry.studentIds.find((id) => id !== layla)!;
      const teacher = server(DEMO.teacher);
      const { categories } = await teacher.gradebook.section({ sectionId: geometry.id });
      const work = await teacher.assignments.save({
        sectionId: geometry.id,
        categoryId: categories[0]!.id,
        title: "Angles check",
        kind: "quiz",
        description: "",
        dueAt: "2030-01-01T23:59:00",
        pointsPossible: 1,
        submission: "quiz",
        attachments: [],
      });
      const assignmentId = work.lineItem.id;
      await teacher.assignments.setPosted({ assignmentId, posted: true });
      const draft = {
        assignmentId,
        questions: [
          {
            kind: "trueFalse" as const,
            id: "tf",
            prompt: "A right angle is 90.",
            points: 2,
            correct: true,
          },
          { kind: "essay" as const, id: "why", prompt: "Why?", points: 3 },
        ],
        attempts: 1,
        timeLimit: 10,
        accessCode: "Tri",
        accommodations: [
          { studentId: layla, extraMinutes: 5, extraAttempts: 1, dueAt: null },
          // A due date already past, so the other student's hand-in is late.
          { studentId: other, extraMinutes: 0, extraAttempts: 0, dueAt: "2026-12-01T23:59" },
        ],
      };
      const stranger = algebra.studentIds.find((id) => !geometry.studentIds.includes(id))!;
      const outsider = { studentId: stranger, extraMinutes: 1, extraAttempts: 0, dueAt: null };
      expect(await outcome(teacher.quizzes.save({ ...draft, accommodations: [outsider] }))).toBe(
        "BAD_REQUEST",
      );
      for (const who of [DEMO.office, layla, DEMO.parent])
        expect([who, await outcome(server(who).quizzes.save(draft))]).toEqual([who, "FORBIDDEN"]);
      await teacher.quizzes.save(draft);
      expect(
        (await teacher.assignments.get({ assignmentId })).assignment.lineItem.pointsPossible,
      ).toBe(5);

      const student = server(layla);
      // Only Layla's own accommodations reach her.
      const before = await student.quizzes.take({ assignmentId });
      expect([before.attemptsAllowed, before.timeLimit, before.needsCode]).toEqual([2, 15, true]);
      expect(JSON.stringify(before)).not.toContain(other);
      expect(await outcome(student.quizzes.start({ assignmentId }))).toBe("BAD_REQUEST");
      expect(await outcome(student.quizzes.start({ assignmentId, accessCode: "nope" }))).toBe(
        "BAD_REQUEST",
      );
      expect(await outcome(student.quizzes.submit({ assignmentId, answers: [] }))).toBe(
        "BAD_REQUEST",
      );
      const answers = [
        { kind: "trueFalse" as const, value: true },
        { kind: "essay" as const, text: "Because." },
      ];
      try {
        // Two starts at once make one attempt, which lives in the database.
        const [a, b] = await Promise.all([
          student.quizzes.start({ assignmentId, accessCode: " tri " }),
          student.quizzes.start({ assignmentId, accessCode: "TRI" }),
        ]);
        expect(b).toEqual(a);
        expect(a.secondsLeft).toBe(15 * 60);
        expect(JSON.stringify(a)).not.toContain("correct");
        const { schoolDb, schoolSchema: t } = await import("./db/index.ts");
        const rows = await schoolDb(seedUrl)
          .select()
          .from(t.quizAttempt)
          .where(eq(t.quizAttempt.lineItemId, assignmentId));
        expect(rows).toHaveLength(1);
        expect((await student.quizzes.take({ assignmentId })).open).toEqual(a);
        expect(
          (await server(DEMO.parent).quizzes.take({ assignmentId, studentId: layla })).open,
        ).toBeNull();

        // The leave-tab log: an entry sent again counts once; only Layla's open attempt takes it.
        const left = { id: "e1", kind: "leftTab" as const, at: "2026-12-09T15:01:00Z" };
        await student.quizzes.log({ assignmentId, events: [left] });
        await student.quizzes.log({ assignmentId, events: [left, { ...left, id: "e2" }] });
        expect(await outcome(server(other).quizzes.log({ assignmentId, events: [left] }))).toBe(
          "BAD_REQUEST",
        );
        expect(await outcome(teacher.quizzes.log({ assignmentId, events: [left] }))).toBe(
          "FORBIDDEN",
        );

        expect(
          await outcome(student.quizzes.submit({ assignmentId, answers: answers.slice(0, 1) })),
        ).toBe("BAD_REQUEST");
        // Inside 10 minutes and Layla's 5 extra.
        setNow(at(14));
        const first = await student.quizzes.submit({ assignmentId, answers, log: [left] });
        expect([first.late, first.score, first.points, first.log]).toEqual([
          false,
          null,
          [2, null],
          null,
        ]);
        expect(
          (await teacher.assignments.get({ assignmentId, studentId: layla })).result?.status,
        ).toBe("submitted");
        // A handed-in attempt takes no more entries.
        expect(
          await outcome(student.quizzes.log({ assignmentId, events: [{ ...left, id: "e3" }] })),
        ).toBe("BAD_REQUEST");

        // Her extra attempt runs out of time: it shows none left, and is kept and marked late.
        setNow(at(20));
        await student.quizzes.start({ assignmentId, accessCode: "tri" });
        setNow(at(36));
        expect((await student.quizzes.take({ assignmentId })).open?.secondsLeft).toBe(0);
        const wrong = [{ kind: "trueFalse" as const, value: false }, answers[1]!];
        const second = await student.quizzes.submit({ assignmentId, answers: wrong });
        expect([second.late, second.points]).toEqual([true, [0, null]]);
        expect(await outcome(student.quizzes.start({ assignmentId, accessCode: "tri" }))).toBe(
          "BAD_REQUEST",
        );
        const seen = await teacher.quizzes.take({ assignmentId, studentId: layla });
        expect(seen.attempts.map((x) => [x.late, x.log?.length])).toEqual([
          [false, 2],
          [true, 0],
        ]);
        expect(seen.attempts[0]!.questionIds).toEqual(["tf", "why"]);
      } finally {
        setNow(FAKE_SCHOOL_NOW);
      }

      // Essays are marked by question ID, up to their points; the best attempt is the score.
      const mark = (attempt: number, points: { questionId: string; points: number }[]) =>
        teacher.quizzes.mark({ assignmentId, studentId: layla, attempt, points });
      expect(await outcome(mark(0, [{ questionId: "tf", points: 1 }]))).toBe("BAD_REQUEST");
      expect(await outcome(mark(0, [{ questionId: "why", points: 4 }]))).toBe("BAD_REQUEST");
      expect(await outcome(mark(5, [{ questionId: "why", points: 1 }]))).toBe("NOT_FOUND");
      expect(
        await outcome(
          server(DEMO.office).quizzes.mark({
            assignmentId,
            studentId: layla,
            attempt: 0,
            points: [{ questionId: "why", points: 1 }],
          }),
        ),
      ).toBe("FORBIDDEN");
      expect((await mark(0, [{ questionId: "why", points: 3 }])).score).toBe(5);
      const result = async () =>
        (await teacher.assignments.get({ assignmentId, studentId: layla })).result;
      // Her last attempt was over time, but the first is the one that counts.
      expect([(await result())?.score, (await result())?.status]).toEqual([5, "graded"]);

      // A score the teacher typed stays through later marks, and only staff are told.
      await teacher.assignments.grade({ assignmentId, studentId: layla, score: 4 });
      await mark(1, [{ questionId: "why", points: 3 }]);
      expect((await result())?.score).toBe(4);
      expect((await teacher.quizzes.take({ assignmentId, studentId: layla })).typedScore).toBe(4);
      expect((await student.quizzes.take({ assignmentId })).typedScore).toBeNull();

      // The other student's own due date has passed: on time for the clock, late for the date.
      const theirs = server(other);
      expect((await theirs.quizzes.take({ assignmentId })).dueAt).toBe("2026-12-01T23:59");
      await theirs.quizzes.start({ assignmentId, accessCode: "tri" });
      const handedIn = await theirs.quizzes.submit({ assignmentId, answers });
      expect(handedIn.late).toBe(false);
      await teacher.quizzes.mark({
        assignmentId,
        studentId: other,
        attempt: 0,
        points: [{ questionId: "why", points: 1 }],
      });
      expect(
        (await teacher.assignments.get({ assignmentId, studentId: other })).result?.status,
      ).toBe("late");

      // Statistics from each student's latest attempt, for the class's staff only.
      expect(await teacher.quizzes.stats({ assignmentId })).toEqual({
        students: 2,
        questions: [
          { kind: "auto", answered: 2, right: 1, wrong: null },
          { kind: "essay", marked: 2, unmarked: 0 },
        ],
      });
      for (const who of [layla, DEMO.parent])
        expect([who, await outcome(server(who).quizzes.stats({ assignmentId }))]).toEqual([
          who,
          "FORBIDDEN",
        ]);
    });
  });

  describe("conferences (issue 303)", () => {
    const outcome = (p: Promise<unknown>) =>
      p.then(
        () => "ok",
        (e: unknown) => (e instanceof ORPCError ? e.code : String(e)),
      );
    const date = "2026-12-16";
    const offer = (teacherId: string, time: string) =>
      server(teacherId).conferences.offer({ date, time, minutes: 15, count: 1 });

    it("lists the seeded slots", async () => {
      // A parent's children come in no particular order.
      const sorted = (slots: Awaited<ReturnType<ApiClient["conferences"]["list"]>>) =>
        slots.map((s) => ({ ...s, studentIds: s.studentIds.toSorted() }));
      for (const who of [
        ...Object.values(DEMO).filter((id) => id !== DEMO.newStaff),
        "guardian-1",
        "guardian-2",
        "staff-science",
      ]) {
        expect(sorted(await server(who).conferences.list())).toMatchSnapshot(who);
      }
      expect((await server(DEMO.parent).conferences.list()).length).toBeGreaterThan(0);
    });

    it("lets only one of two families book a slot at the same moment", async () => {
      const [slot] = await offer(DEMO.teacher, "10:00");
      const results = await Promise.all([
        outcome(
          server(DEMO.parent).conferences.book({ slotId: slot!.id, studentId: DEMO.student612 }),
        ),
        outcome(
          server("guardian-2").conferences.book({
            slotId: slot!.id,
            studentId: PersonId.parse("student-3"),
          }),
        ),
      ]);
      // The loser is refused either way: CONFLICT if it read the slot open, or NOT_FOUND if it
      // read it booked, since another family's booking is hidden from it (as in the fake school).
      expect(results.filter((r) => r === "ok")).toHaveLength(1);
      expect(results.filter((r) => r !== "ok")).toEqual([
        expect.stringMatching(/^(CONFLICT|NOT_FOUND)$/),
      ]);
    });

    it("never overlaps a teacher's slots, or one family's bookings, under requests at the same moment", async () => {
      const runs = await Promise.all(
        ["11:00", "11:10"].map((time) => outcome(offer(DEMO.teacher, time))),
      );
      expect(runs.toSorted((a, b) => a.localeCompare(b))).toEqual(["CONFLICT", "ok"]);
      // Both of the family's guardians book at once, one child each, with two teachers at the same
      // time (children the case above may have booked with DEMO.teacher already).
      const [maths] = await offer(DEMO.teacher, "12:00");
      const [science] = await offer("staff-science", "12:05");
      const bookings = await Promise.all([
        outcome(
          server(DEMO.parent).conferences.book({ slotId: maths!.id, studentId: DEMO.studentHigh }),
        ),
        outcome(
          server("guardian-1").conferences.book({
            slotId: science!.id,
            studentId: DEMO.student612,
          }),
        ),
      ]);
      expect(bookings.toSorted((a, b) => a.localeCompare(b))).toEqual(["CONFLICT", "ok"]);
    });
  });
});
