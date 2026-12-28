// What becomes of project steps when their people leave the staff (issue 842). Apart from projects.ts,
// because the files that take someone off the staff call it and projects.ts reads people through them.
import type { PersonId, ProjectStep } from "@school-os/contract";
import { and, asc, eq, inArray } from "drizzle-orm";
import { can, type SignedIn, withAccess } from "./access.ts";
import * as audit from "./audit.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";
import { noticeText, projectPath } from "./notice-text.ts";
import type { NewNotice } from "./notifications.ts";

const p = t.project;
type Row = typeof p.$inferSelect;
type StepEntry = Extract<audit.NewAuditEntry, { action: "project.step" }>;
export type StepChange = Pick<StepEntry, "change" | "before" | "after">;

/** The audit entry for a change to a project's steps. */
export const stepEntry = (project: Row, actorId: PersonId, change: StepChange): StepEntry => ({
  schoolId: project.schoolId,
  actorId,
  subjectId: project.id,
  action: "project.step",
  title: project.title,
  ...change,
});

/**
 * Leaves the open steps of people no longer on the staff to nobody, and returns the notices for
 * whoever leads each project (issue 842). Runs in the transaction that takes someone off the staff,
 * after that change. No Undo gives such a step back.
 */
export async function freeSteps(tx: SchoolDb, actorId: PersonId): Promise<NewNotice[]> {
  const holders = (row: Pick<Row, "steps" | "stepUndo">) =>
    [...row.steps, ...(row.stepUndo?.steps ?? [])].flatMap((s) =>
      s.done || !s.personId ? [] : [s.personId],
    );
  const held = (
    await tx.select({ id: p.id, ownerId: p.ownerId, steps: p.steps, stepUndo: p.stepUndo }).from(p)
  ).filter((row) => holders(row).length > 0);
  if (held.length === 0) return [];
  const ids = [...new Set(held.flatMap((row) => [row.ownerId, ...holders(row)]))];
  const people = await withAccess(
    tx,
    await tx.select().from(t.person).where(inArray(t.person.id, ids)),
  );
  const gone = new Map(
    people.filter((x) => x.disabled || !can.ownProjects(x)).map((x) => [x.id, x]),
  );
  const theirs = held.filter((row) => holders(row).some((id) => gone.has(id)));
  if (theirs.length === 0) return [];
  const rows = await tx
    .select()
    .from(p)
    .where(
      inArray(
        p.id,
        theirs.map((row) => row.id),
      ),
    )
    .orderBy(asc(p.id))
    .for("update");
  const principals = await tx
    .select({ id: t.roleGrant.personId })
    .from(t.roleGrant)
    .innerJoin(t.staffRole, and(eq(t.staffRole.id, t.roleGrant.roleId), t.staffRole.full));
  const notices: NewNotice[] = [];
  for (const row of rows) {
    const freed: ProjectStep[] = [];
    const left = new Map<PersonId, (typeof people)[number]>();
    const steps = row.steps.map((step) => {
      const person = step.done || !step.personId ? undefined : gone.get(step.personId);
      if (!person) return step;
      freed.push(step);
      left.set(person.id, person);
      const { personId: _, ...rest } = step;
      return rest;
    });
    // oxlint-disable-next-line no-await-in-loop -- one person's few projects, each with its own steps
    await tx.update(p).set({ steps, stepUndo: null }).where(eq(p.id, row.id));
    // oxlint-disable-next-line no-await-in-loop -- as above
    await audit.record(
      tx,
      ...freed.map((before) =>
        stepEntry(row, actorId, {
          change: "freed",
          before,
          after: steps.find((s) => s.id === before.id) ?? null,
        }),
      ),
    );
    if (freed.length === 0 || row.stage === "done") continue;
    const leaderLeft = gone.has(row.ownerId);
    notices.push({
      ...noticeText.stepsFreed(
        [...left.values()],
        freed.map((s) => s.title),
        row.title,
        row.visibility === "people",
      ),
      // With nobody leading it, the Principal hears: they can open any project, on it or not.
      path: leaderLeft ? "/projects" : projectPath(row.id),
      people: leaderLeft ? principals.map((x) => x.id) : [row.ownerId],
    });
  }
  return notices;
}

/** `freeSteps` for a signed-in person's change that can take someone off the staff, telling the leaders. */
export async function freeStepsOfFormerStaff(context: SignedIn, tx: SchoolDb) {
  const notices = await freeSteps(tx, context.viewer.id);
  if (notices.length) await context.storeNotices?.(tx, notices);
}
