import { dueAtFor } from "./assignments.ts";
import type {
  Category,
  DueDate,
  GradeReason,
  GradeWorkings,
  GradingRules,
  LineItem,
  Result,
} from "./modules/gradebook.ts";
import type { School } from "./schemas.ts";

// The school's grading rules, shared by the server and the fake school so both grade alike (issue 129).

/** The grading period a day falls in; between periods the last one that started, else the first. */
export function periodOn(periods: School["gradingPeriods"], day: string) {
  return (
    periods.find((p) => p.startsOn <= day && day <= p.endsOn) ??
    periods.findLast((p) => p.startsOn <= day) ??
    periods[0]
  );
}

/** A grading period is closed once its last day has passed. Who may still change its grades is the school's choice (issue 893). */
export const periodClosed = (
  periods: readonly { id: string; endsOn: string }[],
  id: string | undefined,
  today: string,
) => periods.some((p) => p.id === id && p.endsOn < today);

/**
 * Where the work itself stands: handed in, waiting for a score, or still to come. To-do lists, "turned in" and "to
 * grade" counts and the grading screens ask this. Work handed in after its grading period closed keeps its missing
 * mark until someone the school lets decides (issue 893), but nobody is waiting for the student any more. What the
 * grade counts, and so what a family is told is missing, is `status` itself.
 */
export const workStatus = (r: Pick<Result, "status" | "handedInSince">): Result["status"] =>
  r.status === "missing" && r.handedInSince ? "submitted" : r.status;

/** Does this result count toward the grade? Missing work counts as zero; excused and ungraded work don't count. */
export function counts(result: Result) {
  return result.status === "missing" || (result.score !== null && result.status !== "excused");
}

/** No late penalty, and missing work counts as zero. */
export const noRules: GradingRules = { latePercentPerDay: 0, missingPercent: 0 };

const DAY_MS = 86_400_000;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Whole days (a part day counts as one) between the due time and when the student handed it in. */
export function daysLate(result: Result, dueAt: string) {
  if (!result.submittedAt || result.submittedAt <= dueAt) return 0;
  // Both are school wall times without a zone. Read as UTC so a daylight-saving change in the
  // machine's own zone (a browser's, for the fake school) doesn't add or take away an hour.
  const wall = (at: string) => Date.parse(`${at.slice(0, 10)}T${at.slice(11, 19) || "00:00:00"}Z`);
  return Math.ceil((wall(result.submittedAt) - wall(dueAt)) / DAY_MS);
}

/**
 * The score a result counts as under the class's rules (issue 204), or null when it doesn't count.
 * A teacher's score wins; missing work without one gets the missing score; late work loses the late
 * percent of the points possible for each day late from the student's own due date (`ownDueDates`),
 * never below zero.
 */
export function countedScore(
  result: Result,
  item: LineItem,
  rules: GradingRules,
  dueDates: readonly DueDate[],
) {
  if (!counts(result)) return null;
  if (result.score === null) return round2((item.pointsPossible * rules.missingPercent) / 100);
  const late = daysLate(result, dueAtFor(item, result.studentId, dueDates));
  const penalty = (item.pointsPossible * rules.latePercentPerDay * late) / 100;
  return Math.max(0, round2(result.score - penalty));
}

/**
 * One score as people read it, which is as the average counts it: the late penalty taken off, what the teacher
 * gave before that (null without a penalty), and whether it was late. Null for excused or ungraded work.
 */
export function scoreAsCounted(
  result: Result,
  item: LineItem,
  rules: GradingRules,
  dueDates: readonly DueDate[],
) {
  const score = countedScore(result, item, rules, dueDates);
  const given = result.score;
  const penalised =
    score !== null &&
    given !== null &&
    score !== given &&
    daysLate(result, dueAtFor(item, result.studentId, dueDates)) > 0;
  return {
    score,
    beforePenalty: penalised ? given : null,
    late: result.status === "late" || penalised,
  };
}

