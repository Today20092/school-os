/**
 * This oracle owns who may see a student, their work and school news, as
 * `docs/privacy.md` promises it, checked on what the functions of `src/access.ts` return.
 *
 * ```ts
 * canSeeStudent(teacher, kid, ["math"]) // → true when they teach math today; false when they only cover it
 * workView(teacherParent, ownChild, classes) // → posted scores only, in every class
 * workView(principal, ownChild, classes) // → undefined when their guardianship says no grades
 * reachOf(formerTeacher, [], [], false).sectionIds // → no classes
 * audienceIncludes({ scope: "school" }, { ...reach, familyGone: true }) // → false
 * ```
 *
 * A principal opens their own child's grades. They hold every ability in the school, but the child's
 * guardianship says "no grades". Which one wins? The guardianship: a parent never uses staff powers
 * on their own child (issue 119), so they get nothing.
 *
 * Three things decide every answer. The hats are a person's roles: they add up, except on their own
 * child. The links are what ties them to a class or a child: teaching, covering, guardianship, a staff
 * role's classes. The dates say whether a link counts today or only for past records. A link without
 * its hat gives nothing.
 *
 * Sight: for every person and student, they see the student's classes and attendance exactly when they
 * are that student, their parent, teach them today, or hold `viewStudents` for the school or a class of
 * theirs today. Covering a class isn't enough. Work: for every person and student, the student and a
 * parent who sees grades get every class with posted scores only; staff get held scores too, a teacher
 * only in classes they teach. A child who left keeps their record open to the parent. Reach: for every
 * person, class news comes from the classes they teach, their staff role's classes and their students'
 * classes. For every person who lost the teacher role, the classes they used to teach bring nothing.
 * Audience: school news stops for a family with no student left; grade and class news need a student
 * or a class in it. Dates: both ends are inclusive, and a missing one is open.
 *
 * The model reads only the generated history, never `src/`. It keeps the plan in the words of the
 * privacy table and answers with sets, so order doesn't matter where the contract gives none.
 *
 * Limits, because no document decides them: a guardian without the parent role (the import always adds
 * it), a class's news when staff ask about one student, and `readNotices` when they ask about a student
 * who isn't their own child.
 */
import {
  type Calibration,
  differs,
  type Observation,
  oracleProperty,
  pass,
} from "@tanstack/oracles";
import { type Arbitrary, array, boolean, constantFrom, integer, option, record } from "fast-check";
import { audienceIncludes, canSeeStudent, inForce, reachOf, workView } from "./access.ts";
import type { ViewerFacts } from "./access.ts";
import type { Ability } from "./abilities.ts";
import { type Audience, PersonId, type Role, SectionId } from "./schemas.ts";

// ---- The histories: one person, their hats and links, and the student they ask about.

const CLASSES = ["math", "art", "gym"] as const;
type ClassName = (typeof CLASSES)[number];
const KIDS = ["kidA", "kidB"] as const;
type Kid = (typeof KIDS)[number];
const GRANTED = ["viewStudents", "viewAssignments", "viewWork", "readNotices"] as const;

type Flags<K extends string> = Record<K, boolean>;
type Link = "none" | "noGrades" | "grades" | "leftSchool";
type Enrolment = "never" | "past" | "now";
/** A staff role: what it allows, and the classes it is for ("school" is all of them). */
type Grant = Flags<(typeof GRANTED)[number]> & { where: "school" | "none" | ClassName };
type Case = {
  roles: Flags<Role>;
  teaches: Flags<ClassName>;
  covers: Flags<ClassName>;
  links: Record<Kid, Link>;
  grants: Grant[];
  /** The student asked about: "me" is the person themself. */
  student: Kid | "me";
  enrolled: Record<ClassName, Enrolment>;
};

const classFlags = record({ math: boolean(), art: boolean(), gym: boolean() });
const link = constantFrom<Link>("none", "noGrades", "grades", "leftSchool");
const enrolment = constantFrom<Enrolment>("never", "past", "now");
const someone: Arbitrary<Case> = record({
  roles: record({ parent: boolean(), student: boolean(), teacher: boolean(), admin: boolean() }),
  teaches: classFlags,
  covers: classFlags,
  links: record({ kidA: link, kidB: link }),
  grants: array(
    record({
      viewStudents: boolean(),
      viewAssignments: boolean(),
      viewWork: boolean(),
      readNotices: boolean(),
      where: constantFrom<Grant["where"]>("school", "none", "math", "art", "gym"),
    }),
    { maxLength: 3 },
  ),
  student: constantFrom<Case["student"]>("me", "kidA", "kidB"),
  enrolled: record({ math: enrolment, art: enrolment, gym: enrolment }),
});

