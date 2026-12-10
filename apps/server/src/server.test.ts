// Needs PostgreSQL: set CONTROL_DATABASE_URL (CI does). Seeds the fake school, then checks that the
// server answers each procedure it serves exactly as the fake client does, over HTTP.
import { ORPCError } from "@orpc/client";
import { hasRole } from "@school-os/contract";
import type { ApiClient, Section } from "@school-os/contract";
import { createFakeClient, DEMO } from "@school-os/fake-data";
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
  const fake = (viewerId: string) => createFakeClient({ getViewerId: () => viewerId });
  // Order of classes and of IDs inside a class isn't part of the contract.
  const byId = (sections: Section[]) =>
    sections
      .map((s) => ({
        ...s,
        teacherIds: s.teacherIds.toSorted(),
        studentIds: s.studentIds.toSorted(),
      }))
      .toSorted((a, b) => a.id.localeCompare(b.id));

  it.each(Object.entries(DEMO))(
    "me, sections and a roster match the fake school as %s",
    async (_, id) => {
      const [got, want] = [server(id), fake(id)];
      const { today: _today, ...me } = await got.core.me();
      const { today: _fakeToday, ...fakeMe } = await want.core.me();
      expect(me).toEqual(fakeMe);
      const sections = await got.core.sections({});
      expect(byId(sections)).toEqual(byId(await want.core.sections({})));
      for (const studentId of fakeMe.students.map((s) => s.id))
        expect(byId(await got.core.sections({ studentId }))).toEqual(
          byId(await want.core.sections({ studentId })),
        );
      // Students may not read rosters; everyone else here reads their first class's.
      const first = hasRole(fakeMe.person, "student") ? undefined : sections[0];
      const rosterOf = (client: ApiClient) => first && client.core.roster({ sectionId: first.id });
      expect(await rosterOf(got)).toEqual(await rosterOf(want));
    },
  );

  it("offers the same View as people", async () => {
    expect(await server(DEMO.teacher).core.viewers()).toEqual(
      await fake(DEMO.teacher).core.viewers(),
    );
  });

  it("refuses what the fake school refuses", async () => {
    const code = (p: Promise<unknown>) =>
      p.then(
        () => "ok",
        (e: unknown) => (e instanceof ORPCError ? e.code : String(e)),
      );
    const sections = await server(DEMO.principal).core.sections({});
    const notTaught = sections.find((s) => !s.teacherIds.includes(DEMO.teacher))!;
    expect(await code(server(DEMO.teacher).core.roster({ sectionId: notTaught.id }))).toBe(
      "FORBIDDEN",
    );
    expect(await code(server(DEMO.billing).core.roster({ sectionId: notTaught.id }))).toBe(
      "FORBIDDEN",
    );
    expect(await code(server(DEMO.teacher).core.roster({ sectionId: "no-such-class" }))).toBe(
      "NOT_FOUND",
    );
    const children = (await server(DEMO.parent).core.me()).students.map((s) => s.id);
    const stranger = notTaught.studentIds.find((id) => !children.includes(id))!;
    expect(await code(server(DEMO.parent).core.sections({ studentId: stranger }))).toBe(
      "FORBIDDEN",
    );
    expect(await code(server().core.me())).toBe("UNAUTHORIZED");
    expect(await code(server("someone-else").core.me())).toBe("UNAUTHORIZED");
    // The old development header is no longer trusted.
    expect(await code(clientWith({ "x-viewer-id": DEMO.principal }).core.me())).toBe(
      "UNAUTHORIZED",
    );
    // Students and parents read no rosters.
    for (const who of [DEMO.student612, DEMO.parent])
      expect(await code(server(who).core.roster({ sectionId: notTaught.id }))).toBe("FORBIDDEN");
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

  it("saves the viewer's language", async () => {
    const client = server(DEMO.office);
    await client.core.setLanguage({ language: "ar" });
    expect((await client.core.me()).person.language).toBe("ar");
  });

  it("grants cover: office only, and the substitute then sees the roster", async () => {
    const office = server(DEMO.office);
    const { today } = await office.core.me();
    const sections = await office.core.sections({});
    const other = sections.find((s) => !s.teacherIds.includes(DEMO.homeroomTeacher))!;
    const grant = {
      sectionId: other.id,
      teacherId: DEMO.homeroomTeacher,
      startsOn: today,
      endsOn: today,
    };
    await expect(server(DEMO.teacher).core.grantCover(grant)).rejects.toThrow("Forbidden");
    await expect(server(DEMO.homeroomTeacher).core.roster(grant)).rejects.toThrow("Forbidden");
    await office.core.grantCover(grant);
    expect(await server(DEMO.homeroomTeacher).core.roster(grant)).not.toHaveLength(0);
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

    it.each(Object.entries(DEMO))(
      "grades, trend, to-do, gradebook, glance and to-grade match the fake school as %s",
      async (_, id) => {
        const [got, want] = [server(id), fake(id)];
        const me = await want.core.me();
        const [first] = await want.core.sections({});
        const studentIds = me.students.length
          ? me.students.map((s) => s.id)
          : first && !hasRole(me.person, "student")
            ? (await want.core.roster({ sectionId: first.id })).slice(0, 3).map((s) => s.id)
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
        const wantAll = await Promise.all(calls.map(([call, u]) => outcome(call(want), u)));
        expect(gotAll).toEqual(wantAll);
        expect(await outcome(got.assignments.toGrade())).toEqual(
          await outcome(want.assignments.toGrade()),
        );
        // Everyone but Billing reads some real grades here, so the comparison isn't of two refusals.
        const graded = JSON.stringify(gotAll).includes('"status":"graded"');
        expect(graded).toBe(id !== DEMO.billing);
      },
    );
  });

  describe("assignments (issue 128)", () => {
    const code = (p: Promise<unknown>) =>
      p.then(
        () => "ok",
        (e: unknown) => (e instanceof ORPCError ? e.code : String(e)),
      );
    const student = DEMO.student612;
    const upload = async (who: string, name: string) => {
      const cookie = await server.cookie(who);
      const form = new FormData();
      form.set("file", new File(["hello"], name, { type: "text/plain" }));
      const res = await app.fetch(
        new Request("http://localhost/files", { method: "POST", body: form, headers: { cookie } }),
      );
      return z.object({ key: z.string() }).parse(await res.json()).key;
    };
    const download = async (who: string, key: string) => {
      const cookie = await server.cookie(who);
      return (
        await app.fetch(new Request(`http://localhost/files/${key}`, { headers: { cookie } }))
      ).status;
    };

    it("lists a class's seeded work as the fake school does", async () => {
      const [section] = await server(DEMO.teacher).core.sections({});
      expect(await server(DEMO.teacher).assignments.list({ sectionId: section!.id })).toEqual(
        await fake(DEMO.teacher).assignments.list({ sectionId: section!.id }),
      );
    });

    it("creates, hands in, grades on one screen, holds and posts, with file access per record", async () => {
      const teacher = server(DEMO.teacher);
      const section = (await teacher.core.sections({})).find((s) =>
        s.studentIds.includes(student),
      )!;
      const { categories } = await teacher.assignments.list({ sectionId: section.id });
      const sheet = await upload(DEMO.teacher, "sheet.txt");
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

      const work = await upload(student, "answers.txt");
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
    const { eq } = await import("drizzle-orm");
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
});
