import { describe, expect, it } from "vitest";
import { planRecords, RECORD_TEMPLATES, type RecordsState } from "./import-records.ts";
import { PersonId, SectionId, type Person, type Section } from "./schemas.ts";

const file = (kind: keyof typeof RECORD_TEMPLATES, ...lines: string[]) =>
  [
    [...RECORD_TEMPLATES[kind].required, ...RECORD_TEMPLATES[kind].optional].join(","),
    ...lines,
  ].join("\n");

const teacher: Person = {
  id: PersonId.parse("p-t"),
  schoolId: "s",
  givenName: "Amira",
  familyName: "Saleh",
  email: "amira@example.org",
  roles: ["teacher"],
  access: [],
};
const student: Person = {
  id: PersonId.parse("p-s"),
  schoolId: "s",
  givenName: "Yusuf",
  familyName: "النجار",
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
  teacherIds: [teacher.id],
  studentIds: [],
  room: "12",
  startsAt: 480,
  endsAt: 530,
  days: [1, 3],
};
const empty: RecordsState = {
  today: "2026-12-10",
  gradingPeriods: [{ id: "q2", startsOn: "2026-11-01", endsOn: "2027-01-31" }],
  people: [teacher, student],
  refs: [
    { kind: "person", source: "csv", sourceId: "S-1", recordId: student.id },
    { kind: "section", source: "csv", sourceId: "M4", recordId: section.id },
  ],
  sections: [section],
  enrolments: [],
  categories: [
    {
      id: "c-hw",
      schoolId: "s",
      sectionId: section.id,
      name: "Homework",
      weight: 1,
      dropLowest: 0,
    },
  ],
  lineItems: [],
  results: [],
};

describe("staff import", () => {
  it("adds new staff and updates one found by staff ID, never blanking a field", () => {
    const state = {
      ...empty,
      refs: [
        ...empty.refs,
        { kind: "person" as const, source: "csv", sourceId: "T-1", recordId: teacher.id },
      ],
    };
    const plan = planRecords(
      "staff",
      file(
        "staff",
        "T-1,Amira,Saleh,amira@example.org,813-555-0101,",
        "T-2,Omar,حداد,omar@example.org,,Imam",
      ),
      state,
    );
    expect(plan.changes).toEqual([
      { line: 2, record: "staff", action: "update", name: "Amira Saleh" },
      { line: 3, record: "staff", action: "create", name: "Omar حداد" },
    ]);
    expect(plan.ops[0]).toEqual({
      op: "updateStaff",
      id: teacher.id,
      set: { phone: "8135550101" },
    });
  });

  it("links a parent found by email without giving them a role", () => {
    // Roles come only from the Permissions page (issue 284).
    const parent: Person = { ...teacher, id: PersonId.parse("p-p"), roles: ["parent"] };
    const plan = planRecords("staff", file("staff", "T-9,Amira,Saleh,amira@example.org,,"), {
      ...empty,
      people: [parent],
    });
    expect(plan.ops).toEqual([
      { op: "updateStaff", id: parent.id, set: {}, link: { sourceId: "T-9" } },
    ]);
  });

  it("flags an update to someone edited in school-os since their last import", () => {
    const plan = planRecords("staff", file("staff", "T-1,Amira,Saleh,amira@example.org,,Head"), {
      ...empty,
      refs: [
        ...empty.refs,
        { kind: "person" as const, source: "csv", sourceId: "T-1", recordId: teacher.id },
      ],
      edited: [teacher.id],
    });
    expect(plan.changes).toEqual([
      {
        line: 2,
        record: "staff",
        action: "update",
        name: "Amira Saleh",
        flag: "editedSinceImport",
      },
    ]);
  });

  it("skips a row whose email belongs to someone else", () => {
    const plan = planRecords("staff", file("staff", "T-9,Nadia,Omar,amira@example.org,,"), {
      ...empty,
      people: [{ ...teacher, roles: ["parent"] }],
    });
    expect(plan.rowsSkipped).toEqual([
      { line: 2, code: "emailTaken", detail: "amira@example.org" },
    ]);
  });
});

describe("sections import", () => {
  it("reads days and times, finds the teacher by email, and updates on a re-run", () => {
    const plan = planRecords(
      "sections",
      file(
        "sections",
        "M4,Math 4,Math,4,14,Mon Wed,08:00,08:50,amira@example.org",
        "S5,Science 5,Science,5,9,2 4,9:30,10:20,amira@example.org",
        "X1,Art,Art,3,1,Funday,08:00,08:50,",
      ),
      empty,
    );
    expect(plan.changes.map((c) => [c.line, c.action])).toEqual([
      [2, "update"],
      [3, "create"],
    ]);
    expect(plan.ops[1]).toEqual({
      op: "createSection",
      sourceId: "S5",
      section: {
        courseName: "Science 5",
        subject: "Science",
        gradeLevel: 5,
        room: "9",
        days: [2, 4],
        startsAt: 570,
        endsAt: 620,
      },
      teacherId: teacher.id,
    });
    expect(plan.rowsSkipped).toEqual([{ line: 4, code: "badDays", detail: "Funday" }]);
  });
});

