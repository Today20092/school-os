// Core procedures the server serves so far: who is signed in, View as, and classes with their rosters.
// The access rules are ADR 0007's and docs/privacy.md's.
import { ORPCError } from "@orpc/server";
import {
  type PersonId,
  type SectionId,
  seesGroupsByRole,
  mayManageGroup,
} from "@school-os/contract";
import {
  limitsCustody,
  Person,
  planTeacherRole,
  type School,
  type Section,
} from "@school-os/contract";
import { and, asc, desc, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  type Context,
  type SignedIn,
  type Viewing,
  can,
  coveredSectionIds,
  factsOf,
  inForceOn,
  mustExist,
  sectionIdsOf,
  awayOn,
  memberOn,
  studentsOf,
  personRow,
  authed,
  open,
  membersOf,
  namedInGroups,
  withAccess,
  isAtSchool,
  atSchool,
  lastDayOf,
} from "./access.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";
import { batched, both, byId, shared } from "./db/share.ts";
import * as audit from "./audit.ts";
import { runsAnyGroup } from "./groups.ts";
import { STAFF_ROLE, staffRoles, versionOfGroup } from "./staff-roles.ts";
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
  const rows = (await Promise.all([...new Set(ids)].map((id) => personRow(db, id)))).flat();
  return new Map(rows.map((r) => [r.id, r]));
};

/**
 * Sections with their teacher and student IDs, ordered by start time. Everyone ever in them,
 * for records and reports; only members in force on `day` if given, for who may act now.
 */
export const sectionsWhere = (db: SchoolDb, ids?: SectionId[], day?: string, leftToo = false) =>
  // Sorted, so requests for the same classes share one read; the query orders the answer.
  readSections(db, ids?.toSorted(), day, leftToo);

const readSections = shared(
  async (db: SchoolDb, ids?: SectionId[], day?: string, leftToo?: boolean): Promise<Section[]> => {
    const sections = db
      .select()
      .from(t.section)
      .where(ids ? inArray(t.section.id, ids) : undefined)
      .orderBy(asc(t.section.startsAt), asc(t.section.courseName));
    const inThem = db
      .select()
      .from(t.sectionMember)
      .where(
        and(
          ids ? inArray(t.sectionMember.sectionId, ids) : undefined,
          // `leftToo`: in force on `day` whether or not the student has left the school.
          day && leftToo
            ? inForceOn(t.sectionMember.startsOn, t.sectionMember.endsOn, day)
            : memberOn(day),
        ),
      )
      .orderBy(asc(t.sectionMember.personId));
    const [rows, members] = await both(db, sections, inThem);
    return rows.map((row) => {
      const of = (kind: "teacher" | "student") =>
        members.filter((m) => m.sectionId === row.id && m.kind === kind).map((m) => m.personId);
      return { ...row, teacherIds: of("teacher"), studentIds: of("student") };
    });
  },
);

/** These classes as the viewer may read them, each with the student list `can.classList` gives them. */
export async function classesFor(v: Viewing, sections: Section[], studentId?: PersonId) {
  const f = await factsOf(v);
  return sections.map((s) => ({ ...s, studentIds: can.classList(f, s, studentId) }));
}

/** The school with its grading periods, as the contract's School. */
export const schoolRecord = shared(async (db: SchoolDb, schoolId: string): Promise<School> => {
  const [row] = await db.select().from(t.school).where(eq(t.school.id, schoolId));
  if (!row) throw new ORPCError("INTERNAL_SERVER_ERROR", { message: "School not seeded." });
  const {
    billingTool,
    feedSettings: _feeds,
    requireAllGuardians: _documents,
    surveyRules: _surveys,
    printSettings: print,
    ...school
  } = row;
  const gradingPeriods = await db
    .select({
      id: t.gradingPeriod.id,
      name: t.gradingPeriod.name,
      startsOn: t.gradingPeriod.startsOn,
      endsOn: t.gradingPeriod.endsOn,
    })
    .from(t.gradingPeriod)
    .orderBy(asc(t.gradingPeriod.startsOn));
  return {
    ...school,
    ...(billingTool && { billingTool }),
    gradingPeriods,
    print,
  };
});