const none = { math: false, art: false, gym: false };
const plain: Case = {
  roles: { parent: false, student: false, teacher: false, admin: false },
  teaches: none,
  covers: none,
  links: { kidA: "none", kidB: "none" },
  grants: [],
  student: "kidA",
  enrolled: { math: "now", art: "past", gym: "never" },
};
const all = { viewStudents: true, viewAssignments: true, viewWork: true, readNotices: true };
const nothing = {
  viewStudents: false,
  viewAssignments: false,
  viewWork: false,
  readNotices: false,
};
const teacher = { ...plain.roles, teacher: true };
const math = { ...none, math: true };

/** The import gives every guardian the parent role, so a link always comes with it. */
const isParent = (c: Case) => c.roles.parent || KIDS.some((k) => c.links[k] !== "none");
const has = (c: Case, role: Role) => (role === "parent" ? isParent(c) : c.roles[role]);
const ownLink = (c: Case): Link => (c.student === "me" ? "none" : c.links[c.student]);

/** The only place that speaks production's types. */
const factsOf = (c: Case): ViewerFacts => ({
  person: {
    id: PersonId.parse("me"),
    roles: (["parent", "student", "teacher", "admin"] as const).filter((r) => has(c, r)),
    access: c.grants.map((g) => ({
      roleId: "role",
      roleName: "Role",
      full: false,
      abilities: GRANTED.filter((a) => g[a]) satisfies Ability[],
      sectionIds:
        g.where === "school" ? null : g.where === "none" ? [] : [SectionId.parse(g.where)],
      gradeLevels: [],
    })),
  },
  today: "2026-12-10",
  teaches: new Set(CLASSES.filter((k) => c.teaches[k]).map((k) => SectionId.parse(k))),
  covers: new Set(CLASSES.filter((k) => c.covers[k]).map((k) => SectionId.parse(k))),
  staff: !has(c, "student") && (has(c, "teacher") || has(c, "admin")),
  children: KIDS.filter((k) => c.links[k] !== "none").map((k) => ({
    studentId: PersonId.parse(k),
    seesGrades: c.links[k] !== "noGrades",
    ...(c.links[k] === "leftSchool" && { left: true as const }),
  })),
});
const ids = (c: Case, when: readonly Enrolment[]) =>
  CLASSES.filter((k) => when.includes(c.enrolled[k])).map((k) => SectionId.parse(k));

// ---- The model: the privacy table, in its own words.

/** A staff role counts only with the admin role, for the school or for its own classes. */
const allowed = (c: Case, ability: (typeof GRANTED)[number], where: ClassName | "school") =>
  c.roles.admin && c.grants.some((g) => g[ability] && (g.where === "school" || g.where === where));

const seesStudent = (c: Case) =>
  (c.student === "me" && c.roles.student) ||
  ownLink(c) !== "none" ||
  allowed(c, "viewStudents", "school") ||
  CLASSES.some(
    (k) =>
      c.enrolled[k] === "now" &&
      ((c.roles.teacher && c.teaches[k]) || allowed(c, "viewStudents", k)),
  );

type Work = "no access" | { held: boolean; classes: ClassName[] };
const seesWork = (c: Case): Work => {
  const ever = CLASSES.filter((k) => c.enrolled[k] !== "never");
  if (c.student === "me" && c.roles.student) return { held: false, classes: ever };
  if (ownLink(c) === "noGrades") return "no access";
  if (ownLink(c) !== "none") return { held: false, classes: ever };
  if (allowed(c, "viewWork", "school")) return { held: true, classes: ever };
  const classes = ever.filter(
    (k) => (c.roles.teacher && c.teaches[k]) || allowed(c, "viewWork", k),
  );
  return classes.length > 0 ? { held: true, classes } : "no access";
};

