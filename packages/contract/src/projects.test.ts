import { describe, expect, it } from "vitest";

import { applyMove, isStale, weeklySummary } from "./projects.ts";
import { PersonId, type ProjectStage } from "./schemas.ts";
import type { Project } from "./modules/projects.ts";

const me = PersonId.parse("me");
const other = PersonId.parse("other");

const project = (over: Partial<Project>): Project => ({
  id: "p",
  schoolId: "s",
  title: "T",
  stage: "doing",
  ownerId: me,
  helperIds: [],
  steps: [],
  links: [],
  comments: [],
  changedAt: "2026-12-09T09:00:00",
  labels: [],
  visibility: "staff",
  position: 0,
  ...over,
});

describe("projects (#31)", () => {
  it("is stale after 14 days without a change, unless done", () => {
    expect(isStale(project({ changedAt: "2026-11-25T08:00:00" }), "2026-12-09")).toBe(true);
    expect(isStale(project({ changedAt: "2026-11-26T08:00:00" }), "2026-12-09")).toBe(false);
    expect(
      isStale(project({ stage: "done", changedAt: "2026-01-01T08:00:00" }), "2026-12-09"),
    ).toBe(false);
  });

  it("summarises the week for owners and helpers only", () => {
    const list = [
      project({ id: "old", changedAt: "2026-11-01T08:00:00" }),
      project({ id: "soon", dueOn: "2026-12-14" }),
      project({ id: "late", dueOn: "2026-12-01" }),
      project({ id: "later", dueOn: "2026-12-30" }),
      project({ id: "wait", stage: "waiting", ownerId: other, helperIds: [me] }),
      project({ id: "notMine", ownerId: other, dueOn: "2026-12-10" }),
      project({ id: "finished", stage: "done", dueOn: "2026-12-10" }),
    ];
    const s = weeklySummary(list, me, "2026-12-09");
    expect(s.stale.map((p) => p.id)).toEqual(["old"]);
    expect(s.due.map((p) => p.id)).toEqual(["late", "soon"]);
    expect(s.waiting.map((p) => p.id)).toEqual(["wait"]);
  });
});

describe("applyMove", () => {
  const at = (id: string, stage: ProjectStage, position: number) =>
    project({ id, stage, position });
  const order = (list: Project[], stage: ProjectStage) =>
    list
      .filter((p) => p.stage === stage)
      .map((p) => `${p.id}@${p.position}`)
      .join(" ");
  const list = [at("a", "idea", 0), at("b", "idea", 1), at("c", "idea", 2), at("d", "doing", 0)];

  it("reorders within a stage", () => {
    expect(order(applyMove(list, "c", "idea", 0), "idea")).toBe("c@0 a@1 b@2");
  });

  it("moves between stages and closes the gap", () => {
    const after = applyMove(list, "a", "doing", 1);
    expect(order(after, "idea")).toBe("b@0 c@1");
    expect(order(after, "doing")).toBe("d@0 a@1");
  });

  it("puts a too-large position last", () => {
    expect(order(applyMove(list, "d", "idea", 99), "idea")).toBe("a@0 b@1 c@2 d@3");
  });
});
