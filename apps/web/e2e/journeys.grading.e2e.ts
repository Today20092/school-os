import { expect, type Page } from "@playwright/test";
import { holdScores, open, postScores, test } from "./people.ts";

// Grading goes through the work that was turned in (issue 788). Math 7 of the fake school, on
// assignments of this file's own.
test.describe.configure({ timeout: 180_000 });

type Entry = { student: { id: string; givenName: string; familyName: string } };
const nameOf = ({ student }: Entry) => `${student.givenName} ${student.familyName}`;
const listName = ({ student }: Entry) => `${student.familyName}, ${student.givenName}`;

async function call(page: Page, method: string, path: string, data?: object) {
  const answer = await page.request.fetch(`/api${path}`, { method, ...(data && { data }) });
  expect(answer.status(), `${path}: ${await answer.text()}`).toBe(200);
  return answer.json();
}

/** New homework in the teacher's Math 7, and its class list in the grading page's order. */
async function newWork(teacher: Page, title: string, submission: "online" | "paper" | "quiz") {
  const classes: {
    section: { id: string };
    students: { student: { id: string }; guardians: { id: string }[] }[];
  }[] = await call(teacher, "GET", "/me/recipients");
  const math = classes.find((c) => c.students.some((s) => s.student.id === "student-demo-7"));
  const sectionId = math?.section.id ?? "no class";
  const { categories }: { categories: { id: string }[] } = await call(
    teacher,
    "GET",
    `/sections/${sectionId}/assignments`,
  );
  const { lineItem }: { lineItem: { id: string } } = await call(teacher, "POST", "/assignments", {
    sectionId,
    categoryId: categories[0]?.id,
    title,
    kind: submission === "quiz" ? "quiz" : "homework",
    description: "",
    dueAt: "2026-12-11T15:00:00",
    pointsPossible: 10,
    submission,
    attachments: [],
  });
  const { entries }: { entries: Entry[] } = await call(
    teacher,
    "GET",
    `/assignments/${lineItem.id}/queue`,
  );
  return {
    id: lineItem.id,
    path: `/classes/${sectionId}/assignments/${lineItem.id}`,
    entries,
    parentOf: (e: Entry) =>
      math?.students.find((s) => s.student.id === e.student.id)?.guardians[0]?.id ?? "no parent",
  };
}

const parts = (page: Page) => ({
  form: (e: Entry) => page.getByRole("form", { name: nameOf(e) }),
  score: page.getByRole("spinbutton", { name: "Score" }),
  comment: page.getByRole("textbox", { name: "Comment" }),
  turnedIn: page.getByRole("navigation", { name: "Students" }).getByRole("button"),
  nothing: page.getByRole("navigation", { name: "Nothing turned in" }).getByRole("button"),
});

