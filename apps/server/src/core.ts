// Core procedures the server serves so far: who is signed in, View as, and classes with their rosters.
// The access rules are ADR 0007's and docs/privacy.md's.
import { ORPCError } from "@orpc/server";
import { type PersonId, type SectionId } from "@school-os/contract";
import {
  limitsCustody,
  Person,
  planTeacherRole,
  type School,
  type Section,
} from "@school-os/contract";
import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import {
  type Context,
  type SignedIn,
  can,
  coveredSectionIds,
  inForceOn,
  mustExist,
  sectionIdsOf,
  studentsOf,
  authed,
  open,
  membersOf,
  namedInGroups,
  withAccess,
} from "./access.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";
import * as audit from "./audit.ts";
import { STAFF_ROLE, staffRoles } from "./staff-roles.ts";
import { config } from "./config.ts";
import { inbox, savePushSubscription } from "./notifications.ts";

export type { Context };

const os = authed;

type PersonRow = typeof t.person.$inferSelect;
/** A row as the contract wants it: optional fields absent, never null. */
export const present = (row: object) =>
  Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null));
export const toPerson = (row: PersonRow) => Person.parse(present(row));
/** People rows by ID; IDs with no row are left out. */
export const peopleById = async (db: SchoolDb, ids: PersonId[]) => {
  const rows = ids.length ? await db.select().from(t.person).where(inArray(t.person.id, ids)) : [];
  return new Map(rows.map((r) => [r.id, r]));
};

/**
 * Sections with their teacher and student IDs, ordered by start time. Everyone ever in them,
 * for records and reports; only members in force on `day` if given, for who may act now.
 */
export async function sectionsWhere(
  db: SchoolDb,
  ids?: SectionId[],
  day?: string,
): Promise<Section[]> {
  const rows = await db
    .select()
    .from(t.section)
    .where(ids ? inArray(t.section.id, ids) : undefined)
    .orderBy(asc(t.section.startsAt), asc(t.section.courseName));
  if (rows.length === 0) return [];
  const members = await db
    .select()
    .from(t.sectionMember)
    .where(
      and(
        inArray(
          t.sectionMember.sectionId,
          rows.map((r) => r.id),
        ),
        day ? inForceOn(t.sectionMember.startsOn, t.sectionMember.endsOn, day) : undefined,
      ),
    )
    .orderBy(asc(t.sectionMember.personId));
  return rows.map((row) => {
    const of = (kind: "teacher" | "student") =>
      members.filter((m) => m.sectionId === row.id && m.kind === kind).map((m) => m.personId);
    return { ...row, teacherIds: of("teacher"), studentIds: of("student") };
  });
}

/** The school with its grading periods, as the contract's School. */
export async function schoolRecord(db: SchoolDb, schoolId: string): Promise<School> {
  const [row] = await db.select().from(t.school).where(eq(t.school.id, schoolId));
  if (!row) throw new ORPCError("INTERNAL_SERVER_ERROR", { message: "School not seeded." });
  const { billingTool, feedSettings: _feeds, ...school } = row;
  const gradingPeriods = await db
    .select({
      id: t.gradingPeriod.id,
      name: t.gradingPeriod.name,
      startsOn: t.gradingPeriod.startsOn,
      endsOn: t.gradingPeriod.endsOn,
    })
    .from(t.gradingPeriod)
    .orderBy(asc(t.gradingPeriod.startsOn));
  return { ...school, ...(billingTool && { billingTool }), gradingPeriods };
}

/** The classes a person sees: a student's when asked about one, else the viewer's own (core.sections, home.teacher). */
export async function sectionsFor(context: SignedIn, input: { studentId?: PersonId | undefined }) {
  const { db } = context;
  const viewing = context.viewer;
  const { studentId } = input;
  if (studentId) {
    await can.seeStudent(context, studentId);
    return sectionsWhere(db, await sectionIdsOf(db, studentId, "student"));
  }
  const today = context.today;
  const covered = can.cover(viewing) ? await coveredSectionIds(db, viewing.id, today) : [];
  // Billing sees no class lists (docs/privacy.md); a limited role shows the classes it covers.
  const ids = can.seeAllSections(viewing)
    ? undefined
    : [
        ...(await sectionIdsOf(db, viewing.id, undefined, today)),
        ...covered,
        ...can.limitedSections(viewing),
      ];
  return (await sectionsWhere(db, ids)).map((s) =>
    covered.includes(s.id) ? { ...s, covering: true as const } : s,
  );
}

