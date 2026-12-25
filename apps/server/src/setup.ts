// `school-os setup`: the school's year from one JSON file (issues 17 and 22): its time zone, grading periods,
// staff, classes, their teachers, grade categories and enrolled students. Students and families come in
// through the CSV import first; this file only enrols them. Re-running the same file changes nothing, and
// a file with any problem writes nothing.
import { randomUUID } from "node:crypto";
import {
  AdminPermission,
  CategoryShare,
  PersonId,
  sameCategoryName,
  SectionId,
  STARTER_ROLES,
} from "@school-os/contract";
import { eq } from "drizzle-orm";
import * as z from "zod";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";
import {
  addStandardCategories,
  dropReopenedRules,
  settleClosedRules,
  lockedRules,
} from "./gradebook.ts";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "a date like 2026-09-01");
const time = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "a time like 08:30")
  .transform((v) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3)));
const email = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[^@\s]+@[^@\s]+$/, "an email address");
const name = z.string().trim().min(1);

const SchoolSetup = z.strictObject({
  timeZone: z
    .string()
    .refine(
      (tz) => Intl.supportedValuesOf("timeZone").includes(tz) || tz === "UTC",
      "a time zone like America/New_York",
    )
    .optional(),
  gradingPeriods: z
    .array(z.strictObject({ id: name, name, startsOn: day, endsOn: day }))
    .default([]),
  staff: z
    .array(
      z.strictObject({
        givenName: name,
        familyName: name,
        email,
        roles: z.array(z.enum(["teacher", "admin"])).min(1),
        permissions: z.array(AdminPermission).default([]),
        title: z.string().optional(),
      }),
    )
    .default([]),
  sections: z
    .array(
      z.strictObject({
        id: name,
        courseName: name,
        subject: name,
        gradeLevel: z.number().int().min(-1).max(12),
        room: z.string().default(""),
        startsAt: time,
        endsAt: time,
        /** 1 = Monday … 7 = Sunday. */
        days: z.array(z.number().int().min(1).max(7)).min(1),
        teachers: z.array(email).min(1),
        /** Weights are percentages of the grade and add up to 100; stored as fractions (0–1). */
        categories: z
          .array(
            z.strictObject({
              name: CategoryShare.shape.name,
              weight: z.number().positive().max(100),
            }),
          )
          .default([]),
        /** Students already in school-os (from the CSV import), matched by name and grade. */
        students: z
          .array(
            z.strictObject({ givenName: name, familyName: name, gradeLevel: z.number().int() }),
          )
          .default([]),
        /** The first day of these enrolments; defaults to the first grading period's start. */
        startsOn: day.optional(),
      }),
    )
    .default([]),
});

export class SetupProblems extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`The setup file has ${problems.length} problem(s):\n- ${problems.join("\n- ")}`);
    this.problems = problems;
  }
}

const lower = (v: string) => v.trim().toLowerCase();