/**
 * One student's grade in one section, category by category. Each category drops its lowest scores (by
 * percent, always keeping one), then categories with nothing graded yet drop out and the other weights
 * scale up. The percent is null when nothing counts yet. Every average in the app comes from here.
 */
function workOut(
  categories: Category[],
  lineItems: LineItem[],
  results: Result[],
  rules: GradingRules,
  dueDates: readonly DueDate[],
) {
  const itemById = new Map(lineItems.map((item) => [item.id, item]));
  let weighted = 0;
  let weightUsed = 0;
  const parts = categories.map((category) => {
    const scores: { id: string; earned: number; possible: number }[] = [];
    for (const result of results) {
      const item = itemById.get(result.lineItemId);
      if (!item || item.categoryId !== category.id) continue;
      const earned = countedScore(result, item, rules, dueDates);
      if (earned !== null) scores.push({ id: item.id, earned, possible: item.pointsPossible });
    }
    const none: string[] = [];
    if (scores.length === 0) return { category, points: null, dropped: none };
    scores.sort((a, b) => a.earned / a.possible - b.earned / b.possible);
    const drops = Math.min(category.dropLowest, scores.length - 1);
    const kept = scores.slice(drops);
    const earned = kept.reduce((n, s) => n + s.earned, 0);
    const possible = kept.reduce((n, s) => n + s.possible, 0);
    weighted += (earned / possible) * category.weight;
    weightUsed += category.weight;
    return {
      category,
      points: { earned, possible },
      dropped: scores.slice(0, drops).map((s) => s.id),
    };
  });
  const percent = weightUsed === 0 ? null : Math.round((weighted / weightUsed) * 1000) / 10;
  return { percent, weightUsed, parts };
}

/** Weighted percent for one student in one section, or null when nothing counts yet. */
export const weightedPercent = (...book: Parameters<typeof workOut>): number | null =>
  workOut(...book).percent;

/**
 * The same grade with how it came about (issue 801): what counts, how much, the student's average in
 * each category, and each score that a rule changed.
 */
export function gradeWorkings(...book: Parameters<typeof workOut>): GradeWorkings {
  const [categories, lineItems, results, rules, dueDates] = book;
  const { percent, weightUsed, parts } = workOut(...book);
  const total = categories.reduce((n, c) => n + c.weight, 0);
  const itemById = new Map(lineItems.map((item) => [item.id, item]));

  const reasonsFor = (result: Result, item: LineItem, dropped: boolean): GradeReason[] => {
    const { score, beforePenalty } = scoreAsCounted(result, item, rules, dueDates);
    const work = { lineItemId: item.id, title: item.title, pointsPossible: item.pointsPossible };
    if (result.status === "excused") return [{ kind: "excused", ...work }];
    if (score === null) return [];
    // A dropped score counts for nothing, whatever else happened to it.
    if (dropped) return [{ kind: "dropped", ...work, score }];
    const reasons: GradeReason[] = [];
    if (result.score === null) reasons.push({ kind: "missing", ...work, score });
    if (beforePenalty !== null) reasons.push({ kind: "late", ...work, score, beforePenalty });
    if (score > item.pointsPossible) reasons.push({ kind: "extraCredit", ...work, score });
    return reasons;
  };

  return {
    percent,
    parts: parts
      .filter(({ category, points }) => category.weight > 0 || points)
      .map(({ category, points, dropped }) => ({
        id: category.id,
        name: category.name,
        share: total === 0 ? 0 : category.weight / total,
        shareNow: points && weightUsed > 0 ? category.weight / weightUsed : 0,
        points: points && {
          earned: round2(points.earned),
          possible: round2(points.possible),
          percent: Math.round((points.earned / points.possible) * 1000) / 10,
        },
        // In a category without weight no score changes the grade.
        reasons:
          category.weight === 0
            ? []
            : results.flatMap((result) => {
                const item = itemById.get(result.lineItemId);
                return item?.categoryId === category.id
                  ? reasonsFor(result, item, dropped.includes(item.id))
                  : [];
              }),
      })),
  };
}

