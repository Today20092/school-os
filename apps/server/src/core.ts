// Core procedures the server serves so far: who is signed in, View as, and classes with their rosters.
// The access rules match packages/fake-data (ADR 0007, docs/privacy.md).
import { implement, ORPCError } from "@orpc/server";
import { type PersonId, type SectionId } from "@school-os/contract";
import {
  contract,
  limitsCustody,
  Person,
  planPermissionChange,
  type School,
  type Section,
} from "@school-os/contract";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  type Context,
  can,
  isAdminStaff,
  coveredSectionIds,
  inForceOn,
  mustExist,
  sectionIdsOf,
  studentsOf,
  viewer,
} from "./access.ts";
import { schoolToday, todayIn } from "./clock.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";
import * as audit from "./audit.ts";
import { config } from "./config.ts";
import { inbox, savePushSubscription } from "./notifications.ts";

export type { Context };

const os = implement(contract).$context<Context>();

type PersonRow = typeof t.person.$inferSelect;
/** A row as the contract wants it: optional fields absent, never null. */
export const present = (row: object) =>
  Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null));
export const toPerson = (row: PersonRow) => Person.parse(present(row));

/** Sections with their teacher and student IDs, ordered by start time. */
export async function sectionsWhere(db: SchoolDb, ids?: SectionId[]): Promise<Section[]> {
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
      inArray(
        t.sectionMember.sectionId,
        rows.map((r) => r.id),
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

export const core = {
  me: os.core.me.handler(async ({ context }) => {
    const { db, schoolId } = context;
    const person = await viewer(context);
    const school = await schoolRecord(db, schoolId);
    const students = await studentsOf(db, person);
    return {
      person: toPerson(person),
      school,
      students: students.map(toPerson),
      today: todayIn(school.timeZone),
    };
  }),

  viewers: os.core.viewers.handler(async ({ context: { db } }) => {
    // View as is a development tool: production never lists people, whatever the seed left behind.
    if (!config.dev) return [];
    const rows = await db
      .select({ person: t.person })
      .from(t.devViewer)
      .innerJoin(t.person, eq(t.person.id, t.devViewer.personId))
      .orderBy(asc(t.devViewer.position));
    return rows.map((r) => toPerson(r.person));
  }),

  setLanguage: os.core.setLanguage.handler(async ({ context, input }) => {
    const person = await viewer(context);
    await context.db
      .update(t.person)
      .set({ language: input.language })
      .where(eq(t.person.id, person.id));
    return { ok: true };
  }),

  sections: os.core.sections.handler(async ({ context, input }) => {
    const { db } = context;
    const viewing = await viewer(context);
    const { studentId } = input;
    if (studentId) {
      await can.seeStudent(db, viewing, studentId);
      return sectionsWhere(db, await sectionIdsOf(db, studentId, "student"));
    }
    // Billing sees no class lists (docs/privacy.md).
    if (can.seeAllSections(viewing)) return sectionsWhere(db);
    const today = await schoolToday(db);
    const covered = can.cover(viewing) ? await coveredSectionIds(db, viewing.id, today) : [];
    return sectionsWhere(db, [
      ...(await sectionIdsOf(db, viewing.id, undefined, today)),
      ...covered,
    ]);
  }),

  roster: os.core.roster.handler(async ({ context, input }) => {
    const { db } = context;
    const viewing = await viewer(context);
    const [section] = await db
      .select({ id: t.section.id })
      .from(t.section)
      .where(eq(t.section.id, input.sectionId));
    if (!section) throw new ORPCError("NOT_FOUND");
    const today = await schoolToday(db);
    await can.readRoster(db, viewing, section.id, today);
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
    const actor = await viewer(context);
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
    await db.transaction(async (tx) => {
      await tx.insert(t.coverGrant).values(grant);
      await audit.record(tx, {
        schoolId,
        actorId: actor.id,
        action: "cover.granted",
        subjectId: teacher.id,
        sectionId: section.id,
        startsOn: input.startsOn,
        endsOn: input.endsOn,
      });
    });
    return grant;
  }),

  /** The audit log of permission changes and cover grants. Principal only (docs/privacy.md). */
  permissions: os.core.permissions.handler(async ({ context }) => {
    const { db } = context;
    const actor = await viewer(context);
    can.readPermissions(actor);
    const admins = (await db.select().from(t.person).orderBy(asc(t.person.familyName))).filter(
      isAdminStaff,
    );
    const log = (await audit.read(db, actor)).filter(
      (e) => e.action === "permissions.changed" || e.action === "cover.granted",
    );
    return { admins: admins.map(toPerson), log };
  }),

  setPermissions: os.core.setPermissions.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    const actor = await viewer(context);
    can.setPermissions(actor);
    // One transaction over the admins' rows, so two principals removing each other at once can't leave
    // the school with none, and the actor's own rights are checked as they stand at the write.
    const row = await db.transaction(async (tx) => {
      const admins = await tx
        .select()
        .from(t.person)
        .where(sql`'admin' = any(${t.person.roles})`)
        .for("update");
      const plan = planPermissionChange(admins, actor.id, input.personId, input.permissions);
      if (!plan.ok) throw new ORPCError(plan.code, plan.message ? { message: plan.message } : {});
      const person = mustExist(admins.find((p) => p.id === input.personId));
      if (!plan.changed) return person;
      const [updated] = await tx
        .update(t.person)
        .set({ permissions: plan.after })
        .where(eq(t.person.id, person.id))
        .returning();
      await audit.record(tx, {
        schoolId,
        actorId: actor.id,
        subjectId: person.id,
        action: "permissions.changed",
        before: plan.before,
        after: plan.after,
      });
      return mustExist(updated);
    });
    // shortcut: the person isn't told by email yet (#26); add a notice when notifications cover it.
    return toPerson(row);
  }),

  teachers: os.core.teachers.handler(async ({ context }) => {
    const actor = await viewer(context);
    can.grantCover(actor);
    const rows = await context.db
      .select()
      .from(t.person)
      .orderBy(asc(t.person.familyName), asc(t.person.givenName));
    return rows.filter(can.cover).map(toPerson);
  }),

  inbox: os.core.inbox.handler(async ({ context }) => {
    const person = await viewer(context);
    return (await inbox(context.db, person.id)).map(({ readAt, createdAt, ...n }) => ({
      ...n,
      createdAt: new Date(createdAt).toISOString(),
      ...(readAt && { readAt: new Date(readAt).toISOString() }),
    }));
  }),

  savePushSubscription: os.core.savePushSubscription.handler(async ({ context, input }) => {
    const person = await viewer(context);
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
