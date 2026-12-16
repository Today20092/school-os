// The core contract suite (ADR 0002, issue 151): the server on PostgreSQL over HTTP, seeded with
// the fake school. Each case is a core rule of the shared access policy
// (packages/contract/src/access.ts). Needs PostgreSQL and skips without it.
import { ORPCError } from "@orpc/client";
import { type ApiClient, hasRole, PersonId, type SectionId } from "@school-os/contract";
import { DEMO } from "@school-os/fake-data";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { FAKE_SCHOOL_NOW, serverAs, suiteDatabases } from "./test-databases.ts";
import { describePostgres } from "./testing.ts";

type As = (viewerId?: string) => ApiClient;
type Target = {
  as: As;
  /** Ends a student's enrolment in a class on `endsOn`, as the office's records would. */
  endEnrolment: (sectionId: SectionId, studentId: PersonId, endsOn: string) => Promise<void>;
  stop: () => Promise<void>;
};

async function server(): Promise<Target> {
  // Its own control and school databases per run, so other files' schools don't race it.
  const dbs = suiteDatabases("contract");
  process.env["CONTROL_DATABASE_URL"] = dbs.url("control");
  // The fake school's fixed day, so "today" matches its seeded records.
  (await import("./clock.ts")).setNow(FAKE_SCHOOL_NOW);
  const { app } = await import("./app.ts");
  const index = await import("./db/index.ts");
  const { seed } = await import("./db/seed.ts");
  await seed({ hostname: "localhost", databaseUrl: dbs.url("school") });
  const as = serverAs(() => app);
  return {
    as: (viewerId) => as(viewerId),
    endEnrolment: async (sectionId, studentId, endsOn) => {
      const t = index.schoolSchema;
      await index
        .schoolDb(dbs.url("school"))
        .update(t.sectionMember)
        .set({ endsOn })
        .where(
          and(eq(t.sectionMember.sectionId, sectionId), eq(t.sectionMember.personId, studentId)),
        );
    },
    stop: async () => {
      await index.closeAll();
      await dbs.drop();
    },
  };
}

const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: unknown) => (e instanceof ORPCError ? e.code : String(e)),
  );

