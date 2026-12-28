import { describe, expect, it } from "vitest";
import { Project, type ProjectStage } from "@school-os/contract";
import { dropPlace, listOrder, moveOver, needsDetail, toLanes } from "./board.ts";

const project = (id: string, stage: ProjectStage, position: number, over = {}) =>
  Project.parse({
    id,
    schoolId: "school-1",
    visibility: "staff",
    title: id,
    stage,
    ownerId: "p-1",
    helperIds: [],
    steps: [],
    links: [],
    comments: [],
    changedAt: "2026-12-01T09:00:00Z",
    labels: [],
    position,
    ...over,
  });

const a = project("a", "idea", 0);
const b = project("b", "idea", 1);
const c = project("c", "doing", 0);
const step = { id: "s-1", title: "Call", done: true };
const all = [b, c, a];

describe("project board", () => {
  it("sorts each stage by position", () => {
    expect(toLanes(all).idea.map((p) => p.id)).toEqual(["a", "b"]);
    expect(toLanes(all).waiting).toEqual([]);
  });

  it("asks for detail before starting without a step, and before waiting", () => {
    expect(needsDetail(a, "doing")).toBe(true);
    expect(needsDetail({ ...a, steps: [step] }, "doing")).toBe(false);
    expect(needsDetail(c, "doing")).toBe(false);
    expect(needsDetail(c, "waiting")).toBe(true);
    expect(needsDetail(a, "done")).toBe(false);
  });

  it("moves a dragged card within its stage and into another", () => {
    const lanes = toLanes(all);
    expect(moveOver(lanes, "a", "b").idea.map((p) => p.id)).toEqual(["b", "a"]);
    const moved = moveOver(lanes, "a", "waiting");
    expect(moved.idea.map((p) => p.id)).toEqual(["b"]);
    expect(moved.waiting.map((p) => p.id)).toEqual(["a"]);
    expect(moveOver(lanes, "a", "a")).toBe(lanes);
  });

  it("places a drop before the same neighbour in the full stage", () => {
    // Only "b" is shown (Mine); dropping "c" above it lands at b's place among all idea cards.
    const shown = { ...toLanes([b]), idea: [c, b] };
    expect(dropPlace(shown, all, "c")).toEqual({ stage: "idea", position: 1 });
    expect(dropPlace(toLanes(all), all, "missing")).toBeUndefined();
  });

  it("lists open projects first, then by due date", () => {
    const done = project("d", "done", 0, { dueOn: "2026-01-01" });
    const later = project("l", "idea", 2, { dueOn: "2026-12-20" });
    const sooner = project("s", "idea", 3, { dueOn: "2026-12-10" });
    expect([done, a, later, sooner].sort(listOrder).map((p) => p.id)).toEqual(["s", "l", "a", "d"]);
  });
});
