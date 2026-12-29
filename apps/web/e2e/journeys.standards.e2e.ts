import { expect, type Locator, type Page } from "@playwright/test";
import { open, test, toast } from "./people.ts";

// Curriculum standards on units and assignments (issue 607), with the sample math set the fake school
// starts with. The teacher's Geometry class has one unit already; this journey makes and deletes its own.
test.describe.configure({ timeout: 120_000 });

const units = "/classes/section-49/units";
const work = "/classes/section-49/assignments";
const child = "?student=student-demo-10";
// The codes stay in Latin letters in both languages.
const [lines, congruence, triangles] = [/^MA\.912\.GR\.1\.1/, /^MA\.912\.GR\.1\.2/, /GR\.1\.3/];
const notice = /Florida State University/;
const codes = (at: Locator) => at.locator("bdi");

test("a teacher tags a unit, makes work in it with those standards ticked and unticks one; the student and parent see them", async ({
  as,
}) => {
  const run = crypto.randomUUID().slice(0, 8);
  const unit = `Journey: angles ${run}`;
  const title = `Journey: congruent triangles ${run}`;

  // The teacher tags a new unit: one standard from the class's own list, one from a search.
  const teacher = await as("staff-math");
  await open(teacher, units);
  await teacher.getByRole("button", { name: "New unit" }).click();
  await teacher.getByLabel("Unit title").fill(unit);
  const picker = teacher.getByRole("group", { name: "Curriculum standards" });
  const chosen = picker.getByRole("list", { name: "Chosen standards" });
  await picker.getByRole("button", { name: "Add standards" }).press("Enter");
  await expect(picker.getByText("3 standards for this class's subject and grade.")).toBeVisible();
  const group = picker.getByRole("list", { name: /MA\.912\.GR\.1 / });
  await expect(group.getByRole("checkbox")).toHaveCount(3);
  await group.getByRole("checkbox", { name: lines }).press("Space");
  const search = picker.getByRole("searchbox", { name: "Search all standards by code or words" });
  await search.fill("nothing like this");
  await expect(picker.getByText(/^No standard has all these words\./)).toBeVisible();
  await search.fill("side-angle-side");
  await expect(picker.getByText("1 standard found.")).toBeVisible();
  // Enter in the search box doesn't save the unit around it.
  await search.press("Enter");
  await group.getByRole("checkbox", { name: congruence }).check();
  // The set's licence notice shows once, under the list and what is ticked.
  await expect(picker.getByText(notice)).toHaveCount(1);
  await picker.getByRole("button", { name: "Close the list" }).click();
  await expect(picker.getByText(notice)).toHaveCount(1);
  await expect(chosen.getByRole("checkbox", { checked: true })).toHaveCount(2);
  await teacher.getByRole("button", { name: "Save unit" }).click();
  const card = teacher.getByRole("region", { name: unit });
  await card.getByText("2 curriculum standards").click();
  await expect(codes(card)).toHaveText(["MA.912.GR.1.1", "MA.912.GR.1.2"]);

  // On an Arabic phone, the teacher makes an assignment in the unit: both are ticked, and one goes.
  const phone = await as("staff-math", { phone: true, language: "ar" });
  await open(phone, work);
  await phone.getByRole("button", { name: "واجب جديد" }).click();
  const form = phone.getByRole("dialog", { name: "واجب جديد" });
  await form.getByLabel("العنوان").fill(title);
  await form.getByLabel("موعد التسليم").fill("2026-12-11T15:00");
  await form.getByRole("combobox", { name: "الوحدة (اختياري)" }).click();
  await phone.getByRole("option", { name: unit }).click();
  const ticks = form.getByRole("list", { name: "المعايير المختارة" });
  await expect(ticks.getByRole("checkbox", { name: lines })).toBeChecked();
  await ticks.getByRole("checkbox", { name: congruence }).tap();
  await expect(ticks.getByRole("checkbox", { name: congruence })).not.toBeChecked();
  expect(await form.evaluate((d) => d.scrollWidth <= d.clientWidth + 1)).toBe(true);
  await form.getByRole("button", { name: "حفظ الواجب" }).click();
  await expect(form).toBeHidden();

  // The student opens it from the unit, and reads the standard that was left on it.
  const student = await as("student-demo-10");
  await open(student, "/units");
  await student.getByRole("link", { name: /^Geometry/ }).click();
  const shown = student.getByRole("region", { name: unit });
  await shown.getByText("2 curriculum standards").click();
  await expect(codes(shown)).toHaveText(["MA.912.GR.1.1", "MA.912.GR.1.2"]);
  await expect(shown.getByText(notice)).toHaveCount(1);
  await shown.getByRole("link", { name: title }).click();
  const onWork = student.getByRole("region", { name: "Curriculum standards" });
  await expect(onWork.getByRole("listitem")).toHaveText([/^MA\.912\.GR\.1\.1.+lines and angles/]);
  await expect(onWork.getByText(notice)).toHaveCount(1);
  const workPath = new URL(student.url()).pathname;

  // So does the parent, for their child.
  const parent = await as("guardian-demo-1");
  await open(parent, `/units${child}`);
  await parent.getByRole("link", { name: /^Geometry/ }).click();
  await parent.getByRole("region", { name: unit }).getByRole("link", { name: title }).click();
  await expect(parent).toHaveURL((url) => url.pathname === workPath);
  await expect(codes(parent.getByRole("region", { name: "Curriculum standards" }))).toHaveText([
    "MA.912.GR.1.1",
  ]);

  // The teacher changes the unit's standards. The assignment in it keeps its own.
  await open(teacher, units);
  await card.getByRole("button", { name: "Edit" }).click();
  await chosen.getByRole("checkbox", { name: lines }).uncheck();
  await picker.getByRole("button", { name: "Add standards" }).click();
  await group.getByRole("checkbox", { name: triangles }).check();
  await teacher.getByRole("button", { name: "Save unit" }).click();
  await card.getByText("2 curriculum standards").click();
  await expect(codes(card)).toHaveText(["MA.912.GR.1.2", "MA.912.GR.1.3"]);
  await card.getByRole("link", { name: title }).click();
  await teacher.getByText("1 curriculum standard", { exact: true }).click();
  await expect(teacher.getByRole("main").getByText("MA.912.GR.1.1")).toBeVisible();

  // Unticking the last one takes the standards off the student's page.
  await teacher.getByRole("button", { name: "Edit", exact: true }).click();
  await chosen.getByRole("checkbox", { name: lines }).uncheck();
  await teacher.getByRole("button", { name: "Save assignment" }).click();
  await expect(toast(teacher, "Assignment saved")).toBeVisible();
  await open(student, workPath);
  await expect(student.getByRole("heading", { name: title })).toBeVisible();
  await expect(onWork).toHaveCount(0);

  // Clean up: the unit goes. Assignments can't be deleted, so this one is hidden until spring.
  await teacher.getByRole("button", { name: "Edit", exact: true }).click();
  await teacher.getByLabel("Show to students on").fill("2027-05-01");
  await teacher.getByRole("button", { name: "Save assignment" }).click();
  await expect(teacher.getByRole("dialog")).toBeHidden();
  await open(teacher, units);
  await card.getByRole("button", { name: "Edit" }).click();
  await teacher.getByRole("button", { name: "Delete unit" }).click();
  await teacher.getByRole("button", { name: "Delete for good" }).click();
  await expect(card).toHaveCount(0);
});

