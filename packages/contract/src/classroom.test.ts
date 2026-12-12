import { describe, expect, it } from "vitest";
import { type ClassroomClass, planClassroom } from "./classroom.ts";
import type { RecordsState } from "./import-records.ts";
import { PersonId, SectionId, type Person, type Section } from "./schemas.ts";

const student: Person = {
  id: PersonId.parse("p-s"),
  schoolId: "s",
  givenName: "Yusuf",
  familyName: "النجار",
  email: "yusuf@students.example",
  gradeLevel: 4,
  roles: ["student"],
  access: [],
};
const section: Section = {
  id: SectionId.parse("sec-1"),
  schoolId: "s",
  courseName: "Math 4",
  subject: "Math",
  gradeLevel: 4,
  teacherIds: [],
  studentIds: [student.id],
  room: "12",
  startsAt: 480,
  endsAt: 530,
  days: [1, 3],
};
const state: RecordsState = {
  today: "2026-12-10",
  gradingPeriods: [{ id: "q2", startsOn: "2026-11-01", endsOn: "2027-01-31" }],
  people: [student],
  refs: [],
  sections: [section],
  enrolments: [{ sectionId: section.id, studentId: student.id }],
  categories: [
    {
      id: "c-hw",
      schoolId: "s",
      sectionId: section.id,
      name: "Homework",
      weight: 0.6,
      dropLowest: 0,
    },
    {
      id: "c-q",
      schoolId: "s",
      sectionId: section.id,
      name: "Quizzes",
      weight: 0.4,
      dropLowest: 0,
    },
  ],
  lineItems: [],
  results: [],
};
const cls: ClassroomClass = {
  course: { id: "gc1", name: "Math 4" },
  students: [
    { userId: "u1", givenName: "Yusuf", familyName: "النجار", email: "YUSUF@students.example" },
    { userId: "u2", givenName: "Sami", familyName: "Haddad", email: "sami@students.example" },
  ],
  categories: [
    { id: "k1", name: "homework" },
    { id: "k2", name: "Projects" },
  ],
  gradingPeriods: [],
  coursework: [
    {
      id: "w1",
      title: "Fractions",
      maxPoints: 10,
      dueOn: "2026-12-01",
      createdOn: "2026-11-20",
      categoryId: "k1",
    },
    { id: "w2", title: "Poster", maxPoints: 20, createdOn: "2026-12-02", categoryId: "k2" },
    { id: "w3", title: "Exit ticket", createdOn: "2026-12-03" },
    {
      id: "w4",
      title: "Summer work",
      maxPoints: 5,
      dueOn: "2026-07-01",
      createdOn: "2026-06-01",
      categoryId: "k1",
    },
  ],
  grades: [
    { courseworkId: "w1", userId: "u1", returned: 8, draft: 9 },
    { courseworkId: "w1", userId: "u2", draft: 7 },
    { courseworkId: "w2", userId: "u1", draft: 18 },
  ],
};

/** Who runs the import: the office or a principal may create people; a teacher may not (issue 284). */
const office = { createsPeople: true };
const teacher = { createsPeople: false };

