// Who may see and do what, in one place (issue 109, docs/privacy.md, ADR 0007). Procedures ask
// `can.*`, which throws FORBIDDEN; they never compare roles themselves. The signed-in person comes
// from the session (auth.ts); multi-role people (issue 119), guardianships (issue 120), dated enrolments and
// cover grants (issue 121) all count here.
import { ORPCError } from "@orpc/server";
import {
  type Audience,
  handsInOnline,
  hasRole,
  isOffice,
  isPrincipal,
  type Person,
  type PersonId,
  type SectionId,
} from "@school-os/contract";
import { and, asc, eq, inArray, isNull, lte, or, gte, sql, type Column } from "drizzle-orm";
import { schoolToday } from "./clock.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";
import type { NewNotice } from "./notifications.ts";

export type Context = {
  db: SchoolDb;
  schoolId: string;
  viewerId: PersonId | undefined;
  /** The request's origin, for links such as a calendar feed. */
  origin: string;
  /** Queues a notice for core notifications, sent once the request commits; unset where none are configured. */
  notify?: ((notice: NewNotice) => Promise<unknown>) | undefined;
};
type PersonRow = typeof t.person.$inferSelect;

export async function viewer({ db, viewerId }: Context) {
  if (!viewerId) throw new ORPCError("UNAUTHORIZED");
  const [row] = await db.select().from(t.person).where(eq(t.person.id, viewerId));
  if (!row) throw new ORPCError("UNAUTHORIZED");
  return row;
}

/** A parent's children through their guardianships, youngest first. */
export async function childrenOf(db: SchoolDb, guardianId: PersonId) {
  const rows = await db
    .select({ person: t.person })
    .from(t.guardianship)
    .innerJoin(t.person, eq(t.person.id, t.guardianship.studentId))
    .where(eq(t.guardianship.guardianId, guardianId))
    .orderBy(asc(t.person.gradeLevel), asc(t.person.givenName));
  return rows.map((r) => r.person);
}

/** A dated row is in force on `day`; a missing start or end date is open (issue 121). */
export const inForceOn = (startsOn: Column, endsOn: Column, day: string) =>
  and(or(isNull(startsOn), lte(startsOn, day)), or(isNull(endsOn), gte(endsOn, day)));

const memberOn = (day: string | undefined) =>
  day ? inForceOn(t.sectionMember.startsOn, t.sectionMember.endsOn, day) : undefined;

/** IDs of the sections a person is in, as teacher or student; only those in force on `day` if given. */
export async function sectionIdsOf(
  db: SchoolDb,
  personId: PersonId,
  kind?: "teacher" | "student",
  day?: string,
) {
  const rows = await db
    .select({ id: t.sectionMember.sectionId })
    .from(t.sectionMember)
    .where(
      and(
        eq(t.sectionMember.personId, personId),
        kind ? eq(t.sectionMember.kind, kind) : undefined,
        memberOn(day),
      ),
    );
  return [...new Set(rows.map((r) => r.id))];
}

/** Staff who are also parents never use staff powers on their own child's record (issue 119). */
const isOwnChild = async (db: SchoolDb, viewing: PersonRow, studentId: PersonId) =>
  hasRole(viewing, "parent") && (await childrenOf(db, viewing.id)).some((c) => c.id === studentId);

const seesGradesOf = async (db: SchoolDb, guardianId: PersonId, studentId: PersonId) => {
  const [g] = await db
    .select({ seesGrades: t.guardianship.seesGrades })
    .from(t.guardianship)
    .where(and(eq(t.guardianship.guardianId, guardianId), eq(t.guardianship.studentId, studentId)));
  return Boolean(g?.seesGrades);
};