/** Class news without teaching: a staff role's own classes, and the students' classes today. */
const newsClasses = (c: Case) =>
  CLASSES.filter(
    (k) =>
      c.enrolled[k] === "now" ||
      (c.roles.teacher && c.teaches[k]) ||
      (c.roles.admin && c.grants.some((g) => g.viewAssignments && g.where === k)),
  );

// ---- Checks and wrong answers.

/** What production answered. Throwing is an answer too: no law allows it. */
const attempt = (ask: () => unknown) => {
  try {
    return ask();
  } catch (error) {
    return { threw: String(error) };
  }
};

const answer = (observations: readonly Observation[]) =>
  observations.find((o) => o.checkpoint === "answer")?.value;
const same = (law: string) => (_: unknown, seen: readonly Observation[], expected: unknown) =>
  differs("answer", law, answer(seen), expected) ?? pass;
/** Plants `value` as the answer, which the named law must reject. */
const wrong = (name: string, law: string, constructed: string, value: unknown) =>
  ({
    name,
    law,
    history: { constructed },
    corrupt: (seen: readonly Observation[]) =>
      seen.map((o) => (o.checkpoint === "answer" ? { ...o, value } : o)),
  }) satisfies Calibration<Case, Case>;

const caseStates = (c: Case) => [
  ...(ownLink(c) !== "none" && c.roles.teacher && CLASSES.some((k) => c.teaches[k])
    ? ["teacher of their own child"]
    : []),
  ...(ownLink(c) === "noGrades" && c.roles.admin && c.grants.some((g) => g.viewWork)
    ? ["staff whose own guardianship says no grades"]
    : []),
  ...(ownLink(c) === "leftSchool" ? ["parent of a child who left"] : []),
  ...(c.roles.teacher &&
  CLASSES.some((k) => c.covers[k] && !c.teaches[k] && c.enrolled[k] === "now")
    ? ["cover teacher"]
    : []),
  ...(c.roles.teacher && CLASSES.some((k) => c.teaches[k] && c.enrolled[k] === "past")
    ? ["ended enrolment"]
    : []),
  ...(c.roles.admin && c.grants.some((g) => g.where !== "school" && g.where !== "none")
    ? ["staff role for one class"]
    : []),
  ...(!c.roles.teacher && CLASSES.some((k) => c.teaches[k]) ? ["former teacher"] : []),
];
const STATES = [
  "teacher of their own child",
  "staff whose own guardianship says no grades",
  "parent of a child who left",
  "cover teacher",
  "ended enrolment",
  "staff role for one class",
  "former teacher",
] as const;
const CONSTRUCTED = [
  {
    name: "a teacher asks about their own child in their class",
    enters: ["teacher of their own child"],
    build: (): Case => ({
      ...plain,
      roles: { ...teacher, parent: true },
      teaches: math,
      links: { kidA: "grades", kidB: "none" },
    }),
  },
  {
    name: "a principal whose guardianship says no grades",
    enters: ["staff whose own guardianship says no grades"],
    build: (): Case => ({
      ...plain,
      roles: { ...plain.roles, admin: true, parent: true },
      grants: [{ ...all, where: "school" }],
      links: { kidA: "noGrades", kidB: "none" },
    }),
  },
  {
    name: "a parent of a child who left",
    enters: ["parent of a child who left"],
    build: (): Case => ({
      ...plain,
      roles: { ...plain.roles, parent: true },
      links: { kidA: "leftSchool", kidB: "grades" },
      enrolled: { math: "past", art: "past", gym: "never" },
    }),
  },
  {
    name: "a cover teacher",
    enters: ["cover teacher"],
    build: (): Case => ({ ...plain, roles: teacher, covers: math }),
  },
  {
    name: "a teacher of a student who left the class",
    enters: ["ended enrolment"],
    build: (): Case => ({ ...plain, roles: teacher, teaches: { ...none, art: true } }),
  },
  {
    name: "a staff role for one class",
    enters: ["staff role for one class"],
    build: (): Case => ({
      ...plain,
      roles: { ...plain.roles, admin: true },
      grants: [{ ...all, where: "math" }],
    }),
  },
  {
    name: "a former teacher who is also a parent",
    enters: ["former teacher"],
    build: (): Case => ({
      ...plain,
      roles: { ...plain.roles, parent: true },
      teaches: math,
      links: { kidA: "none", kidB: "grades" },
      enrolled: { math: "past", art: "now", gym: "never" },
    }),
  },
] as const;
const histories = {
  arbitrary: someone,
  states: STATES,
  constructed: CONSTRUCTED,
  runs: 400,
  fixedSeeds: [20261229],
} as const;