/** Values of `workStatus` that count as handed in for a class's "turned in" count. */
export const TURNED_IN = ["submitted", "graded", "late"] as const satisfies Result["status"][];
export const isTurnedIn = (r: Pick<Result, "status" | "handedInSince">) =>
  TURNED_IN.some((s) => s === workStatus(r));

/** The teacher is done with this work for now: it has a score, or is marked missing or excused. */
export const isDecided = (r: Pick<Result, "score" | "status" | "handedInSince">) =>
  r.score !== null || ["missing", "excused"].includes(workStatus(r));

/**
 * The status a hand-in leaves: graded or excused work keeps its status, otherwise it is late once
 * handed in after the student's own due time (issue 128).
 */
export function handInStatus(
  current: Result["status"] | undefined,
  submittedAt: string,
  dueAt: string,
): Result["status"] {
  if (current === "graded" || current === "excused") return current;
  return submittedAt > dueAt ? "late" : "submitted";
}

export type TodoState = "done" | "overdue" | "dueToday" | "upcoming";

/** Where work due on `due` (a day) stands for a student: anything but not handed in or missing is done. */
export function todoState(
  result: Pick<Result, "status" | "handedInSince"> | null,
  due: string,
  today: string,
): TodoState {
  const status = result ? workStatus(result) : "notSubmitted";
  if (status !== "notSubmitted" && status !== "missing") return "done";
  return due < today ? "overdue" : due === today ? "dueToday" : "upcoming";
}

/** The to-do list keeps overdue work only when marked missing; otherwise what is due today to `horizon`. */
export const onTodoList = (
  state: TodoState,
  result: Pick<Result, "status"> | null,
  due: string,
  today: string,
  horizon: string,
) => (state === "overdue" ? result?.status === "missing" : due >= today && due <= horizon);

/**
 * A grade trend with the teacher's final grade (issue 203): the final grade replaces the whole line,
 * ending today, so the line never jumps to it. Without one, the calculated points stand.
 */
export function trendWithFinal(
  points: { date: string; percent: number }[],
  final: number | undefined,
  today: string,
) {
  if (final === undefined) return points;
  const days = [...new Set([...points.map((p) => p.date), today])].sort();
  return days.map((date) => ({ date, percent: final }));
}

export function letterFor(percent: number | null, scale: School["scoreScale"]) {
  if (percent === null) return null;
  return scale.find((step) => percent >= step.min)?.label ?? scale.at(-1)?.label ?? null;
}

/** One class's grading inputs: what weightedPercent needs besides a student's results. */
interface SectionBook {
  categories: Category[];
  lineItems: LineItem[];
  rules: GradingRules;
  dueDates: readonly DueDate[];
}

/** A student's three most recently graded results with their line items, newest first. */
export function recentGrades(results: Result[], lineItems: LineItem[]) {
  return results
    .filter((r) => r.gradedAt)
    .sort(
      (a, b) =>
        (b.gradedAt ?? "").localeCompare(a.gradedAt ?? "") ||
        a.lineItemId.localeCompare(b.lineItemId),
    )
    .slice(0, 3)
    .flatMap((result) => {
      const lineItem = lineItems.find((li) => li.id === result.lineItemId);
      return lineItem ? [{ result, lineItem }] : [];
    });
}

/**
 * How far work due in the last two weeks moved a grade, in percentage points; null when nothing that
 * counts was due before, or when a teacher's final grade replaces the calculated one. Both sides use
 * today's scores, so a regraded old score is never a move.
 */
export function gradeMove(
  book: SectionBook,
  own: Result[],
  final: number | undefined,
  today: string,
) {
  if (final !== undefined) return null;
  const { categories, lineItems, rules, dueDates } = book;
  const from = new Date(`${today}T00:00:00Z`);
  from.setUTCDate(from.getUTCDate() - 14);
  const cutoff = from.toISOString().slice(0, 10);
  const percentOf = (results: Result[]) =>
    weightedPercent(categories, lineItems, results, rules, dueDates);
  const older = own.filter((r) => {
    const li = lineItems.find((x) => x.id === r.lineItemId);
    return li && dueAtFor(li, r.studentId, dueDates).slice(0, 10) <= cutoff;
  });
  const now = percentOf(own);
  const before = percentOf(older);
  return now === null || before === null ? null : Math.round((now - before) * 10) / 10;
}