/** Fills a new assignment on the open Assignments tab and starts it in `unit`. Doesn't save it. */
async function fillWork(page: Page, title: string, unit: string) {
  await page.getByRole("button", { name: "New assignment" }).click();
  const form = page.getByRole("dialog", { name: "New assignment" });
  await form.getByLabel("Title").fill(title);
  await form.getByLabel("Due").fill("2026-12-11T15:00");
  // Nobody but the class's staff sees it, so it needs no cleaning up.
  await form.getByLabel("Show to students on").fill("2027-05-01");
  await form.getByRole("combobox", { name: "Unit (optional)" }).click();
  await page.getByRole("option", { name: unit }).click();
  return form;
}

test("two tabs edit one unit: neither drops the other's standards or work unasked, and work whose unit is deleted isn't saved outside it unsaid", async ({
  as,
}) => {
  const run = crypto.randomUUID().slice(0, 8);
  const unit = `Journey: two tabs ${run}`;
  const [first, third] = ["first", "third"].map((n) => `Journey: ${n} ${run}`);
  if (!first || !third) throw new Error("two titles");
  const editor = await as("staff-math", { refused: 400 });
  const other = await as("staff-math", { refused: 404 });
  const card = editor.getByRole("region", { name: unit });
  const tick = async (page: Page, name: RegExp) => {
    const picker = page.getByRole("group", { name: "Curriculum standards" });
    await picker.getByRole("button", { name: "Add standards" }).click();
    await picker
      .getByRole("list", { name: /MA\.912\.GR\.1 / })
      .getByRole("checkbox", { name })
      .check();
  };
  const addWork = async (title: string) => {
    await open(other, work);
    const form = await fillWork(other, title, unit);
    await form.getByRole("button", { name: "Save assignment" }).click();
    await expect(form).toBeHidden();
  };
  await open(editor, units);
  await editor.getByRole("button", { name: "New unit" }).click();
  await editor.getByLabel("Unit title").fill(unit);
  await editor.getByLabel("Hide this unit from students and parents").check();
  await editor.getByRole("button", { name: "Save unit" }).click();

  // The editor is open while another tab puts work in the unit. Only a standard changes here, and
  // the teacher is told all the same: saving would take the work out again.
  const told = editor.getByRole("group", { name: /This changed after you opened it/ });
  const save = editor.getByRole("button", { name: "Save unit" });
  const chosen = editor.getByRole("list", { name: "Chosen standards" });
  await card.getByRole("button", { name: "Edit" }).click();
  await addWork(first);
  await tick(editor, lines);
  await save.click();
  await expect(told).toBeVisible();
  await told.getByRole("button", { name: "Drop mine and load the other version" }).click();
  await expect(told).toHaveCount(0);
  await expect(chosen).toHaveCount(0);
  await tick(editor, lines);
  await save.click();
  await expect(card.getByText("1 curriculum standard")).toBeVisible();
  await expect(card.getByRole("link", { name: first })).toBeVisible();

  // The other way round: the other tab changes only the standards, then this one adds a page.
  await card.getByRole("button", { name: "Edit" }).click();
  await open(other, units);
  const otherCard = other.getByRole("region", { name: unit });
  await otherCard.getByRole("button", { name: "Edit" }).click();
  await tick(other, congruence);
  await other.getByRole("button", { name: "Save unit" }).click();
  await expect(otherCard.getByText("2 curriculum standards")).toBeVisible();
  await editor.getByRole("button", { name: "Add to unit" }).click();
  await editor.getByRole("menuitem", { name: "Page" }).click();
  await editor.getByLabel("Page title").fill("My page");
  await save.click();
  await expect(told).toBeVisible();
  await open(other, units);
  await expect(otherCard.getByText("2 curriculum standards")).toBeVisible();
  await told.getByRole("button", { name: "Save mine in place of the other version" }).click();
  await expect(card.getByText("My page")).toBeVisible();
  await expect(card.getByText("1 curriculum standard")).toBeVisible();

  // The unit goes while a new assignment is being written for it.
  await open(other, work);
  const form = await fillWork(other, third, `${unit} (hidden from students)`);
  await expect(form.getByText(/^Puts the assignment last.+This unit is hidden, but/)).toBeVisible();
  await form.getByLabel("Instructions").fill("Show each step.");
  await card.getByRole("button", { name: "Edit" }).click();
  await editor.getByRole("button", { name: "Delete unit" }).click();
  await editor.getByRole("button", { name: "Delete for good" }).click();
  await expect(card).toHaveCount(0);
  const saveWork = form.getByRole("button", { name: "Save assignment" });
  const choice = form.getByRole("combobox", { name: "Unit (optional)" });
  const gone = form.getByText(/can't take this assignment any more/);
  await saveWork.click();
  await expect(gone).toBeVisible();
  // Saving again is still refused until the teacher chooses, and nothing typed is lost.
  await saveWork.click();
  await expect(choice).toContainText(unit);
  await expect(form.getByLabel("Instructions")).toHaveValue("Show each step.");
  await expect(form.getByRole("checkbox", { name: lines })).toBeChecked();
  await choice.click();
  await other.getByRole("option", { name: "Not in a unit" }).click();
  await expect(gone).toHaveCount(0);
  await saveWork.click();
  await expect(form).toBeHidden();
  await expect(other.getByRole("link", { name: third })).toBeVisible();
});

test("a teacher and the principal see what a class has assessed, taught, planned and not covered; a student and a parent can't", async ({
  as,
}) => {
  const run = crypto.randomUUID().slice(0, 8);
  const taught = `Journey: triangles ${run}`;
  const planned = `Journey: place value ${run}`;
  const assessed = `Journey: congruence quiz ${run}`;
  // Algebra I starts the day with nothing tagged, and the other journeys leave it alone.
  const teacher = await as("staff-math");
  await open(teacher, "/classes");
  await teacher
    .getByRole("main")
    .getByRole("link", { name: /^Algebra I\b/ })
    .first()
    .click();
  await expect(teacher).toHaveURL(/\/classes\/section-\d+$/);
  const inClass = new URL(teacher.url()).pathname;
  const coverage = `${inClass}/units/coverage`;
  /** One standard's row, and the count of a state. */
  const row = (page: Page, code: RegExp) =>
    page.getByRole("listitem").filter({ has: page.locator("bdi", { hasText: code }) });
  const count = (page: Page, state: string) =>
    page.locator("dl > div").filter({ hasText: state }).getByRole("definition").first();

  // Nothing is tagged: all three are not covered, and the page says why.
  await open(teacher, `${inClass}/units`);
  await teacher.getByRole("link", { name: "Standards coverage" }).press("Enter");
  await expect(teacher.getByText("No units or assignments are tagged yet")).toBeVisible();
  await expect(teacher.getByText(/this doesn't mean nothing was taught/)).toBeVisible();
  await expect(count(teacher, "Not covered")).toHaveText("3");
  await teacher.getByRole("link", { name: "Back to units" }).click();

  // The teacher tags a unit students see, a hidden one, and an assignment.
  const picker = teacher.getByRole("group", { name: "Curriculum standards" });
  const tick = async (code: string) => {
    await picker.getByRole("button", { name: "Add standards" }).click();
    await picker.getByRole("searchbox").fill(code);
    await expect(picker.getByText("1 standard found.")).toBeVisible();
    await picker.getByRole("checkbox", { name: new RegExp(`^${code}`) }).check();
  };
  const addUnit = async (title: string, code: string, hidden: boolean) => {
    await teacher.getByRole("button", { name: "New unit" }).click();
    await teacher.getByLabel("Unit title").fill(title);
    if (hidden) await teacher.getByLabel("Hide this unit from students and parents").check();
    await tick(code);
    await teacher.getByRole("button", { name: "Save unit" }).click();
    await expect(teacher.getByRole("region", { name: title })).toBeVisible();
  };
  await addUnit(taught, "MA.912.GR.1.3", false);
  await addUnit(planned, "MA.5.NSO.1.1", true);
  await open(teacher, `${inClass}/assignments`);
  await teacher.getByRole("button", { name: "New assignment" }).click();
  const form = teacher.getByRole("dialog", { name: "New assignment" });
  await form.getByLabel("Title").fill(assessed);
  await form.getByLabel("Due").fill("2026-12-11T15:00");
  await tick("MA.912.GR.1.2");
  await form.getByRole("button", { name: "Save assignment" }).click();
  await expect(form).toBeHidden();

  // Without a grade it is only planned. One grade makes it assessed.
  await open(teacher, coverage);
  await expect(row(teacher, congruence)).toContainText("Planned");
  await row(teacher, congruence).getByRole("link", { name: assessed }).click();
  await expect(teacher.getByRole("heading", { name: new RegExp(assessed) })).toBeVisible();
  const gradingPage = teacher.url();
  await teacher
    .getByRole("navigation", { name: "Nothing turned in" })
    .getByRole("button")
    .first()
    .click();
  await teacher.getByRole("spinbutton", { name: "Score" }).fill("8");
  await teacher.getByRole("button", { name: "Save and next" }).click();
  await expect(teacher.getByText(/\b1 of \d+/).first()).toBeVisible();

  // The teacher and the principal see the same four states, with the work behind each.
  const principal = await as("staff-principal");
  for (const page of [teacher, principal]) {
    await open(page, `${inClass}/units`);
    await page.getByRole("link", { name: "Standards coverage" }).click();
    await expect(row(page, congruence)).toContainText("Assessed");
    await expect(row(page, triangles)).toContainText("Taught");
    await expect(row(page, /MA\.5\.NSO\.1\.1/)).toContainText("Planned");
    await expect(row(page, /MA\.5\.NSO\.1\.1/)).toContainText("Hidden from students");
    await expect(row(page, lines)).toContainText("Not covered");
    for (const state of ["Assessed", "Taught", "Planned", "Not covered"])
      await expect(count(page, state)).toHaveText("1");
    await expect(page.getByText("No units or assignments are tagged yet")).toHaveCount(0);
    await expect(page.getByText(notice)).toHaveCount(1);
    await row(page, triangles).getByRole("link", { name: taught }).click();
    await expect(page.getByRole("heading", { name: taught })).toBeFocused();
  }

  // The same page fits an Arabic phone.
  const phone = await as("staff-math", { phone: true, language: "ar" });
  await open(phone, coverage);
  await expect(phone.getByRole("heading", { name: "تغطية المعايير" })).toBeVisible();
  await expect(row(phone, congruence)).toContainText("قُيِّم");
  expect(
    await phone.evaluate(() => {
      const page = document.documentElement;
      return page.scrollWidth <= page.clientWidth;
    }),
  ).toBe(true);

  // A student and a parent get the class's refusal, and none of the standards.
  for (const who of ["student-demo-10", "guardian-demo-1"]) {
    const family = await as(who);
    for (const path of [coverage, "/classes/section-49/units/coverage"]) {
      await open(family, path);
      await expect(family.getByText("Class not found")).toBeVisible();
      await expect(family.getByText("MA.912.GR.1")).toHaveCount(0);
    }
  }

  // Clean up: the units go, and the assignment loses its standard and hides until spring.
  await teacher.goto(gradingPage);
  await teacher.getByRole("button", { name: "Edit", exact: true }).click();
  await picker.getByRole("checkbox", { name: congruence }).uncheck();
  await teacher.getByLabel("Show to students on").fill("2027-05-01");
  await teacher.getByRole("button", { name: "Save assignment" }).click();
  await expect(teacher.getByRole("dialog")).toBeHidden();
  await open(teacher, `${inClass}/units`);
  for (const title of [taught, planned]) {
    const card = teacher.getByRole("region", { name: title });
    await card.getByRole("button", { name: "Edit" }).click();
    await teacher.getByRole("button", { name: "Delete unit" }).click();
    await teacher.getByRole("button", { name: "Delete for good" }).click();
    await expect(card).toHaveCount(0);
  }
});
