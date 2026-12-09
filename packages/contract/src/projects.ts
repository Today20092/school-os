import type { Project } from "./schemas"

/** A project nobody has touched for this many days is stale (#31). */
export const STALE_DAYS = 14

const dayOffset = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

export const isStale = (p: Project, today: string) =>
  p.stage !== "done" &&
  p.changedAt.slice(0, 10) <= dayOffset(today, -STALE_DAYS)

/**
 * What a staff member's weekly summary lists (#31): their open projects that are
 * stale, due in the next 7 days or overdue, or waiting on someone. Empty lists
 * mean no email that week.
 */
export function weeklySummary(
  projects: Project[],
  personId: string,
  today: string
) {
  const theirs = projects.filter(
    (p) =>
      p.stage !== "done" &&
      (p.ownerId === personId || p.helperIds.includes(personId))
  )
  const weekEnd = dayOffset(today, 7)
  return {
    stale: theirs.filter((p) => isStale(p, today)),
    due: theirs
      .filter((p) => p.dueOn && p.dueOn <= weekEnd)
      .sort((a, b) => a.dueOn!.localeCompare(b.dueOn!)),
    waiting: theirs.filter((p) => p.stage === "waiting"),
  }
}