describePostgres("core contract and refusals", () => {
  let target: Target;
  beforeAll(async () => {
    target = await server();
  }, 120_000);
  afterAll(() => target?.stop(), 60_000);
  const as: As = (viewerId) => target.as(viewerId);
  const sectionsOf = () => as(DEMO.principal).core.sections({});
  const today = async () => (await as(DEMO.office).core.me()).today;
  const day = (from: string, n: number) => {
    const d = new Date(`${from}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  const cover = (sectionId: SectionId, startsOn: string, endsOn = startsOn) => ({
    sectionId,
    teacherId: DEMO.homeroomTeacher,
    startsOn,
    endsOn,
  });

  it("gives a parent their children and a student themself", async () => {
    const parent = await as(DEMO.parent).core.me();
    expect(parent.students.map((s) => s.id).toSorted()).toEqual(
      [DEMO.student612, DEMO.studentHigh, DEMO.studentK5].toSorted(),
    );
    const student = await as(DEMO.student612).core.me();
    expect(student.students.map((s) => s.id)).toEqual([DEMO.student612]);
    const teacherParent = await as(DEMO.teacherParent).core.me();
    expect(teacherParent.person.roles).toEqual(["teacher", "parent"]);
  });

  it("refuses no session and an unknown viewer", async () => {
    expect(await code(as().core.me())).toBe("UNAUTHORIZED");
    expect(await code(as("nobody").core.me())).toBe("UNAUTHORIZED");
  });

  it("units: staff see hidden units and answer keys, the class's families neither, others nothing", async () => {
    const geometry = (await sectionsOf()).find((s) => s.courseName === "Geometry")!;
    const sectionId = geometry.id;
    const titles = async (who: string) =>
      (await as(who).units.list({ sectionId })).map((u) => [u.title, u.hidden]);
    expect(await titles(DEMO.teacher)).toEqual([
      ["Unit 4: Triangles and congruence", false],
      ["Unit 5: Similarity", true],
    ]);
    for (const who of ["student-demo-10", DEMO.parent]) {
      expect([who, await titles(who)]).toEqual([
        who,
        [["Unit 4: Triangles and congruence", false]],
      ]);
      const [unit] = await as(who).units.list({ sectionId });
      expect(JSON.stringify(unit)).not.toContain("correct");
      expect((await as(who).units.syllabus({ sectionId })).body).not.toBeNull();
    }
    const hidden = (await as(DEMO.teacher).units.list({ sectionId }))[1]!;
    for (const who of [DEMO.student612, DEMO.billing]) {
      expect([who, await code(as(who).units.list({ sectionId }))]).toEqual([who, "FORBIDDEN"]);
      expect([who, await code(as(who).units.syllabus({ sectionId }))]).toEqual([who, "FORBIDDEN"]);
    }
    const draft = { sectionId, title: "x", hidden: false, items: [] };
    for (const who of ["student-demo-10", DEMO.parent, DEMO.office])
      expect([who, await code(as(who).units.save(draft))]).toEqual([who, "FORBIDDEN"]);
    expect(await code(as("student-demo-10").units.move({ id: hidden.id, direction: "up" }))).toBe(
      "FORBIDDEN",
    );
    expect(
      await code(
        as("student-demo-10").units.practice({
          id: hidden.id,
          item: "any",
          questionIds: [],
          answers: [],
        }),
      ),
    ).toBe("NOT_FOUND");
    expect(await code(as(DEMO.teacher).units.list({ sectionId: "no-such-class" }))).toBe(
      "NOT_FOUND",
    );
  });

  it("discussions: post-first hides classmates' replies until a student answers, and only the class joins in", async () => {
    const geometry = (await sectionsOf()).find((s) => s.courseName === "Geometry")!;
    const layla = DEMO.studentHigh; // In Geometry, hasn't answered its graded discussion yet.
    const graded = (await as(DEMO.teacher).discussions.list({ sectionId: geometry.id })).find(
      (d) => d.postFirst,
    )!;
    expect(graded.replyCount).toBe(1);
    const id = graded.id;
    const text = (words: number) => ({
      type: "doc" as const,
      content: [{ type: "paragraph", content: [{ type: "text", text: "word ".repeat(words) }] }],
    });
    const answer = { id, body: text(graded.minWords), attachments: [] };

    // Before answering, Layla gets no classmate's reply and may not reply to one.
    const before = await as(layla).discussions.get({ id });
    expect([before.mustPost, before.replies]).toEqual([true, []]);
    const [classmate] = (await as(DEMO.teacher).discussions.get({ id })).replies;
    expect(await code(as(layla).discussions.reply({ ...answer, parentId: classmate!.id }))).toBe(
      "FORBIDDEN",
    );
    expect(
      await code(as(layla).discussions.reply({ ...answer, body: text(graded.minWords - 1) })),
    ).toBe("BAD_REQUEST");
    // Parents, students of other classes and billing neither read nor post.
    for (const who of [DEMO.parent, DEMO.student612, DEMO.billing]) {
      expect([who, await code(as(who).discussions.get({ id }))]).toEqual([who, "FORBIDDEN"]);
      expect([who, await code(as(who).discussions.reply(answer))]).toEqual([who, "FORBIDDEN"]);
      expect([who, await code(as(who).discussions.list({ sectionId: geometry.id }))]).toEqual([
        who,
        "FORBIDDEN",
      ]);
    }
    for (const who of [layla, DEMO.parent, DEMO.office]) {
      const draft = { ...answer, sectionId: geometry.id, title: "x", prompt: text(1) };
      const create = { ...draft, minWords: 0, postFirst: false, graded: null };
      expect([who, await code(as(who).discussions.create(create))]).toEqual([who, "FORBIDDEN"]);
    }

    // Her answer hands the graded discussion in, and then she reads everyone's replies.
    const mine = await as(layla).discussions.reply(answer);
    const after = await as(layla).discussions.get({ id });
    expect(after.mustPost).toBe(false);
    expect(after.replies.map((r) => r.id)).toEqual([classmate!.id, mine.id]);
    const handedIn = await as(DEMO.teacher).assignments.get({
      assignmentId: graded.assignmentId!,
      studentId: layla,
    });
    expect(handedIn.result?.status).toBe("submitted");

    // Threads are one level deep and stay in their discussion.
    const reply = await as(layla).discussions.reply({ ...answer, parentId: classmate!.id });
    expect(reply.parentId).toBe(classmate!.id);
    expect(await code(as(layla).discussions.reply({ ...answer, parentId: reply.id }))).toBe(
      "BAD_REQUEST",
    );
    const algebra = (await sectionsOf()).find((s) => s.courseName === "Algebra I")!;
    const [elsewhere] = await as(DEMO.teacher).discussions.list({ sectionId: algebra.id });
    const [other] = (await as(DEMO.teacher).discussions.get({ id: elsewhere!.id })).replies;
    expect(await code(as(DEMO.teacher).discussions.reply({ ...answer, parentId: other!.id }))).toBe(
      "NOT_FOUND",
    );
    expect(await code(as(DEMO.teacher).discussions.get({ id: "no-such-discussion" }))).toBe(
      "NOT_FOUND",
    );
  });

  // Before the enrolment case below, which can end one of these children's maths class.
  it("conferences: teachers offer their own slots; a family books its own taught child once and sees no other family's booking", async () => {
    const date = day(await today(), 14);
    const teacher = as(DEMO.teacher);
    const parent = as(DEMO.parent);
    const otherFamily = as("guardian-2"); // Their student-3 is in DEMO.teacher's Math 8.
    const student3 = PersonId.parse("student-3");
    const ids = async (c: ApiClient) => (await c.conferences.list()).map((x) => x.id);
    const run = { date, time: "09:00", minutes: 15, count: 2 };
    expect(await code(parent.conferences.offer(run))).toBe("FORBIDDEN");
    expect(await code(teacher.conferences.offer({ ...run, date: day(date, -15) }))).toBe(
      "BAD_REQUEST",
    );
    expect(await code(teacher.conferences.offer({ ...run, time: "23:50" }))).toBe("BAD_REQUEST");
    const [a, b] = await teacher.conferences.offer(run);
    expect([a!.startsAt, a!.endsAt, b!.endsAt]).toEqual([
      `${date}T09:00:00`,
      `${date}T09:15:00`,
      `${date}T09:30:00`,
    ]);
    // A teacher's slots never overlap.
    expect(await code(teacher.conferences.offer({ ...run, time: "09:20", count: 1 }))).toBe(
      "CONFLICT",
    );
    // A parent books only for their own child, and only with a teacher who teaches them.
    const slot = (await parent.conferences.list()).find((x) => x.id === a!.id);
    expect(slot?.studentIds.toSorted()).toEqual([DEMO.student612, DEMO.studentHigh].toSorted());
    expect(await code(parent.conferences.book({ slotId: a!.id, studentId: DEMO.studentK5 }))).toBe(
      "FORBIDDEN",
    );
    expect(await code(parent.conferences.book({ slotId: a!.id, studentId: student3 }))).toBe(
      "FORBIDDEN",
    );
    const booked = await parent.conferences.book({ slotId: a!.id, studentId: DEMO.student612 });
    expect(booked.booking?.studentId).toBe(DEMO.student612);
    // One booking per child and teacher.
    expect(await code(parent.conferences.book({ slotId: b!.id, studentId: DEMO.student612 }))).toBe(
      "CONFLICT",
    );
    // Another family sees the open slot, not the booked one, and can't book or cancel it.
    expect(await ids(otherFamily)).toContain(b!.id);
    expect(await ids(otherFamily)).not.toContain(a!.id);
    expect(await code(otherFamily.conferences.book({ slotId: a!.id, studentId: student3 }))).toBe(
      "NOT_FOUND",
    );
    expect(await code(otherFamily.conferences.cancel({ slotId: a!.id }))).toBe("NOT_FOUND");
    expect(await code(as(DEMO.office).conferences.cancel({ slotId: a!.id }))).toBe("NOT_FOUND");
    // A parent can't be in two meetings at once, even with another of their children's teachers.
    const [science] = await as("staff-science").conferences.offer({
      date,
      time: "09:05",
      minutes: 10,
      count: 1,
    });
    const clash = await parent.conferences
      .book({ slotId: science!.id, studentId: DEMO.studentHigh })
      .catch((e: unknown) => e);
    expect(clash instanceof ORPCError && [clash.code, clash.data]).toEqual([
      "CONFLICT",
      { clashWith: a!.id },
    ]);
    // The parent cancels their booking, and the slot is open to others again.
    await parent.conferences.cancel({ slotId: a!.id });
    expect(await ids(otherFamily)).toContain(a!.id);
    expect(await code(parent.conferences.cancel({ slotId: a!.id }))).toBe("NOT_FOUND");
    // The teacher removes their own slot.
    await teacher.conferences.cancel({ slotId: b!.id });
    expect(await ids(teacher)).not.toContain(b!.id);
  });

  it("conferences: a time already gone today can't be offered or booked (issue 525)", async () => {
    const { setNow } = await import("./clock.ts");
    const date = await today(); // 10:00 at the school, on FAKE_SCHOOL_NOW.
    const teacher = as(DEMO.teacher);
    const run = { date, time: "09:00", minutes: 15, count: 1 };
    expect(await code(teacher.conferences.offer(run))).toBe("BAD_REQUEST");
    const [slot] = await teacher.conferences.offer({ ...run, time: "11:00" });
    try {
      setNow(`${date}T20:00:00Z`); // 15:00 at the school: the 11:00 slot has gone.
      expect(
        await code(
          as(DEMO.parent).conferences.book({ slotId: slot!.id, studentId: DEMO.student612 }),
        ),
      ).toBe("BAD_REQUEST");
    } finally {
      setNow(FAKE_SCHOOL_NOW);
    }
    await teacher.conferences.cancel({ slotId: slot!.id });
  });

  it("projects are staff work; alerts and webhooks are the Principal's", async () => {
    expect(await code(as(DEMO.parent).projects.list())).toBe("FORBIDDEN");
    expect(await code(as(DEMO.student612).projects.list())).toBe("FORBIDDEN");
    expect(await code(as(DEMO.teacher).projects.list())).toBe("ok");
    // The science fair is the maths teacher's; the office may comment but not move it.
    expect(
      await code(as(DEMO.office).projects.move({ id: "project-science-fair", stage: "done" })),
    ).toBe("FORBIDDEN");
    for (const who of [DEMO.office, DEMO.teacher, DEMO.parent]) {
      expect(await code(as(who).alerts.audience())).toBe("FORBIDDEN");
      expect(await code(as(who).webhooks.list())).toBe("FORBIDDEN");
    }
    const audience = await as(DEMO.principal).alerts.audience();
    expect([audience.families, audience.phones, audience.noMobile]).toEqual([37, 63, 1]);
    expect(
      await code(
        as(DEMO.principal).webhooks.create({
          url: "http://192.168.1.10/hook",
          events: ["alert.sent"],
          allowPrivate: false,
        }),
      ),
    ).toBe("BAD_REQUEST");
  });

  it("refuses rosters and students' classes outside the viewer's reach", async () => {
    const sections = await sectionsOf();
    const notTaught = sections.find((s) => !s.teacherIds.includes(DEMO.teacher))!;
    expect(await code(as(DEMO.teacher).core.roster({ sectionId: notTaught.id }))).toBe("FORBIDDEN");
    expect(await code(as(DEMO.teacher).core.roster({ sectionId: "no-such-class" }))).toBe(
      "NOT_FOUND",
    );
    // Students, parents and billing read no rosters.
    for (const who of [DEMO.student612, DEMO.parent, DEMO.billing])
      expect([who, await code(as(who).core.roster({ sectionId: notTaught.id }))]).toEqual([
        who,
        "FORBIDDEN",
      ]);
    const children = (await as(DEMO.parent).core.me()).students.map((s) => s.id);
    const stranger = notTaught.studentIds.find((id) => !children.includes(id))!;
    expect(await code(as(DEMO.parent).core.sections({ studentId: stranger }))).toBe("FORBIDDEN");
    const other = notTaught.studentIds.find((id) => id !== DEMO.student612)!;
    expect(await code(as(DEMO.student612).core.sections({ studentId: other }))).toBe("FORBIDDEN");
    // Billing sees no class lists or students' classes.
    expect(await as(DEMO.billing).core.sections({})).toEqual([]);
    expect(await code(as(DEMO.billing).core.sections({ studentId: stranger }))).toBe("FORBIDDEN");
  });

  it("lists teachers for cover to the office and Principal only", async () => {
    const teachers = await as(DEMO.office).core.teachers();
    expect(teachers.map((p) => p.id)).toContain(DEMO.homeroomTeacher);
    expect(teachers.every((p) => hasRole(p, "teacher"))).toBe(true);
    for (const who of [DEMO.teacher, DEMO.billing, DEMO.parent])
      expect([who, await code(as(who).core.teachers())]).toEqual([who, "FORBIDDEN"]);
  });

  it("grants cover: office only, and the substitute then sees the roster", async () => {
    const sections = await sectionsOf();
    const other = sections.find((s) => !s.teacherIds.includes(DEMO.homeroomTeacher))!;
    const grant = cover(other.id, await today());
    for (const who of [DEMO.teacher, DEMO.billing, DEMO.parent, DEMO.teacherParent])
      expect([who, await code(as(who).core.grantCover(grant))]).toEqual([who, "FORBIDDEN"]);
    expect(await code(as(DEMO.homeroomTeacher).core.roster(grant))).toBe("FORBIDDEN");
    await as(DEMO.office).core.grantCover(grant);
    expect(await as(DEMO.homeroomTeacher).core.roster(grant)).not.toHaveLength(0);
  });

  it("a substitute loses the roster when the cover ends, and has none before it starts", async () => {
    const now = await today();
    const free = (await sectionsOf()).filter((s) => !s.teacherIds.includes(DEMO.homeroomTeacher));
    // The last two, so the cover granted today in the case above doesn't overlap.
    const [expired, future] = free.slice(-2);
    await as(DEMO.office).core.grantCover(cover(expired!.id, day(now, -3), day(now, -1)));
    await as(DEMO.office).core.grantCover(cover(future!.id, day(now, 1), day(now, 3)));
    const sub = as(DEMO.homeroomTeacher);
    expect(await code(sub.core.roster({ sectionId: expired!.id }))).toBe("FORBIDDEN");
    expect(await code(sub.core.roster({ sectionId: future!.id }))).toBe("FORBIDDEN");
    const own = (await sub.core.sections({})).map((s) => s.id);
    expect(own).not.toContain(expired!.id);
    expect(own).not.toContain(future!.id);
  });

  it("a teacher stops seeing a student once their enrolment ends", async () => {
    const teacher = as(DEMO.teacher);
    const mine = await teacher.core.sections({});
    const counts = new Map<string, number>();
    for (const s of mine) for (const id of s.studentIds) counts.set(id, (counts.get(id) ?? 0) + 1);
    const section = mine.find((s) => s.studentIds.some((id) => counts.get(id) === 1))!;
    const studentId = section.studentIds.find((id) => counts.get(id) === 1)!;
    expect(await code(teacher.core.sections({ studentId }))).toBe("ok");
    await target.endEnrolment(section.id, studentId, day(await today(), -1));
    expect(await code(teacher.core.sections({ studentId }))).toBe("FORBIDDEN");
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
  });

  it("a student whose enrolment ended yesterday can't hand in, but keeps their past work and grades", async () => {
    const student = as(DEMO.student612);
    const now = await today();
    let found: { sectionId: SectionId; assignmentId: string } | undefined;
    for (const s of await student.core.sections({})) {
      const { assignments } = await as(DEMO.principal).assignments.list({ sectionId: s.id });
      const online = assignments.find(
        ({ assignment: a }) =>
          a.submission === "online" && a.lineItem.assignedAt.slice(0, 10) <= now,
      );
      if (online) {
        found = { sectionId: s.id, assignmentId: online.assignment.lineItem.id };
        break;
      }
    }
    if (!found) throw new Error("no online work in the student's classes");
    const { sectionId, assignmentId } = found;
    const work = { assignmentId, text: "My answer.", attachments: [] };
    expect(await code(student.assignments.submit(work))).toBe("ok");
    await target.endEnrolment(sectionId, DEMO.student612, day(now, -1));
    // Active class work stops: no hand-in, and the class leaves today's list.
    expect(await code(student.assignments.submit(work))).toBe("FORBIDDEN");
    expect((await student.core.sections({})).map((s) => s.id)).not.toContain(sectionId);
    // Their record stays theirs to read (docs/privacy.md): the work, what they handed in, the grade.
    const past = await student.assignments.get({ assignmentId });
    expect(past.submission?.text).toBe("My answer.");
    const grades = await student.gradebook.studentGrades({ studentId: DEMO.student612 });
    expect(grades.map((g) => g.section.id)).toContain(sectionId);
  });
});
