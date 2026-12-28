import * as z from "zod";
import { IsoDate } from "./record.ts";
import { PersonId, type ProjectStage } from "./schemas.ts";
import type { Project } from "./modules/projects.ts";

/**
 * Who can open a project (issue 843): all staff, or only the people on it, who are its owner and
 * helpers. The Principal opens every project. Here, as the audit log and modules/projects.ts share it.
 */
export const ProjectVisibility = z.enum(["staff", "people"]);
export type ProjectVisibility = z.infer<typeof ProjectVisibility>;

/** One step of a project (issue 842): what to do, who does it and by which day. */
export const ProjectStep = z.object({
  id: z.string(),
  title: z.string(),
  /** Left out when nobody does it yet. */
  personId: PersonId.optional(),
  dueOn: IsoDate.optional(),
  done: z.boolean(),
});
export type ProjectStep = z.infer<typeof ProjectStep>;

/** The next step: the first one not ticked. None when there are no steps, or all are done. */
export const nextStepOf = (p: { steps: ProjectStep[] }) => p.steps.find((s) => !s.done);

/** What a change did to a project's steps, for the audit log. */
export const ProjectStepChange = z.enum([
  "added",
  "changed",
  "moved",
  "ticked",
  "unticked",
  "deleted",
  "undone",
  /** Its person left the staff, so nobody does it now. */
  "freed",
]);

/** A project nobody has touched for this many days is stale (#31). */
export const STALE_DAYS = 14;

const dayOffset = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

export const isStale = (p: Project, today: string) =>
  p.stage !== "done" && p.changedAt.slice(0, 10) <= dayOffset(today, -STALE_DAYS);

/**
 * What a staff member's weekly summary lists (#31): their open projects that are
 * stale, due in the next 7 days or overdue, or waiting on someone. Empty lists
 * mean no email that week.
 */
export function weeklySummary(projects: Project[], personId: PersonId, today: string) {
  const theirs = projects.filter(
    (p) => p.stage !== "done" && (p.ownerId === personId || p.helperIds.includes(personId)),
  );
  const weekEnd = dayOffset(today, 7);
  return {
    stale: theirs.filter((p) => isStale(p, today)),
    due: theirs
      .filter((p) => p.dueOn && p.dueOn <= weekEnd)
      .sort((a, b) => (a.dueOn ?? "").localeCompare(b.dueOn ?? "")),
    waiting: theirs.filter((p) => p.stage === "waiting"),
  };
}

type Placed = Pick<Project, "id" | "stage" | "position">;
const byPosition = (a: Placed, b: Placed) => a.position - b.position;

/**
 * The move rule, shared by the server and the screen (so a dragged card lands at once):
 * put the project at `position` in `stage`, then renumber both stages 0..n-1.
 * Returns a new list; a too-large position goes last.
 */
export function applyMove<T extends Placed>(
  projects: T[],
  id: string,
  stage: ProjectStage,
  position: number,
): T[] {
  const project = projects.find((p) => p.id === id);
  if (!project) return projects;
  const inStage = (s: ProjectStage) =>
    projects.filter((p) => p.stage === s && p.id !== id).sort(byPosition);
  const target = inStage(stage);
  target.splice(Math.min(position, target.length), 0, { ...project, stage });
  const renumber = (list: T[]) => list.map((p, i) => ({ ...p, position: i }));
  const touched = [
    ...renumber(target),
    ...(project.stage === stage ? [] : renumber(inStage(project.stage))),
  ];
  const ids = new Set(touched.map((p) => p.id));
  return [...projects.filter((p) => !ids.has(p.id)), ...touched].sort(byPosition);
}
