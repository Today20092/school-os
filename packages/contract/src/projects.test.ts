import { describe, expect, it } from "vitest"

import { isStale, weeklySummary } from "./projects"
import type { Project } from "./schemas"

const project = (over: Partial<Project>): Project => ({
  id: "p",
  schoolId: "s",
  title: "T",
  stage: "doing",
  ownerId: "me",
  helperIds: [],
  links: [],
  comments: [],
  changedAt: "2026-12-09T09:00:00",
  ...over,
})

describe("projects (#31)", () => {
  it("is stale after 14 days without a change, unless done", () => {
    expect(
      isStale(project({ changedAt: "2026-11-25T08:00:00" }), "2026-12-09")
    ).toBe(true)
    expect(
      isStale(project({ changedAt: "2026-11-26T08:00:00" }), "2026-12-09")
    ).toBe(false)
    expect(
      isStale(
        project({ stage: "done", changedAt: "2026-01-01T08:00:00" }),
        "2026-12-09"
      )
    ).toBe(false)
  })

  it("summarises the week for owners and helpers only", () => {
    const list = [
      project({ id: "old", changedAt: "2026-11-01T08:00:00" }),
      project({ id: "soon", dueOn: "2026-12-14" }),
      project({ id: "late", dueOn: "2026-12-01" }),
      project({ id: "later", dueOn: "2026-12-30" }),
      project({
        id: "wait",
        stage: "waiting",
        ownerId: "other",
        helperIds: ["me"],
      }),
      project({ id: "notMine", ownerId: "other", dueOn: "2026-12-10" }),
      project({ id: "finished", stage: "done", dueOn: "2026-12-10" }),
    ]
    const s = weeklySummary(list, "me", "2026-12-09")
    expect(s.stale.map((p) => p.id)).toEqual(["old"])
    expect(s.due.map((p) => p.id)).toEqual(["late", "soon"])
    expect(s.waiting.map((p) => p.id)).toEqual(["wait"])
  })
})