describe("enrolment import", () => {
  it("enrols students found by their imported IDs and skips the rest with a reason", () => {
    const plan = planRecords(
      "enrolment",
      file("enrolment", "M4,S-1,", "M4,S-404,", "NOPE,S-1,"),
      empty,
    );
    expect(plan.ops).toEqual([
      { op: "enrol", sectionId: section.id, studentId: student.id, startsOn: "2026-12-10" },
    ]);
    expect(plan.rowsSkipped).toEqual([
      { line: 3, code: "unknownStudent", detail: "S-404" },
      { line: 4, code: "unknownSection", detail: "NOPE" },
    ]);
    const again = planRecords("enrolment", file("enrolment", "M4,S-1,"), {
      ...empty,
      enrolments: [{ sectionId: section.id, studentId: student.id }],
    });
    expect(again.changes).toEqual([
      {
        line: 2,
        record: "enrolment",
        action: "skip",
        name: "Yusuf النجار · Math 4",
        reason: "alreadyEnrolled",
      },
    ]);
  });
});

describe("grades import", () => {
  const grades = (...lines: string[]) => file("grades", ...lines);

  it("creates one line item per assignment and a result per score, marked as imported", () => {
    const plan = planRecords(
      "grades",
      grades(
        "M4,S-1,hw1,Fractions,Homework,10,2026-12-01,8,Good work",
        "M4,S-1,hw2,Decimals,Quizzes,10,2026-12-03,7,",
      ),
      empty,
    );
    expect(plan.ops).toEqual([
      {
        op: "saveLineItem",
        sourceId: "M4/hw1",
        item: {
          sectionId: section.id,
          categoryId: "c-hw",
          title: "Fractions",
          pointsPossible: 10,
          dueAt: "2026-12-01T23:59:00",
        },
      },
      {
        op: "grade",
        lineItemSourceId: "M4/hw1",
        studentId: student.id,
        score: 8,
        comment: "Good work",
      },
    ]);
    expect(plan.rowsSkipped).toEqual([{ line: 3, code: "noCategory", detail: "Quizzes" }]);
  });

  it("skips points and scores that aren't finite, positive numbers (issue 312)", () => {
    const plan = planRecords(
      "grades",
      grades(
        "M4,S-1,hw1,A,Homework,Infinity,2026-12-01,8,",
        "M4,S-1,hw2,B,Homework,0,2026-12-01,8,",
        "M4,S-1,hw3,C,Homework,-5,2026-12-01,8,",
        "M4,S-1,hw4,D,Homework,1e999,2026-12-01,8,",
        "M4,S-1,hw5,E,Homework,10,2026-12-01,Infinity,",
        "M4,S-1,hw6,F,Homework,10,2026-12-01,-1,",
        "M4,S-1,hw7,G,Homework,10,2026-12-01,NaN,",
      ),
      empty,
    );
    expect(plan.rowsSkipped.map((s) => s.code)).toEqual([
      "badPoints",
      "badPoints",
      "badPoints",
      "badPoints",
      "badScore",
      "badScore",
      "badScore",
    ]);
    expect(plan.ops.filter((o) => o.op === "grade")).toEqual([]);
  });

  it("reads a spreadsheet's file: BOM, CRLF, quoted commas and quotes, Arabic with tashkeel", () => {
    const text =
      "﻿" +
      grades('"M4","S-1",hw1,"Fractions, ""part 1""",Homework,10,2026-12-01,8,"أَحْسَنْتَ"').replace(
        /\n/g,
        "\r\n",
      ) +
      "\r\n";
    const plan = planRecords("grades", text, empty);
    expect(plan.rowsSkipped).toEqual([]);
    expect(plan.ops).toMatchObject([
      { op: "saveLineItem", item: { title: 'Fractions, "part 1"' } },
      { op: "grade", score: 8, comment: "أَحْسَنْتَ" },
    ]);
  });

  it("imports a grade in a grading period that has ended as read-only", () => {
    const plan = planRecords("grades", grades("M4,S-1,hw0,Place value,Homework,10,2026-10-01,9,"), {
      ...empty,
      gradingPeriods: [
        { id: "q1", startsOn: "2026-08-12", endsOn: "2026-10-23" },
        ...empty.gradingPeriods,
      ],
    });
    expect(plan.ops[1]).toEqual({
      op: "grade",
      lineItemSourceId: "M4/hw0",
      studentId: student.id,
      score: 9,
      readOnly: true,
    });
    expect(plan.changes[1]).toEqual({
      line: 2,
      record: "result",
      action: "create",
      name: "Yusuf النجار · Place value",
      flag: "readOnly",
    });
  });

  it("leaves an unchanged score alone on a re-run", () => {
    const state: RecordsState = {
      ...empty,
      refs: [
        ...empty.refs,
        { kind: "lineItem", source: "csv", sourceId: "M4/hw1", recordId: "li-1" },
      ],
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
          score: 8,
          submittedAt: null,
          gradedAt: null,
        },
      ],
    };
    const plan = planRecords(
      "grades",
      grades("M4,S-1,hw1,Fractions,Homework,10,2026-12-01,8,"),
      state,
    );
    expect(plan.ops).toEqual([]);
    expect(plan.changes.map((c) => [c.record, c.action, c.reason])).toEqual([
      ["lineItem", "skip", "unchanged"],
      ["result", "skip", "unchanged"],
    ]);

    // A teacher changed the imported 8 to 6: a re-run keeps the teacher's score.
    const edited: RecordsState = {
      ...state,
      results: state.results.map((r) => ({
        ...r,
        score: 6,
        imported: { source: "csv", score: 8 },
      })),
    };
    const again = planRecords(
      "grades",
      grades("M4,S-1,hw1,Fractions,Homework,10,2026-12-01,9,"),
      edited,
    );
    expect(again.ops).toEqual([]);
    expect(again.changes.at(-1)).toMatchObject({
      record: "result",
      action: "skip",
      reason: "editedHere",
    });
  });

  describe("re-running over grades already here", () => {
    const q1 = { id: "q1", startsOn: "2026-08-12", endsOn: "2026-10-23" };
    const item = (id: string, gradingPeriodId: string, dueAt: string) => ({
      id,
      schoolId: "s",
      sectionId: section.id,
      categoryId: "c-hw",
      gradingPeriodId,
      title: "Place value",
      kind: "homework" as const,
      assignedAt: `${dueAt.slice(0, 10)}T08:00:00`,
      dueAt,
      pointsPossible: 10,
      source: "import" as const,
    });
    const scored = (lineItemId: string, extra: object) => ({
      id: "r",
      schoolId: "s",
      lineItemId,
      studentId: student.id,
      status: "graded" as const,
      score: 9,
      submittedAt: null,
      gradedAt: null,
      ...extra,
    });
    const closed: RecordsState = {
      ...empty,
      gradingPeriods: [q1, ...empty.gradingPeriods],
      refs: [
        ...empty.refs,
        { kind: "lineItem", source: "csv", sourceId: "M4/hw0", recordId: "li-0" },
      ],
      lineItems: [item("li-0", "q1", "2026-10-01T23:59:00")],
      results: [scored("li-0", { readOnly: true, imported: { source: "csv", score: 9 } })],
    };

    it("leaves a closed period's grade and points possible as they are, and says so", () => {
      const plan = planRecords(
        "grades",
        grades("M4,S-1,hw0,Place value,Homework,20,2026-10-01,5,"),
        closed,
      );
      expect(plan.ops).toEqual([]);
      expect(plan.rowsSkipped).toEqual([
        { line: 2, code: "readOnly", detail: "Yusuf النجار · Place value" },
      ]);
    });

    it("keeps and flags a grade a teacher typed here by hand", () => {
      const state: RecordsState = {
        ...empty,
        refs: [
          ...empty.refs,
          { kind: "lineItem", source: "csv", sourceId: "M4/hw1", recordId: "li-1" },
        ],
        lineItems: [item("li-1", "q2", "2026-12-01T23:59:00")],
        results: [scored("li-1", {})],
      };
      const plan = planRecords(
        "grades",
        grades("M4,S-1,hw1,Place value,Homework,10,2026-12-01,4,"),
        state,
      );
      expect(plan.ops).toEqual([]);
      expect(plan.changes.at(-1)).toMatchObject({
        action: "skip",
        reason: "editedHere",
        flag: "editedSinceImport",
      });
    });

    it("imports only the current school year's grades", () => {
      const lastYear = { id: "q4-25", startsOn: "2026-04-01", endsOn: "2026-06-05" };
      const plan = planRecords("grades", grades("M4,S-1,hw9,Old,Homework,10,2026-05-01,9,"), {
        ...empty,
        gradingPeriods: [lastYear, ...empty.gradingPeriods],
      });
      expect(plan.ops).toEqual([]);
      expect(plan.rowsSkipped).toEqual([{ line: 2, code: "outsideYear", detail: "2026-05-01" }]);
    });
  });
});