describe("Classroom import plan", () => {
  it("matches students by Google email and waits for a decision on the rest", () => {
    const plan = planClassroom(cls, section.id, state, [], office);
    expect(plan.unmatchedStudents).toEqual([
      { userId: "u2", name: "Sami Haddad", email: "sami@students.example" },
    ]);
    expect(plan.unmatchedCategories).toEqual([{ id: "k2", name: "Projects" }]);
    expect(plan.undecided).toBe(2);
    // Matched by name, a returned grade wins over its draft; only the decided parts are planned.
    expect(plan.ops).toEqual([
      {
        op: "saveLineItem",
        sourceId: "gc1/w1",
        item: {
          sectionId: section.id,
          categoryId: "c-hw",
          title: "Fractions",
          pointsPossible: 10,
          dueAt: "2026-12-01T23:59:00",
        },
      },
      { op: "grade", lineItemSourceId: "gc1/w1", studentId: student.id, score: 8 },
    ]);
    expect(plan.rowsSkipped).toEqual([
      { line: 0, code: "ungraded", detail: "Exit ticket" },
      { line: 0, code: "outsideYear", detail: "Summer work" },
    ]);
  });

  it("lets a teacher enrol only students the school has, and lists the rest for the office", () => {
    // A forged "create" is ignored too: only the office or a principal creates people (issue 284).
    const plan = planClassroom(
      cls,
      section.id,
      { ...state, enrolments: [] },
      [
        { kind: "student", userId: "u2", choice: "create" },
        { kind: "skipCategory", categoryId: "k2" },
      ],
      teacher,
    );
    expect(plan.createsPeople).toBe(false);
    expect(plan.undecided).toBe(0);
    expect(plan.unmatchedStudents.map((s) => s.userId)).toEqual(["u2"]);
    expect(plan.ops.filter((o) => o.op === "createStudent")).toEqual([]);
    expect(plan.ops).toContainEqual({
      op: "enrol",
      sectionId: section.id,
      studentId: student.id,
      startsOn: "2026-12-10",
    });
    expect(plan.changes).toContainEqual({
      line: 0,
      record: "student",
      action: "skip",
      name: "Sami Haddad",
      reason: "askOffice",
    });
  });

  it("creates a student and maps a category when told to", () => {
    const plan = planClassroom(
      cls,
      section.id,
      state,
      [
        { kind: "student", userId: "u2", choice: "create" },
        { kind: "mapCategory", categoryId: "k2", to: "c-q" },
      ],
      office,
    );
    expect(plan.undecided).toBe(0);
    // Decided rows stay listed, so the teacher can change their mind.
    expect(plan.unmatchedStudents.map((s) => s.userId)).toEqual(["u2"]);
    expect(plan.unmatchedCategories.map((c) => c.id)).toEqual(["k2"]);
    const id = PersonId.parse("p-gc-u2");
    expect(plan.ops).toContainEqual({
      op: "createStudent",
      id,
      sourceId: "u2",
      person: {
        givenName: "Sami",
        familyName: "Haddad",
        email: "sami@students.example",
        gradeLevel: 4,
      },
    });
    expect(plan.ops).toContainEqual({
      op: "enrol",
      sectionId: section.id,
      studentId: id,
      startsOn: "2026-12-10",
    });
    expect(plan.ops).toContainEqual({
      op: "grade",
      lineItemSourceId: "gc1/w1",
      studentId: id,
      score: 7,
    });
    // No due date: the line item falls on the day the work was set.
    expect(plan.ops).toContainEqual(
      expect.objectContaining({
        op: "saveLineItem",
        sourceId: "gc1/w2",
        item: expect.objectContaining({ categoryId: "c-q", dueAt: "2026-12-02T23:59:00" }),
      }),
    );
  });

  it("skips a student or category when told to, and a re-run finds what it made", () => {
    const skip = planClassroom(
      cls,
      section.id,
      state,
      [
        { kind: "student", userId: "u2", choice: "skip" },
        { kind: "skipCategory", categoryId: "k2" },
      ],
      office,
    );
    expect(skip.undecided).toBe(0);
    expect(skip.changes).toContainEqual({
      line: 0,
      record: "student",
      action: "skip",
      name: "Sami Haddad",
      reason: "notInSchool",
    });
    expect(skip.rowsSkipped).toContainEqual({ line: 0, code: "categorySkipped", detail: "Poster" });

    const after: RecordsState = {
      ...state,
      refs: [{ kind: "lineItem", source: "classroom", sourceId: "gc1/w1", recordId: "li-1" }],
      lineItems: [
        {
          id: "li-1",
          schoolId: "s",
          sectionId: section.id,
          categoryId: "c-hw",
          gradingPeriodId: "q2",
          title: "Fractions",
          kind: "homework",
          assignedAt: "2026-12-01T08:00:00",
          dueAt: "2026-12-01T23:59:00",
          pointsPossible: 10,
          source: "import",
        },
      ],
      results: [
        {
          id: "r",
          schoolId: "s",
          lineItemId: "li-1",
          studentId: student.id,
          status: "graded",
          score: 6,
          submittedAt: null,
          gradedAt: null,
          imported: { source: "classroom", score: 8 },
        },
      ],
    };
    const again = planClassroom(
      cls,
      section.id,
      after,
      [
        { kind: "student", userId: "u2", choice: "skip" },
        { kind: "skipCategory", categoryId: "k2" },
      ],
      office,
    );
    expect(again.ops).toEqual([]);
    expect(again.changes.map((c) => [c.record, c.action, c.reason])).toContainEqual([
      "result",
      "skip",
      "editedHere",
    ]);
  });

  it("imports grades from a closed grading period read-only", () => {
    const closedState: RecordsState = {
      ...state,
      gradingPeriods: [{ id: "q1", startsOn: "2026-08-15", endsOn: "2026-12-05" }],
    };
    const plan = planClassroom(
      cls,
      section.id,
      closedState,
      [
        { kind: "student", userId: "u2", choice: "skip" },
        { kind: "skipCategory", categoryId: "k2" },
      ],
      office,
    );
    expect(plan.ops).toContainEqual({
      op: "grade",
      lineItemSourceId: "gc1/w1",
      studentId: student.id,
      score: 8,
      readOnly: true,
    });
  });

  it("enrols a matched student who isn't in the class yet", () => {
    const plan = planClassroom(
      cls,
      section.id,
      { ...state, enrolments: [] },
      [
        { kind: "student", userId: "u2", choice: "skip" },
        { kind: "skipCategory", categoryId: "k2" },
      ],
      office,
    );
    expect(plan.ops[0]).toEqual({
      op: "enrol",
      sectionId: section.id,
      studentId: student.id,
      startsOn: "2026-12-10",
    });
  });
});
