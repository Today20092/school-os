// @vitest-environment happy-dom-server
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  buttons,
  choose,
  click,
  DEMO,
  describeServer,
  fakeSchool,
  findButton,
  findField,
  findText,
  queryText,
  renderApp,
  type,
  waitFor,
} from "../testing/app.tsx";
import i18n from "../lib/i18n.ts";

afterEach(() => {
  vi.useRealTimers();
});

/** The fake school's one quiz, in the demo teacher's Geometry class. */
async function geometryQuiz() {
  const school = fakeSchool(DEMO.teacher);
  const sections = await school.client.core.sections({});
  const geometry = sections.find((s) => s.courseName === "Geometry")!;
  return { school, sectionId: geometry.id, assignmentId: `${geometry.id}-quiz-1` };
}

describeServer("the quiz builder", () => {
  it("adds, reorders and removes questions, and won't save an unfinished one", async () => {
    const { school, sectionId, assignmentId } = await geometryQuiz();
    const before = await school.client.quizzes.get({ assignmentId });
    const count = before!.questions.length;
    await renderApp(`/classes/${sectionId}/assignments/${assignmentId}/questions`, school);

    await findText(`Question ${count}`);
    expect((await findButton("Move question 1 up")).hasAttribute("disabled")).toBe(true);
    expect((await findButton(`Move question ${count} down`)).hasAttribute("disabled")).toBe(true);

    await click(await findButton("Add a question"));
    await findText(`Question ${count + 1}`);
    // A blank question blocks the save and says what it still needs.
    await click(await findButton("Save questions"));
    await findText(
      "Write the question, give it points, fill in every option and tick the right one.",
    );
    expect((await school.client.quizzes.get({ assignmentId }))!.questions).toHaveLength(count);

    // Moving the new question to the top carries what was typed into it.
    const promptFields = () =>
      [...document.querySelectorAll("label")]
        .filter((l) => l.textContent === "Question")
        .map((l) => document.getElementById(l.htmlFor))
        .filter((el) => el instanceof HTMLTextAreaElement);
    const prompts = () => promptFields().map((t) => t.value);
    const saved = prompts().slice(0, count);
    await type(promptFields().at(-1)!, "What is 2 + 2?");
    await click(await findButton(`Move question ${count + 1} up`));
    expect(prompts()[count - 1]).toBe("What is 2 + 2?");
    expect(prompts()[count]).toBe(saved.at(-1));

    await click(await findButton(`Remove question ${count}`));
    expect(prompts()).toEqual(saved);
    await click(await findButton("Save questions"));
    await findText("Questions saved");
  });

  /** A new quiz with one finished question, so a test's saves touch no other test. */
  async function newQuiz(dueAt = "2026-12-18T15:00:00") {
    const { school, sectionId } = await geometryQuiz();
    const principal = fakeSchool(DEMO.principal).client;
    const [category] = (await principal.assignments.list({ sectionId })).categories;
    const { lineItem } = await principal.assignments.save({
      sectionId,
      categoryId: category!.id,
      title: "Angles",
      kind: "quiz",
      description: "",
      dueAt,
      pointsPossible: 1,
      submission: "quiz",
      attachments: [],
    });
    const assignmentId = lineItem.id;
    const saved = await principal.quizzes.save({
      assignmentId,
      questions: [{ kind: "trueFalse", id: "q-1", prompt: "Is 2 even?", points: 1, correct: true }],
      attempts: 2,
      accommodations: [],
    });
    const open = () =>
      renderApp(`/classes/${sectionId}/assignments/${assignmentId}/questions`, school);
    return { school, principal, sectionId, assignmentId, saved, open };
  }
  type App = Awaited<ReturnType<typeof renderApp>>;
  /** What each press of Save sent, before the server trims or fills anything in. */
  const sent = ({ queryClient }: App) =>
    queryClient
      .getMutationCache()
      .getAll()
      .map((m) => m.state.variables);
  const described = (field: HTMLElement) =>
    (field.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent)
      .join(" ");

  const tick = async (label: string) =>
    click(
      await waitFor(
        () => [...document.querySelectorAll("label")].find((l) => l.textContent === label),
        label,
      ),
    );

  it.each([
    {
      label: "Attempts allowed",
      error: "Allow from 1 to 10 attempts.",
      bad: ["", "0", "1.5", "11"],
      good: ["1", "10"],
    },
    {
      label: "Time limit in minutes",
      error: "Enter whole minutes from 1 to 600, or leave it empty.",
      bad: ["0", "1.5", "601"],
      good: ["", "1", "600"],
    },
  ])("checks “$label” only once a save was tried, then as you type", async (limit) => {
    const { open } = await newQuiz();
    const app = await open();
    const field = await findField(limit.label);
    await type(field, limit.bad[0]!);
    expect(queryText(limit.error)).toBe(false);
    expect(field.getAttribute("aria-invalid")).not.toBe("true");

    await click(await findButton("Save questions"));
    await findText(limit.error);
    for (const value of limit.good) {
      await type(field, value);
      expect(queryText(limit.error), `“${value}”`).toBe(false);
      expect(field.getAttribute("aria-invalid")).not.toBe("true");
    }
    for (const value of limit.bad) {
      await type(field, value);
      expect(field.getAttribute("aria-invalid"), `“${value}”`).toBe("true");
      expect(described(field)).toContain(limit.error);
      await click(await findButton("Save questions"));
    }
    expect(sent(app)).toEqual([]);

    await type(field, limit.good[0]!);
    await click(await findButton("Save questions"));
    await findText("Questions saved");
    expect(sent(app)).toHaveLength(1);
  });

  it("sends exactly what was typed, with one student's accommodations", async () => {
    const { school, sectionId, assignmentId, open } = await newQuiz();
    const [student] = await school.client.core.roster({ sectionId });
    const name = `${student!.givenName} ${student!.familyName}`;
    const app = await open();
    await type(await findField("Attempts allowed"), "3");
    await type(await findField("Time limit in minutes"), "45");
    await type(await findField("Access code"), "  cedar ");
    await tick("Shuffle the questions and their options for each attempt");
    await tick("Show one question at a time");
    await choose("Add a student", name);
    await type(await findField("Extra minutes"), "601");
    await type(await findField("Extra attempts"), "1");
    await type(await findField("Own due date"), "2026-12-20T09:30");
    const bad = "Enter whole numbers: 0 to 600 extra minutes and 0 to 10 extra attempts.";
    expect(queryText(bad)).toBe(false);

    await click(await findButton("Save questions"));
    await findText(bad);
    expect(described(await findField("Extra minutes"))).toBe(bad);
    expect(sent(app)).toEqual([]);

    await type(await findField("Extra minutes"), "20");
    expect(queryText(bad)).toBe(false);
    await click(await findButton("Save questions"));
    await findText("Questions saved");
    const first = {
      assignmentId,
      questions: [{ kind: "trueFalse", id: "q-1", prompt: "Is 2 even?", points: 1, correct: true }],
      attempts: 3,
      timeLimit: 45,
      shuffle: true,
      oneAtATime: true,
      accessCode: "cedar",
      accommodations: [
        {
          studentId: student!.id,
          extraMinutes: 20,
          extraAttempts: 1,
          dueAt: "2026-12-20T09:30:00",
        },
      ],
    };
    expect(sent(app)).toEqual([first]);

    // Emptied again: no limit and no code are null, never 0 or "".
    await click(await findButton(`Remove accommodations for ${name}`));
    await type(await findField("Time limit in minutes"), "");
    await type(await findField("Access code"), "  ");
    await click(await findButton("Save questions"));
    await waitFor(() => sent(app).length === 2, "the second save");
    expect(sent(app)[1]).toEqual({
      ...first,
      timeLimit: null,
      accessCode: null,
      accommodations: [],
    });
  });

  it("keeps the typed work when a save fails, and saves it on the next try", async () => {
    const { school, assignmentId, open } = await newQuiz();
    await open();
    await type(await findField("Attempts allowed"), "4");
    await type(await findField("Question"), "Is 4 even?");
    school.network.offline = true;
    await click(await findButton("Save questions"));
    await findText("The questions weren't saved. Try again.");
    expect((await findField("Attempts allowed")).value).toBe("4");
    expect((await findField("Question")).value).toBe("Is 4 even?");

    school.network.offline = false;
    await click(await findButton("Save questions"));
    await findText("Questions saved");
    expect(queryText("The questions weren't saved.")).toBe(false);
    expect(await school.client.quizzes.get({ assignmentId })).toMatchObject({
      attempts: 4,
      questions: [{ prompt: "Is 4 even?" }],
    });
  });

  it("says the quarter is closed when the school locked it while the quiz was open", async () => {
    const principal = fakeSchool(DEMO.principal).client;
    const start = await principal.gradebook.closedGrades({});
    try {
      await principal.gradebook.setClosedGrades({ scores: "teachers" });
      const { open } = await newQuiz("2026-10-20T15:00:00");
      await open();
      await type(await findField("Attempts allowed"), "5");
      await principal.gradebook.setClosedGrades({ scores: "noOne" });
      await click(await findButton("Save questions"));
      await findText(i18n.t("errors.periodClosed"));
      expect((await findField("Attempts allowed")).value).toBe("5");
    } finally {
      await principal.gradebook.setClosedGrades(start);
    }
  });

  it("leaves the open form alone when a refresh brings another person's save", async () => {
    const { principal, saved, open } = await newQuiz();
    const app = await open();
    expect((await findField("Attempts allowed")).value).toBe("2");
    await principal.quizzes.save({
      ...saved,
      attempts: 9,
      questions: [{ kind: "essay", id: "q-2", prompt: "Why?", points: 5 }],
    });
    await act(() => app.queryClient.invalidateQueries());
    await waitFor(
      () =>
        app.queryClient
          .getQueryCache()
          .getAll()
          .some((q) => JSON.stringify(q.state.data)?.includes("q-2")),
      "the other save",
    );
    expect((await findField("Attempts allowed")).value).toBe("2");
    // What is sent is what the screen shows, never a mix of the two.
    await click(await findButton("Save questions"));
    await findText("Questions saved");
    expect(sent(app)).toMatchObject([{ attempts: 2, questions: [{ prompt: "Is 2 even?" }] }]);
  });
});