async function canSeeStudent(db: SchoolDb, viewing: PersonRow, studentId: PersonId) {
  // A teacher-parent sees their own child as a parent, never through the teacher rule below.
  if (
    (hasRole(viewing, "student") && viewing.id === studentId) ||
    (await isOwnChild(db, viewing, studentId))
  )
    return true;
  if (isOffice(viewing)) return true;
  if (!hasRole(viewing, "teacher")) return false;
  // A teacher sees students enrolled today in classes they teach today.
  const today = await schoolToday(db);
  const rows = await db
    .select({ id: t.sectionMember.sectionId })
    .from(t.sectionMember)
    .where(
      and(
        eq(t.sectionMember.personId, studentId),
        memberOn(today),
        inArray(t.sectionMember.sectionId, await sectionIdsOf(db, viewing.id, "teacher", today)),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** How one viewer sees one student's grades and work. */
export type WorkView = {
  /** Staff see held (unposted) scores and comments; the student and their family only once posted. */
  seesHeld: boolean;
  /** The student's classes whose work this viewer may read. */
  sectionIds: SectionId[];
};

/**
 * The student and their guardians (with seesGrades) see every class, posted scores only; a
 * teacher-parent sees their own child this way too, never with staff powers (issue 119). Principal
 * and Office see every class with held scores; a teacher only the classes they teach today, and a
 * cover teacher none (issue 121). Undefined: no access.
 */
async function workView(
  db: SchoolDb,
  viewing: PersonRow,
  studentId: PersonId,
): Promise<WorkView | undefined> {
  const own = await sectionIdsOf(db, studentId, "student");
  if (hasRole(viewing, "student") && viewing.id === studentId)
    return { seesHeld: false, sectionIds: own };
  if (await isOwnChild(db, viewing, studentId))
    return (await seesGradesOf(db, viewing.id, studentId))
      ? { seesHeld: false, sectionIds: own }
      : undefined;
  if (isOffice(viewing)) return { seesHeld: true, sectionIds: own };
  if (!hasRole(viewing, "teacher")) return undefined;
  const taught = new Set(await sectionIdsOf(db, viewing.id, "teacher", await schoolToday(db)));
  const sectionIds = own.filter((id) => taught.has(id));
  return sectionIds.length > 0 ? { seesHeld: true, sectionIds } : undefined;
}

/** Sections a substitute covers on this day (issue 121). */
export async function coveredSectionIds(db: SchoolDb, teacherId: PersonId, day: string) {
  const rows = await db
    .select({ id: t.coverGrant.sectionId })
    .from(t.coverGrant)
    .where(
      and(
        eq(t.coverGrant.teacherId, teacherId),
        inForceOn(t.coverGrant.startsOn, t.coverGrant.endsOn, day),
      ),
    );
  return rows.map((r) => r.id);
}

const allow = (ok: boolean) => {
  if (!ok) throw new ORPCError("FORBIDDEN");
};

/** A row the database must have: one just written or read by key, or one a foreign key guarantees. None is a server bug. */
export function mustExist<T>(row: T | undefined): T {
  if (row === undefined) throw new ORPCError("INTERNAL_SERVER_ERROR");
  return row;
}

const teachesToday = async (db: SchoolDb, viewing: PersonRow, sectionId: SectionId) =>
  (await sectionIdsOf(db, viewing.id, "teacher", await schoolToday(db))).includes(sectionId);

/**
 * May this person download this stored file? Only when a record links it: an assignment's file for
 * people who may read the class's work, its students enrolled today and their guardians who see
 * grades; a submission's file for people who may see that student's work in that class.
 */
async function canReadFile(db: SchoolDb, viewing: PersonRow, key: string) {
  const linked = sql`@> ${JSON.stringify([{ key }])}::jsonb`;
  const items = await db
    .select({ sectionId: t.lineItem.sectionId })
    .from(t.lineItem)
    .where(sql`${t.lineItem.attachments} ${linked}`);
  const sectionIds = [...new Set(items.map((i) => i.sectionId))];
  if (sectionIds.length > 0) {
    if (isOffice(viewing)) return true;
    const today = await schoolToday(db);
    const taught = await sectionIdsOf(db, viewing.id, "teacher", today);
    if (sectionIds.some((id) => taught.includes(id))) return true;
    const family = [
      ...(hasRole(viewing, "student") ? [viewing.id] : []),
      ...(hasRole(viewing, "parent")
        ? (
            await db
              .select({ id: t.guardianship.studentId })
              .from(t.guardianship)
              .where(
                and(eq(t.guardianship.guardianId, viewing.id), eq(t.guardianship.seesGrades, true)),
              )
          ).map((g) => g.id)
        : []),
    ];
    if (family.length > 0) {
      const enrolled = await db
        .select({ id: t.sectionMember.personId })
        .from(t.sectionMember)
        .where(
          and(
            inArray(t.sectionMember.sectionId, sectionIds),
            eq(t.sectionMember.kind, "student"),
            inArray(t.sectionMember.personId, family),
            memberOn(today),
          ),
        )
        .limit(1);
      if (enrolled.length > 0) return true;
    }
  }
  const subs = await db
    .select({ studentId: t.submission.studentId, sectionId: t.lineItem.sectionId })
    .from(t.submission)
    .innerJoin(t.lineItem, eq(t.lineItem.id, t.submission.lineItemId))
    .where(sql`${t.submission.attachments} ${linked}`);
  for (const s of subs)
    if ((await workView(db, viewing, s.studentId))?.sectionIds.includes(s.sectionId)) return true;
  return false;
}

/** The students and classes an announcement or calendar event can reach for this person. */
export type Reach = {
  students: PersonRow[];
  sectionIds: Set<SectionId>;
  /** Admins see everything school-wide, unless they ask about one student. */
  everything: boolean;
  /** The students are the person's children, so class dates name the child. */
  forChildren: boolean;
};

/** The students a person acts for: a parent their children, a student themself, staff none. */
/** Has the admin role (any permission set); add-principal grants it to a person who lacks it. */
export const isStaffAdmin = (person: Pick<Person, "roles">) => hasRole(person, "admin");

export const studentsOf = async (db: SchoolDb, person: PersonRow) =>
  hasRole(person, "parent")
    ? await childrenOf(db, person.id)
    : hasRole(person, "student")
      ? [person]
      : [];

/** Every student, or one grade's: who a school or grade notice reaches. */
export async function gradeStudents(db: SchoolDb, gradeLevel?: number) {
  const rows = await db
    .select({ id: t.person.id, roles: t.person.roles, gradeLevel: t.person.gradeLevel })
    .from(t.person);
  return rows
    .filter(
      (p) => hasRole(p, "student") && (gradeLevel === undefined || p.gradeLevel === gradeLevel),
    )
    .map((p) => p.id);
}

/** Whose work a request means when it names no student: a student's own; other viewers must name one. */
export const ownStudentId = (viewing: PersonRow) =>
  hasRole(viewing, "student") ? viewing.id : undefined;

/** People on the staff permissions screen: everyone with the admin role. */
export const isAdminStaff = (p: PersonRow) => hasRole(p, "admin");

export async function reachOf(db: SchoolDb, person: PersonRow, studentId?: PersonId) {
  if (studentId) await can.seeStudent(db, person, studentId);
  const students = studentId
    ? await db.select().from(t.person).where(eq(t.person.id, studentId))
    : await studentsOf(db, person);
  // Only classes the person (or their child) is in today: leaving a class stops its news and feed.
  const today = await schoolToday(db);
  const members = await db
    .select({ id: t.sectionMember.sectionId })
    .from(t.sectionMember)
    .where(
      and(
        sql`(${t.sectionMember.personId} = ${person.id} and ${t.sectionMember.kind} = 'teacher') or ${inArray(
          t.sectionMember.personId,
          students.map((s) => s.id),
        )}`,
        inForceOn(t.sectionMember.startsOn, t.sectionMember.endsOn, today),
      ),
    );
  return {
    students,
    sectionIds: new Set(members.map((m) => m.id)),
    everything: isAdminStaff(person) && !studentId,
    forChildren: hasRole(person, "parent"),
  } satisfies Reach;
}

export const audienceIncludes = (a: Audience, { students, sectionIds }: Reach) =>
  a.scope === "school" ||
  (a.scope === "grade"
    ? students.some((s) => s.gradeLevel === a.gradeLevel)
    : sectionIds.has(a.sectionId));

/**
 * Calendar events a person sees (docs/privacy.md): their own personal events, but not when asking
 * about a child; project due dates, staff only (#31); the office school and grade events, not every
 * class test; everyone else what reaches their classes and children.
 */
export function seesEvent(
  person: PersonRow,
  e: { ownerId: PersonId | null; kind: string; audience: Audience },
  reach: Reach,
  studentId?: PersonId,
) {
  if (e.ownerId !== null) return e.ownerId === person.id && !studentId;
  if (e.kind === "project")
    return (hasRole(person, "teacher") || hasRole(person, "admin")) && !studentId;
  return (
    (reach.everything && e.audience.scope !== "section") || audienceIncludes(e.audience, reach)
  );
}

export const can = {
  /** A student's classes: the student, their guardians, their teachers, Principal and Office. Billing can't (issue 26). */
  seeStudent: async (db: SchoolDb, viewing: PersonRow, studentId: PersonId) =>
    allow(await canSeeStudent(db, viewing, studentId)),
  /** A class register: its teachers, a substitute covering it today, Principal and Office. */
  readRoster: async (db: SchoolDb, viewing: PersonRow, sectionId: SectionId, today: string) =>
    allow(
      (await sectionIdsOf(db, viewing.id, "teacher", today)).includes(sectionId) ||
        (await coveredSectionIds(db, viewing.id, today)).includes(sectionId) ||
        isOffice(viewing),
    ),
  /** A student's grades and work, and which classes' and whether held scores show (see workView). */
  studentWork: async (db: SchoolDb, viewing: PersonRow, studentId: PersonId) => {
    const view = await workView(db, viewing, studentId);
    if (!view) throw new ORPCError("FORBIDDEN");
    return view;
  },
  /** A class's work and results: its teachers, Principal and Office. Cover teachers don't (issue 121). */
  readWork: async (db: SchoolDb, viewing: PersonRow, sectionId: SectionId) =>
    allow(isOffice(viewing) || (await teachesToday(db, viewing, sectionId))),
  /** Setting and grading a class's work: its teachers and the Principal; the office only reads. */
  gradeWork: async (
    db: SchoolDb,
    viewing: PersonRow,
    sectionId: SectionId,
    studentId?: PersonId,
  ) => {
    allow(isPrincipal(viewing) || (await teachesToday(db, viewing, sectionId)));
    if (studentId) allow(!(await isOwnChild(db, viewing, studentId)));
  },
  /** Handing in work online: students from grade 6 enrolled in the class today (issue 128). */
  handIn: async (db: SchoolDb, viewing: PersonRow, sectionId: SectionId) =>
    allow(
      hasRole(viewing, "student") &&
        handsInOnline(viewing) &&
        (await sectionIdsOf(db, viewing.id, "student", await schoolToday(db))).includes(sectionId),
    ),
  /** Downloading a stored file: only through a record that links it (see canReadFile). */
  readFile: canReadFile,
  /** Every class in the school: Principal and Office. Billing sees no class lists. */
  seeAllSections: (viewing: PersonRow) => isOffice(viewing),
  /**
   * Classes a person may start conversations about: Principal and Office every class, a teacher
   * their own. Parents, students and Billing only reply.
   */
  messageClasses: (viewing: PersonRow) =>
    isOffice(viewing)
      ? ("all" as const)
      : hasRole(viewing, "teacher")
        ? ("own" as const)
        : ("none" as const),
  /** Opening a thread they are not in, with a recorded reason: Principal and Office (docs/privacy.md). */
  overseeThreads: (viewing: PersonRow) => allow(isOffice(viewing)),
  /** Calendar feed switches are the principal's alone (#36). */
  setFeeds: (viewing: PersonRow) => allow(isPrincipal(viewing)),
  /** Staff never mark or correct their own child's record (issue 119). */
  markStudent: async (db: SchoolDb, viewing: PersonRow, studentId: PersonId) =>
    allow(!(await isOwnChild(db, viewing, studentId))),
  /** The school's daily register: absences, corrections and export. Principal and Office. */
  keepRegister: (viewing: PersonRow) => allow(isOffice(viewing)),
  /** Granting substitute cover: Principal and Office. */
  grantCover: (actor: PersonRow) => allow(isOffice(actor)),
  /** Adding students and families from a file: Principal and Office (issue 22). */
  importPeople: (actor: PersonRow) => allow(isOffice(actor)),
  /** Staff permissions and their audit log: Principal only. */
  readPermissions: (actor: PersonRow) => allow(isPrincipal(actor)),
  /** Bulk exports that send records outside the school: Principal only (docs/privacy.md). */
  exportRecords: (actor: PersonRow) => allow(isPrincipal(actor)),
  readFeedback: (actor: PersonRow) => allow(isPrincipal(actor)),
  /** Granting admin permission sets: Principal only (#26). */
  setPermissions: (actor: PersonRow) => allow(isPrincipal(actor)),
  /** Substitute cover goes only to teachers, so only teachers have covered classes. */
  cover: (person: PersonRow) => hasRole(person, "teacher"),
  /** The audit log: the Principal reads all of it, other staff their own actions, families none. */
  readAudit: (viewing: Pick<Person, "roles" | "permissions">) =>
    isPrincipal(viewing)
      ? ("all" as const)
      : hasRole(viewing, "admin") || hasRole(viewing, "teacher")
        ? ("own" as const)
        : ("none" as const),
};

// The contract's optional fields are absent, never null.
export const present = (row: object) =>
  Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null));

/** The school's wall-clock time, written like the contract's times ("2026-12-09T08:30:00"). */
export async function schoolNow(db: SchoolDb) {
  const [school] = await db.select({ timeZone: t.school.timeZone }).from(t.school);
  if (!school) throw new ORPCError("INTERNAL_SERVER_ERROR", { message: "School not seeded." });
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: school.timeZone,
    dateStyle: "short",
    timeStyle: "medium",
  })
    .format(new Date())
    .replace(" ", "T");
}

export async function sectionOf(db: SchoolDb, id: SectionId) {
  const [row] = await db.select().from(t.section).where(eq(t.section.id, id));
  if (!row) throw new ORPCError("NOT_FOUND");
  const members = await db.select().from(t.sectionMember).where(eq(t.sectionMember.sectionId, id));
  const of = (kind: "teacher" | "student") =>
    members.filter((m) => m.kind === kind).map((m) => m.personId);
  return { ...row, teacherIds: of("teacher"), studentIds: of("student") };
}

export const isStudentOf = async (db: SchoolDb, sectionId: SectionId, studentId: PersonId) =>
  (
    await db
      .select({ id: t.sectionMember.personId })
      .from(t.sectionMember)
      .where(
        and(
          eq(t.sectionMember.sectionId, sectionId),
          eq(t.sectionMember.personId, studentId),
          eq(t.sectionMember.kind, "student"),
        ),
      )
  ).length > 0;
