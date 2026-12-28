// Staff projects (#31). Who may do what, and who may know of a project at all (issue 843),
// is access.ts's. Every change that touches positions holds one lock, so two moves at once can't
// leave a stage with a gap or a duplicate place. Whoever is given something is locked before the
// project, in the order `freeSteps` (project-steps.ts) needs, so nobody is given a step while they leave.
import { ORPCError } from "@orpc/server";
import {
  applyMove,
  type PersonId,
  Project,
  type ProjectStage,
  ProjectStep,
} from "@school-os/contract";
import { and, arrayOverlaps, asc, count, eq, inArray, lt, ne, or, sql } from "drizzle-orm";
import {
  type SignedIn,
  type Viewer,
  authed,
  can,
  knowsProject,
  mustExist,
  namedInGroups,
  present,
  withAccess,
} from "./access.ts";
import * as audit from "./audit.ts";
import { addDays, schoolNow } from "./clock.ts";
import { toPerson } from "./core.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";

import { noticeText, projectPath } from "./notice-text.ts";
import { type StepChange, stepEntry } from "./project-steps.ts";
import { recordMatch, rankedText, type SearchTerms } from "./search-query.ts";
const os = authed;
const p = t.project;
type Row = typeof p.$inferSelect;
type Placed = Pick<Row, "id" | "stage" | "position">;

const toProject = (row: Row) => Project.parse(present(row));

/** The project with this ID, or NOT_FOUND: one closed to this person answers as if it weren't there. */
async function openProject(tx: SchoolDb, viewer: Viewer, id: string) {
  await tx.select({ id: p.id }).from(p).where(eq(p.id, id)).for("update");
  // Asked after the lock, in its own statement: one that waited for the lock would still read who
  // could see the project before the change it waited for.
  const [row] = await tx
    .select()
    .from(p)
    .where(and(eq(p.id, id), knowsProject(viewer, p.id)));
  if (!row) throw new ORPCError("NOT_FOUND");
  return row;
}

/** A project as this person sees it: its place counts only the projects they see, so none shows as a gap. */
async function shownTo(tx: SchoolDb, viewer: Viewer, row: Row) {
  const [before] = await tx
    .select({ n: count() })
    .from(p)
    .where(and(eq(p.stage, row.stage), lt(p.position, row.position), knowsProject(viewer, p.id)));
  return toProject({ ...row, position: before?.n ?? 0 });
}

