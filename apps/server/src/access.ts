// Who may see and do what, in one place (issue 109, docs/privacy.md, ADR 0007). Procedures ask
// `can.*`, which throws FORBIDDEN; they never compare roles themselves. The signed-in person comes
// from the session (auth.ts); multi-role people (issue 119), guardianships (issue 120), dated enrolments and
// cover grants (issue 121) all count here.
import { implement, ORPCError } from "@orpc/server";
import {
  Ability,
  type Access,
  type Audience,
  audienceIncludes,
  contract,
  handsInOnline,
  hasRole,
  holds,
  type Person,
  type PersonId,
  type RecordKind,
  type SectionId,
  type ViewerFacts,
} from "@school-os/contract";
import * as policy from "@school-os/contract";
import { and, asc, desc, eq, inArray, isNull, lte, or, gte, sql, type Column } from "drizzle-orm";
import { schoolToday } from "./clock.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";
import type { NewNotice } from "./notifications.ts";
import type { ServerFault } from "./server-errors.ts";

export type Context = {
  db: SchoolDb;
  schoolId: string;
  viewerId: PersonId | undefined;
  /** The request's origin, for links such as a calendar feed. */
  origin: string;
  /** Queues a notice for core notifications, sent once the request commits; unset where none are configured. */
  notify?: ((notice: NewNotice) => Promise<unknown>) | undefined;
  /** Queues the host's email about new feedback, once the request commits; unset where none is configured. */
  tellHost?: (() => Promise<unknown>) | undefined;
  /** Keeps an unexpected error for the incident list, saved once the request is over; unset in some tests. */
  recordFault?: ((fault: ServerFault) => unknown) | undefined;
  /** The signed-in person's Google token for the Classroom import (auth.ts: googleToken); unset in tests. */
  googleToken?:
    | (() => Promise<{ token: string; scopes: string[] } | "notConnected" | "expired">)
    | undefined;
};
type PersonRow = typeof t.person.$inferSelect;
/** A person with their staff roles, which every ability check needs. */
export type Viewer = PersonRow & { access: Access[] };

/** Who is asking and the school's day, resolved once per request by `signedIn`. */
export type Viewing = { db: SchoolDb; viewer: Viewer; today: string };
export type SignedIn = Context & Viewing;

/** The implementer for the one procedure open without a session: View as's list. */
export const open = implement(contract).$context<Context>();

/** Turns the session's person into `context.viewer` and reads the school's day once (issue 149). */
export const signedIn = open.middleware(async ({ context, next, path }) => {
  const { db, viewerId } = context;
  if (!viewerId) throw new ORPCError("UNAUTHORIZED");
  const [row] = await db.select().from(t.person).where(eq(t.person.id, viewerId));
  if (!row) throw new ORPCError("UNAUTHORIZED");
  // Staff with no role yet see no school data until the principal gives them one (issue 284).
  if (policy.refusedWithoutRole(row, path)) throw new ORPCError("FORBIDDEN");
  const [viewer] = await withAccess(db, [row]);
  return next({ context: { viewer: mustExist(viewer), today: await schoolToday(db) } });
});

/** The implementer every signed-in procedure is built on. */
export const authed = open.use(signedIn);

