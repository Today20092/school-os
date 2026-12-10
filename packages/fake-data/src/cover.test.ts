import { describe, expect, it } from "vitest";
import { DEMO, TODAY, createFakeClient } from "./index.ts";

const as = (id: string) => createFakeClient({ getViewerId: () => id });
const sub = DEMO.homeroomTeacher;
const tomorrow = "2026-12-10";

/** A class the substitute doesn't teach, with some gradebook work in it. */
async function coveredClass() {
  const school = createFakeClient({ getViewerId: () => viewer.id });
  const viewer = { id: DEMO.principal as string };
  const sections = await school.core.sections({});
  const section = sections.find((s) => s.teacherIds.includes(DEMO.teacher))!;
  expect(section.teacherIds).not.toContain(sub);
  return { school, viewer, section };
}

describe("cover grants", () => {
  it("only the principal and office can grant cover", async () => {
    const { section } = await coveredClass();
    const grant = { sectionId: section.id, teacherId: sub, startsOn: TODAY, endsOn: TODAY };
    await expect(as(DEMO.teacher).core.grantCover(grant)).rejects.toThrow("Forbidden");
    await expect(as(DEMO.billing).core.grantCover(grant)).rejects.toThrow("Forbidden");
  });

  it("lets the substitute take the register during the window, and nothing more", async () => {
    const { school, viewer, section } = await coveredClass();
    viewer.id = sub;
    await expect(school.core.roster({ sectionId: section.id })).rejects.toThrow("Forbidden");

    viewer.id = DEMO.office;
    await school.core.grantCover({
      sectionId: section.id,
      teacherId: sub,
      startsOn: TODAY,
      endsOn: TODAY,
    });

    viewer.id = sub;
    expect((await school.core.sections({})).map((s) => s.id)).toContain(section.id);
    const roster = await school.core.roster({ sectionId: section.id });
    expect(roster.length).toBeGreaterThan(0);
    const today = await school.attendance.sectionToday({ sectionId: section.id });
    const saved = await school.attendance.take({
      sectionId: section.id,
      entries: today.entries.map((e) => ({ studentId: e.student.id, status: "present" })),
      date: today.date,
    });
    expect(saved.saved).toBe(roster.length);
    viewer.id = DEMO.teacher;
    const book = await school.gradebook.section({ sectionId: section.id });
    viewer.id = sub;
    await expect(
      school.gradebook.setResult({
        lineItemId: book.lineItems[0]!.id,
        studentId: roster[0]!.id,
        score: 1,
      }),
    ).rejects.toThrow("Forbidden");

    viewer.id = DEMO.principal;
    const { log } = await school.core.permissions();
    expect(log[0]).toMatchObject({
      action: "cover.granted",
      actorId: DEMO.office,
      subjectId: sub,
      sectionId: section.id,
      startsOn: TODAY,
      endsOn: TODAY,
    });
  });

  it("gives no access outside the window", async () => {
    const { school, viewer, section } = await coveredClass();
    await school.core.grantCover({
      sectionId: section.id,
      teacherId: sub,
      startsOn: tomorrow,
      endsOn: tomorrow,
    });
    viewer.id = sub;
    expect((await school.core.sections({})).map((s) => s.id)).not.toContain(section.id);
    await expect(school.core.roster({ sectionId: section.id })).rejects.toThrow("Forbidden");
  });

  it("refuses a window that ends before it starts", async () => {
    const { school, section } = await coveredClass();
    await expect(
      school.core.grantCover({
        sectionId: section.id,
        teacherId: sub,
        startsOn: tomorrow,
        endsOn: TODAY,
      }),
    ).rejects.toThrow("Input validation failed");
  });
});

describe("dated enrolments", () => {
  it("a transferred student leaves the register but keeps their results", async () => {
    const teacher = as(DEMO.teacher);
    const [section] = await teacher.core.sections({});
    const book = await teacher.gradebook.section({ sectionId: section!.id });
    const roster = await teacher.core.roster({ sectionId: section!.id });
    const left = book.students.filter((s) => !roster.some((r) => r.id === s.id));
    expect(left).toHaveLength(1);
    const today = await teacher.attendance.sectionToday({ sectionId: section!.id });
    expect(today.entries.map((e) => e.student.id)).not.toContain(left[0]!.id);
    expect(book.results.some((r) => r.studentId === left[0]!.id)).toBe(true);
    await expect(
      teacher.attendance.take({
        sectionId: section!.id,
        entries: [{ studentId: left[0]!.id, status: "present" }],
        date: today.date,
      }),
    ).rejects.toThrow("Forbidden");
  });
});
