import { expect, type Page } from "@playwright/test";
import { holdSave } from "./hold-save.ts";
import { choose, csv, family, STUDENTS } from "./import-files.ts";
import { open, test, toast } from "./people.ts";

// Leaving a form while it saves on a slow connection (issue 1031): what was sent must not come back
// as a draft, to be sent twice. A failed save, or text typed since, keeps the draft.
test.describe.configure({ timeout: 120_000 });

/** The drafts on this device whose key has `part` in it. */
const drafts = (page: Page, part: string) =>
  page.evaluate(
    (name) =>
      Object.entries(localStorage)
        .filter(([key]) => key.startsWith("school-os:draft:") && key.includes(`:${name}`))
        .filter(([key]) => !key.includes("::receipt:"))
        .map(([, text]) => String(text)),
    part,
  );

/** Waits for the page a link or Back led to: until then the form just left can still hear its answer. */
async function arrived(page: Page, path: RegExp) {
  await expect(page).toHaveURL(path);
  await expect(page.getByRole("main").getByRole("heading").first()).toBeVisible();
  await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0);
}

async function goHome(page: Page) {
  await page
    .getByRole("navigation")
    .getByRole("link", { name: "Home", exact: true })
    .first()
    .click();
  await arrived(page, /\/$/);
}

/** Work handed in online in Math 7, where Abdur-Rahman (student-demo-7) is. */
async function onlineWork(teacher: Page) {
  const sectionId = "section-36";
  const { categories }: { categories: { id: string }[] } = await (
    await teacher.request.get(`/api/sections/${sectionId}/assignments`)
  ).json();
  const answer = await teacher.request.post("/api/assignments", {
    data: {
      sectionId,
      categoryId: categories[0]?.id,
      title: `Journey: slow work ${crypto.randomUUID()}`,
      kind: "homework",
      description: "",
      dueAt: "2026-12-11T15:00:00",
      pointsPossible: 10,
      submission: "online",
      attachments: [],
    },
  });
  expect(answer.status(), await answer.text()).toBe(200);
  const { lineItem }: { lineItem: { id: string } } = await answer.json();
  return { id: lineItem.id, grading: `/classes/${sectionId}/assignments/${lineItem.id}` };
}

