// Needs PostgreSQL. Issue 947: a student who left the school is off today's class lists, registers,
// gradebook and group lists from the leaving date; the past still has them, and clearing it restores.
import { ORPCError } from "@orpc/server";
import { PersonId } from "@school-os/contract";
import { DEMO, generateDataset } from "@school-os/fake-data";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { describePostgres } from "./testing.ts";
import { FAKE_SCHOOL_NOW, serverAs, suiteDatabases } from "./test-databases.ts";

// The fake school's Wednesday, and the days around it.
const TODAY = "2026-12-09";
const YESTERDAY = "2026-12-08";

describePostgres("class lists and a student who left (issue 947)", () => {
  let app: typeof import("./app.ts").app;
  let index: typeof import("./db/index.ts");
  let admin: typeof import("./admin.ts");
  let schoolId: string;
  const dbs = suiteDatabases("departed_lists");
  const data = generateDataset();

  // A student of one of the demo teacher's classes, with a parent who is not the teacher.
  const section = data.sections.find(
    (s) => s.teacherIds.includes(DEMO.teacher) && s.days.includes(3) && s.days.includes(2),
  )!;
  const links = data.guardianships.filter((g) => g.guardianId !== DEMO.teacher && g.seesGrades);
  const link = links.find((g) => section.studentIds.includes(g.studentId))!;
  const student = link.studentId;
  const parent = link.guardianId;
  const group = data.groups[0]!;

  beforeAll(async () => {
    process.env["CONTROL_DATABASE_URL"] = dbs.url("control");
    (await import("./clock.ts")).setNow(FAKE_SCHOOL_NOW);
    index = await import("./db/index.ts");
    app = (await import("./app.ts")).app;
    admin = await import("./admin.ts");
    const { seed } = await import("./db/seed.ts");
    schoolId = (await seed({ hostname: "localhost", databaseUrl: dbs.url("a") })).school.id;
    const t = index.schoolSchema;
    await db().update(t.school).set({ groupAttendance: true });
    await db()
      .update(t.studentGroup)
      .set({
        studentIds: [...new Set([...group.studentIds, student])],
        takesAttendance: true,
      })
      .where(eq(t.studentGroup.id, group.id));
  }, 120_000);

  afterAll(async () => {
    await index.closeAll();
    await dbs.drop();
  }, 60_000);

  const as = serverAs(() => app);
  const teacher = () => as(DEMO.teacher);
  const db = () => index.schoolDb(dbs.url("a"));
  const code = (p: Promise<unknown>) =>
    p.then(
      () => "ok",
      (e: unknown) => (e instanceof ORPCError ? e.code : String(e)),
    );
  const cli = async (command: string, ...more: string[]) =>
    expect(
      await admin.main(
        ["admin", command, "--school", schoolId, "--person", student, "--reason", "test", ...more],
        () => {},
      ),
    ).toBe(0);
  const leave = (on: string) => cli("set-leaving-date", "--on", on);
  const comeBack = () => cli("enable-person");
  const sectionId = section.id;
  const has = (rows: readonly { id: string }[]) => rows.some((r) => r.id === student);
  const memberships = () =>
    db()
      .select()
      .from(index.schoolSchema.sectionMember)
      .where(eq(index.schoolSchema.sectionMember.personId, student));

  /** Where the class's teacher sees the student. */
  const lists = async () => {
    const [roster, departed, sections, register, book, glance, recipients, groups] =
      await Promise.all([
        teacher().core.roster({ sectionId }),
        teacher().core.departed({ sectionId }),
        teacher().core.sections({}),
        teacher().attendance.sectionToday({ sectionId }),
        teacher().gradebook.section({ sectionId }),
        teacher().gradebook.glance({ sectionId }),
        teacher().messaging.recipients(),
        as(DEMO.principal).groups.list(),
      ]);
    return {
      roster: has(roster),
      departed: has(departed),
      classCount: sections.find((s) => s.id === sectionId)!.studentIds.includes(student),
      register: register.entries.some((e) => e.student.id === student),
      gradebook: has(book.students),
      behind: glance.struggling.some((b) => b.student.id === student),
      newMessage: recipients.flatMap((r) => r.students).some((s) => s.student.id === student),
      group: groups.groups.find((g) => g.id === group.id)!.studentIds.includes(student),
    };
  };
  const here = {
    roster: true,
    departed: false,
    classCount: true,
    register: true,
    gradebook: true,
    newMessage: true,
    group: true,
  };
  const gone = {
    roster: false,
    departed: true,
    classCount: false,
    register: false,
    gradebook: false,
    behind: false,
    newMessage: false,
    group: false,
  };

  it("keeps them in class before the date, with the last day for staff", async () => {
    await leave("2026-12-19");
    expect(await lists()).toMatchObject(here);
    const roster = await teacher().core.roster({ sectionId });
    expect(roster.find((r) => r.id === student)?.leaves).toBe("2026-12-18");
    expect((await as(parent).core.me()).students.find((s) => s.id === student)).not.toHaveProperty(
      "left",
    );
    await comeBack();
    expect(
      (await teacher().core.roster({ sectionId })).find((r) => r.id === student),
    ).not.toHaveProperty("leaves");
  });

  it.each([TODAY, "2026-12-05"])("takes them off today's lists from %s", async (on) => {
    await leave(on);
    expect(await lists()).toEqual(gone);
    const [departed] = (await teacher().core.departed({ sectionId })).filter(
      (p) => p.id === student,
    );
    expect(departed?.lastDay).toBe(on === TODAY ? YESTERDAY : "2026-12-04");
    expect((await as(parent).core.me()).students.find((s) => s.id === student)).toMatchObject({
      left: true,
      lastDay: departed?.lastDay,
    });
    // The record stays: the parent's grades and the teacher's look at their work.
    expect(await as(parent).gradebook.studentGrades({ studentId: student })).not.toHaveLength(0);
    const page = await teacher().gradebook.classPage({ studentId: student, sectionId });
    expect(page.student?.lastDay).toBe(departed?.lastDay);
    expect((await as(parent).gradebook.classPage({ studentId: student, sectionId })).student).toBe(
      undefined,
    );
    await comeBack();
    expect(await lists()).toMatchObject(here);
  });

  it("changes no membership row", async () => {
    const before = await memberships();
    await leave(TODAY);
    await comeBack();
    expect(await memberships()).toEqual(before);
  });

  it("takes and corrects registers only for days before they left", async () => {
    await leave(TODAY);
    const mark = [{ studentId: student, status: "absent" as const }];
    const take = (date: string) =>
      code(teacher().attendance.take({ sectionId, date, entries: mark }));
    expect(await take(TODAY)).toBe("FORBIDDEN");
    expect(await take(YESTERDAY)).toBe("ok");
    const correct = (date: string) =>
      code(
        as(DEMO.office).attendance.correct({
          studentId: student,
          sectionId,
          date,
          status: "excused",
          was: "absent",
          reason: "test",
        }),
      );
    expect(await correct(TODAY)).toBe("BAD_REQUEST");
    expect(await correct(YESTERDAY)).toBe("ok");
    await comeBack();
    expect(await take(TODAY)).toBe("ok");
  });

  it("takes group registers without them from the date", async () => {
    await leave(TODAY);
    const t = index.schoolSchema;
    const groupDay = () =>
      as(PersonId.parse(group.ownerId)).attendance.groupToday({
        groupId: group.id,
      });
    expect((await groupDay()).entries.some((e) => e.student.id === student)).toBe(false);
    // Editing the group, without seeing them, keeps their place.
    const listed = (await as(DEMO.principal).groups.list()).groups.find((g) => g.id === group.id)!;
    await as(DEMO.principal).groups.save({
      id: listed.id,
      name: listed.name,
      kindId: listed.kindId,
      ownerId: listed.ownerId,
      staffIds: listed.staffIds,
      studentIds: listed.studentIds,
      schedule: listed.schedule,
    });
    const [row] = await db().select().from(t.studentGroup).where(eq(t.studentGroup.id, group.id));
    expect(row?.studentIds).toContain(student);
    await comeBack();
    expect((await groupDay()).entries.some((e) => e.student.id === student)).toBe(true);
  });

  it("asks and keeps nothing for work due after they left", async () => {
    const [category] = (await teacher().assignments.list({ sectionId })).categories;
    const work = async (dueAt: string) =>
      (
        await teacher().assignments.save({
          sectionId,
          categoryId: category!.id,
          title: `Due ${dueAt}`,
          kind: "homework",
          description: "",
          dueAt,
          pointsPossible: 10,
          submission: "online",
          attachments: [],
        })
      ).lineItem.id;
    const older = await work("2026-12-07T09:00:00");
    const later = await work("2026-12-15T09:00:00");
    await leave(TODAY);
    const inQueue = async (assignmentId: string) =>
      (await teacher().assignments.queue({ assignmentId })).entries.find(
        (e) => e.student.id === student,
      );
    // Older work stays open to correction, marked as left; later work doesn't list them.
    expect(await inQueue(older)).toMatchObject({ left: true });
    expect(await inQueue(later)).toBe(undefined);
    const score = (lineItemId: string) =>
      code(teacher().gradebook.setResult({ lineItemId, studentId: student, score: 7 }));
    expect(await score(older)).toBe("ok");
    expect(await score(later)).toBe("BAD_REQUEST");
    expect(
      await code(
        teacher().assignments.grade({ assignmentId: later, studentId: student, score: 7 }),
      ),
    ).toBe("BAD_REQUEST");
    expect(
      await code(
        as(student).assignments.submit({ assignmentId: later, text: "Mine", attachments: [] }),
      ),
    ).toBe("FORBIDDEN");
    await comeBack();
    expect(await score(later)).toBe("ok");
  });

  it("stops counting their work as waiting to be graded", async () => {
    const { result } = index.schoolSchema;
    const waiting = async () =>
      (await teacher().assignments.toGrade()).reduce((n, w) => n + w.waiting, 0);
    const [first] = (await teacher().assignments.toGrade()).filter(
      (w) => w.section.id === sectionId,
    );
    const lineItemId = first?.lineItem.id ?? "";
    const mine = and(eq(result.studentId, student), eq(result.lineItemId, lineItemId));
    await db().update(result).set({ status: "submitted", score: null }).where(mine);
    const withMine = await waiting();
    await leave(TODAY);
    expect(await waiting()).toBeLessThan(withMine);
    await comeBack();
    expect(await waiting()).toBe(withMine);
  });

  const inBook = async (gradingPeriodId?: string) => {
    const book = await teacher().gradebook.section({
      sectionId,
      ...(gradingPeriodId && { gradingPeriodId }),
    });
    return {
      listed: has(book.students),
      left: has(book.left ?? []),
      lastDay: book.lastDays?.[student],
    };
  };
  const newWork = async (title: string, submission: "online" | "quiz" = "online") => {
    const [category] = (await teacher().assignments.list({ sectionId })).categories;
    const saved = await teacher().assignments.save({
      sectionId,
      categoryId: category!.id,
      title,
      kind: submission === "quiz" ? "quiz" : "homework",
      description: "",
      dueAt: "2026-12-15T09:00:00",
      pointsPossible: 10,
      submission,
      attachments: [],
    });
    return saved.lineItem.id;
  };

  it("owes a final grade to one who left during the quarter, and none for a later quarter", async () => {
    const final = (gradingPeriodId: string) =>
      code(
        teacher().gradebook.setFinalGrade({
          sectionId,
          studentId: student,
          gradingPeriodId,
          percent: 80,
        }),
      );
    await leave(TODAY);
    expect(await inBook()).toEqual({ listed: false, left: true, lastDay: YESTERDAY });
    expect(await final("q2")).toBe("ok");
    await leave("2026-10-10");
    expect(await final("q2")).toBe("BAD_REQUEST");
    // Past the leaving check; the closed quarter has its own rule.
    expect(await final("q1")).not.toBe("BAD_REQUEST");
    await comeBack();
  });

  it("lets the teacher save a quiz that already had extra time for them", async () => {
    const assignmentId = await newWork("Quiz with extra time", "quiz");
    const draft = {
      assignmentId,
      questions: [{ kind: "essay" as const, id: "why", prompt: "Why?", points: 10 }],
      attempts: 1,
      timeLimit: null,
      shuffle: false,
      oneAtATime: false,
      accommodations: [{ studentId: student, extraMinutes: 5, extraAttempts: 0, dueAt: null }],
    };
    await teacher().quizzes.save(draft);
    await as(student).quizzes.start({ assignmentId });
    await as(student).quizzes.submit({ assignmentId, answers: [{ kind: "essay", text: "So." }] });
    await leave(TODAY);
    expect(await code(teacher().quizzes.save(draft))).toBe("ok");
    // Nor is the essay marked, for work due after they left.
    const mark = () =>
      code(
        teacher().quizzes.mark({
          assignmentId,
          studentId: student,
          attempt: 0,
          points: [{ questionId: "why", points: 5 }],
        }),
      );
    expect(await mark()).toBe("BAD_REQUEST");
    await comeBack();
    expect(await mark()).toBe("ok");
  });

  it("refuses a rubric assessment for work due after they left", async () => {
    const assignmentId = await newWork("Rubric work");
    await teacher().rubrics.save({
      assignmentId,
      criteria: [{ title: "Accuracy", levels: [{ title: "All", points: 10 }] }],
    });
    const assess = () =>
      code(teacher().rubrics.assess({ assignmentId, studentId: student, picks: [0] }));
    await leave(TODAY);
    expect(await assess()).toBe("BAD_REQUEST");
    await comeBack();
    expect(await assess()).toBe("ok");
  });

  it("skips an imported score for work due after they left, and says why", async () => {
    const lineItemId = await newWork("Imported later");
    const { gradeMany } = await import("./gradebook.ts");
    await leave(TODAY);
    const kept = await db().transaction((tx) =>
      gradeMany(
        tx,
        {
          schoolId,
          grader: {
            id: DEMO.principal,
            stillGrades: async () => {},
            mayChangeClosed: async () => true,
          },
          importedFrom: "csv",
        },
        [{ lineItemId, studentId: student, edit: { score: 9 } }],
      ),
    );
    expect(kept).toEqual([{ reason: "studentLeft" }]);
    await comeBack();
  });

  it("locks work due after a last day still ahead, in words true before the date", async () => {
    const lineItemId = await newWork("Ahead");
    await leave("2026-12-12");
    expect(await inBook()).toEqual({ listed: true, left: false, lastDay: "2026-12-11" });
    await expect(
      teacher().gradebook.setResult({ lineItemId, studentId: student, score: 7 }),
    ).rejects.toThrow("due after the student's last day");
    await comeBack();
  });

  it("counts an imported score it will not save as skipped, in the check as in the import", async () => {
    const t = index.schoolSchema;
    await db()
      .insert(t.importRef)
      .values({ schoolId, kind: "person", source: "csv", sourceId: "ST-L", recordId: student });
    const [category] = (await teacher().assignments.list({ sectionId })).categories;
    const csv = [
      "section_id,student_id,assignment_id,assignment_title,category,points_possible,due_date,score",
      `${sectionId},ST-L,hw-l,After leaving,${category!.name},10,2026-12-15,9`,
    ].join("\n");
    const input = { kind: "grades" as const, csv };
    await leave(TODAY);
    const check = await as(DEMO.principal).imports.previewRecords(input);
    expect(check.changes.map((c) => c.record)).toEqual(["lineItem"]);
    expect(check.rowsSkipped).toMatchObject([{ code: "studentLeft" }]);
    expect(await as(DEMO.principal).imports.commitRecords(input)).toMatchObject({
      created: 1,
      rowsSkipped: check.rowsSkipped,
    });
    await comeBack();
  });

  it("leaves their work out of the class at a glance", async () => {
    const { result } = index.schoolSchema;
    const lineItemId =
      (await teacher().gradebook.section({ sectionId })).results.find(
        (r) => r.studentId === student,
      )?.lineItemId ?? "";
    await db()
      .update(result)
      .set({ status: "missing", score: null })
      .where(and(eq(result.studentId, student), eq(result.lineItemId, lineItemId)));
    const missing = async () =>
      (await teacher().gradebook.glance({ sectionId })).missingByItem.find(
        (m) => m.lineItem.id === lineItemId,
      )?.missing ?? 0;
    const before = await missing();
    expect(before).toBeGreaterThan(0);
    await leave(TODAY);
    expect(await missing()).toBe(before - 1);
    await comeBack();
  });

  // Last: disabling an account signs it out for good.
  it("keeps a past quarter's list for anyone there for part of it, disabled since or not", async () => {
    await leave("2026-10-10");
    expect(await inBook("q1")).toEqual({ listed: true, left: false, lastDay: "2026-10-09" });
    expect(await inBook()).toMatchObject({ listed: false, left: false });
    await comeBack();
    await cli("disable-person");
    expect(await inBook("q1")).toMatchObject({ listed: true });
    expect(await inBook()).toEqual({ listed: false, left: true, lastDay: undefined });
    const take = (date: string) =>
      code(
        teacher().attendance.take({
          sectionId,
          date,
          entries: [{ studentId: student, status: "present" }],
        }),
      );
    expect(await take(YESTERDAY)).toBe("ok");
    expect(await take(TODAY)).toBe("FORBIDDEN");
    await comeBack();
  });
});