/** Applies the file. Additive: people, classes and enrolments missing from the file stay as they are. */
export async function setupSchool(db: SchoolDb, schoolId: string, raw: unknown) {
  const parsed = SchoolSetup.safeParse(raw);
  if (!parsed.success)
    throw new SetupProblems(
      parsed.error.issues.map((i) => `${i.path.join(".") || "file"}: ${i.message}`),
    );
  const file = parsed.data;
  const report = {
    staffAdded: 0,
    staffUpdated: 0,
    sectionsAdded: 0,
    sectionsUpdated: 0,
    teachersAssigned: 0,
    categoriesAdded: 0,
    studentsEnrolled: 0,
  };

  await db.transaction(async (tx) => {
    const people = await tx.select().from(t.person);
    const problems: string[] = [];
    // One person per email address: sign-in finds people by it.
    for (const [i, s] of file.staff.entries())
      if (file.staff.findIndex((o) => o.email === s.email) !== i)
        problems.push(`staff: ${s.email} is listed more than once.`);
    for (const s of file.sections) {
      if (s.endsAt <= s.startsAt) problems.push(`sections.${s.id}: endsAt must be after startsAt.`);
      const total = s.categories.reduce((sum, c) => sum + c.weight, 0);
      if (s.categories.length && Math.abs(total - 100) > 0.001)
        problems.push(
          `sections.${s.id}: category weights add up to ${total}; they must add up to 100.`,
        );
      for (const [i, c] of s.categories.entries())
        if (s.categories.findIndex((o) => sameCategoryName(o.name, c.name)) !== i)
          problems.push(
            `sections.${s.id}: category ${c.name} is listed more than once; capital letters don't make a different name.`,
          );
      for (const e of s.teachers)
        if (
          !file.staff.some((x) => x.email === e && x.roles.includes("teacher")) &&
          !people.some((p) => lower(p.email ?? "") === e && p.roles.includes("teacher"))
        )
          problems.push(`sections.${s.id}: no teacher with email ${e}.`);
      for (const st of s.students) {
        const matches = people.filter(
          (p) =>
            p.roles.includes("student") &&
            lower(p.givenName) === lower(st.givenName) &&
            lower(p.familyName) === lower(st.familyName) &&
            p.gradeLevel === st.gradeLevel,
        );
        if (matches.length !== 1)
          problems.push(
            `sections.${s.id}: ${matches.length ? "more than one" : "no"} student ${st.givenName} ${st.familyName} in grade ${st.gradeLevel}.`,
          );
      }
    }
    const roleIds = new Set(
      (await tx.select({ id: t.staffRole.id }).from(t.staffRole)).map((r) => r.id),
    );
    for (const s of file.staff)
      for (const set of s.permissions)
        if (!roleIds.has(STARTER_ROLES[set].id))
          problems.push(
            `staff: ${s.email}: this school deleted its ${STARTER_ROLES[set].name} role.`,
          );
    if (problems.length) throw new SetupProblems(problems);

    if (file.timeZone)
      await tx.update(t.school).set({ timeZone: file.timeZone }).where(eq(t.school.id, schoolId));
    for (const g of file.gradingPeriods)
      await tx
        .insert(t.gradingPeriod)
        .values({ ...g, schoolId })
        .onConflictDoUpdate({
          target: t.gradingPeriod.id,
          set: { name: g.name, startsOn: g.startsOn, endsOn: g.endsOn },
        });
    if (file.timeZone || file.gradingPeriods.length) await dropReopenedRules(tx);

    // The file names the starter roles; they need the admin role, and a role someone has stays as it is.
    const giveRoles = async (
      personId: PersonId,
      roles: readonly string[],
      sets: readonly AdminPermission[],
    ) => {
      if (!roles.includes("admin") || sets.length === 0) return 0;
      const given = await tx
        .insert(t.roleGrant)
        .values(
          [...new Set(sets)].map((set) => ({
            roleId: STARTER_ROLES[set].id,
            personId,
            scope: { kind: "school" as const },
          })),
        )
        .onConflictDoNothing()
        .returning();
      return given.length;
    };
    for (const s of file.staff) {
      const known = people.find((p) => lower(p.email ?? "") === s.email);
      if (!known) {
        const row = {
          id: PersonId.parse(`p-${randomUUID()}`),
          schoolId,
          givenName: s.givenName,
          familyName: s.familyName,
          email: s.email,
          roles: s.roles,
          title: s.title ?? null,
        };
        await tx.insert(t.person).values(row);
        people.push({
          ...row,
          phone: null,
          gradeLevel: null,
          arabicName: null,
          arabicGivenName: null,
          legacyPermissions: [],
          language: null,
          singleKeyShortcuts: true,
          enterToSend: true,
          calendarView: null,
          disabled: false,
          leftOn: null,
          updatedAt: null,
          importedAt: null,
        });
        await giveRoles(row.id, row.roles, s.permissions);
        report.staffAdded++;
        continue;
      }
      // Only adds: a role or permission someone has stays, so a stale file can't demote anyone.
      const roles = [...new Set([...known.roles, ...s.roles])];
      const given = await giveRoles(known.id, roles, s.permissions);
      if (roles.length !== known.roles.length || given > 0) {
        await tx.update(t.person).set({ roles }).where(eq(t.person.id, known.id));
        Object.assign(known, { roles });
        report.staffUpdated++;
      }
    }

    const firstDay = file.gradingPeriods.map((g) => g.startsOn).sort()[0];
    for (const s of file.sections) {
      const id = SectionId.parse(s.id);
      const fields = {
        courseName: s.courseName,
        subject: s.subject,
        gradeLevel: s.gradeLevel,
        room: s.room,
        startsAt: s.startsAt,
        endsAt: s.endsAt,
        days: s.days,
      };
      const [existing] = await tx.select().from(t.section).where(eq(t.section.id, id));
      if (!existing) {
        await tx.insert(t.section).values({ id, schoolId, ...fields });
        report.sectionsAdded++;
        // The school's standard categories, unless the file names the class's own.
        if (s.categories.length === 0)
          report.categoriesAdded += await addStandardCategories(tx, schoolId, [id]);
      } else if (
        JSON.stringify(fields) !==
        JSON.stringify({
          courseName: existing.courseName,
          subject: existing.subject,
          gradeLevel: existing.gradeLevel,
          room: existing.room,
          startsAt: existing.startsAt,
          endsAt: existing.endsAt,
          days: existing.days,
        })
      ) {
        await tx.update(t.section).set(fields).where(eq(t.section.id, id));
        report.sectionsUpdated++;
      }
      const personFor = (pick: (p: (typeof people)[number]) => boolean) => {
        const p = people.find(pick);
        if (!p) throw new Error("setup: a person checked above is missing.");
        return p.id;
      };
      const members = [
        ...s.teachers.map((e) => ({
          personId: personFor((p) => lower(p.email ?? "") === e && p.roles.includes("teacher")),
          kind: "teacher" as const,
          startsOn: null,
        })),
        ...s.students.map((st) => ({
          personId: personFor(
            (p) =>
              p.roles.includes("student") &&
              lower(p.givenName) === lower(st.givenName) &&
              lower(p.familyName) === lower(st.familyName) &&
              p.gradeLevel === st.gradeLevel,
          ),
          kind: "student" as const,
          startsOn: s.startsOn ?? firstDay ?? null,
        })),
      ];
      if (members.length) {
        const added = await tx
          .insert(t.sectionMember)
          .values(members.map((m) => ({ sectionId: id, ...m })))
          .onConflictDoNothing()
          .returning({ kind: t.sectionMember.kind });
        report.teachersAssigned += added.filter((m) => m.kind === "teacher").length;
        report.studentsEnrolled += added.filter((m) => m.kind === "student").length;
      }
      if (s.categories.length === 0) continue;
      const rules = await lockedRules(tx, id);
      const { categories } = rules;
      const knownAs = (wanted: string) => categories.find((k) => lower(k.name) === lower(wanted));
      if (s.categories.some((c) => knownAs(c.name)?.weight !== c.weight / 100))
        await settleClosedRules(tx, schoolId, id, rules);
      for (const [i, c] of s.categories.entries()) {
        const known = knownAs(c.name);
        if (!known) {
          await tx.insert(t.category).values({
            id: `category-${randomUUID()}`,
            schoolId,
            sectionId: id,
            name: c.name,
            weight: c.weight / 100,
            position: categories.length + i,
          });
          report.categoriesAdded++;
        } else if (known.weight !== c.weight / 100)
          await tx
            .update(t.category)
            .set({ weight: c.weight / 100 })
            .where(eq(t.category.id, known.id));
      }
    }
  });
  return report;
}
