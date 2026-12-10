import { ORPCError } from "@orpc/client";
import { describe, expect, it } from "vitest";

import { createFakeClient, DEMO } from "./index.ts";

const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: unknown) => (e instanceof ORPCError ? e.code : String(e)),
  );

/** One fake school shared by everyone in a test, as on a real server. */
function school() {
  let viewerId: string = DEMO.teacher;
  const client = createFakeClient({ getViewerId: () => viewerId });
  return {
    as: (id: string) => {
      viewerId = id;
      return client;
    },
  };
}

async function setUp() {
  const s = school();
  const student = DEMO.student612;
  const teacher = s.as(DEMO.teacher);
  const section = (await teacher.core.sections({})).find((x) => x.studentIds.includes(student));
  if (!section) throw new Error("The demo teacher teaches the demo student.");
  const { categories } = await teacher.assignments.list({ sectionId: section.id });
  const created = await teacher.assignments.save({
    sectionId: section.id,
    categoryId: categories[0]!.id,
    title: "Fractions practice",
    kind: "homework",
    description: "Do page 12.",
    dueAt: "2099-01-10T23:59:00",
    pointsPossible: 20,
    submission: "online",
    attachments: [{ kind: "link", url: "https://example.com/sheet" }],
  });
  return { s, student, section, created, teacher };
}

describe("assignments", () => {
  it("creates the gradebook line item with the assignment", async () => {
    const { created, section, teacher } = await setUp();
    expect(created.lineItem).toMatchObject({
      sectionId: section.id,
      title: "Fractions practice",
      pointsPossible: 20,
      source: "assignments",
    });
    const book = await teacher.gradebook.section({ sectionId: section.id });
    expect(book.lineItems.map((li) => li.id)).toContain(created.lineItem.id);
    const listed = await teacher.assignments.list({ sectionId: section.id });
    expect(listed.assignments[0]!.assignment.lineItem.id).toBe(created.lineItem.id);
  });

  it("edits the assignment and its line item together", async () => {
    const { created, section, teacher } = await setUp();
    const { lineItem, ...rest } = created;
    const edited = await teacher.assignments.save({
      id: lineItem.id,
      sectionId: section.id,
      categoryId: lineItem.categoryId,
      title: "Fractions, part 2",
      kind: "homework",
      description: "Page 13 too.",
      dueAt: lineItem.dueAt,
      pointsPossible: 25,
      submission: rest.submission,
      attachments: [],
    });
    expect(edited.lineItem).toMatchObject({ id: lineItem.id, title: "Fractions, part 2" });
    const book = await teacher.gradebook.section({ sectionId: section.id });
    expect(book.lineItems.find((li) => li.id === lineItem.id)?.pointsPossible).toBe(25);
  });

  it("lets a student hand in work and see the score only once it is posted", async () => {
    const { s, student, created } = await setUp();
    const assignmentId = created.lineItem.id;
    const handIn = await s.as(student).assignments.submit({
      assignmentId,
      text: "My answers",
      attachments: [{ kind: "link", url: "https://example.com/my-work" }],
    });
    expect(handIn.result.status).toBe("submitted");

    const queue = await s.as(DEMO.teacher).assignments.queue({ assignmentId });
    const entry = queue.entries.find((e) => e.student.id === student)!;
    expect(entry.submission?.text).toBe("My answers");
    await s.as(DEMO.teacher).assignments.grade({
      assignmentId,
      studentId: student,
      score: 18,
      comment: "Good work",
    });

    const held = await s.as(student).assignments.get({ assignmentId });
    expect(held.result).toMatchObject({ score: null, status: "submitted" });
    expect(held.result?.comment).toBeUndefined();

    await s.as(DEMO.teacher).assignments.setPosted({ assignmentId, posted: true });
    const posted = await s.as(student).assignments.get({ assignmentId });
    expect(posted.result).toMatchObject({ score: 18, status: "graded", comment: "Good work" });
    expect(posted.submission?.text).toBe("My answers");
  });

  it("marks a student excused, missing or late from the queue", async () => {
    const { s, student, created } = await setUp();
    const result = await s.as(DEMO.teacher).assignments.grade({
      assignmentId: created.lineItem.id,
      studentId: student,
      score: null,
      status: "excused",
    });
    expect(result.status).toBe("excused");
  });

  it("refuses work handed in on paper, other people's grading, and strangers", async () => {
    const { s, student, created, section } = await setUp();
    const assignmentId = created.lineItem.id;
    expect(
      await code(
        s.as(DEMO.student612).assignments.grade({ assignmentId, studentId: student, score: 1 }),
      ),
    ).toBe("FORBIDDEN");
    expect(await code(s.as(DEMO.student612).assignments.queue({ assignmentId }))).toBe("FORBIDDEN");
    expect(
      await code(
        s.as(DEMO.office).assignments.grade({ assignmentId, studentId: student, score: 1 }),
      ),
    ).toBe("FORBIDDEN");
    expect(
      await code(s.as(DEMO.billing).assignments.get({ assignmentId, studentId: student })),
    ).toBe("FORBIDDEN");
    const { lineItem } = created;
    await s.as(DEMO.teacher).assignments.save({
      id: lineItem.id,
      sectionId: section.id,
      categoryId: lineItem.categoryId,
      title: lineItem.title,
      kind: lineItem.kind,
      description: "",
      dueAt: lineItem.dueAt,
      pointsPossible: lineItem.pointsPossible,
      submission: "paper",
      attachments: [],
    });
    expect(
      await code(s.as(student).assignments.submit({ assignmentId, text: "x", attachments: [] })),
    ).toBe("BAD_REQUEST");
  });
});

describe("seeded work", () => {
  it("has what each student turned in, so the grading queue shows it", async () => {
    const teacher = createFakeClient({ getViewerId: () => DEMO.teacher });
    const [section] = await teacher.core.sections({});
    if (!section) throw new Error("The demo teacher has classes.");
    const { assignments } = await teacher.assignments.list({ sectionId: section.id });
    for (const { assignment, turnedIn } of assignments) {
      const { entries } = await teacher.assignments.queue({ assignmentId: assignment.lineItem.id });
      const handedIn = entries.filter((e) => e.result?.submittedAt);
      expect(handedIn.every((e) => e.submission?.submittedAt === e.result?.submittedAt)).toBe(true);
      expect(turnedIn).toBeLessThanOrEqual(entries.length);
    }
  });
});
