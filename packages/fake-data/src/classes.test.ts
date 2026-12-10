// Classes, grades and attendance on the new model: who may see and change what (docs/privacy.md, #26).
import { describe, expect, it } from "vitest";
import { Announcement, ClassGrade, Person, Section, TAKE_WINDOW_DAYS } from "@school-os/contract";
import { addDays } from "./generate.ts";
import { DEMO, createFakeClient, generateDataset } from "./index.ts";

const as = (viewerId: string) => createFakeClient({ getViewerId: () => viewerId });
const notMine = generateDataset().sections.find((s) => !s.teacherIds.includes(DEMO.teacher))!;

describe("classes and grades permissions", () => {
  it("gives a teacher their own classes and rosters, not other teachers'", async () => {
    const teacher = as(DEMO.teacher);
    const sections = (await teacher.core.sections({})).map((s) => Section.parse(s));
    expect(sections.length).toBeGreaterThan(0);
    for (const s of sections) expect(s.teacherIds).toContain(DEMO.teacher);
    const roster = await teacher.core.roster({ sectionId: sections[0]!.id });
    expect(roster.flatMap((p) => Person.parse(p).roles)).not.toContain("parent");
    await expect(teacher.core.roster({ sectionId: notMine.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(teacher.core.roster({ sectionId: "missing" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("lets a parent see only their own children", async () => {
    const parent = as(DEMO.parent);
    const grades = await parent.gradebook.studentGrades({ studentId: DEMO.student612 });
    for (const g of grades) ClassGrade.parse(g);
    await expect(
      parent.gradebook.studentGrades({ studentId: "student-new" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(parent.gradebook.section({ sectionId: notMine.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("lets a student see only themself", async () => {
    const student = as(DEMO.student612);
    await expect(student.gradebook.trend({ studentId: DEMO.student612 })).resolves.toBeDefined();
    await expect(student.gradebook.trend({ studentId: DEMO.studentHigh })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("keeps grades and class lists from the billing permission", async () => {
    const billing = as(DEMO.billing);
    await expect(
      billing.gradebook.studentGrades({ studentId: DEMO.student612 }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await billing.core.sections({})).toEqual([]);
  });

  it("lets the office see grades but not change them", async () => {
    const office = as(DEMO.office);
    const grades = await office.gradebook.studentGrades({ studentId: DEMO.student612 });
    const item = grades[0]!.recent[0]!.lineItem;
    await expect(
      office.gradebook.setResult({ lineItemId: item.id, studentId: DEMO.student612, score: 1 }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("lets the principal open and grade any class", async () => {
    const principal = as(DEMO.principal);
    const book = await principal.gradebook.section({ sectionId: notMine.id });
    const saved = await principal.gradebook.setResult({
      lineItemId: book.lineItems[0]!.id,
      studentId: book.students[0]!.id,
      score: 5,
    });
    expect(saved.score).toBe(5);
  });

  it("lets a teacher grade only their own classes", async () => {
    const teacher = as(DEMO.teacher);
    const [section] = await teacher.core.sections({});
    const book = await teacher.gradebook.section({ sectionId: section!.id });
    const saved = await teacher.gradebook.setResult({
      lineItemId: book.lineItems[0]!.id,
      studentId: book.students[0]!.id,
      score: 7,
    });
    expect(saved).toMatchObject({ score: 7, status: "graded" });
    await expect(teacher.gradebook.section({ sectionId: notMine.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});

describe("classes and grades content", () => {
  it("shows a new student's grade as empty, not zero", async () => {
    const grades = await as(DEMO.principal).gradebook.studentGrades({ studentId: "student-new" });
    expect(grades.some((g) => g.percent === null)).toBe(true);
  });

  it("gives the demo 7th grader missing work and the teacher work to grade", async () => {
    const todo = await as(DEMO.parent).assignments.todo({ studentId: DEMO.student612 });
    expect(todo.some((t) => t.state === "overdue")).toBe(true);
    expect((await as(DEMO.teacher).assignments.toGrade()).length).toBeGreaterThan(0);
  });

  it("sums the class at a glance to its roster", async () => {
    const teacher = as(DEMO.teacher);
    const [section] = await teacher.core.sections({});
    const glance = await teacher.gradebook.glance({ sectionId: section!.id });
    const counted = glance.distribution.reduce((n, d) => n + d.count, 0);
    const ungraded = section!.studentIds.length - counted;
    expect(ungraded).toBeGreaterThanOrEqual(0);
    expect(glance.hardest.length).toBeLessThanOrEqual(3);
  });

  it("takes attendance for students in the class only", async () => {
    const teacher = as(DEMO.teacher);
    const sections = await teacher.core.sections({});
    const section = sections.at(-1)!;
    const before = await teacher.attendance.sectionToday({ sectionId: section.id });
    expect(before.taken).toBe(false);
    const entries = before.entries.map((e) => ({
      studentId: e.student.id,
      status: "present" as const,
    }));
    expect(
      await teacher.attendance.take({ sectionId: section.id, entries, date: before.date }),
    ).toEqual({
      saved: entries.length,
    });
    const after = await teacher.attendance.sectionToday({ sectionId: section.id });
    expect(after.taken).toBe(true);
    expect(after.entries.every((e) => e.status === "present")).toBe(true);
    await expect(
      teacher.attendance.take({
        sectionId: section.id,
        entries: [{ studentId: DEMO.parent, status: "present" }],
        date: before.date,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      as(DEMO.parent).attendance.take({ sectionId: section.id, entries, date: before.date }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    // A register queued offline yesterday saves under yesterday; one older than the window is refused.
    expect(
      await teacher.attendance.take({
        sectionId: section.id,
        entries,
        date: addDays(before.date, -1),
      }),
    ).toEqual({ saved: entries.length });
    await expect(
      teacher.attendance.take({
        sectionId: section.id,
        entries,
        date: addDays(before.date, -TAKE_WINDOW_DAYS - 1),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(
      await teacher.attendance.take({ sectionId: section.id, entries, date: before.date }),
    ).toEqual({ saved: entries.length });
  });

  it("gives a class's announcements to its teacher", async () => {
    const list = await as(DEMO.teacher).announcements.list({});
    for (const a of list) Announcement.parse(a);
    expect(list.some((a) => a.audience.scope === "section")).toBe(true);
  });
});