test("a new message left while it sends doesn't come back to be sent twice", async ({ as }) => {
  const teacher = await as("staff-math", { refused: 500 });
  await open(teacher, "/inbox?compose=true");
  const form = teacher.getByRole("form", { name: "New message" });
  const subject = form.getByLabel("Subject");
  const body = form.getByRole("textbox", { name: "Message" });
  const send = form.getByRole("button", { name: "Send", exact: true });
  const title = `Journey: slow message ${crypto.randomUUID()}`;
  const pickFamily = async () => {
    await form.getByRole("combobox", { name: "Class" }).click();
    await teacher.getByRole("option", { name: "Math 7", exact: true }).click();
    await form.getByRole("checkbox", { name: /^Abdur-Rahman/ }).check();
  };
  await pickFamily();
  await subject.fill(title);
  await body.fill("The trip leaves at nine.");

  // A send that fails keeps the message, in the form and as a draft.
  await teacher.route("**/rpc/messaging/start", (route) => route.fulfill({ status: 500 }), {
    times: 1,
  });
  await send.click();
  await expect(form.getByText(/^Couldn't send\. Your message is still here/)).toBeVisible();
  await expect(body).toHaveValue("The trip leaves at nine.");
  expect(await drafts(teacher, "compose:subject")).toEqual([title]);

  const save = await holdSave(teacher, "messaging/start");
  try {
    await send.click();
    expect(await save.saved).toBe(200);
    await form.getByRole("button", { name: "Cancel" }).click();
    await expect(form).toHaveCount(0);
    // Back before the answer: the text is still there, and goes once the server has it.
    await teacher.getByRole("link", { name: "New message" }).first().click();
    await expect(subject).toHaveValue(title);
  } finally {
    save.release();
  }
  await expect(subject).toHaveValue("");
  await expect(body).toHaveValue("");
  expect(await drafts(teacher, "compose:")).toEqual([]);
  await open(teacher, "/inbox");
  await expect(teacher.getByRole("main").getByRole("link", { name: title })).toHaveCount(1);
});

test("a message left for good while it sends leaves no draft behind", async ({ as }) => {
  const office = await as("staff-office");
  await open(office, "/inbox?compose=true");
  const form = office.getByRole("form", { name: "New message" });
  await form.getByRole("combobox", { name: "Class" }).click();
  await office.getByRole("option", { name: "Math 7", exact: true }).click();
  await form.getByRole("checkbox", { name: /^Abdur-Rahman/ }).check();
  await form.getByLabel("Subject").fill(`Journey: left message ${crypto.randomUUID()}`);
  await form.getByRole("textbox", { name: "Message" }).fill("Please call the office.");
  const save = await holdSave(office, "messaging/start");
  try {
    await form.getByRole("button", { name: "Send", exact: true }).click();
    expect(await save.saved).toBe(200);
    await goHome(office);
    await expect(form).toHaveCount(0);
    expect(await drafts(office, "compose:")).toHaveLength(2);
  } finally {
    save.release();
  }
  await expect.poll(() => drafts(office, "compose:")).toEqual([]);
});

test("handed-in work and a grade's comment leave no draft when the page is left while they save", async ({
  as,
}) => {
  const teacher = await as("staff-math");
  const student = await as("student-demo-7");
  const work = await onlineWork(teacher);

  await open(student, `/work/${work.id}`);
  const answer = student.getByLabel("Your answer");
  await answer.fill("Rise over run.");
  const handIn = await holdSave(student, "assignments/submit");
  try {
    await student.getByRole("button", { name: "Turn in", exact: true }).click();
    expect(await handIn.saved).toBe(200);
    await goHome(student);
    await expect(answer).toHaveCount(0);
    await student.goBack();
    await expect(answer).toHaveValue("Rise over run.");
  } finally {
    handIn.release();
  }
  await expect(answer).toHaveValue("");
  expect(await drafts(student, "hand-in:")).toEqual([]);
  await expect(student.getByText(/^Turned in \w/)).toBeVisible();

  // More typed while the next hand-in is on its way stays in the box and as a draft.
  await answer.fill("Three quarters.");
  const again = await holdSave(student, "assignments/submit");
  try {
    await student.getByRole("button", { name: "Turn in again" }).click();
    expect(await again.saved).toBe(200);
    await answer.fill("Three quarters. And my working.");
  } finally {
    again.release();
  }
  await expect(toast(student, "Turned in")).toBeVisible();
  await expect(answer).toHaveValue("Three quarters. And my working.");
  expect(await drafts(student, "hand-in:")).toEqual(["Three quarters. And my working."]);

  // The teacher comments, and goes to another student before the answer comes.
  await open(teacher, work.grading);
  const students = teacher.getByRole("navigation", { name: "Students" }).getByRole("button");
  const his = students.filter({ hasText: "Abdur-Rahman" });
  const form = teacher.getByRole("form", { name: "Abdur-Rahman Haddad-Al-Rashidi" });
  const comment = form.getByRole("textbox", { name: "Comment" });
  const saveNext = form.getByRole("button", { name: "Save and next" });
  await his.click();
  await form.getByLabel("Score").fill("8");
  await comment.fill("Clear work.");
  const grade = await holdSave(teacher, "assignments/grade");
  try {
    await saveNext.click();
    expect(await grade.saved).toBe(200);
    await teacher
      .getByRole("navigation", { name: "Nothing turned in" })
      .getByRole("button")
      .first()
      .click();
    await expect(form).toHaveCount(0);
    expect(await drafts(teacher, `grade-comment:${work.id}`)).toEqual(["Clear work."]);
  } finally {
    grade.release();
  }
  await expect.poll(() => drafts(teacher, `grade-comment:${work.id}`)).toEqual([]);
  await his.click();
  await expect(comment).toHaveValue("Clear work.");

  // A comment changed while it saves stays open on the same student, and the next save sends it.
  await comment.fill("Clear work. Well done.");
  const second = await holdSave(teacher, "assignments/grade");
  try {
    await saveNext.click();
    expect(await second.saved).toBe(200);
    await comment.fill("Clear work. Well done, Abdur-Rahman.");
  } finally {
    second.release();
  }
  await expect(teacher.getByText("Saved for Abdur-Rahman Haddad-Al-Rashidi")).toBeVisible();
  await expect(comment).toHaveValue("Clear work. Well done, Abdur-Rahman.");
  await saveNext.click();
  await expect.poll(() => drafts(teacher, `grade-comment:${work.id}`)).toEqual([]);
  await open(teacher, work.grading);
  await his.click();
  await expect(comment).toHaveValue("Clear work. Well done, Abdur-Rahman.");
});

test("a project comment left while it posts doesn't come back to be posted twice", async ({
  as,
}) => {
  const teacher = await as("staff-math");
  const title = `Journey: slow project ${crypto.randomUUID()}`;
  await open(teacher, "/projects");
  await teacher.getByRole("button", { name: "New project" }).click();
  const form = teacher.getByRole("dialog", { name: "New project" });
  await form.getByLabel("Title").fill(title);
  await form.getByRole("button", { name: "Add project" }).click();
  const sheet = teacher.getByRole("dialog", { name: title });
  const box = sheet.getByRole("textbox", { name: "Add a comment" });
  await box.fill("The hall is free on Friday.");
  const save = await holdSave(teacher, "projects/comment");
  try {
    await sheet.getByRole("button", { name: "Post comment" }).click();
    expect(await save.saved).toBe(200);
    await teacher.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await teacher.getByRole("button", { name: title, exact: true }).first().click();
    await expect(box).toHaveValue("The hall is free on Friday.");
  } finally {
    save.release();
  }
  await expect(box).toHaveValue("");
  await expect(sheet.getByText("The hall is free on Friday.")).toHaveCount(1);
  expect(await drafts(teacher, "project-note:")).toEqual([]);
});

test("a student import left while it runs doesn't keep its choices", async ({ as }) => {
  const f = family();
  const office = await as("staff-office");
  await open(office, "/import");
  // Two families with one name: the office says whether they are one.
  await choose(
    office,
    "students.csv",
    csv(
      STUDENTS,
      `${f.id(1)},Jumana,${f.name},5,Huda,${f.name},${f.email("huda")},`,
      `${f.id(2)},Lubna,${f.name},5,Waleed,${f.name},${f.email("waleed")},`,
    ),
  );
  await office.getByRole("button", { name: "Separate families" }).click();
  await office.getByRole("button", { name: "Check what will happen" }).click();
  const save = await holdSave(office, "imports/commit");
  try {
    await office.getByRole("button", { name: /^Import \d+ changes$/ }).click();
    expect(await save.saved).toBe(200);
    await goHome(office);
    expect(await drafts(office, "import-review")).toHaveLength(1);
    await office
      .getByRole("navigation")
      .getByRole("link", { name: "Import", exact: true })
      .first()
      .click();
    await arrived(office, /\/import$/);
    await expect(office.getByText("Choose a CSV file", { exact: true })).toBeVisible();
  } finally {
    save.release();
  }
  await expect.poll(() => drafts(office, "import-review")).toEqual([]);
});

test("a Google Classroom import keeps its choices when Google refuses, and drops them once it lands", async ({
  as,
}) => {
  const teacher = await as("staff-quran");
  const course = "Qur'an 3";
  const main = teacher.getByRole("main");
  const category = main.getByRole("combobox", { name: /^Classroom category “Classroom projects”/ });
  const check = async () => {
    await main.getByRole("combobox", { name: "Google Classroom class" }).click();
    await teacher.getByRole("option", { name: course, exact: true }).click();
    await main.getByRole("button", { name: "Check what will happen" }).click();
  };
  const importNow = main.getByRole("button", { name: "Import", exact: true });
  await open(teacher, "/import?section=section-19");
  await check();
  await category.click();
  await teacher.getByRole("option", { name: "Assessments", exact: true }).click();
  await expect(importNow).toBeEnabled();

  await teacher.route(
    "**/rpc/imports/commitClassroom",
    (route) =>
      route.fulfill({ json: { json: { kind: "problem", problem: { kind: "readFailed" } } } }),
    { times: 1 },
  );
  await importNow.click();
  await expect(importNow).toHaveCount(0);
  expect(await drafts(teacher, "import-classroom:")).toHaveLength(1);

  await open(teacher, "/import?section=section-19");
  await check();
  await expect(category).toHaveText("Assessments");
  const save = await holdSave(teacher, "imports/commitClassroom");
  try {
    await importNow.click();
    expect(await save.saved).toBe(200);
    await goHome(teacher);
    await expect(importNow).toHaveCount(0);
    await teacher.goBack();
    await arrived(teacher, /\/import\?/);
    await check();
    await expect(category).toHaveText("Assessments");
  } finally {
    save.release();
  }
  // What the check said is out of date, so it is asked again, with nothing chosen.
  await expect(category).toHaveCount(0);
  expect(await drafts(teacher, "import-classroom:")).toEqual([]);
  await main.getByRole("button", { name: "Check what will happen" }).click();
  await expect(category).toHaveText("Choose…");
});