// ---- The laws.

oracleProperty<Case, boolean>({
  id: "access.sight",
  law: {
    statement:
      "For every person and student, they see the student's classes and attendance exactly when they are that student, their parent, teach them today, or hold viewStudents for the school or one of the student's classes today.",
    authority:
      "docs/privacy.md, Who sees what: 'Attendance: All | All | No | Class | Own | Own'; Enforced now: 'A parent sees only their own children; a student only themself'; 'a substitute gets the class list and the register on the covered days only'; 'A staff role limited to grades or classes reaches only those'; When a student leaves: 'The parent still reads the records of the child who left'. A former teacher: Permissions page, 'will see no school data until you make them a teacher again' (issue 284).",
    limits: "A guardian without the parent role isn't generated; no document decides it.",
  },
  owns: ["src/access.ts"],
  histories,
  reached: caseStates,
  model: seesStudent,
  driver: (c, observe) =>
    observe(
      "answer",
      attempt(() => canSeeStudent(factsOf(c), PersonId.parse(c.student), ids(c, ["now"]))),
    ),
  check: same("sight"),
  calibrations: [wrong("a cover teacher sees the student", "sight", "a cover teacher", true)],
});

oracleProperty<Case, Work>({
  id: "access.work",
  law: {
    statement:
      "For every person and student, the student and a parent who sees grades get every class with posted scores only; a guardian without seesGrades gets nothing, whatever staff role they hold; other staff get held scores in the classes they teach or their role covers.",
    authority:
      "docs/privacy.md: 'a teacher who is also a parent sees their own child only as a parent, never with staff powers' (issue 119); 'Students and parents see a score only once the teacher posts it'; 'a substitute gets the class list and the register on the covered days only, never the gradebook' (issue 121); issue 120: 'A guardian without seesGrades cannot read that child's grades or work'; issue 947: 'can open their work'.",
    limits:
      "A guardian without the parent role isn't generated. The order of the classes isn't checked.",
  },
  owns: ["src/access.ts"],
  histories,
  reached: caseStates,
  model: seesWork,
  driver: (c, observe) =>
    observe(
      "answer",
      attempt(() => {
        const view = workView(factsOf(c), PersonId.parse(c.student), ids(c, ["now", "past"]));
        return view
          ? {
              held: view.seesHeld,
              classes: CLASSES.filter((k) => view.sectionIds.some((s) => s === k)),
            }
          : "no access";
      }),
    ),
  check: same("work"),
  calibrations: [
    wrong(
      "a teacher sees held scores of their own child",
      "work",
      "a teacher asks about their own child in their class",
      { held: true, classes: ["math", "art"] },
    ),
  ],
});

type News = { classes: ClassName[]; everything: boolean; forChildren: boolean; students: string[] };
const reachAnswer = (c: Case): News => {
  const r = reachOf(factsOf(c), [c.student], ids(c, ["now"]), false);
  return {
    classes: CLASSES.filter((k) => [...r.sectionIds].some((s) => s === k)),
    everything: r.everything,
    forChildren: r.forChildren,
    students: r.students,
  };
};
const reachModel = (c: Case): News => ({
  classes: newsClasses(c),
  everything: allowed(c, "readNotices", "school"),
  forChildren: isParent(c),
  students: [c.student],
});

oracleProperty<Case, News>({
  id: "access.reach",
  law: {
    statement:
      "For every person whose classes taught are backed by the teacher role, news comes from the classes they teach, the classes their staff role covers and their students' classes today; every notice only through readNotices for the whole school.",
    authority:
      "docs/privacy.md: 'Calendar: a teacher sees their own classes, a parent their children's, the office school and grade events'; 'A teaching assistant (the ready-made role) sees the class list, attendance and assignments of their own classes'; 'an ability for the whole school does nothing through a limited role'; 'Calendar feed: a parent's names each child'.",
    limits:
      "Someone who lost the teacher role is the next law's. Asking about one student is access.reach-own-child.",
  },
  owns: ["src/access.ts"],
  histories: {
    ...histories,
    states: STATES.filter((s) => s !== "former teacher"),
    constructed: CONSTRUCTED.filter((c) => c.name !== "a former teacher who is also a parent"),
  },
  resolve: (c) => (c.roles.teacher ? c : { ...c, teaches: none }),
  reached: caseStates,
  model: reachModel,
  driver: (c, observe) =>
    observe(
      "answer",
      attempt(() => reachAnswer(c)),
    ),
  check: same("reach"),
  calibrations: [
    wrong("covering a class brings its news", "reach", "a cover teacher", {
      classes: ["math", "art"],
      everything: false,
      forChildren: false,
      students: ["kidA"],
    }),
  ],
});

