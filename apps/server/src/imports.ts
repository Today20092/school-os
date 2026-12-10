// Students-and-families CSV import (issues 22 and 132) on PostgreSQL. The rules (reading the file, proposing
// families, the office's decisions) are shared with the fake server in @school-os/contract; this file
// only stores the result, in one transaction so a failed import adds nobody.
import { randomUUID } from "node:crypto";
import { implement, ORPCError } from "@orpc/server";
import { contract, importPlanFor, PersonId, proposeFamilies, readRows } from "@school-os/contract";
import { and, inArray, sql } from "drizzle-orm";
import { can, viewer, type Context } from "./access.ts";
import * as audit from "./audit.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";
import { toPerson } from "./core.ts";

const os = implement(contract).$context<Context>();

const everyone = async (db: Pick<SchoolDb, "select">) =>
  (await db.select().from(t.person)).map(toPerson);

export const imports = {
  preview: os.imports.preview.handler(async ({ context, input }) => {
    can.importPeople(await viewer(context));
    const { rows, problems } = readRows(input.csv);
    return { rows, problems, ...proposeFamilies(rows, await everyone(context.db)) };
  }),

  commit: os.imports.commit.handler(async ({ context, input }) => {
    const actor = await viewer(context);
    can.importPeople(actor);
    const { db, schoolId } = context;
    return db.transaction(async (tx) => {
      // One import at a time, and the duplicate check reads inside it, so a double submit adds nobody twice.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('school-os:import'))`);
      const plan = importPlanFor(input.csv, await everyone(tx), input.decisions);
      if (plan.undecided)
        throw new ORPCError("BAD_REQUEST", {
          message: `${plan.undecided} families still need a decision.`,
        });
      const report = { studentsAdded: 0, guardiansAdded: 0, familiesAdded: 0 };
      let guardiansReused = 0;
      for (const fam of plan.families) {
        const newId = () => PersonId.parse(`p-${randomUUID()}`);
        const students = fam.students.map((s) => ({
          id: newId(),
          schoolId,
          givenName: s.givenName,
          familyName: s.familyName,
          gradeLevel: s.gradeLevel,
          roles: ["student" as const],
        }));
        const added = fam.guardians
          .filter((g) => !g.existingId)
          .map((g) => ({
            id: newId(),
            schoolId,
            givenName: g.givenName,
            familyName: g.familyName,
            email: g.email ?? null,
            phone: g.phone ?? null,
            roles: ["parent" as const],
          }));
        const reused = fam.guardians.flatMap((g) => (g.existingId ? [g.existingId] : []));
        // A teacher who is also a parent gains the parent role, so they see their child.
        if (reused.length)
          await tx
            .update(t.person)
            .set({ roles: sql`array_append(${t.person.roles}, 'parent')` })
            .where(and(inArray(t.person.id, reused), sql`not ('parent' = any(${t.person.roles}))`));
        await tx.insert(t.person).values([...students, ...added]);
        const guardianIds = [...reused, ...added.map((g) => g.id)];
        const familyId = `family-${randomUUID()}`;
        await tx.insert(t.family).values({ id: familyId, schoolId, name: fam.name });
        await tx
          .insert(t.familyMember)
          .values([
            ...students.map((s) => ({ familyId, personId: s.id, kind: "student" as const })),
            ...guardianIds.map((personId) => ({ familyId, personId, kind: "guardian" as const })),
          ]);
        const links = guardianIds.flatMap((guardianId) =>
          students.map((s) => ({
            id: `guardianship-${randomUUID()}`,
            schoolId,
            guardianId,
            studentId: s.id,
            seesGrades: true,
            receivesNotices: true,
            canPickUp: true,
            separateHousehold: false,
          })),
        );
        if (links.length) await tx.insert(t.guardianship).values(links);
        report.studentsAdded += students.length;
        report.guardiansAdded += added.length;
        guardiansReused += reused.length;
        report.familiesAdded++;
      }
      // shortcut: the fake server also emits student.enrolled per student; the server has no event bus yet, so add it with webhooks.
      await audit.record(tx, {
        schoolId,
        actorId: actor.id,
        subjectId: schoolId,
        action: "people.imported",
        ...report,
        guardiansReused,
      });
      return { ...report, rowsSkipped: plan.rowsSkipped };
    });
  }),
};
