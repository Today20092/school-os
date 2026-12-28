import type { Project, ProjectStage } from "@school-os/contract";
import { STAGES } from "./labels.ts";

/** A move that needs a first step or who it waits on; from a drag it also carries the drop position. */
export type PendingMove = {
  stage: ProjectStage;
  position?: number | undefined;
  /** Asked from inside the project, so it stays open afterwards. */
  stay?: true;
};

/** Moves that need nothing more happen at once; starting a project without a step, and "waiting", ask first. */
export const needsDetail = (p: Project, to: ProjectStage) =>
  (to === "doing" && p.stage === "idea" && p.steps.length === 0) || to === "waiting";

/** The list view's order: open projects first, then by due date, undated last. */
export const listOrder = (a: Project, b: Project) =>
  Number(a.stage === "done") - Number(b.stage === "done") ||
  (a.dueOn ?? "9999").localeCompare(b.dueOn ?? "9999");

/** Projects per stage, each in board order. */
export type Lanes = Record<ProjectStage, Project[]>;

export const toLanes = (projects: Project[]): Lanes => {
  const lane = (s: ProjectStage) =>
    projects.filter((p) => p.stage === s).sort((a, b) => a.position - b.position);
  return { idea: lane("idea"), doing: lane("doing"), waiting: lane("waiting"), done: lane("done") };
};

/** The stage an id names, or the stage of the card it names. */
export const laneOf = (lanes: Lanes, id: string | number) =>
  STAGES.find((s) => s === id) ?? STAGES.find((s) => lanes[s].some((p) => p.id === id));

/** The lanes with the dragged card moved to where it is over: a stage, or another card. */
export function moveOver(lanes: Lanes, activeId: string | number, overId: string | number): Lanes {
  const from = laneOf(lanes, activeId);
  const to = laneOf(lanes, overId);
  if (!from || !to) return lanes;
  const source = lanes[from];
  const target = lanes[to];
  const fromIndex = source.findIndex((p) => p.id === activeId);
  const moving = source[fromIndex];
  if (!moving) return lanes;
  const overIndex = target.findIndex((p) => p.id === overId);
  if (from === to) {
    if (overIndex === -1 || overIndex === fromIndex) return lanes;
    const next = source.filter((p) => p.id !== activeId);
    next.splice(overIndex, 0, moving);
    return { ...lanes, [to]: next };
  }
  const insertAt = overIndex === -1 ? target.length : overIndex;
  return {
    ...lanes,
    [from]: source.filter((p) => p.id !== activeId),
    [to]: [...target.slice(0, insertAt), moving, ...target.slice(insertAt)],
  };
}

/**
 * Where a dropped card lands in its stage among all projects. The lane may be filtered ("Mine"),
 * so it goes before the same neighbour in the full stage. Undefined when the card isn't on the board.
 */
export function dropPlace(
  lanes: Lanes,
  all: Project[],
  id: string | number,
): { stage: ProjectStage; position: number } | undefined {
  const stage = laneOf(lanes, id);
  if (!stage) return undefined;
  const lane = lanes[stage];
  const index = lane.findIndex((p) => p.id === id);
  if (index === -1) return undefined;
  const full = all
    .filter((p) => p.stage === stage && p.id !== id)
    .sort((a, b) => a.position - b.position);
  const after = lane[index + 1];
  const before = lane[index - 1];
  const position = after ? full.indexOf(after) : before ? full.indexOf(before) + 1 : full.length;
  return { stage, position };
}
