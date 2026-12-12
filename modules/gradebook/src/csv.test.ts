import { describe, expect, it } from "vitest";
import { PersonId, SectionId } from "@school-os/contract";

import { gradesCsv } from "./csv.ts";

const base = { schoolId: "s", submittedAt: null, gradedAt: null };
const item = {
  id: "w1",
  schoolId: "s",
  sectionId: SectionId.parse("c"),
  categoryId: "k",
  gradingPeriodId: "q2",
  title: 'Quiz "1"',
  kind: "quiz" as const,
  assignedAt: "2026-12-01T08:00:00",
  dueAt: "2026-12-02T08:00:00",
  pointsPossible: 10,
  source: "assignments" as const,
};
const person = (id: string, givenName: string) => ({
  id: PersonId.parse(id),
  schoolId: "s",
  givenName,
  familyName: "Test",
  roles: ["student" as const],
  access: [],
  language: "en" as const,
});

describe("gradesCsv", () => {
  it("writes one row per student with scores, flags, percent and letter, quoting every cell; a final grade replaces the average", () => {
    const csv = gradesCsv(
      {
        lineItems: [item],
        students: [person("a", "Ann"), person("b", "Bo"), person("c", "Cy")],
        results: [
          {
            ...base,
            id: "1",
            lineItemId: "w1",
            studentId: PersonId.parse("a"),
            status: "graded",
            score: 9,
          },
          {
            ...base,
            id: "2",
            lineItemId: "w1",
            studentId: PersonId.parse("b"),
            status: "missing",
            score: null,
          },
        ],
        averages: { a: 90, b: 0, c: null },
        overrides: { b: 95 },
        rules: { latePercentPerDay: 0, missingPercent: 0 },
        dueDates: [],
      },
      (p) => (p === null ? null : p >= 90 ? "A" : "F"),
    );
    expect(csv.split("\r\n")).toEqual([
      '"student_id","family_name","given_name","Quiz ""1"" (10)","percent","letter"',
      '"a","Test","Ann","9","90","A"',
      '"b","Test","Bo","missing","95","A"',
      '"c","Test","Cy","","",""',
    ]);
  });

  it("writes scores as they count under the class's late and missing rules", () => {
    const result = (student: string, status: "graded" | "missing", score: number | null) => ({
      ...base,
      id: student,
      lineItemId: "w1",
      studentId: PersonId.parse(student),
      status,
      score,
    });
    const csv = gradesCsv(
      {
        lineItems: [item],
        students: [person("a", "Ann"), person("b", "Bo")],
        // Ann handed it in a day and a bit late: two days at 10% of 10 points.
        results: [
          { ...result("a", "graded", 9), submittedAt: "2026-12-03T09:00:00" },
          result("b", "missing", null),
        ],
        averages: { a: 70, b: 50 },
        overrides: {},
        rules: { latePercentPerDay: 10, missingPercent: 50 },
        dueDates: [],
      },
      () => null,
    );
    expect(csv.split("\r\n").slice(1)).toEqual([
      '"a","Test","Ann","7","70",""',
      '"b","Test","Bo","5","50",""',
    ]);
  });

  it("defuses formulas in names and titles, keeps Arabic with tashkeel and extra credit (issue 312)", () => {
    const long = "ت".repeat(500);
    const csv = gradesCsv(
      {
        lineItems: [{ ...item, title: '=HYPERLINK("http://x")' }],
        students: [
          { ...person("a", "=CMD|' /C calc'!A0"), familyName: "@SUM(A1)" },
          { ...person("b", "+1"), familyName: "-2" },
          { ...person("c", "يُوسُفُ"), familyName: long },
        ],
        results: [
          {
            ...base,
            id: "1",
            lineItemId: "w1",
            studentId: PersonId.parse("a"),
            status: "graded",
            score: 12,
          },
        ],
        averages: { a: 120 },
        overrides: {},
        rules: { latePercentPerDay: 0, missingPercent: 0 },
        dueDates: [],
      },
      () => null,
    );
    expect(csv.split("\r\n")).toEqual([
      '"student_id","family_name","given_name","\'=HYPERLINK(""http://x"") (10)","percent","letter"',
      '"a","\'@SUM(A1)","\'=CMD|\' /C calc\'!A0","12","120",""',
      '"b","\'-2","\'+1","","",""',
      `"c","${long}","يُوسُفُ","","",""`,
    ]);
  });
});