describeServer("taking a quiz", () => {
  it("shows one question at a time, counts down, and hands itself in when time runs out", async () => {
    const { school, assignmentId } = await geometryQuiz();
    const quiz = (await school.client.quizzes.get({ assignmentId }))!;
    await school.client.quizzes.save({
      ...quiz,
      timeLimit: 1,
      shuffle: false,
      oneAtATime: true,
    });
    school.viewAs(DEMO.studentHigh);
    // Only the clock is faked: the screen's own waits still run.
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    await renderApp(`/work/${assignmentId}`, school);

    await findText("Time limit: 1 min.");
    await click(await findButton("Start the quiz"));
    await findText("Time left: 1:00");
    await findText(`Question 1 of ${quiz.questions.length}`);
    expect(queryText(quiz.questions[0]!.prompt)).toBe(true);
    expect(queryText(quiz.questions[1]!.prompt)).toBe(false);
    expect((await findButton("Previous question")).hasAttribute("disabled")).toBe(true);

    await click(await findButton("Next question"));
    await findText(`Question 2 of ${quiz.questions.length}`);
    expect(queryText(quiz.questions[0]!.prompt)).toBe(false);
    // Focus follows to the question shown, so a screen reader reads it.
    expect(document.activeElement?.textContent).toContain(quiz.questions[1]!.prompt);
    await click(await findButton("Previous question"));
    await findText(`Question 1 of ${quiz.questions.length}`);

    await act(() => vi.advanceTimersByTimeAsync(30_000));
    await findText("Time left: 0:30");
    expect(queryText("Less than a minute left.")).toBe(true);

    await act(() => vi.advanceTimersByTimeAsync(31_000));
    await waitFor(() => queryText("Attempt 1"), "the attempt to be handed in");
    expect(queryText("Hand in")).toBe(false);
  });
});

