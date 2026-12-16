import { describe, expect, it } from "vitest";
import { AssignmentDraft, DueDateInput } from "./assignments.ts";
import { discussionsProcedures } from "./modules/discussions.ts";
import { QuizAccommodation } from "./quizzes.ts";
import { IsoDateTime } from "./record.ts";

// Issue 523: the server compares due dates as text, so a date that isn't ISO never falls due.
const graded = discussionsProcedures.create["~orpc"].inputSchema;
const dateInputs: [string, (dueAt: string) => { success: boolean } | undefined][] = [
  ["IsoDateTime", (d) => IsoDateTime.safeParse(d)],
  ["AssignmentDraft.dueAt", (d) => AssignmentDraft.shape.dueAt.safeParse(d)],
  ["AssignmentDraft.assignedAt", (d) => AssignmentDraft.shape.assignedAt.safeParse(d)],
  ["DueDateInput.dueAt", (d) => DueDateInput.shape.dueAt.safeParse(d)],
  ["QuizAccommodation.dueAt", (d) => QuizAccommodation.shape.dueAt.safeParse(d)],
  [
    "discussions.create graded.dueAt",
    (d) =>
      graded?.safeParse({
        sectionId: "s1",
        title: "T",
        prompt: { type: "doc" },
        minWords: 0,
        postFirst: false,
        graded: { categoryId: "c1", pointsPossible: 10, dueAt: d },
      }),
  ],
];

describe("date inputs", () => {
  it.each(dateInputs)("%s rejects a date that isn't ISO", (_, parse) => {
    expect(parse("zzz")?.success).toBe(false);
    expect(parse(`2026-01-01T00:00${"0".repeat(30)}`)?.success).toBe(false);
  });

  it.each(dateInputs)("%s accepts an ISO date and time", (_, parse) => {
    expect(parse("2026-03-01T23:59:00.000Z")?.success).toBe(true);
    expect(parse("2026-03-01T23:59")?.success).toBe(true);
  });
});
