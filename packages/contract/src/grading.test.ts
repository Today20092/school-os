import { PersonId, SectionId, type Category, type LineItem, type Result } from "./schemas.ts";
import { describe, expect, it } from "vitest";

import { letterFor, weightedPercent } from "./grading.ts";

const scale = [
  { label: "A", min: 90 },
  { label: "B", min: 80 },
  { label: "F", min: 0 },
];
const cat = (id: string, weight: number) =>
  ({ id, schoolId: "s", sectionId: SectionId.parse("x"), name: id, weight }) satisfies Category;
const item = (id: string, categoryId: string, pointsPossible = 10) =>
  ({
    id,
    schoolId: "s",
    sectionId: SectionId.parse("x"),
    categoryId,
    gradingPeriodId: "q2",
    title: id,
    kind: "homework",
    assignedAt: "2026-12-01T08:00:00",
    dueAt: "2026-12-02T23:59:00",
    pointsPossible,
    source: "assignments",
  }) satisfies LineItem;
const result = (lineItemId: string, score: number | null, status: Result["status"] = "graded") =>
  ({
    id: `r-${lineItemId}`,
    schoolId: "s",
    lineItemId,
    studentId: PersonId.parse("st"),
    status,
    score,
    submittedAt: null,
    gradedAt: null,
  }) satisfies Result;

describe("weightedPercent", () => {
  const categories = [cat("hw", 0.4), cat("test", 0.6)];
  const items = [item("h1", "hw"), item("h2", "hw"), item("t1", "test", 100)];

  it("weights categories", () => {
    // hw 15/20 = 75%, test 90% → 0.4*75 + 0.6*90 = 84
    expect(
      weightedPercent(categories, items, [result("h1", 10), result("h2", 5), result("t1", 90)]),
    ).toBe(84);
  });

  it("scales up when a category has nothing graded", () => {
    expect(weightedPercent(categories, items, [result("h1", 8)])).toBe(80);
  });

  it("counts missing work as zero and skips excused and ungraded work", () => {
    const results = [
      result("h1", 10),
      result("h2", null, "missing"),
      result("t1", null, "excused"),
    ];
    expect(weightedPercent(categories, items, results)).toBe(50);
    expect(weightedPercent(categories, items, [result("h1", null, "submitted")])).toBeNull();
  });

  it("is null with no results, never zero", () => {
    expect(weightedPercent(categories, items, [])).toBeNull();
  });
});

describe("letterFor", () => {
  it("maps percents to the school's scale", () => {
    expect(letterFor(90, scale)).toBe("A");
    expect(letterFor(89.9, scale)).toBe("B");
    expect(letterFor(12, scale)).toBe("F");
    expect(letterFor(null, scale)).toBeNull();
  });
});