/** Adds each person's staff roles, with grades turned into the classes they hold now (issue 380). */
export async function withAccess<P extends { id: PersonId }>(
  db: Pick<SchoolDb, "select">,
  people: P[],
): Promise<(P & { access: Access[] })[]> {
  const ids = people.map((p) => p.id);
  const grants = ids.length
    ? await db
        .select({ personId: t.roleGrant.personId, scope: t.roleGrant.scope, role: t.staffRole })
        .from(t.roleGrant)
        .innerJoin(t.staffRole, eq(t.staffRole.id, t.roleGrant.roleId))
        .where(inArray(t.roleGrant.personId, ids))
        .orderBy(desc(t.staffRole.full), asc(t.staffRole.name))
    : [];
  const levels = grants.flatMap((g) => (g.scope.kind === "grades" ? g.scope.gradeLevels : []));
  const sections = levels.length
    ? await db
        .select({ id: t.section.id, gradeLevel: t.section.gradeLevel })
        .from(t.section)
        .where(inArray(t.section.gradeLevel, levels))
    : [];
  const limits = (scope: policy.RoleScope): Pick<policy.Access, "sectionIds" | "gradeLevels"> => {
    switch (scope.kind) {
      case "school":
        return { sectionIds: null, gradeLevels: [] };
      case "classes":
        return { sectionIds: scope.sectionIds, gradeLevels: [] };
      case "grades":
        return {
          sectionIds: sections
            .filter((s) => scope.gradeLevels.includes(s.gradeLevel))
            .map((s) => s.id),
          gradeLevels: scope.gradeLevels,
        };
      default:
        return scope satisfies never;
    }
  };
  return people.map((p) => ({
    ...p,
    access: grants
      .filter((g) => g.personId === p.id)
      .map(({ role, scope }) => ({
        roleId: role.id,
        roleName: role.name,
        full: role.full,
        abilities: role.full ? [...Ability.options] : role.abilities,
        ...limits(scope),
      })),
  }));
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

const facts = new WeakMap<Viewing, Promise<ViewerFacts>>();

/** The viewer's facts for the shared access policy, read at most once per request (issue 150). */
export function factsOf(v: Viewing) {
  let f = facts.get(v);
  if (!f) {
    f = gatherFacts(v);
    facts.set(v, f);
  }
  return f;
}

async function gatherFacts({ db, viewer, today }: Viewing): Promise<ViewerFacts> {
  const teaches = await sectionIdsOf(db, viewer.id, "teacher", today);
  const covers = hasRole(viewer, "teacher") ? await coveredSectionIds(db, viewer.id, today) : [];
  const children = await db
    .select({ studentId: t.guardianship.studentId, seesGrades: t.guardianship.seesGrades })
    .from(t.guardianship)
    .where(eq(t.guardianship.guardianId, viewer.id));
  return { person: viewer, today, teaches: new Set(teaches), covers: new Set(covers), children };
}

const canSeeStudent = async (v: Viewing, studentId: PersonId) =>
  policy.canSeeStudent(
    await factsOf(v),
    studentId,
    await sectionIdsOf(v.db, studentId, "student", v.today),
  );

const workView = async (v: Viewing, studentId: PersonId) =>
  policy.workView(await factsOf(v), studentId, await sectionIdsOf(v.db, studentId, "student"));

const isOwnChild = async (v: Viewing, studentId: PersonId) =>
  policy.isOwnChild(await factsOf(v), studentId);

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

const teachesToday = async (v: Viewing, sectionId: SectionId) =>
  (await factsOf(v)).teaches.has(sectionId);

/**
 * May this person download this stored file? Only when a record links it: an assignment's file for
 * people who may read the class's work, its students enrolled today and their guardians who see
 * grades; a unit's file for people who may read that unit; a submission's file for people who may
 * see that student's work in that class.
 */
async function canReadFile(v: Viewing, key: string) {
  const { db, viewer: viewing, today } = v;
  if (policy.hasNoRole(viewing)) return false;
  const linked = sql`@> ${JSON.stringify([{ key }])}::jsonb`;
  const items = await db
    .select({ sectionId: t.lineItem.sectionId })
    .from(t.lineItem)
    .where(sql`${t.lineItem.attachments} ${linked}`);
  const sectionIds = [...new Set(items.map((i) => i.sectionId))];
  if (sectionIds.length > 0) {
    if (sectionIds.some((id) => holds(viewing, "viewWork", id))) return true;
    const f = await factsOf(v);
    if (sectionIds.some((id) => f.teaches.has(id))) return true;
    const family = [
      ...(hasRole(viewing, "student") ? [viewing.id] : []),
      ...(hasRole(viewing, "parent")
        ? f.children.filter((c) => c.seesGrades).map((c) => c.studentId)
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
  // A unit's file: for whoever reads that unit (hidden ones staff only).
  const units = await db
    .select({ sectionId: t.unit.sectionId, hidden: t.unit.hidden })
    .from(t.unit)
    .where(sql`${t.unit.items} @> ${JSON.stringify([{ attachment: { key } }])}::jsonb`);
  for (const u of units) {
    const reader = await can.readClass(v, u.sectionId).catch((e: unknown) => {
      if (e instanceof ORPCError) return undefined;
      throw e;
    });
    if (reader && (reader.staff || !u.hidden)) return true;
  }
  const subs = await db
    .select({ studentId: t.submission.studentId, sectionId: t.lineItem.sectionId })
    .from(t.submission)
    .innerJoin(t.lineItem, eq(t.lineItem.id, t.submission.lineItemId))
    .where(sql`${t.submission.attachments} ${linked}`);
  for (const s of subs)
    if ((await workView(v, s.studentId))?.sectionIds.includes(s.sectionId)) return true;
  return false;
}

/**
 * Every stored-file key a record links: the same records canReadFile looks in. A table that starts
 * linking files must be added here, or prune-files deletes its files.
 */
export async function linkedFileKeys(db: SchoolDb) {
  const rows = [
    ...(await db.select({ attachments: t.lineItem.attachments }).from(t.lineItem)),
    ...(await db.select({ attachments: t.submission.attachments }).from(t.submission)),
  ];
  const unitFiles = (await db.select({ items: t.unit.items }).from(t.unit)).flatMap((u) =>
    u.items.flatMap((i) =>
      i.kind === "attachment" && i.attachment.kind === "file" ? [i.attachment.key] : [],
    ),
  );
  return new Set([
    ...rows.flatMap((r) => r.attachments.flatMap((a) => (a.kind === "file" ? [a.key] : []))),
    ...unitFiles,
  ]);
}

export type Reach = policy.Reach<PersonRow>;

/** Has the admin role: holds a staff role, or did. Giving someone their first staff role adds it. */
export const isStaffAdmin = (person: Pick<Person, "roles">) => hasRole(person, "admin");

/** The students a person acts for: a parent their children, a student themself, staff none. */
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

export async function reachOf(v: Viewing, studentId?: PersonId) {
  const { db, viewer: person, today } = v;
  if (studentId) await can.seeStudent(v, studentId);
  const students = studentId
    ? await db.select().from(t.person).where(eq(t.person.id, studentId))
    : await studentsOf(db, person);
  const classes = students.length
    ? await db
        .select({ id: t.sectionMember.sectionId })
        .from(t.sectionMember)
        .where(
          and(
            inArray(
              t.sectionMember.personId,
              students.map((s) => s.id),
            ),
            memberOn(today),
          ),
        )
    : [];
  return policy.reachOf(
    await factsOf(v),
    students,
    classes.map((m) => m.id),
    Boolean(studentId),
  );
}

/**
 * Calendar events a person sees (docs/privacy.md): their own personal events, but not when asking
 * about a child; project due dates, staff only (#31); the office school and grade events, not every
 * class test; teachers may opt into section events across grades.
 */
export function seesEvent(
  person: PersonRow,
  e: { ownerId: PersonId | null; kind: string; audience: Audience },
  reach: Reach,
  studentId?: PersonId,
  includeOtherSections = false,
) {
  if (e.ownerId !== null) return e.ownerId === person.id && !studentId;
  if (e.kind === "project")
    return (hasRole(person, "teacher") || hasRole(person, "admin")) && !studentId;
  return (
    (includeOtherSections &&
      hasRole(person, "teacher") &&
      !studentId &&
      e.audience.scope === "section") ||
    (reach.everything && e.audience.scope !== "section") ||
    audienceIncludes(e.audience, reach)
  );
}

const isStaff = (person: PersonRow) => hasRole(person, "teacher") || hasRole(person, "admin");

export const can = {
  /** A student's classes: the student, their guardians, their teachers, Principal and Office. Billing can't (issue 26). */
  seeStudent: async (v: Viewing, studentId: PersonId) => allow(await canSeeStudent(v, studentId)),
  /** A class register: its teachers, a substitute covering it today, Principal and Office. */
  readRoster: async ({ db, viewer: viewing }: Viewing, sectionId: SectionId, today: string) =>
    allow(
      (await sectionIdsOf(db, viewing.id, "teacher", today)).includes(sectionId) ||
        (await coveredSectionIds(db, viewing.id, today)).includes(sectionId) ||
        holds(viewing, "viewStudents", sectionId),
    ),
  /** Taking a class's attendance: its teachers, a substitute covering it that day, and roles that allow it. */
  takeRegister: async ({ db, viewer: viewing }: Viewing, sectionId: SectionId, day: string) =>
    allow(
      (await sectionIdsOf(db, viewing.id, "teacher", day)).includes(sectionId) ||
        (await coveredSectionIds(db, viewing.id, day)).includes(sectionId) ||
        holds(viewing, "takeAttendance", sectionId),
    ),
  /** A student's grades and work, and which classes' and whether held scores show (see workView). */
  studentWork: async (v: Viewing, studentId: PersonId) => {
    const view = await workView(v, studentId);
    if (!view) throw new ORPCError("FORBIDDEN");
    return view;
  },
  /** A class's work and results: its teachers, Principal and Office. Cover teachers don't (issue 121). */
  readWork: async (v: Viewing, sectionId: SectionId) =>
    allow(holds(v.viewer, "viewWork", sectionId) || (await teachesToday(v, sectionId))),
  /**
   * A class's units and syllabus (issues 193, 202): a student enrolled today and their parents read
   * them as family; otherwise its teachers, Principal and Office as staff (readWork).
   */
  readClass: async (v: Viewing, sectionId: SectionId) => {
    const { db, viewer, today } = v;
    const family = [viewer.id, ...(await childrenOf(db, viewer.id)).map((c) => c.id)];
    const [enrolled] = await db
      .select({ id: t.sectionMember.personId })
      .from(t.sectionMember)
      .where(
        and(
          eq(t.sectionMember.sectionId, sectionId),
          eq(t.sectionMember.kind, "student"),
          inArray(t.sectionMember.personId, family),
          memberOn(today),
        ),
      )
      .limit(1);
    // A student reads their own due dates; a parent the class's.
    if (enrolled)
      return { staff: false, studentId: enrolled.id === viewer.id ? viewer.id : undefined };
    allow(holds(viewer, "viewWork", sectionId) || (await teachesToday(v, sectionId)));
    return { staff: true, studentId: undefined };
  },
  /**
   * A class's discussions (issue 196): students enrolled today join them; its teachers, Principal
   * and Office read and reply. Parents and cover teachers don't.
   */
  discuss: async (v: Viewing, sectionId: SectionId) => {
    const { db, viewer, today } = v;
    if (
      hasRole(viewer, "student") &&
      (await sectionIdsOf(db, viewer.id, "student", today)).includes(sectionId)
    )
      return { student: true };
    allow(holds(viewer, "viewWork", sectionId) || (await teachesToday(v, sectionId)));
    return { student: false };
  },
  /** Setting and grading a class's work: its teachers and the Principal; the office only reads. */
  gradeWork: async (v: Viewing, sectionId: SectionId, studentId?: PersonId) => {
    allow(holds(v.viewer, "changeGrades", sectionId) || (await teachesToday(v, sectionId)));
    if (studentId) allow(!(await isOwnChild(v, studentId)));
  },
  /** Showing section events from other grades in the teacher's calendar. */
  seeOtherCalendarSections: (viewing: PersonRow) => allow(hasRole(viewing, "teacher")),
  /** Handing in work online: students from grade 6 enrolled in the class today (issue 128). */
  handIn: async ({ db, viewer: viewing, today }: Viewing, sectionId: SectionId) =>
    allow(
      hasRole(viewing, "student") &&
        handsInOnline(viewing) &&
        (await sectionIdsOf(db, viewing.id, "student", today)).includes(sectionId),
    ),
  /** Downloading a stored file: only through a record that links it (see canReadFile). */
  readFile: canReadFile,
  /** Uploading a file: staff for their classes' work, students to hand in. Parents only read. */
  uploadFile: (person: PersonRow) =>
    hasRole(person, "teacher") || hasRole(person, "admin") || hasRole(person, "student"),
  /** Every class in the school: Principal and Office. Billing sees no class lists. */
  seeAllSections: (viewing: Viewer) => holds(viewing, "viewStudents"),
  /** Starting conversations with a class's families: its teachers, and roles that allow it. Others only reply. */
  messageClass: (viewing: Viewer, section: { id: SectionId; teacherIds: PersonId[] }) =>
    holds(viewing, "startConversations", section.id) ||
    (hasRole(viewing, "teacher") && section.teacherIds.includes(viewing.id)),
  /** Opening a thread they are not in, with a recorded reason: Principal and Office (docs/privacy.md). */
  overseeThreads: (viewing: Viewer) => allow(holds(viewing, "overseeMessages")),
  /** Calendar feed switches are the principal's alone (#36). */
  setFeeds: (viewing: Viewer) => allow(holds(viewing, "manageCalendarFeeds")),
  /** Staff never mark or correct their own child's record (issue 119). */
  markStudent: async (v: Viewing, studentId: PersonId) => allow(!(await isOwnChild(v, studentId))),
  /** The school's daily register: absences, corrections and export. Principal and Office. */
  keepRegister: (viewing: Viewer) => allow(holds(viewing, "keepRegister")),
  /** Granting substitute cover: Principal and Office. */
  grantCover: (actor: Viewer) => allow(holds(actor, "grantCover")),
  /** Adding students and families from a file: Principal and Office (issue 22). */
  importPeople: (actor: Viewer) => allow(holds(actor, "managePeople")),
  /** Whether an import may create people, not just match them: Principal and Office (issue 284). */
  createPeople: (actor: Viewer) => policy.mayCreatePeople(actor),
  /**
   * Office imports everything but grades; the principal imports grades; a teacher imports their own
   * Classroom class only into a section they teach (owner, 2026-12-10).
   */
  importRecords: async (v: Viewing, kind: RecordKind | "classroom", sectionId?: SectionId) =>
    allow(
      kind === "classroom"
        ? holds(v.viewer, "importGrades") ||
            (hasRole(v.viewer, "teacher") && !!sectionId && (await teachesToday(v, sectionId)))
        : kind === "grades"
          ? holds(v.viewer, "importGrades")
          : holds(v.viewer, "managePeople"),
    ),
  /** Listing their Classroom classes: the principal, or a teacher with a class here today. */
  browseClassroom: async (v: Viewing) =>
    allow(holds(v.viewer, "importGrades") || (await factsOf(v)).teaches.size > 0),
  /** Staff permissions and their audit log: Principal only. */
  readPermissions: (actor: Viewer) => allow(holds(actor, "manageRoles")),
  /** Bulk exports that send records outside the school: Principal only (docs/privacy.md). */
  exportRecords: (actor: Viewer) => allow(holds(actor, "exportRecords")),
  readFeedback: (actor: Viewer) => allow(holds(actor, "readFeedback")),
  /** Granting admin permission sets: Principal only (#26). */
  setPermissions: (actor: Viewer) => allow(holds(actor, "manageRoles")),
  /** Substitute cover goes only to teachers, so only teachers have covered classes. */
  cover: (person: PersonRow) => hasRole(person, "teacher"),
  /** Conference slots are a teacher's own times (issue 205). */
  offerConferences: (person: PersonRow) => allow(hasRole(person, "teacher")),
  /** Projects are staff work: parents and students never reach them (#31). */
  /** The classes a person's limited staff roles cover; a whole-school role is not listed here. */
  limitedSections: (person: Viewer) =>
    hasRole(person, "admin") ? person.access.flatMap((a) => a.sectionIds ?? []) : [],
  /** Who may have classes to write about at all; messageClass decides each class. */
  writeFirst: (person: PersonRow) => isStaff(person),
  workOnProjects: (person: PersonRow) => allow(isStaff(person)),
  /** Who can own a project: staff. */
  ownProjects: (person: PersonRow) => isStaff(person),
  /** Editing or moving a project: its owner, its helpers and the Principal. */
  editProject: (person: Viewer, project: { ownerId: string; helperIds: string[] }) =>
    allow(
      project.ownerId === person.id ||
        project.helperIds.includes(person.id) ||
        holds(person, "manageProjects"),
    ),
  /** Deleting a project: its owner and the Principal. */
  deleteProject: (person: Viewer, project: { ownerId: string }) =>
    allow(project.ownerId === person.id || holds(person, "manageProjects")),
  /** Emergency texts to every family (#23): Principal only, as the contract says. */
  sendAlerts: (person: Viewer) => allow(holds(person, "sendAlerts")),
  /** Webhooks send the school's events to outside systems (#34): Principal only. */
  manageWebhooks: (person: Viewer) => allow(holds(person, "manageWebhooks")),
  /** The audit log: the Principal reads all of it, other staff their own actions, families none. */
  readAudit: (viewing: Pick<Person, "roles" | "access">) =>
    holds(viewing, "readAudit")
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