// Office staff see a class's work but don't change it (issue 401).
describeServer("class pages for staff who don't change grades", () => {
  it("shows quiz questions with their answers and no editing", async () => {
    const { school, sectionId, assignmentId } = await geometryQuiz();
    const office = fakeSchool(DEMO.office);
    const [student] = await school.client.core.roster({ sectionId });
    const before = (await school.client.quizzes.get({ assignmentId }))!;
    await school.client.quizzes.save({
      ...before,
      accommodations: [
        {
          studentId: student!.id,
          extraMinutes: 17,
          extraAttempts: 1,
          dueAt: "2026-12-18T15:00:00",
        },
      ],
    });
    await renderApp(`/classes/${sectionId}/assignments/${assignmentId}/questions`, office);
    await findText(before.questions[0]!.prompt);
    await findText("Extra minutes: 17");
    await findText("Own due date: ");
    expect(buttons("Save questions")).toHaveLength(0);
    expect(buttons("Add a question")).toHaveLength(0);
  });

  it("says when an assignment has no rubric, instead of an empty page or a form", async () => {
    const { school, sectionId } = await geometryQuiz();
    const { assignments: rows } = await school.client.assignments.list({ sectionId });
    const assignments = rows.map((row) => row.assignment);
    const rubrics = await Promise.all(
      assignments.map((a) => school.client.rubrics.get({ assignmentId: a.lineItem.id })),
    );
    const plain = assignments.find((a, i) => a.submission !== "quiz" && !rubrics[i]!.rubric)!;
    await renderApp(
      `/classes/${sectionId}/assignments/${plain.lineItem.id}/rubric`,
      fakeSchool(DEMO.office),
    );
    await findText("This assignment has no rubric yet.");
    expect(buttons("Save rubric")).toHaveLength(0);
  });

  it("doesn't offer a new discussion", async () => {
    const { school, sectionId } = await geometryQuiz();
    await school.client.discussions.create({
      sectionId,
      title: "Where do you see right angles?",
      prompt: { type: "doc", content: [] },
      minWords: 0,
      postFirst: false,
      graded: null,
    });
    await renderApp(`/classes/${sectionId}/discussions`, fakeSchool(DEMO.office));
    await findText("Where do you see right angles?");
    expect(buttons("New discussion")).toHaveLength(0);
  });

  it("offers a new discussion to the class's teacher", async () => {
    const { school, sectionId } = await geometryQuiz();
    await renderApp(`/classes/${sectionId}/discussions`, school);
    expect(await findButton("New discussion")).toBeTruthy();
  });
});