oracleProperty<Case, boolean>({
  id: "access.reach-own-child",
  law: {
    statement:
      "For every staff member who asks about their own child, reading every notice gives nothing extra.",
    authority:
      "issue 119: 'A staff member who is also a parent sees their own children through the parent view'.",
    limits:
      "Only the every-notice switch: no document says whether the classes they teach show in the child's view.",
  },
  owns: ["src/access.ts"],
  histories: {
    arbitrary: someone,
    states: ["reads every notice"],
    constructed: [
      {
        name: "a principal asks about their own child",
        enters: ["reads every notice"],
        build: (): Case => ({
          ...plain,
          roles: { ...plain.roles, admin: true, parent: true },
          grants: [{ ...nothing, readNotices: true, where: "school" }],
          links: { kidA: "grades", kidB: "none" },
        }),
      },
    ],
    runs: 100,
    fixedSeeds: [20261229],
  },
  resolve: (c) => ({ ...c, student: "kidA", links: { ...c.links, kidA: "grades" } }),
  reached: (c) => (allowed(c, "readNotices", "school") ? ["reads every notice"] : []),
  model: () => false,
  driver: (c, observe) =>
    observe(
      "answer",
      attempt(() => reachOf(factsOf(c), [c.student], ids(c, ["now"]), true).everything),
    ),
  check: same("own child's view"),
  calibrations: [
    wrong("every notice shows", "own child's view", "a principal asks about their own child", true),
  ],
});

oracleProperty<Case, ClassName[]>({
  id: "access.former-teacher",
  law: {
    statement:
      "For every person without the teacher role, the classes they are still listed as teaching bring no class news.",
    authority:
      "Permissions page (apps/web/src/locales/en/permissions.ts, confirmRemoveBody), for issue 284: '{{name}} will see no school data until you make them a teacher again.'; docs/privacy.md: 'Someone without the teacher role gets nothing of a class through having taught or covered it, whatever other role they hold'.",
    limits: "What their other roles still show is access.reach's.",
  },
  owns: ["src/access.ts"],
  histories: {
    arbitrary: someone,
    states: ["former teacher"],
    constructed: CONSTRUCTED.filter((c) => c.name === "a former teacher who is also a parent"),
    runs: 100,
    fixedSeeds: [20261229],
  },
  resolve: (c) => ({ ...c, roles: { ...c.roles, teacher: false } }),
  reached: (c) => caseStates(c).filter((s) => s === "former teacher"),
  model: newsClasses,
  driver: (c, observe) =>
    observe(
      "answer",
      attempt(() => reachAnswer(c).classes),
    ),
  check: same("former teacher"),
  calibrations: [
    {
      name: "the old class still brings news",
      law: "former teacher",
      history: { constructed: "a former teacher who is also a parent" },
      corrupt: (seen) => seen.map((o) => ({ ...o, value: ["math", "art"] })),
    },
  ],
});