/** The classes a person sees: a student's when asked about one, else the viewer's own (core.sections, home.teacher). */
export async function sectionsFor(context: SignedIn, input: { studentId?: PersonId | undefined }) {
  const { db } = context;
  const viewing = context.viewer;
  const { studentId } = input;
  if (studentId) {
    await can.seeStudent(context, studentId);
    const sections = await sectionsWhere(db, await sectionIdsOf(db, studentId, "student"));
    return classesFor(context, sections, studentId);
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
  const [classes, away] = await Promise.all([sectionsWhere(db, ids), awayOn(db, today)]);
  // The viewer's class lists and counts are today's (issue 947).
  const here = classes.map((s) => ({
    ...s,
    studentIds: s.studentIds.filter((id) => !away.has(id)),
  }));
  return (await classesFor(context, here)).map((s) =>
    covered.includes(s.id) ? { ...s, covering: true as const } : s,
  );
}

export const core = {
  me: os.core.me.handler(async ({ context }) => {
    const { db, schoolId } = context;
    const person = context.viewer;
    const me = toPerson(person);
    const [school, students, runs] = await Promise.all([
      schoolRecord(db, schoolId),
      studentsOf(db, person),
      // Asked only where the answer changes the menu.
      !seesGroupsByRole(me) && (await factsOf(context)).staff && runsAnyGroup(db, person.id),
    ]);
    return {
      person: { ...me, ...(runs && { runsGroup: true as const }) },
      school,
      // Children still at the school come first, so screens open on one of them (issue 925).
      students: students
        .map((s) => ({
          ...toPerson(s),
          ...(!isAtSchool(s, context.today) && {
            left: true as const,
            ...(s.leftOn && s.leftOn <= context.today && { lastDay: lastDayOf(s.leftOn) }),
          }),
        }))
        .toSorted((a, b) => Number(a.left ?? false) - Number(b.left ?? false)),
      today: context.today,
      singleKeyShortcuts: person.singleKeyShortcuts,
      enterToSend: person.enterToSend,
      quietHours: person.quietHours ?? school.quietHours,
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

  setSingleKeyShortcuts: os.core.setSingleKeyShortcuts.handler(async ({ context, input }) => {
    await context.db
      .update(t.person)
      .set({ singleKeyShortcuts: input.on })
      .where(eq(t.person.id, context.viewer.id));
    return { ok: true };
  }),

  setEnterToSend: os.core.setEnterToSend.handler(async ({ context, input }) => {
    await context.db
      .update(t.person)
      .set({ enterToSend: input.on })
      .where(eq(t.person.id, context.viewer.id));
    return { ok: true };
  }),

  setQuietHours: os.core.setQuietHours.handler(async ({ context, input }) => {
    await context.db
      .update(t.person)
      .set({ quietHours: input })
      .where(eq(t.person.id, context.viewer.id));
    return { ok: true };
  }),

  /** Everyone who chose their own quiet hours keeps them: theirs are on their row. */
  setHours: os.core.setHours.handler(async ({ context, input }) => {
    can.changeSchoolSettings(context.viewer);
    if (Object.keys(input).length) await context.db.update(t.school).set(input);
  }),

  setPrintSettings: os.core.setPrintSettings.handler(async ({ context, input }) => {
    can.changeSchoolSettings(context.viewer);
    // Merged in the database, so a save changes only what it names (jsonb ||).
    await context.db
      .update(t.school)
      .set({ printSettings: sql`${t.school.printSettings} || ${JSON.stringify(input)}::jsonb` });
  }),

  setStaffAlerts: os.core.setStaffAlerts.handler(async ({ context, input }) => {
    can.changeSchoolSettings(context.viewer);
    await context.db.update(t.school).set({ staffAlerts: input.on });
  }),

  setNewsDays: os.core.setNewsDays.handler(async ({ context, input }) => {
    can.changeSchoolSettings(context.viewer);
    await context.db.update(t.school).set({ newsDays: input.days });
  }),

  sections: os.core.sections.handler(({ context, input }) => sectionsFor(context, input)),

  departed: os.core.departed.handler(async ({ context, input }) => {
    const { db, today } = context;
    await sectionOf(db, input.sectionId);
    await can.readRoster(context, input.sectionId, today);
    return (await departedFrom(db, input.sectionId, today))
      .map((p) => ({
        ...toPerson(p),
        ...(p.leftOn && p.leftOn <= today && { lastDay: lastDayOf(p.leftOn) }),
      }))
      .sort((a, b) => a.familyName.localeCompare(b.familyName));
  }),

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
          memberOn(today),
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
        // Still in class until then; staff see the last day, never why (issue 947).
        ...(r.person.leftOn && { leaves: lastDayOf(r.person.leftOn) }),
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

  covers: os.core.covers.handler(async ({ context }) => {
    can.grantCover(context.viewer);
    const teacher = alias(t.person, "teacher");
    const grantedBy = alias(t.person, "granted_by");
    const rows = await context.db
      .select({ grant: t.coverGrant, section: t.section, teacher, grantedBy })
      .from(t.coverGrant)
      .innerJoin(t.section, eq(t.section.id, t.coverGrant.sectionId))
      .innerJoin(teacher, eq(teacher.id, t.coverGrant.teacherId))
      .innerJoin(grantedBy, eq(grantedBy.id, t.coverGrant.grantedBy))
      .where(gte(t.coverGrant.endsOn, context.today))
      .orderBy(
        asc(t.coverGrant.startsOn),
        asc(t.coverGrant.endsOn),
        asc(t.section.courseName),
        asc(t.coverGrant.id),
      );
    // The contract's output schema keeps only the names (CoverEntry).
    return rows.map((r) => ({
      id: r.grant.id,
      sectionId: r.grant.sectionId,
      courseName: r.section.courseName,
      room: r.section.room,
      teacher: toPerson(r.teacher),
      startsOn: r.grant.startsOn,
      endsOn: r.grant.endsOn,
      grantedBy: toPerson(r.grantedBy),
    }));
  }),

  /** Every access check reads the grants afresh, so this reaches the substitute's next request. */
  takeCoverBack: os.core.takeCoverBack.handler(async ({ context, input }) => {
    const { db, schoolId, today } = context;
    const actor = context.viewer;
    can.grantCover(actor);
    return audit.change<{ takenBack: boolean }>(db, async (tx) => {
      const mine = eq(t.coverGrant.id, input.id);
      const [grant] = await tx.select().from(t.coverGrant).where(mine).for("update");
      if (!grant || grant.endsOn < today) return { result: { takenBack: false }, audit: null };
      // Started or not: days already covered close too, so nothing more is sent for them.
      await tx.delete(t.coverGrant).where(mine);
      return {
        result: { takenBack: true },
        audit: {
          schoolId,
          actorId: actor.id,
          action: "cover.takenBack",
          subjectId: grant.teacherId,
          sectionId: grant.sectionId,
          startsOn: grant.startsOn,
          endsOn: grant.endsOn,
        },
      };
    });
  }),

  /** Staff roles, who holds them, and the log of changes to them and of cover. */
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
    const formerTeachers = await db
      .select()
      .from(t.person)
      .where(
        and(
          sql`cardinality(${t.person.roles}) > 0 and not (${t.person.roles} && '{teacher,student}')`,
          audit.teacherRoleTaken(t.person.id),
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
    const groups = groupRows.map((g) => {
      const memberIds = members.get(g.id) ?? new Set<PersonId>();
      const given = roles.filter((r) => g.roles.some((held) => held.roleId === r.id));
      return {
        ...g,
        memberIds: [...memberIds],
        ...(mayManageGroup(context.viewer, given, memberIds) && {
          version: versionOfGroup(g).version,
        }),
      };
    });
    return {
      roles,
      grants,
      groups,
      sections,
      admins: admins.map(toPerson),
      staff: staff.map(toPerson),
      formerTeachers: formerTeachers.map(toPerson),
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
      const [log] = await tx
        .select({ taken: audit.teacherRoleTaken(input.personId) })
        .from(t.school);
      const plan = planTeacherRole(actor, person, input.teacher, log?.taken ?? false);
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
  (await enrolledIn(db, studentId, sectionId)).length > 0;

const enrolledIn = batched(async (db: SchoolDb, ids: PersonId[], sectionId: SectionId) =>
  byId(
    await db
      .select({ id: t.sectionMember.personId })
      .from(t.sectionMember)
      .where(
        and(
          eq(t.sectionMember.sectionId, sectionId),
          inArray(t.sectionMember.personId, ids),
          eq(t.sectionMember.kind, "student"),
        ),
      ),
    (r) => r.id,
  ),
);

/** Students enrolled in the class on `day`. */
export async function studentsOn(db: SchoolDb, sectionId: SectionId, day: string, today = day) {
  const rows = await db
    .select({ person: t.person })
    .from(t.sectionMember)
    .innerJoin(t.person, eq(t.person.id, t.sectionMember.personId))
    .where(
      and(
        eq(t.sectionMember.sectionId, sectionId),
        eq(t.sectionMember.kind, "student"),
        memberOn(day, today),
      ),
    );
  return rows.map((r) => r.person);
}

/**
 * Those who were in the class up to the day they left the school (issue 947). Someone who had
 * changed class before leaving isn't among them.
 */
export async function departedFrom(db: SchoolDb, sectionId: SectionId, today: string) {
  const m = t.sectionMember;
  const lastDay = sql`least(coalesce(${t.person.leftOn} - 1, ${today}::date), ${today}::date)`;
  const rows = await db
    .select({ person: t.person })
    .from(m)
    .innerJoin(t.person, eq(t.person.id, m.personId))
    .where(
      and(
        eq(m.sectionId, sectionId),
        eq(m.kind, "student"),
        sql`not (${atSchool(today)})`,
        or(isNull(m.startsOn), sql`${m.startsOn} <= ${lastDay}`),
        or(isNull(m.endsOn), sql`${m.endsOn} >= ${lastDay}`),
      ),
    );
  return rows.map((r) => r.person);
}