export const core = {
  me: os.core.me.handler(async ({ context }) => {
    const { db, schoolId } = context;
    const person = context.viewer;
    const school = await schoolRecord(db, schoolId);
    const students = await studentsOf(db, person);
    return {
      person: toPerson(person),
      school,
      students: students.map(toPerson),
      today: context.today,
    };
  }),

  viewers: open.core.viewers.handler(async ({ context: { db } }) => {
    // View as is a development tool: production never lists people, whatever the seed left behind.
    if (!config.dev) return [];
    const rows = await db
      .select({ person: t.person })
      .from(t.devViewer)
      .innerJoin(t.person, eq(t.person.id, t.devViewer.personId))
      .orderBy(asc(t.devViewer.position));
    return (
      await withAccess(
        db,
        rows.map((r) => r.person),
      )
    ).map(toPerson);
  }),

  setLanguage: os.core.setLanguage.handler(async ({ context, input }) => {
    const person = context.viewer;
    const [offered] = await context.db
      .select({ languages: t.school.languages })
      .from(t.school)
      .where(eq(t.school.id, context.schoolId));
    if (!offered?.languages.includes(input.language))
      throw new ORPCError("BAD_REQUEST", { message: "The school doesn't offer that language." });
    await context.db
      .update(t.person)
      .set({ language: input.language })
      .where(eq(t.person.id, person.id));
    return { ok: true };
  }),

  sections: os.core.sections.handler(({ context, input }) => sectionsFor(context, input)),

  roster: os.core.roster.handler(async ({ context, input }) => {
    const { db } = context;
    const [section] = await db
      .select({ id: t.section.id })
      .from(t.section)
      .where(eq(t.section.id, input.sectionId));
    if (!section) throw new ORPCError("NOT_FOUND");
    const today = context.today;
    await can.readRoster(context, section.id, today);
    // The register: students enrolled today. Past students keep their results elsewhere.
    const rows = await db
      .select({ person: t.person })
      .from(t.sectionMember)
      .innerJoin(t.person, eq(t.person.id, t.sectionMember.personId))
      .where(
        and(
          eq(t.sectionMember.sectionId, section.id),
          eq(t.sectionMember.kind, "student"),
          inForceOn(t.sectionMember.startsOn, t.sectionMember.endsOn, today),
        ),
      );
    // Staff get only the flag; custody notes stay with the office (docs/privacy.md).
    const guardianships = rows.length
      ? await db
          .select()
          .from(t.guardianship)
          .where(
            inArray(
              t.guardianship.studentId,
              rows.map((r) => r.person.id),
            ),
          )
      : [];
    const limited = new Set(guardianships.filter(limitsCustody).map((g) => g.studentId));
    return rows
      .map((r) => ({
        ...toPerson(r.person),
        ...(limited.has(r.person.id) && { custody: "askOffice" as const }),
      }))
      .sort((a, b) => a.familyName.localeCompare(b.familyName));
  }),

  grantCover: os.core.grantCover.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    const actor = context.viewer;
    can.grantCover(actor);
    const [section] = await db
      .select({ id: t.section.id })
      .from(t.section)
      .where(eq(t.section.id, input.sectionId));
    if (!section) throw new ORPCError("NOT_FOUND");
    const [teacher] = await db.select().from(t.person).where(eq(t.person.id, input.teacherId));
    if (!teacher || !can.cover(teacher))
      throw new ORPCError("BAD_REQUEST", { message: "Cover goes to a teacher." });
    const grant = { id: crypto.randomUUID(), schoolId, ...input, grantedBy: actor.id };
    return audit.change(db, async (tx) => {
      await tx.insert(t.coverGrant).values(grant);
      return {
        result: grant,
        audit: {
          schoolId,
          actorId: actor.id,
          action: "cover.granted",
          subjectId: teacher.id,
          sectionId: section.id,
          startsOn: input.startsOn,
          endsOn: input.endsOn,
        },
      };
    });
  }),

  /** Staff roles, who holds them, and the log of changes to them and of cover grants. */
  permissions: os.core.permissions.handler(async ({ context }) => {
    const { db } = context;
    const actor = context.viewer;
    can.readPermissions(actor);
    const admins = await db
      .select()
      .from(t.person)
      .where(sql`'admin' = any(${t.person.roles})`)
      .orderBy(asc(t.person.familyName));
    const groupRows = await db
      .select({
        id: t.staffGroup.id,
        name: t.staffGroup.name,
        members: t.staffGroup.members,
        roles: t.staffGroup.roles,
      })
      .from(t.staffGroup)
      .orderBy(asc(t.staffGroup.name));
    const staff = await db
      .select()
      .from(t.person)
      .where(
        or(
          sql`cardinality(${t.person.roles}) = 0`,
          sql`'teacher' = any(${t.person.roles})`,
          and(
            inArray(t.person.id, namedInGroups(groupRows)),
            sql`not ('admin' = any(${t.person.roles}))`,
          ),
        ),
      )
      .orderBy(asc(t.person.familyName), asc(t.person.givenName));
    const log = await audit.readPermissionLog(db);
    const roles = await db
      .select(STAFF_ROLE)
      .from(t.staffRole)
      .orderBy(desc(t.staffRole.full), asc(t.staffRole.name));
    const grants = await db.select().from(t.roleGrant);
    const sections = await db
      .select({
        id: t.section.id,
        courseName: t.section.courseName,
        gradeLevel: t.section.gradeLevel,
        room: t.section.room,
      })
      .from(t.section)
      .orderBy(asc(t.section.gradeLevel), asc(t.section.courseName));
    const members = await membersOf(db, groupRows, [...admins, ...staff]);
    const groups = groupRows.map((g) => ({ ...g, memberIds: [...(members.get(g.id) ?? [])] }));
    return {
      roles,
      grants,
      groups,
      sections,
      admins: admins.map(toPerson),
      staff: staff.map(toPerson),
      log,
    };
  }),

  ...staffRoles,

  /** Gives or takes the teacher role. Principal only; logged (issue 284). */
  setTeacher: os.core.setTeacher.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    const actor = context.viewer;
    can.setPermissions(actor);
    const row = await audit.change(db, async (tx) => {
      const [person] = await tx
        .select()
        .from(t.person)
        .where(eq(t.person.id, input.personId))
        .for("update");
      const plan = planTeacherRole(actor, person, input.teacher);
      if (!plan.ok || !person) throw new ORPCError(plan.ok ? "NOT_FOUND" : plan.code);
      if (!plan.changed) return { result: person, audit: null };
      const [updated] = await tx
        .update(t.person)
        .set({ roles: plan.after })
        .where(eq(t.person.id, person.id))
        .returning();
      // A removed teacher's feed links stop working, and don't come back with the role (issue 284).
      if (!input.teacher)
        await tx.delete(t.calendarFeed).where(eq(t.calendarFeed.personId, person.id));
      return {
        result: mustExist(updated),
        audit: {
          schoolId,
          actorId: actor.id,
          subjectId: person.id,
          action: input.teacher ? "role.granted" : "role.removed",
          role: "teacher",
        },
      };
    });
    return toPerson(row);
  }),

  teachers: os.core.teachers.handler(async ({ context }) => {
    const actor = context.viewer;
    can.grantCover(actor);
    const rows = await context.db
      .select()
      .from(t.person)
      .orderBy(asc(t.person.familyName), asc(t.person.givenName));
    return rows.filter(can.cover).map(toPerson);
  }),

  inbox: os.core.inbox.handler(async ({ context }) => {
    const person = context.viewer;
    return (await inbox(context.db, person.id)).map(({ readAt, createdAt, ...n }) => ({
      ...n,
      createdAt: new Date(createdAt).toISOString(),
      ...(readAt && { readAt: new Date(readAt).toISOString() }),
    }));
  }),

  savePushSubscription: os.core.savePushSubscription.handler(async ({ context, input }) => {
    const person = context.viewer;
    await savePushSubscription(context.db, person.id, input);
    return { ok: true };
  }),
};

export async function sectionOf(db: SchoolDb, id: SectionId) {
  const [section] = await sectionsWhere(db, [id]);
  if (!section) throw new ORPCError("NOT_FOUND");
  return section;
}

/** Was the student ever in the class? Past students keep their results. */
export const wasStudentOf = async (db: SchoolDb, sectionId: SectionId, studentId: PersonId) =>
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
      .limit(1)
  ).length > 0;

/** Students enrolled in the class on `day`. */
export async function studentsOn(db: SchoolDb, sectionId: SectionId, day: string) {
  const rows = await db
    .select({ person: t.person })
    .from(t.sectionMember)
    .innerJoin(t.person, eq(t.person.id, t.sectionMember.personId))
    .where(
      and(
        eq(t.sectionMember.sectionId, sectionId),
        eq(t.sectionMember.kind, "student"),
        inForceOn(t.sectionMember.startsOn, t.sectionMember.endsOn, day),
      ),
    );
  return rows.map((r) => r.person);
}