/**
 * A student's average in one class on each day it changed, from the results they may see. A teacher's
 * final grade is the whole line instead, ending `today`, so the line never jumps to it (issue 203).
 */
export function gradeTrend(
  book: SectionBook,
  own: Result[],
  final: number | undefined,
  today: string,
): { date: string; percent: number }[] {
  const { categories, lineItems, rules, dueDates } = book;
  // Missing work counts from its due date; graded work from when it was graded.
  const dateOf = (r: Result) => {
    const li = lineItems.find((x) => x.id === r.lineItemId);
    return r.status === "missing"
      ? li && dueAtFor(li, r.studentId, dueDates).slice(0, 10)
      : r.gradedAt?.slice(0, 10);
  };
  const dates = [...new Set(own.map(dateOf).filter((d): d is string => Boolean(d)))].sort();
  const points = dates.flatMap((date) => {
    const p = weightedPercent(
      categories,
      lineItems,
      own.filter((r) => (dateOf(r) ?? "9999") <= date),
      rules,
      dueDates,
    );
    return p === null ? [] : [{ date, percent: p }];
  });
  return trendWithFinal(points, final, today);
}

/** The class glance flags a student below this average, or with this much missing work. */
const STRUGGLING = { belowPercent: 75, missingAtLeast: 2 };

/**
 * A class at a glance: the grade spread, who is falling behind, the three hardest pieces of work and
 * the work most often missing. `finalOf` gives a teacher's final grade, which replaces the calculated
 * one (issue 309).
 */
export function classGlance<S extends { id: string }>(
  book: SectionBook & { results: Result[] },
  students: S[],
  scale: School["scoreScale"],
  finalOf: (studentId: string) => number | undefined,
) {
  const { categories, lineItems, rules, dueDates } = book;
  // Only these students' work counts, not that of one who left (issue 947).
  const ids = new Set(students.map((s) => s.id));
  const results = book.results.filter((r) => ids.has(r.studentId));
  const perStudent = students.map((student) => {
    const own = results.filter((r) => r.studentId === student.id);
    return {
      student,
      percent: finalOf(student.id) ?? weightedPercent(categories, lineItems, own, rules, dueDates),
      missing: own.filter((r) => r.status === "missing").length,
    };
  });
  const distribution = scale.map(({ label }) => ({
    letter: label,
    count: perStudent.filter((s) => letterFor(s.percent, scale) === label).length,
  }));
  const struggling = perStudent
    .filter(
      (s) =>
        (s.percent !== null && s.percent < STRUGGLING.belowPercent) ||
        s.missing >= STRUGGLING.missingAtLeast,
    )
    .sort((a, b) => (a.percent ?? 100) - (b.percent ?? 100));
  const hardest = lineItems
    .flatMap((lineItem) => {
      const scored = results.filter((r) => r.lineItemId === lineItem.id && r.score !== null);
      if (scored.length === 0) return [];
      const total = scored.reduce((n, r) => n + (r.score ?? 0), 0);
      return [
        { lineItem, averagePercent: (total / scored.length / lineItem.pointsPossible) * 100 },
      ];
    })
    .sort((a, b) => a.averagePercent - b.averagePercent)
    .slice(0, 3)
    .map((x) => ({ ...x, averagePercent: Math.round(x.averagePercent) }));
  const missingByItem = lineItems
    .map((lineItem) => ({
      lineItem,
      missing: results.filter((r) => r.lineItemId === lineItem.id && r.status === "missing").length,
    }))
    .filter((x) => x.missing > 0)
    .sort((a, b) => b.missing - a.missing);
  return { distribution, struggling, hardest, missingByItem };
}
