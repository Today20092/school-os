import type { LineItem, Person, Result } from "@school-os/contract";
import { toCsv } from "@school-os/ui/lib/csv";

type ClassGrades = {
  lineItems: LineItem[];
  students: Person[];
  results: Result[];
  averages: Record<string, number | null>;
};

/**
 * A quarter's grades as CSV, one row per student, so teachers copy them into School Pro instead of
 * retyping them (issue 129). Missing and excused work is written as such; ungraded work is blank.
 * shortcut: School Pro's import format is still unknown (#17); match its columns once we have it.
 */
export function gradesCsv(grades: ClassGrades, letter: (percent: number | null) => string | null) {
  const byKey = new Map(grades.results.map((r) => [`${r.lineItemId}:${r.studentId}`, r]));
  const cellFor = (r: Result | undefined) =>
    r?.status === "missing" || r?.status === "excused" ? r.status : (r?.score ?? "");
  return toCsv([
    [
      "student_id",
      "family_name",
      "given_name",
      ...grades.lineItems.map((item) => `${item.title} (${item.pointsPossible})`),
      "percent",
      "letter",
    ],
    ...grades.students.map((s) => {
      const average = grades.averages[s.id] ?? null;
      return [
        s.id,
        s.familyName,
        s.givenName,
        ...grades.lineItems.map((item) => cellFor(byKey.get(`${item.id}:${s.id}`))),
        average ?? "",
        letter(average) ?? "",
      ];
    }),
  ]);
}
