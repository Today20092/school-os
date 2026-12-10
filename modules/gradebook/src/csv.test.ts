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
  permissions: [],
  language: "en" as const,
});

describe("gradesCsv", () => {
  it("writes one row per student with scores, flags, percent and letter, quoting every cell", () => {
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
      },
      (p) => (p === null ? null : p >= 90 ? "A" : "F"),
    );
    expect(csv.split("\r\n")).toEqual([
      '"student_id","family_name","given_name","Quiz ""1"" (10)","percent","letter"',
      '"a","Test","Ann","9","90","A"',
      '"b","Test","Bo","missing","0","F"',
      '"c","Test","Cy","","",""',
    ]);
  });
});