type Told = {
  scope: Audience["scope"];
  grade: number;
  section: ClassName;
  studentGrades: (number | null)[];
  classes: Flags<ClassName>;
  gone: boolean;
};
oracleProperty<Told, boolean>({
  id: "access.audience",
  law: {
    statement:
      "For every notice, the whole school's reaches everyone but a family with no student left, a grade's reaches whoever has a student in that grade, and a class's whoever has that class.",
    authority:
      "docs/privacy.md: 'a class announcement reaches only its families'; 'school, grade and class events; each audience sees its events'; 'Calendar: a teacher sees their own classes, a parent their children's, the office school and grade events'; When a student leaves: 'A parent or guardian keeps all of it for a child who is still at the school. With none left, they also get no school-wide news.'",
    limits: "Leaving out students who left is the server's job, before this rule.",
  },
  owns: ["src/access.ts"],
  histories: {
    arbitrary: record({
      scope: constantFrom<Told["scope"]>("school", "grade", "section"),
      grade: integer({ min: -1, max: 3 }),
      section: constantFrom<ClassName>(...CLASSES),
      studentGrades: array(option(integer({ min: -1, max: 3 })), { maxLength: 3 }),
      classes: classFlags,
      gone: boolean(),
    }),
    states: ["family gone", "in grade", "in class"],
    constructed: [
      {
        name: "school news to a family that left",
        enters: ["family gone"],
        build: (t): Told => ({ ...t, scope: "school", gone: true }),
      },
      {
        name: "grade news with a second child in it",
        enters: ["in grade"],
        build: (): Told => ({
          scope: "grade",
          grade: 0,
          section: "math",
          studentGrades: [3, 0],
          classes: none,
          gone: false,
        }),
      },
      {
        name: "class news",
        enters: ["in class"],
        build: (t): Told => ({ ...t, scope: "section", section: "math", classes: math }),
      },
    ],
    runs: 200,
    fixedSeeds: [20261229],
  },
  reached: (t) => [
    ...(t.scope === "school" && t.gone ? ["family gone"] : []),
    ...(t.scope === "grade" && t.studentGrades.includes(t.grade) ? ["in grade"] : []),
    ...(t.scope === "section" && t.classes[t.section] ? ["in class"] : []),
  ],
  model: (t) =>
    ({
      school: !t.gone,
      grade: t.studentGrades.includes(t.grade),
      section: t.classes[t.section],
    })[t.scope],
  driver: (t, observe) => {
    const audience: Audience =
      t.scope === "school"
        ? { scope: "school" }
        : t.scope === "grade"
          ? { scope: "grade", gradeLevel: t.grade }
          : { scope: "section", sectionId: SectionId.parse(t.section) };
    observe(
      "answer",
      attempt(() =>
        audienceIncludes(audience, {
          students: t.studentGrades.map((gradeLevel) => ({ gradeLevel })),
          sectionIds: new Set(CLASSES.filter((k) => t.classes[k]).map((k) => SectionId.parse(k))),
          ...(t.gone && { familyGone: true }),
        }),
      ),
    );
  },
  check: same("audience"),
  calibrations: [
    {
      name: "a family that left still gets school news",
      law: "audience",
      history: { constructed: "school news to a family that left" },
      corrupt: (seen) => seen.map((o) => ({ ...o, value: true })),
    },
  ],
});

/** Days from `day`; null is a missing date. */
type Span = { day: string; from: number | null; to: number | null };
const OFFSETS = [null, -400, -1, 0, 1, 400];
const SPANS = ["2026-12-10", "2026-12-31", "2028-02-29", "2027-01-01"].flatMap((day) =>
  OFFSETS.flatMap((from) => OFFSETS.map((to): Span => ({ day, from, to }))),
);
const shift = (day: string, days: number | null) =>
  days === null
    ? null
    : new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

oracleProperty<Span, boolean>({
  id: "access.dates",
  law: {
    statement:
      "For every day and dated row, the row counts from its first day to its last, both included; a missing date is open.",
    authority:
      "issue 121: 'Give student section enrolments start and end dates', 'cannot ... view the section after the cover expires'; docs/privacy.md: 'on the covered days only'.",
    limits:
      "Real ISO dates only. That a missing date is open is written only beside the columns, in apps/server/src/db/school-schema.ts ('Null ends_on means still enrolled'); no document says it.",
  },
  owns: ["src/access.ts"],
  histories: SPANS,
  label: (s) => `${s.day} from ${s.from ?? "open"} to ${s.to ?? "open"}`,
  model: ({ from, to }) => (from === null || from <= 0) && (to === null || to >= 0),
  driver: ({ day, from, to }, observe) =>
    observe(
      "answer",
      attempt(() => inForce(shift(day, from), shift(day, to), day)),
    ),
  check: same("dates"),
  calibrations: [
    {
      name: "the last day doesn't count",
      law: "dates",
      history: { enumerated: SPANS.findIndex((s) => s.from === 0 && s.to === 0) },
      corrupt: (seen) => seen.map((o) => ({ ...o, value: false })),
    },
  ],
});
