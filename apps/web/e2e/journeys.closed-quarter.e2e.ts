import { expect, type Page } from "@playwright/test";
import {
  CLASS_LIST,
  csv,
  family,
  GRADES,
  importAll,
  importClassWithTeacher,
  STUDENTS,
} from "./import-files.ts";
import { open, test, toast } from "./people.ts";

// A closed quarter keeps the grading rules it had (issue 897), and only the people the school picks
// change its scores, the principal at first (issue 893). The class, its teacher, student and
// parent are this test's own. The fake school's today is Dec 9: Quarter 1 ended on Oct 23.
test.describe.configure({ timeout: 180_000 });

test("a teacher changes a weight: the open quarter moves and the closed one stays, for the parent too @staffing", async ({
  as,
}) => {
  const f = family();
  const office = await as("staff-office");
  const principal = await as("staff-principal");
  const { fileId, sectionId, teacherId } = await importClassWithTeacher(office, principal);
  await importAll(
    office,
    "Students and families",
    csv(STUDENTS, `${f.id(1)},Layth,${f.name},5,Rima,${f.name},${f.email("rima")},${f.phone}`),
    1,
  );
  await importAll(office, "Class lists", csv(CLASS_LIST, `${fileId},${f.id(1)}`));
  // Homework 10/10 and a test 5/10 in each quarter.
  const grade = (id: string, category: string, due: string, score: number) =>
    `${fileId},${f.id(1)},${f.id(id)},${id},${category},10,${due},${score},`;
  await open(principal, "/import");
  await importAll(
    principal,
    "Grades",
    csv(
      GRADES,
      grade("Sketch one", "Homework", "2026-10-06", 10),
      grade("Colour test one", "Tests", "2026-10-13", 5),
      grade("Sketch two", "Homework", "2026-12-01", 10),
      grade("Colour test two", "Tests", "2026-12-03", 5),
    ),
  );
  const teacher = await as(teacherId);
  const recipients: {
    section: { id: string };
    students: { student: { id: string }; guardians: { id: string }[] }[];
  }[] = await (await teacher.request.get("/api/me/recipients")).json();
  const layth = recipients.find((c) => c.section.id === sectionId)?.students[0];
  const studentId = layth?.student.id ?? "no student";
  const parent = await as(layth?.guardians[0]?.id ?? "no parent");

  const quarter = async (page: Page, label: string, from: string, to: string) => {
    await page.getByRole("combobox", { name: label }).click();
    await page.getByRole("option", { name: to }).click();
    await expect(page.getByRole("combobox", { name: label })).toHaveText(to);
    await expect(page.getByRole("columnheader").filter({ hasText: from })).toHaveCount(0);
  };
  const row = teacher.getByRole("row").filter({ hasText: f.name });
  const keeps = teacher.getByText(/^Quarter 1 is closed and keeps the rules it had/);
  /** A family's classes have only today's quarter, so the closed one comes from what it may ask. */
  const parentSees = async (now: string, closed: number) => {
    await open(parent, "/classes");
    await expect(parent.getByRole("main").getByText(now).first()).toBeVisible();
    const grades: { section: { id: string }; percent: number }[] = await (
      await parent.request.get(`/api/students/${studentId}/grades?gradingPeriodId=q1`)
    ).json();
    expect(grades.find((g) => g.section.id === sectionId)?.percent).toBe(closed);
  };

  // (30 + 20) / 70 in both quarters, and nothing to say about the closed one yet.
  await open(teacher, `/classes/${sectionId}/grades`);
  await expect(row).toContainText("71.4%");
  await quarter(teacher, "Grading period", "Sketch two", "Quarter 1");
  await expect(row).toContainText("71.4%");
  await expect(keeps).toHaveCount(0);
  await parentSees("71.4%", 71.4);

  await teacher.getByRole("button", { name: "Grading rules" }).click();
  const rules = teacher.getByRole("dialog", { name: "Grading rules" });
  await expect(rules.getByText("Closed quarters keep their grades: Quarter 1.")).toBeVisible();
  const weight = (n: number) => rules.getByRole("listitem").nth(n).getByLabel("Weight (%)");
  await weight(0).fill("60");
  await weight(1).fill("20");
  await weight(2).fill("20");
  await expect(
    rules.getByText(/averages change in every quarter that is still open/),
  ).toBeVisible();
  await rules.getByRole("button", { name: "Save rules" }).click();
  await expect(toast(teacher, "Grading rules saved")).toBeVisible();

  // The closed quarter stays and says which rules it used; the open one is (60 + 10) / 80.
  await expect(keeps).toHaveText(
    "Quarter 1 is closed and keeps the rules it had: Homework (30%), Quizzes (30%), and Tests (40%). Late work: 0% off per day. Missing work: 0%.",
  );
  await expect(row).toContainText("71.4%");
  await quarter(teacher, "Grading period", "Sketch one", "Quarter 2");
  await expect(row).toContainText("87.5%");
  await expect(keeps).toHaveCount(0);
  await parentSees("87.5%", 71.4);

  // Her closed quarter is locked: it says so, names whom to ask, and typing changes nothing.
  await quarter(teacher, "Grading period", "Sketch two", "Quarter 1");
  const locked = teacher.getByText(
    /^Quarter 1 is closed, so its grades are locked\. To correct one, ask .+\.$/,
  );
  await expect(locked).toBeVisible();
  const score = (page: Page, work: string) => page.getByRole("textbox", { name: work });
  await expect(score(teacher, "Sketch one")).toHaveAccessibleDescription(/its grades are locked/);
  await score(teacher, "Sketch one").click();
  await teacher.keyboard.type("3");
  await teacher.keyboard.press("Enter");
  await expect(score(teacher, "Sketch one")).toHaveValue("10");
  await open(teacher, `/classes/${sectionId}/assignments`);
  await teacher.getByRole("link", { name: "Sketch one" }).click();
  await expect(locked).toBeVisible();
  await expect(teacher.getByRole("button", { name: "Copy to class" })).toHaveCount(0);
  // The server refuses it too, however it is sent.
  const sent = await teacher.request.put(
    `/api/line-items/${teacher.url().split("/").at(-1)}/results/${studentId}`,
    { data: { score: 3 } },
  );
  expect(sent.status()).toBe(403);
  await parentSees("87.5%", 71.4);

  // The principal corrects the test: (30 + 32) / 70, by the weights the quarter closed with.
  await open(principal, `/classes/${sectionId}/grades`);
  await quarter(principal, "Grading period", "Sketch two", "Quarter 1");
  await expect(principal.getByText(/^Quarter 1 is closed\. You can still correct/)).toBeVisible();
  await score(principal, "Colour test one").fill("8");
  await score(principal, "Colour test one").press("Enter");
  await expect(principal.getByRole("row").filter({ hasText: f.name })).toContainText("88.6%");
  await parentSees("87.5%", 88.6);

  // The teacher can't add work there either, and the form says so before she saves.
  await open(teacher, `/classes/${sectionId}/grades`);
  await teacher.getByRole("button", { name: "Grading rules" }).click();
  await rules.getByRole("button", { name: "Add category" }).click();
  await rules.getByRole("listitem").nth(3).getByRole("textbox", { name: "Category" }).fill("Mural");
  await weight(3).fill("10");
  await rules.getByRole("listitem").nth(2).getByRole("textbox", { name: "Category" }).fill("Exams");
  await rules.getByRole("button", { name: "Save rules" }).click();
  await expect(rules).toHaveCount(0);
  const newWork = async (page: Page) => {
    await open(page, `/classes/${sectionId}/assignments`);
    await page.getByRole("button", { name: "New assignment" }).click();
    const dialog = page.getByRole("dialog", { name: "New assignment" });
    await dialog.getByLabel("Title").fill("Wall plan");
    await dialog.getByLabel("Due", { exact: true }).fill("2026-10-20T15:00");
    return dialog;
  };
  const hers = await newWork(teacher);
  await expect(
    hers.getByText(/^Quarter 1 is closed, and your school doesn't let you add work/),
  ).toBeVisible();
  await hers.getByRole("button", { name: "Save assignment" }).click();
  await expect(hers).toBeVisible();

  // The principal can, but not in a category Quarter 1 didn't have, and the form says so.
  const late = await as("staff-principal", { refused: 400 });
  const form = await newWork(late);
  await form.getByRole("combobox", { name: "Category" }).click();
  await late.getByRole("option", { name: "Mural" }).click();
  await form.getByRole("button", { name: "Save assignment" }).click();
  await expect(form.getByText(/in a category added after that quarter closed/)).toBeVisible();
  await form.getByRole("combobox", { name: "Category" }).click();
  await late.getByRole("option", { name: "Homework" }).click();
  await form.getByRole("button", { name: "Save assignment" }).click();
  await expect(toast(late, "Assignment saved")).toBeVisible();

  // On a phone, in Arabic: the rules name the closed quarter, which names its rules and is locked.
  const phone = await as(teacherId, { phone: true, language: "ar" });
  await open(phone, `/classes/${sectionId}/grades`);
  await phone.getByRole("button", { name: "قواعد التقييم" }).tap();
  const arabicRules = phone.getByRole("dialog", { name: "قواعد التقييم" });
  await expect(arabicRules.getByText(/الأرباع المغلقة كما هي: Quarter 1/)).toBeVisible();
  await arabicRules.getByRole("button", { name: "إلغاء" }).tap();
  await quarter(phone, "الفترة الدراسية", "Sketch two", "Quarter 1");
  const arabicKeeps = phone.getByText(/Quarter 1\u2069 مغلق ويحتفظ بالقواعد التي كانت له/);
  await expect(arabicKeeps).toContainText("Tests\u2069 (40%)");
  await expect(phone.getByText(/مغلق، فدرجاته مقفلة/)).toBeVisible();
  await expect(score(phone, "Sketch one")).toHaveAttribute("readonly", "");
  // The column above the test says the same name, though the category is Exams now.
  await expect(phone.getByRole("columnheader", { name: "Colour test one" })).toContainText("Tests");
  expect(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

type As = (personId: string, options?: { refused?: 500 }) => Promise<Page>;

/** A class of its own with two students in Grade 7, Layth the last, and essay quizzes by the principal. */
async function essayClass(as: As) {
  const f = family();
  const office = await as("staff-office");
  const principal = await as("staff-principal");
  const { fileId, sectionId, teacherId } = await importClassWithTeacher(office, principal);
  const child = (n: number, name: string) =>
    `${f.id(n)},${name},7,Rima,${f.name},${f.email("rima")},${f.phone}`;
  await importAll(
    office,
    "Students and families",
    csv(STUDENTS, child(1, `Layth,${f.name}`), child(2, `Amal,A${f.name}`)),
    2,
  );
  await importAll(
    office,
    "Class lists",
    csv(CLASS_LIST, `${fileId},${f.id(1)}`, `${fileId},${f.id(2)}`),
  );
  const teacher = await as(teacherId);
  const recipients: {
    section: { id: string };
    students: { student: { id: string; givenName: string }; guardians: { id: string }[] }[];
  }[] = await (await teacher.request.get("/api/me/recipients")).json();
  const layth = recipients
    .find((c) => c.section.id === sectionId)
    ?.students.find((s) => s.student.givenName === "Layth");
  const studentId = layth?.student.id ?? "no student";
  const student = await as(studentId);
  const parent = await as(layth?.guardians[0]?.id ?? "no parent");

  const call = async (page: Page, path: string, method: string, data?: object) => {
    const answer = await page.request.fetch(`/api${path}`, { method, ...(data && { data }) });
    expect(answer.status(), path).toBe(200);
    return answer.json();
  };
  const { categories }: { categories: { id: string }[] } = await call(
    principal,
    `/sections/${sectionId}/assignments`,
    "GET",
  );
  /** An essay quiz by the principal, who may still add to a closed quarter. */
  const essay = async (title: string, dueAt: string) => {
    const { lineItem }: { lineItem: { id: string } } = await call(
      principal,
      "/assignments",
      "POST",
      {
        sectionId,
        categoryId: categories[0]?.id,
        title,
        kind: "quiz",
        description: "",
        dueAt,
        pointsPossible: 10,
        submission: "quiz",
        attachments: [],
      },
    );
    await call(principal, `/assignments/${lineItem.id}/quiz`, "PUT", {
      questions: [{ kind: "essay", id: "q1", prompt: "Why do leaves fall?", points: 10 }],
      attempts: 1,
      accommodations: [],
    });
    await call(principal, `/assignments/${lineItem.id}/posted`, "PUT", { posted: true });
    return lineItem.id;
  };
  const mark = (id: string, result: { score: number | null; status?: string }) =>
    call(principal, `/line-items/${id}/results/${studentId}`, "PUT", result);
  /** Layth's result as the grading page gets it. */
  const resultOf = async (id: string) => {
    const queue: {
      entries: { student: { id: string }; result: Record<string, unknown> | null }[];
    } = await call(principal, `/assignments/${id}/queue`, "GET");
    return queue.entries.find((e) => e.student.id === studentId)?.result;
  };
  /** The grading page on Layth, the last student. */
  const grade = async (page: Page, id: string) => {
    await open(page, `/classes/${sectionId}/assignments/${id}`);
    await page.getByRole("button", { name: `${f.name}, Layth` }).click();
    const form = page.getByRole("form", { name: `Layth ${f.name}` });
    const markAs = form.getByRole("combobox", { name: "Mark as" });
    return {
      form,
      markAs,
      pick: async (label: string) => {
        await markAs.click();
        await page.getByRole("option", { name: label, exact: true }).click();
        await expect(markAs).toHaveText(label);
      },
      score: form.getByRole("spinbutton", { name: "Score" }),
      saveNext: form.getByRole("button", { name: "Save and next" }),
      saved: page.getByText(`Saved for Layth ${f.name}`),
    };
  };
  return {
    f,
    sectionId,
    principal,
    teacher,
    student,
    studentId,
    parent,
    call,
    essay,
    mark,
    resultOf,
    grade,
  };
}

test("an essay marked missing comes in after its quarter closed: the teacher finds it, and its points stick @staffing", async ({
  as,
}) => {
  const { f, sectionId, principal, teacher, student, studentId, parent, essay, grade } =
    await essayClass(as);
  const title = `Essay ${f.name}`;
  const work = await essay(title, "2026-10-20T15:00:00");

  /** The closed quarter as the family gets it: no family screen shows a past quarter. */
  const familyGets = async () => {
    const grades: { section: { id: string }; percent: number; missingCount: number }[] = await (
      await parent.request.get(`/api/students/${studentId}/grades?gradingPeriodId=q1`)
    ).json();
    const mine = grades.find((g) => g.section.id === sectionId);
    return [mine?.missingCount, mine?.percent];
  };
  const turnedIn = async (page: Page, count: string) => {
    await open(page, `/classes/${sectionId}/assignments`);
    await expect(page.getByRole("listitem").filter({ hasText: title })).toContainText(count);
  };
  const todo = student.getByRole("main").getByRole("link", { name: title });

  const { form, markAs, pick, saveNext, saved } = await grade(principal, work);
  await pick("Missing");
  await saveNext.click();
  await expect(saved).toBeVisible();
  expect(await familyGets()).toEqual([1, 0]);
  await turnedIn(teacher, "0 of 2");

  await open(student, "/");
  await todo.click();
  await student.getByRole("button", { name: "Start the quiz" }).click();
  await student.getByRole("textbox", { name: "Your answer" }).fill("To save water.");
  await student.getByRole("button", { name: "Hand in" }).click();
  await expect(student.getByText(/Your score shows once the teacher marks/)).toBeVisible();
  await open(student, "/");
  await expect(todo).toHaveCount(0);

  // Nothing moves for the family, and the class's teacher sees that it came in and waits for a score.
  expect(await familyGets()).toEqual([1, 0]);
  await turnedIn(teacher, "1 of 2");
  await open(teacher, "/");
  await expect(teacher.getByText("1 piece of work to grade")).toBeVisible();
  await open(teacher, `/classes/${sectionId}/grades`);
  await teacher.getByRole("combobox", { name: "Grading period" }).click();
  await teacher.getByRole("option", { name: "Quarter 1" }).click();
  await expect(
    teacher.getByRole("row").filter({ hasText: "Layth" }).getByRole("textbox", { name: title }),
  ).toHaveAccessibleDescription(/Turned in, waiting for a grade/);

  // Points for the essay, then "Save and next" at once with nothing else touched: the points stay the grade.
  await grade(principal, work);
  await expect(markAs).toHaveText("From the score");
  const points = form.getByRole("spinbutton", { name: "Points" });
  await points.fill("7");
  await form.getByRole("button", { name: "Save points" }).click();
  await saveNext.click();
  await expect(saved).toBeVisible();
  await expect(form.getByRole("spinbutton", { name: "Score" })).toHaveValue("7");
  // The mark follows what the points made of it: it came in after its due date.
  await expect(markAs).toHaveText("Late");
  expect(await familyGets()).toEqual([0, 70]);
  await turnedIn(teacher, "1 of 2");
  await open(teacher, "/");
  await expect(teacher.getByText(/pieces? of work to grade/)).toHaveCount(0);
  await open(student, "/");
  await expect(todo).toHaveCount(0);

  // A mark picked on purpose is kept when points are saved after it.
  await pick("Excused");
  await points.fill("8");
  await form.getByRole("button", { name: "Save points" }).click();
  await expect(form.getByText("Saved. The attempt's score is 8.")).toBeVisible();
  await expect(markAs).toHaveText("Excused");
});

test("the grading page keeps what the teacher put in, when a save or its refresh fails or is slow @staffing", async ({
  as,
}) => {
  const { f, essay, mark, resultOf, grade } = await essayClass(as);
  const work = await essay(`Essay ${f.name}`, "2026-12-05T15:00:00");
  await mark(work, { score: 9 });
  const page = await as("staff-principal", { refused: 500 });
  const { form, markAs, pick, score, saveNext, saved } = await grade(page, work);
  const holds = async (points: string, label: string) => {
    await expect(score).toHaveValue(points);
    await expect(markAs).toHaveText(label);
  };
  await holds("9", "From the score");
  await score.fill("8");
  await pick("Late");

  // The save fails. (One the server can't answer waits on the device instead.)
  await page.route(
    "**/rpc/assignments/grade",
    (route) =>
      route.fulfill({
        status: 403,
        json: { json: { defined: false, code: "FORBIDDEN", status: 403, message: "Refused." } },
      }),
    { times: 1 },
  );
  await saveNext.click();
  await expect(form.getByText(/^Couldn't save/)).toBeVisible();
  await holds("8", "Late");

  // The save works and the refresh after it fails.
  const queue = "**/rpc/assignments/queue*";
  await page.route(queue, (route) => route.fulfill({ status: 500 }));
  const refresh = page.waitForResponse(queue);
  await saveNext.click();
  await refresh;
  await expect(saved).toBeVisible();
  await holds("8", "Late");
  await saveNext.click();
  await expect(saved).toBeVisible();
  expect(await resultOf(work)).toMatchObject({ score: 8, status: "late" });
  await page.unroute(queue);

  // The teacher goes on while a slow save is under way.
  let answer = () => {};
  const slow = new Promise<void>((done) => (answer = done));
  await page.route("**/rpc/assignments/grade", async (route) => {
    await slow;
    await route.continue();
  });
  await score.fill("9");
  await pick("Excused");
  await saveNext.click();
  await expect(saved).toHaveCount(0);
  await score.fill("8");
  await pick("Late");
  answer();
  await expect(saved).toBeVisible();
  await holds("8", "Late");
  expect(await resultOf(work)).toMatchObject({ score: 9, status: "excused" });
  await saveNext.click();
  await expect.poll(async () => (await resultOf(work))?.["status"]).toBe("late");
  await expect(saved).toBeVisible();

  // Someone else's change arrives while the teacher types.
  await mark(work, { score: 5 });
  await score.fill("7");
  await pick("Missing");
  const refetch = page.waitForResponse(queue);
  await page.getByRole("button", { name: "When I post them" }).click();
  await refetch;
  await expect(page.getByRole("button", { name: `${f.name}, Layth` })).toContainText("5");
  await holds("7", "Missing");

  // Another student has their own, and coming back starts from what is saved.
  await page.getByRole("button", { name: `A${f.name}, Amal` }).click();
  const other = page.getByRole("form", { name: `Amal A${f.name}` });
  await expect(other.getByRole("spinbutton", { name: "Score" })).toHaveValue("");
  await expect(other.getByRole("combobox", { name: "Mark as" })).toHaveText("From the score");
  await page.getByRole("button", { name: `${f.name}, Layth` }).click();
  await holds("5", "From the score");
});

test("saving only a comment changes no score or mark, before and after the quarter closes @staffing", async ({
  as,
}) => {
  const { principal, sectionId, student, studentId, parent, call, essay, mark, resultOf, grade } =
    await essayClass(as);
  const states = ["2026-12-05", "2026-10-20"].flatMap((due) => [
    { due, status: "submitted", score: null },
    ...["missing", "late", "excused", "graded"].flatMap((status) =>
      [null, 0].map((score) => ({ due, status, score })),
    ),
  ]);
  const works = [];
  for (const { due, status, score } of states) {
    const id = await essay(`${status} ${score} ${due}`, `${due}T15:00:00`);
    if (status !== "submitted") await mark(id, { score, status });
    // Handed in after its mark, which a typed zero and a closed quarter keep.
    await call(student, `/assignments/${id}/quiz/start`, "POST", {});
    await call(student, `/assignments/${id}/quiz/attempts`, "POST", {
      answers: [{ kind: "essay", text: "To save water." }],
    });
    works.push({ id, status, score, before: await resultOf(id) });
  }
  const kept = works.filter((w) => w.status === "missing" && w.before?.["status"] === "missing");
  expect(kept.map((w) => [w.before?.["score"], w.before?.["handedInSince"]])).toEqual([
    [0, true],
    [null, true],
    [0, true],
  ]);
  const missing = async () => {
    const counts = [];
    for (const quarter of ["q1", "q2"]) {
      const grades: { section: { id: string }; missingCount: number }[] = await call(
        parent,
        `/students/${studentId}/grades?gradingPeriodId=${quarter}`,
        "GET",
      );
      counts.push(grades.find((g) => g.section.id === sectionId)?.missingCount);
    }
    return counts;
  };
  expect(await missing()).toEqual([2, 1]);

  for (const { id, before, status, score } of works) {
    const { form, saveNext, saved } = await grade(principal, id);
    await form.getByRole("textbox", { name: "Comment" }).fill("Thank you.");
    await saveNext.click();
    await expect(saved).toBeVisible();
    expect(await resultOf(id), `${status} ${score}`).toEqual({ ...before, comment: "Thank you." });
  }
  expect(await missing()).toEqual([2, 1]);

  // The open quarter's page doesn't say that it closed.
  await open(parent, `/classes/${sectionId}/student/${studentId}`);
  await expect(parent.getByText("Turned in. It still counts as missing.")).toBeVisible();
});