test("a teacher grades what came in with Enter, handles the rest, and posts when ready", async ({
  as,
}) => {
  const teacher = await as("staff-math");
  const title = `Journey: turned in ${crypto.randomUUID()}`;
  const work = await newWork(teacher, title, "online");
  // Not the first in the class, so opening on it is no accident.
  const [quiet, first, absent, second] = work.entries;
  if (!quiet || !first || !absent || !second) throw new Error("Math 7 needs four students");
  const student = await as(first.student.id);
  const other = await as(second.student.id);
  for (const page of [student, other])
    await call(page, "PUT", `/assignments/${work.id}/submission`, {
      assignmentId: work.id,
      text: "3/4",
      attachments: [],
    });

  await open(teacher, work.path);
  const { form, score, comment, turnedIn, nothing } = parts(teacher);
  await expect(form(first)).toBeVisible();
  await expect(turnedIn).toHaveText([listName(first), listName(second)]);
  await expect(nothing).toHaveCount(work.entries.length - 2);
  await expect(teacher.getByText(/· 0 of 2 graded$/)).toBeVisible();
  await expect(score).toBeFocused();

  // Nothing typed, then a score below zero: neither is saved, and the box says why.
  await teacher.keyboard.press("Enter");
  await expect(score).toHaveAccessibleDescription(/^Type a score first/);
  await score.fill("-1");
  await teacher.keyboard.press("Enter");
  await expect(score).toHaveAccessibleDescription(/^Not saved\. The score must be a number/);
  await expect(score).toBeFocused();
  await score.fill("12");
  await expect(score).toHaveAccessibleDescription("More than 10. The rest counts as extra credit.");
  await expect(form(first)).toBeVisible();

  // Enter in the comment is a new line; Ctrl+Enter saves and opens the next who waits.
  await score.fill("9");
  await expect(comment).toHaveAccessibleDescription(
    new RegExp(`${first.student.givenName}.* and their parents can read this once you post`),
  );
  await comment.click();
  await teacher.keyboard.type("Clear work.");
  await teacher.keyboard.press("Enter");
  await teacher.keyboard.type("Show each step.");
  await expect(comment).toHaveValue("Clear work.\nShow each step.");
  await teacher.keyboard.press("ControlOrMeta+Enter");
  await expect(form(second)).toBeVisible();
  await expect(turnedIn.first()).toContainText("Graded9");

  // The save fails after the teacher has gone to someone else: back to it, with what was typed.
  let refuse = () => {};
  const gone = new Promise<void>((done) => (refuse = done));
  await teacher.route(
    "**/rpc/assignments/grade",
    async (route) => {
      await gone;
      await route.fulfill({
        status: 403,
        json: { json: { defined: false, code: "FORBIDDEN", status: 403, message: "Refused." } },
      });
    },
    { times: 1 },
  );
  await comment.fill("Good start.");
  await score.fill("7");
  await score.press("Enter");
  await nothing.filter({ hasText: quiet.student.givenName }).click();
  await expect(form(quiet)).toBeVisible();
  await score.fill("3");
  refuse();
  await expect(form(second)).toBeVisible();
  await expect(teacher.getByText("Couldn't save the grade. Try again.")).toBeVisible();
  await expect(score).toHaveValue("7");
  await expect(comment).toHaveValue("Good start.");
  await score.press("Enter");

  // The last one: it says so, and leads to other work in this class.
  await expect(teacher.getByText("Everything turned in is graded.")).toBeVisible();
  await expect(teacher.getByText(/· 2 of 2 graded$/)).toBeVisible();
  const next = teacher.getByRole("main").getByRole("link", { name: /^Next: .*\(\d+ to grade\)$/ });
  await next.click();
  await expect(teacher.getByRole("heading", { name: /^Grade: / })).not.toContainText(title);
  await expect(teacher.getByText(/· \d+ of \d+ graded$/)).toBeVisible();

  // A graded one can be opened and changed.
  await open(teacher, work.path);
  await turnedIn.last().click();
  await expect(score).toHaveValue("7");
  await score.fill("8");
  await score.press("Enter");
  await expect(turnedIn.last()).toContainText("Graded8");

  // Someone who turned in nothing: excused, or given more time.
  await nothing.filter({ hasText: quiet.student.givenName }).click();
  await form(quiet).getByRole("combobox", { name: "Mark as" }).click();
  await teacher.getByRole("option", { name: "Excused", exact: true }).click();
  await form(quiet).getByRole("button", { name: "Save and next" }).click();
  await expect(nothing.filter({ hasText: quiet.student.givenName })).toContainText("Excused");
  await nothing.filter({ hasText: absent.student.givenName }).click();
  await teacher.getByLabel(`Due date for ${nameOf(absent)}`).fill("2026-12-30T08:00");
  await teacher.getByRole("button", { name: "Save date" }).click();
  await expect(teacher.getByText("Due date saved")).toBeVisible();

  // Held: the student and parent see no score. Showing scores asks first, and Cancel shows none.
  const parent = await as(work.parentOf(first));
  const families = [
    [student, `/work/${work.id}`],
    [parent, `/work/${work.id}?student=${first.student.id}`],
  ] as const;
  const seesScore = async (seen: boolean) => {
    for (const [page, path] of families) {
      await open(page, path);
      await expect(page.getByText("Your teacher hasn't posted a score yet.")).toHaveCount(
        seen ? 0 : 1,
      );
      await expect(page.getByText("9 of 10", { exact: true })).toHaveCount(seen ? 1 : 0);
      await expect(page.getByText(/Show each step\./)).toHaveCount(seen ? 1 : 0);
    }
  };
  await teacher.getByRole("button", { name: "Right away" }).click();
  const question = teacher.getByRole("dialog");
  await expect(question).toContainText("The scores and comments of 2 students show now.");
  await question.getByRole("button", { name: "Cancel" }).click();
  await expect(teacher.getByRole("button", { name: "When I post them" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(teacher.getByText(/^Scores are held\./)).toBeVisible();
  await seesScore(false);
  await postScores(teacher);
  await expect(teacher.getByRole("button", { name: "Right away" })).toBeFocused();
  await expect(comment).toHaveAccessibleDescription(/and their parents can read this\.$/);
  await seesScore(true);
  await holdScores(teacher);
  await seesScore(false);

  // The office reads the same page and changes nothing.
  const office = await as("staff-office");
  await open(office, work.path);
  await expect(parts(office).turnedIn).toHaveCount(2);
  await expect(parts(office).score).toBeDisabled();
  await expect(office.getByText(/^Scores are held\./)).toBeVisible();
  await expect(office.getByRole("button", { name: "Right away" })).toHaveCount(0);
  await expect(office.getByRole("button", { name: "Save and next" })).toHaveCount(0);

  // On a phone, in Arabic: the names wrap, and the page doesn't scroll sideways.
  const phone = await as("staff-math", { phone: true, language: "ar" });
  await open(phone, work.path);
  await expect(phone.getByRole("navigation", { name: "لم يسلّموا شيئًا" })).toBeVisible();
  await expect(phone.getByRole("button", { name: "عندما أنشرها" })).toBeVisible();
  await expect(phone.getByText("صُحِّح كل ما سُلِّم.")).toBeVisible();
  expect(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("before anyone turns it in there is nobody to grade, and paper work goes through everyone", async ({
  as,
}) => {
  const teacher = await as("staff-math");
  const { form, score, turnedIn, nothing } = parts(teacher);
  const online = await newWork(teacher, `Journey: not in yet ${crypto.randomUUID()}`, "online");
  await open(teacher, online.path);
  await expect(teacher.getByText("Nobody has turned this in yet.")).toBeVisible();
  await expect(nothing).toHaveCount(online.entries.length);
  await expect(score).toHaveCount(0);
  await nothing.first().click();
  await expect(score).toBeVisible();

  const paper = await newWork(teacher, `Journey: on paper ${crypto.randomUUID()}`, "paper");
  await open(teacher, paper.path);
  await expect(turnedIn).toHaveCount(paper.entries.length);
  await expect(nothing).toHaveCount(0);
  for (const entry of paper.entries) {
    await expect(form(entry)).toBeVisible();
    await expect(score).toBeFocused();
    await teacher.keyboard.type("6");
    await teacher.keyboard.press("Enter");
  }
  await expect(teacher.getByText("Every student is graded.")).toBeVisible();
});

test("work that comes in after a missing mark waits again, and an excused quiz still counts as taken", async ({
  as,
}) => {
  const teacher = await as("staff-math", { refused: 500 });
  const { form, score, turnedIn, nothing } = parts(teacher);
  const markAs = async (e: Entry, mark: string) => {
    await form(e).getByRole("combobox", { name: "Mark as" }).click();
    await teacher.getByRole("option", { name: mark, exact: true }).click();
    await form(e).getByRole("button", { name: "Save and next" }).click();
    await expect(teacher.getByText(`Saved for ${nameOf(e)}`)).toBeVisible();
  };

  const work = await newWork(teacher, `Journey: came in late ${crypto.randomUUID()}`, "online");
  const [first, second] = work.entries;
  if (!first || !second) throw new Error("Math 7 needs two students");
  const handIn = async (e: Entry) =>
    call(await as(e.student.id), "PUT", `/assignments/${work.id}/submission`, {
      assignmentId: work.id,
      text: "3/4",
      attachments: [],
    });
  await handIn(first);

  // The class's work can't be read when this one is done: it says so, and trying again works.
  const list = "**/rpc/assignments/list*";
  await teacher.route(list, (route) => route.fulfill({ status: 500 }));
  await open(teacher, work.path);
  await score.fill("9");
  await score.press("Enter");
  await expect(teacher.getByText("Everything turned in is graded.")).toBeVisible();
  const retry = teacher.getByRole("button", { name: "Try again" });
  await expect(retry).toBeVisible();
  await teacher.unroute(list);
  await retry.click();
  await expect(teacher.getByRole("link", { name: /^Next: / })).toBeVisible();

  // The missing work comes in while the page is open; the next save reads it.
  await nothing.filter({ hasText: second.student.givenName }).click();
  await markAs(second, "Missing");
  await handIn(second);
  await turnedIn.first().click();
  await score.fill("8");
  await score.press("Enter");
  await expect(teacher.getByText(/· 1 of 2 graded$/)).toBeVisible();
  await expect(teacher.getByText("Everything turned in is graded.")).toHaveCount(0);

  const quiz = await newWork(teacher, `Journey: excused quiz ${crypto.randomUUID()}`, "quiz");
  await call(teacher, "PUT", `/assignments/${quiz.id}/quiz`, {
    questions: [{ kind: "essay", id: "q1", prompt: "Why?", points: 10 }],
    attempts: 1,
    accommodations: [],
  });
  const takeQuiz = async (e: Entry) => {
    const student = await as(e.student.id);
    await call(student, "POST", `/assignments/${quiz.id}/quiz/start`, {});
    await call(student, "POST", `/assignments/${quiz.id}/quiz/attempts`, {
      answers: [{ kind: "essay", text: "To save water." }],
    });
  };
  await takeQuiz(first);
  await open(teacher, quiz.path);
  await markAs(first, "Excused");
  await expect(teacher.getByText(/· 1 of 1 graded$/)).toBeVisible();
  await expect(turnedIn).toContainText(["Excused"]);
  await expect(nothing).toHaveCount(quiz.entries.length - 1);
  // The other way round: excused first, then taken all the same.
  await nothing.filter({ hasText: second.student.givenName }).click();
  await markAs(second, "Excused");
  await takeQuiz(second);
  await open(teacher, quiz.path);
  await expect(turnedIn).toContainText(["Excused", "Excused"]);
  await expect(nothing).toHaveCount(quiz.entries.length - 2);
});
