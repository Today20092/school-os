// A made-up Google Classroom for development, tests and the fake school (issue 22), shared by both
// servers like the import rules. Each class the viewer
// teaches (every class, for the principal) has a Classroom twin: its students who have an email, one
// student school-os doesn't know, its categories plus one it doesn't have, and a few pieces of graded
// work. Nothing here is real data.
import {
  type ClassroomClass,
  ClassroomError,
  type ClassroomProblem,
  type ClassroomSource,
} from "./classroom.ts";
import type { Category } from "./modules/gradebook.ts";
import { holds } from "./abilities.ts";
import type { Person, Section } from "./schemas.ts";

const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

export type DemoClassroomSchool = {
  today: string;
  viewer: Person;
  sections: Section[];
  people: Person[];
  categories: Category[];
};

/** `fail` makes every read fail this way, to try the failure states. */
export function demoClassroom(
  school: DemoClassroomSchool,
  fail?: ClassroomProblem,
): ClassroomSource {
  const mine = () =>
    school.sections.filter(
      (s) => holds(school.viewer, "importGrades") || s.teacherIds.includes(school.viewer.id),
    );
  const check = () => {
    if (fail) throw new ClassroomError(fail);
  };
  return {
    async courses() {
      check();
      return mine().map((s) => ({ id: `gc-${s.id}`, name: s.courseName }));
    },
    async read(courseId) {
      check();
      const section = mine().find((s) => `gc-${s.id}` === courseId);
      if (!section) throw new ClassroomError({ kind: "refused" });
      const newcomer = {
        userId: `gu-new-${section.id}`,
        givenName: "Zayd",
        familyName: "Rahman",
        email: `zayd.rahman.${section.id}@students.cedarhill.example`,
      };
      // Once imported, the newcomer is in the class too: list them once.
      const students = school.people
        .filter((p) => section.studentIds.includes(p.id) && p.email && p.email !== newcomer.email)
        .map((p) => ({
          userId: `gu-${p.id}`,
          givenName: p.givenName,
          familyName: p.familyName,
          email: p.email,
        }));
      students.push(newcomer);
      const categories = [
        ...school.categories
          .filter((c) => c.sectionId === section.id)
          .map((c) => ({ id: `gk-${c.id}`, name: c.name })),
        { id: "gk-projects", name: "Classroom projects" },
      ];
      const [first, second] = categories;
      const work: ClassroomClass["coursework"] = [
        {
          id: "w1",
          title: "Reading log",
          maxPoints: 10,
          dueOn: addDays(school.today, -14),
          categoryId: first?.id,
        },
        {
          id: "w2",
          title: "Practice set",
          maxPoints: 20,
          dueOn: addDays(school.today, -7),
          categoryId: second?.id,
        },
        { id: "w3", title: "Group poster", maxPoints: 25, categoryId: "gk-projects" },
        { id: "w4", title: "Warm-up question" },
      ].map((w, i) => ({ ...w, createdOn: addDays(school.today, -20 + i) }));
      // Returned grades for most work; the latest piece is still in draft.
      const grades = students.flatMap((s, si) =>
        work
          .filter((w) => w.maxPoints)
          .map((w, wi) => {
            const score = Math.max(0, (w.maxPoints ?? 0) - ((si + wi) % 4));
            return wi === 1
              ? { courseworkId: w.id, userId: s.userId, draft: score }
              : { courseworkId: w.id, userId: s.userId, returned: score };
          }),
      );
      return {
        course: { id: courseId, name: section.courseName },
        students,
        categories,
        gradingPeriods: [],
        coursework: work,
        grades,
      };
    },
  };
}
