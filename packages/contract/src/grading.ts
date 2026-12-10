import type { Category, LineItem, Result, School } from "./schemas.ts";

// The school's grading rules, shared by the server and the fake school so both grade alike (issue 129).

/** The grading period a day falls in; between periods the last one that started, else the first. */
export function periodOn(periods: School["gradingPeriods"], day: string) {
  return (
    periods.find((p) => p.startsOn <= day && day <= p.endsOn) ??
    periods.findLast((p) => p.startsOn <= day) ??
    periods[0]
  );
}

/** Does this result count toward the grade? Missing work counts as zero; excused and ungraded work don't count. */
export function counts(result: Result) {
  return result.status === "missing" || (result.score !== null && result.status !== "excused");
}

/**
 * Weighted percent for one student in one section. Categories with nothing graded
 * yet drop out and the other weights scale up. Null when nothing counts yet.
 */
export function weightedPercent(
  categories: Category[],
  lineItems: LineItem[],
  results: Result[],
): number | null {
  const itemById = new Map(lineItems.map((item) => [item.id, item]));
  let weighted = 0;
  let weightUsed = 0;
  for (const category of categories) {
    let earned = 0;
    let possible = 0;
    for (const result of results) {
      const item = itemById.get(result.lineItemId);
      if (!item || item.categoryId !== category.id || !counts(result)) continue;
      earned += result.score ?? 0;
      possible += item.pointsPossible;
    }
    if (possible === 0) continue;
    weighted += (earned / possible) * category.weight;
    weightUsed += category.weight;
  }
  return weightUsed === 0 ? null : Math.round((weighted / weightUsed) * 1000) / 10;
}

export function letterFor(percent: number | null, scale: School["scoreScale"]) {
  if (percent === null) return null;
  return scale.find((step) => percent >= step.min)?.label ?? scale.at(-1)?.label ?? null;
}
