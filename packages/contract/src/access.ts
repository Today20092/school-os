// The privacy decisions the fake school and the server share (issue 150, docs/privacy.md, ADR 0007).
// Each side gathers the facts from its own store; these pure functions decide.
import { type Audience, hasRole, type Person, type PersonId, type SectionId } from "./schemas.ts";
import { holds, sectionsHeld } from "./abilities.ts";

/** A dated row is in force on `day`; a missing start or end date is open (issue 121). */
export const inForce = (
  startsOn: string | null | undefined,
  endsOn: string | null | undefined,
  day: string,
) => (!startsOn || startsOn <= day) && (!endsOn || day <= endsOn);

/** What the access rules need to know about the person asking, gathered once per request. */
export type ViewerFacts = {
  person: Pick<Person, "id" | "roles" | "access">;
  today: string;
  /** Classes they teach today. */
  teaches: ReadonlySet<SectionId>;
  /** Classes they cover today as a substitute. */
  covers: ReadonlySet<SectionId>;
  /**
   * Staff today, by role or named in a staff group: a group that isn't a class, and still names them
   * as its owner or staff, is theirs to run only while they are.
   */
  staff: boolean;
  /** Their guardianships, whether or not they hold the parent role. */
  /** `left`: that child has left the school; access stays, news stops (issue 925). */
  children: readonly { studentId: PersonId; seesGrades: boolean; left?: true }[];
};

/** Staff who are also parents never use staff powers on their own child's record (issue 119). */
export const isOwnChild = ({ person, children }: ViewerFacts, studentId: PersonId) =>
  hasRole(person, "parent") && children.some((c) => c.studentId === studentId);

const isSelf = ({ person }: ViewerFacts, studentId: PersonId) =>
  hasRole(person, "student") && person.id === studentId;

/** Students visible directly, or through a current enrolment. A school-wide
 * grant covers every section. Covering a class does not grant student pages. */
export function studentScope(v: ViewerFacts) {
  const { person, children, teaches } = v;
  return {
    students: [
      ...(hasRole(person, "student") ? [person.id] : []),
      ...(hasRole(person, "parent") ? children.map((child) => child.studentId) : []),
    ],
    sections: holds(person, "viewStudents")
      ? null
      : [...sectionsHeld(person, "viewStudents"), ...(hasRole(person, "teacher") ? teaches : [])],
  };
}

/** Can this viewer see this student's classes and attendance? */
export function canSeeStudent(
  v: ViewerFacts,
  studentId: PersonId,
  enrolledToday: readonly SectionId[],
) {
  const { students, sections } = studentScope(v);
  return (
    sections === null ||
    students.includes(studentId) ||
    enrolledToday.some((id) => sections.includes(id))
  );
}

/** How one viewer sees one student's grades and work. */
export type WorkView = {
  /** Staff see held (unposted) scores and comments; the student and their family only once posted. */
  seesHeld: boolean;
  /** The student's classes whose work this viewer may read. */
  sectionIds: SectionId[];
};

/**
 * The student and their guardians with seesGrades see every class, posted scores only; a
 * teacher-parent sees their own child this way too (issue 119). Principal and Office see every
 * class with held scores; a teacher only the classes they teach today, a cover teacher none
 * (issue 121). `classes` is every class the student was ever in. Undefined: no access.
 */
export function workView(
  v: ViewerFacts,
  studentId: PersonId,
  classes: readonly SectionId[],
): WorkView | undefined {
  if (isSelf(v, studentId)) return { seesHeld: false, sectionIds: [...classes] };
  if (isOwnChild(v, studentId))
    return v.children.some((c) => c.studentId === studentId && c.seesGrades)
      ? { seesHeld: false, sectionIds: [...classes] }
      : undefined;
  if (holds(v.person, "viewWork")) return { seesHeld: true, sectionIds: [...classes] };
  const teacher = hasRole(v.person, "teacher");
  const sectionIds = classes.filter(
    (id) => holds(v.person, "viewWork", id) || (teacher && v.teaches.has(id)),
  );
  return sectionIds.length > 0 ? { seesHeld: true, sectionIds } : undefined;
}

/** The students and classes an announcement or calendar event can reach for this person. */
export type Reach<S> = {
  students: S[];
  sectionIds: Set<SectionId>;
  /** Staff with `readNotices` see everything school-wide, unless they ask about one student. */
  everything: boolean;
  /** The students are the person's children, so class dates name the child. */
  forChildren: boolean;
  /** A family with no student still at the school: school-wide news stops too (issue 925). */
  familyGone?: boolean;
};

/**
 * Only classes the person teaches today or their students are enrolled in today count: leaving a
 * class stops its news and feed. `students` is the one student asked about, or whom the person
 * acts for (a parent their children, a student themself); `asked` says which.
 */
export const reachOf = <S>(
  v: ViewerFacts,
  students: S[],
  studentClassesToday: Iterable<SectionId>,
  asked: boolean,
): Reach<S> => ({
  students,
  sectionIds: new Set([
    ...(hasRole(v.person, "teacher") ? v.teaches : []),
    ...sectionsHeld(v.person, "viewAssignments"),
    ...studentClassesToday,
  ]),
  everything: holds(v.person, "readNotices") && !asked,
  forChildren: hasRole(v.person, "parent"),
});

/** Does an audience include anyone in this reach? */
export const audienceIncludes = (
  a: Audience,
  {
    students,
    sectionIds,
    familyGone,
  }: Pick<
    Reach<{ gradeLevel?: number | null | undefined }>,
    "students" | "sectionIds" | "familyGone"
  >,
) =>
  a.scope === "school"
    ? !familyGone
    : a.scope === "grade"
      ? students.some((s) => s.gradeLevel === a.gradeLevel)
      : sectionIds.has(a.sectionId);