/** Holds the school's project board until the transaction ends, and reads it. */
async function lockedBoard(tx: SchoolDb) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('project-board'))`);
  return tx.select().from(p).orderBy(asc(p.position));
}

/** Writes the stages and places `after` gives, in two steps: the unique key is checked row by row. */
async function place(tx: SchoolDb, before: Row[], after: Placed[]) {
  const was = new Map(before.map((r) => [r.id, r]));
  const moved = after.filter((a) => {
    const b = was.get(a.id);
    return !b || b.stage !== a.stage || b.position !== a.position;
  });
  if (moved.length === 0) return;
  await tx
    .update(p)
    .set({ position: sql`${p.position} + 1000000` })
    .where(
      inArray(
        p.id,
        moved.map((m) => m.id),
      ),
    );
  for (const m of moved)
    // oxlint-disable-next-line no-await-in-loop -- a drag moves a few cards, each to its own position
    await tx.update(p).set({ stage: m.stage, position: m.position }).where(eq(p.id, m.id));
}

/**
 * The place on the whole board for a place this person chose among the projects they see: just before
 * the one they dropped it on, so a project closed to them doesn't shift the drop.
 */
async function boardPlace(
  tx: SchoolDb,
  viewer: Viewer,
  board: Row[],
  id: string,
  to: { stage: ProjectStage; position?: number | undefined },
) {
  if (to.position === undefined) return Infinity;
  const [next] = await tx
    .select({ id: p.id })
    .from(p)
    .where(and(eq(p.stage, to.stage), ne(p.id, id), knowsProject(viewer, p.id)))
    .orderBy(asc(p.position))
    .offset(to.position)
    .limit(1);
  const others = board.filter((x) => x.stage === to.stage && x.id !== id);
  return next ? others.findIndex((x) => x.id === next.id) : Infinity;
}

/** Whether this person is on the staff now, held until the transaction ends. */
async function onStaff(tx: SchoolDb, id: PersonId) {
  const [person] = await withAccess(
    tx,
    await tx.select().from(t.person).where(eq(t.person.id, id)).for("share"),
  );
  return !!person && !person.disabled && can.ownProjects(person);
}
const notStaff = () =>
  new ORPCError("BAD_REQUEST", { message: "Only someone on the staff can own or help." });

const movedEntry = (project: Row, actorId: PersonId, to: ProjectStage): audit.NewAuditEntry => ({
  schoolId: project.schoolId,
  actorId,
  subjectId: project.id,
  action: "project.moved",
  title: project.title,
  from: project.stage,
  to,
});

const newStep = (
  title: string,
  personId?: PersonId | null,
  dueOn?: string | null,
): ProjectStep => ({
  id: crypto.randomUUID(),
  title,
  ...(personId && { personId }),
  ...(dueOn && { dueOn }),
  done: false,
});

/** Tells the person who does this step, unless they gave it to themselves. */
async function tellStep(context: SignedIn, tx: SchoolDb, project: Row, step: ProjectStep) {
  const { viewer: me } = context;
  if (!step.personId || step.personId === me.id) return;
  await context.storeNotices?.(tx, [
    {
      ...noticeText.stepGiven(me, step, project.title, project.visibility === "people"),
      path: projectPath(project.id),
      people: [step.personId],
    },
  ]);
}

/**
 * Changes a project's steps, by someone on it or the Principal. Keeps what Undo needs, puts whoever
 * is given a step on the project and tells them, and starts a project with its first step. `work`
 * returns nothing when there is nothing to change.
 */
async function saveSteps(
  context: SignedIn,
  { id, personId }: { id: string; personId?: PersonId | null | undefined },
  work: (steps: ProjectStep[]) => (StepChange & { steps: ProjectStep[] }) | undefined,
) {
  const { db, viewer: me } = context;
  can.workOnProjects(me);
  const changedAt = await schoolNow(db);
  return audit.change<{ project: Project; undoId?: string }>(db, async (tx) => {
    if (personId && !(await onStaff(tx, personId))) throw notStaff();
    const board = await lockedBoard(tx);
    const project = await openProject(tx, me, id);
    can.editProject(me, project);
    if (project.stage === "done")
      throw new ORPCError("BAD_REQUEST", { message: "Open the finished project again first." });
    const done = work(project.steps);
    if (!done) return { result: { project: await shownTo(tx, me, project) }, audit: null };
    const { steps, ...change } = done;
    const { before, after } = change;
    // A step to do again whose person left since: nobody does it now.
    // shortcut: locks them after the project, so if they leave at this very moment PostgreSQL may
    // refuse one of the two changes, to be tried again. Read the step before the lock if that is seen.
    if (change.change === "unticked" && after?.personId && !(await onStaff(tx, after.personId)))
      delete after.personId;
    const starts = project.stage === "idea" && change.change === "added";
    if (starts) {
      await place(tx, board, applyMove(board, id, "doing", Infinity));
      await audit.record(tx, movedEntry(project, me.id, "doing"));
    }
    // Whoever has a step to do is on the project.
    const doer = after && !after.done ? after.personId : undefined;
    const joins = doer && doer !== project.ownerId && !project.helperIds.includes(doer);
    const undoId = crypto.randomUUID();
    const [row] = await tx
      .update(p)
      .set({
        steps,
        ...(joins && { helperIds: [...project.helperIds, doer] }),
        stepUndo: {
          id: undoId,
          steps: project.steps,
          helperIds: project.helperIds,
          ...(starts && { startedFrom: project.position }),
        },
        changedAt,
      })
      .where(eq(p.id, id))
      .returning();
    // Also when a ticked step is open again: it may have been given to them while it was done.
    if (after && !after.done && (before?.done || after.personId !== before?.personId))
      await tellStep(context, tx, project, after);
    return {
      result: { project: await shownTo(tx, me, mustExist(row)), undoId },
      audit: stepEntry(project, me.id, change),
    };
  });
}

const checkDate = (date: string | null | undefined) => {
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date))
    throw new ORPCError("BAD_REQUEST", { message: "The due date must look like 2026-12-31." });
};

export const projects = {
  list: os.projects.list.handler(async ({ context }) => {
    const { db } = context;
    can.workOnProjects(context.viewer);
    const rows = await db
      .select()
      .from(p)
      .where(knowsProject(context.viewer, p.id))
      .orderBy(asc(p.stage), asc(p.position));
    const groups = await db.select({ members: t.staffGroup.members }).from(t.staffGroup);
    const people = await db
      .select()
      .from(t.person)
      .where(
        or(
          arrayOverlaps(t.person.roles, ["teacher", "admin"]),
          inArray(t.person.id, namedInGroups(groups)),
        ),
      );
    const staff = (await withAccess(db, people)).filter(can.ownProjects);
    // Staff read a project's moves and its deletion whenever they may read the project itself.
    const log = await audit.readProjectLog(db, context.viewer);
    return {
      // Places as this person sees them, as `shownTo` gives them one at a time.
      projects: rows.map((row, i) =>
        toProject({ ...row, position: i - rows.findIndex((r) => r.stage === row.stage) }),
      ),
      staff: staff.map(toPerson),
      left: staff.flatMap((s) => (s.disabled ? [s.id] : [])),
      log,
    };
  }),

  delete: os.projects.delete.handler(async ({ context, input }) => {
    const { db, viewer: me } = context;
    can.workOnProjects(me);
    return audit.change(db, async (tx) => {
      const board = await lockedBoard(tx);
      const project = await openProject(tx, me, input.id);
      can.deleteProject(me, project);
      await tx.delete(p).where(eq(p.id, project.id));
      await place(
        tx,
        board,
        applyMove(board, project.id, project.stage, Infinity).filter((x) => x.id !== project.id),
      );
      return {
        result: { ok: true },
        audit: {
          schoolId: project.schoolId,
          actorId: me.id,
          subjectId: project.id,
          action: "project.deleted",
          title: project.title,
          ...(project.visibility === "people" && {
            people: [project.ownerId, ...project.helperIds],
          }),
        },
      };
    });
  }),

  create: os.projects.create.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    can.workOnProjects(context.viewer);
    checkDate(input.dueOn);
    const first = input.firstStep ? newStep(input.firstStep, input.ownerId) : undefined;
    const stage: ProjectStage = first ? "doing" : "idea";
    const changedAt = await schoolNow(db);
    return db.transaction(async (tx) => {
      if (!(await onStaff(tx, input.ownerId))) throw notStaff();
      await lockedBoard(tx);
      const [inStage] = await tx.select({ n: count() }).from(p).where(eq(p.stage, stage));
      const [made] = await tx
        .insert(p)
        .values({
          id: `project-${crypto.randomUUID()}`,
          schoolId,
          title: input.title,
          description: input.description || null,
          stage,
          steps: first ? [first] : [],
          ownerId: input.ownerId,
          helperIds: [],
          dueOn: input.dueOn || null,
          links: [],
          comments: [],
          changedAt,
          labels: input.labels ?? [],
          visibility: input.visibility,
          position: inStage?.n ?? 0,
        })
        .returning();
      const row = mustExist(made);
      if (first) await tellStep(context, tx, row, first);
      return shownTo(tx, context.viewer, row);
    });
  }),

  update: os.projects.update.handler(async ({ context, input }) => {
    const { db, viewer: me } = context;
    can.workOnProjects(me);
    const changedAt = await schoolNow(db);
    return audit.change(db, async (tx) => {
      const mayLead = !input.ownerId || (await onStaff(tx, input.ownerId));
      const project = await openProject(tx, me, input.id);
      can.editProject(me, project);
      const newOwner = input.ownerId !== undefined && input.ownerId !== project.ownerId;
      // Someone who left can stay the owner on record until another is chosen.
      if (newOwner && !mayLead) throw notStaff();
      checkDate(input.dueOn);
      // Whoever has a step still to do stays on the project when someone else leads it.
      const stays =
        newOwner &&
        !project.helperIds.includes(project.ownerId) &&
        project.steps.some((s) => !s.done && s.personId === project.ownerId);
      const [updated] = await tx
        .update(p)
        .set({
          title: input.title,
          ownerId: input.ownerId,
          labels: input.labels,
          visibility: input.visibility,
          ...(input.description !== undefined && { description: input.description || null }),
          ...(input.dueOn !== undefined && { dueOn: input.dueOn || null }),
          ...(stays && { helperIds: [...project.helperIds, project.ownerId] }),
          ...(newOwner && { stepUndo: null }),
          changedAt,
        })
        .where(eq(p.id, project.id))
        .returning();
      const row = mustExist(updated);
      return {
        result: await shownTo(tx, me, row),
        audit:
          row.visibility === project.visibility
            ? null
            : {
                schoolId: project.schoolId,
                actorId: me.id,
                subjectId: project.id,
                action: "project.visibility",
                title: row.title,
                from: project.visibility,
                to: row.visibility,
              },
      };
    });
  }),

  move: os.projects.move.handler(async ({ context, input }) => {
    const { db, viewer: me } = context;
    can.workOnProjects(me);
    const changedAt = await schoolNow(db);
    return audit.change(db, async (tx) => {
      const board = await lockedBoard(tx);
      const project = await openProject(tx, me, input.id);
      can.editProject(me, project);
      // Theirs to do, when they are on the project; the Principal can move one without joining it.
      const isOnIt = project.ownerId === me.id || project.helperIds.includes(me.id);
      const first = input.firstStep ? newStep(input.firstStep, isOnIt ? me.id : null) : undefined;
      const steps = first ? [...project.steps, first] : project.steps;
      const waitingOn = input.waitingOn || project.waitingOn;
      if (input.stage === "doing" && project.stage === "idea" && steps.length === 0)
        throw new ORPCError("BAD_REQUEST", { message: "Add the first step." });
      if (input.stage === "waiting" && !waitingOn)
        throw new ORPCError("BAD_REQUEST", { message: "Say who or what you're waiting on." });
      const position = await boardPlace(tx, me, board, project.id, input);
      await place(tx, board, applyMove(board, project.id, input.stage, position));
      const [row] = await tx
        .update(p)
        .set({
          steps,
          waitingOn: input.stage === "waiting" ? waitingOn : null,
          ...((first || project.stage !== input.stage) && { stepUndo: null }),
          changedAt,
        })
        .where(eq(p.id, project.id))
        .returning();
      if (first)
        await audit.record(
          tx,
          stepEntry(project, me.id, { change: "added", before: null, after: first }),
        );
      return {
        result: await shownTo(tx, me, mustExist(row)),
        audit: project.stage === input.stage ? null : movedEntry(project, me.id, input.stage),
      };
    });
  }),

  addStep: os.projects.addStep.handler(async ({ context, input }) =>
    saveSteps(context, input, (steps) => {
      const after = newStep(input.title, input.personId, input.dueOn);
      return { steps: [...steps, after], change: "added", before: null, after };
    }),
  ),

  changeStep: os.projects.changeStep.handler(async ({ context, input }) =>
    saveSteps(context, input, (steps) => {
      const at = steps.findIndex((s) => s.id === input.stepId);
      const before = steps[at];
      if (!before) throw new ORPCError("NOT_FOUND");
      const { title, personId, dueOn, done } = input;
      const after = ProjectStep.parse(
        present({
          ...before,
          ...(title !== undefined && { title }),
          ...(personId !== undefined && { personId }),
          ...(dueOn !== undefined && { dueOn }),
          ...(done !== undefined && { done }),
        }),
      );
      const to = Math.min(input.position ?? at, steps.length - 1);
      const change =
        after.done !== before.done
          ? after.done
            ? "ticked"
            : "unticked"
          : (["title", "personId", "dueOn"] as const).some((k) => after[k] !== before[k])
            ? "changed"
            : "moved";
      if (change === "moved" && to === at) return undefined;
      return { steps: steps.toSpliced(at, 1).toSpliced(to, 0, after), change, before, after };
    }),
  ),

  deleteStep: os.projects.deleteStep.handler(async ({ context, input }) =>
    saveSteps(context, { id: input.id }, (steps) => {
      const before = steps.find((s) => s.id === input.stepId);
      if (!before) throw new ORPCError("NOT_FOUND");
      return { steps: steps.filter((s) => s !== before), change: "deleted", before, after: null };
    }),
  ),

  undoStep: os.projects.undoStep.handler(async ({ context, input }) => {
    const { db, viewer: me } = context;
    can.workOnProjects(me);
    const changedAt = await schoolNow(db);
    return audit.change(db, async (tx) => {
      const board = await lockedBoard(tx);
      const project = await openProject(tx, me, input.id);
      can.editProject(me, project);
      const undo = project.stepUndo;
      if (undo?.id !== input.undoId) throw new ORPCError("CONFLICT");
      if (undo.startedFrom !== undefined) {
        await place(tx, board, applyMove(board, project.id, "idea", undo.startedFrom));
        await audit.record(tx, movedEntry(project, me.id, "idea"));
      }
      const [row] = await tx
        .update(p)
        .set({ steps: undo.steps, helperIds: undo.helperIds, stepUndo: null, changedAt })
        .where(eq(p.id, project.id))
        .returning();
      return {
        result: await shownTo(tx, me, mustExist(row)),
        audit: stepEntry(project, me.id, { change: "undone", before: null, after: null }),
      };
    });
  }),

  needs: os.projects.needs.handler(async ({ context }) => {
    const { db, viewer: me, today } = context;
    can.workOnProjects(me);
    const rows = await db
      .select({ projectId: p.id, projectTitle: p.title, steps: p.steps })
      .from(p)
      .where(
        and(
          // A project that waits for someone reminds nobody until it goes on.
          inArray(p.stage, ["idea", "doing"]),
          sql`${p.steps} @> ${JSON.stringify([{ personId: me.id, done: false }])}::jsonb`,
          knowsProject(me, p.id),
        ),
      );
    const by = addDays(today, 1);
    return rows
      .flatMap(({ steps, ...project }) =>
        steps
          .filter((s) => !s.done && s.personId === me.id && !!s.dueOn && s.dueOn <= by)
          .map((step) => ({ ...project, step })),
      )
      .toSorted((a, b) => (a.step.dueOn ?? "").localeCompare(b.step.dueOn ?? ""));
  }),

  comment: os.projects.comment.handler(async ({ context, input }) => {
    const { db, viewer: me } = context;
    // Any staff member can comment; editing stays with the owner and helpers.
    can.workOnProjects(me);
    const at = await schoolNow(db);
    const comment = { authorId: me.id, at, body: input.body };
    return db.transaction(async (tx) => {
      const { id } = await openProject(tx, me, input.id);
      const [row] = await tx
        .update(p)
        .set({ comments: sql`${p.comments} || ${JSON.stringify([comment])}::jsonb`, changedAt: at })
        .where(eq(p.id, id))
        .returning();
      return shownTo(tx, me, mustExist(row));
    });
  }),
};

export async function searchProjects(c: SignedIn, q: SearchTerms) {
  if (!can.ownProjects(c.viewer)) return [];
  const rows = await c.db
    .select()
    .from(p)
    .where(
      and(
        recordMatch(
          q,
          "project",
          p.id,
          p.title,
          p.description,
          sql`(select string_agg(step->>'title', ' ') from jsonb_array_elements(${p.steps}) step)`,
          p.waitingOn,
        ),
        knowsProject(c.viewer, p.id),
      ),
    )
    .orderBy(asc(p.stage), asc(p.position));
  return rows.map((row) =>
    rankedText(
      q,
      {
        kind: "project",
        id: row.id,
        title: row.title,
        href: "/projects?open=" + encodeURIComponent(row.id),
      },
      [row.description, ...row.steps.map((s) => s.title), row.waitingOn]
        .filter(Boolean)
        .join(" · "),
    ),
  );
}
