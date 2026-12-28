import { expect, type Page } from "@playwright/test";
import { host } from "./host.ts";
import { open, test, toast } from "./people.ts";

// Both journeys set and clear a leaving date on the same student.
test.describe.configure({ mode: "serial" });

// A student leaves the school (issue 925). The host records it on the command line, as there is no
// screen for it; then the screens show who still gets news. It changes how many families a notice
// reaches, so it runs after the other journeys (@staffing). It counts no families: journeys beside it
// (the office's imports) add some.
// guardian-10's only child, who also has a second home. No other journey looks at them.
const leaver = "student-13";

async function post(principal: Page, title: string) {
  await open(principal, "/");
  await principal.getByRole("button", { name: "New announcement" }).click();
  const form = principal.getByRole("dialog", { name: "New announcement" });
  await form.getByRole("combobox", { name: "Send to" }).click();
  await principal.getByRole("option", { name: "Whole school", exact: true }).click();
  await form.getByLabel("Title").fill(title);
  await form.getByLabel("Message").fill("Doors open at eight.");
  await form.getByRole("button", { name: "Post" }).click();
  await expect(toast(principal, "Posted")).toBeVisible();
}

test("@staffing a family whose only child left reads their records, with no more news or work, until the child is back", async ({
  as,
}) => {
  const gone = "Journey: assembly after they left";
  const back = "Journey: assembly after they came back";
  const principal = await as("staff-principal");
  const family = await as("guardian-10");
  const stays = await as("guardian-demo-1");
  const news = (page: Page, title: string) => page.getByRole("button", { name: new RegExp(title) });
  const note = family.getByRole("note").filter({ hasText: "has left the school" });
  const work = family
    .getByRole("region", { name: "Coming up" })
    .locator('a[href^="/work/"]')
    .first();

  try {
    host(leaver, "set-leaving-date", "--on", "2026-12-09");
    await post(principal, gone);

    await open(stays, "/");
    await expect(news(stays, gone)).toBeVisible();
    await open(family, "/");
    await expect(note).toBeVisible();
    await expect(work).toHaveCount(0);
    await expect(news(family, gone)).toHaveCount(0);
    // Units are closed, so the page says why and leads to the grades that are still there.
    await open(family, "/units");
    await expect(family.getByText(/has left the school, so units are closed/)).toBeVisible();
    await family.getByRole("link", { name: "See grades" }).click();
    await expect(family.getByRole("heading", { level: 1, name: /is doing/ })).toBeVisible();
  } finally {
    host(leaver, "enable-person");
  }
  await post(principal, back);
  await open(family, "/");
  await expect(news(family, back)).toBeVisible();
  await expect(work).toBeVisible();
  await expect(note).toHaveCount(0);
});

// Issue 947. Sara teaches Safiya (student-13) Algebra I.
test("@staffing a student who left is off the teacher's class and shows their record to a parent, until back", async ({
  as,
}) => {
  const teacher = await as("staff-math");
  const family = await as("guardian-10");
  const main = teacher.getByRole("main");
  const inClass = main.getByRole("table").getByRole("row").filter({ hasText: "Safiya" });
  const leftList = main.getByRole("region", { name: "Left the school" });
  const student = await as("student-13");
  const turnIn = student.getByRole("button", { name: "Turn in", exact: true });
  const work = "/work/section-48-item-13";

  // While here, their own view offers the hand-in.
  await open(student, work);
  await expect(turnIn).toBeVisible();

  try {
    // Before the date they are in class, with the last day.
    host(leaver, "set-leaving-date", "--on", "2026-12-19");
    await open(teacher, "/classes/section-48/people");
    await expect(inClass).toContainText("Leaves Dec 18");
    await expect(leftList).toHaveCount(0);

    host(leaver, "set-leaving-date", "--on", "2026-12-09");
    await open(teacher, "/classes/section-48/people");
    await expect(inClass).toHaveCount(0);
    await expect(leftList).toContainText("Last day was Tuesday, December 8");
    await leftList.getByRole("link", { name: /Safiya/ }).click();
    await expect(teacher.getByRole("heading", { level: 1, name: /Safiya/ })).toBeVisible();
    await expect(main).toContainText("Last day was Tuesday, December 8");

    await open(teacher, "/classes/section-48/attendance");
    await expect(main.getByText(/Safiya/)).toHaveCount(0);
    // Off the class's gradebook, but still owed a final grade and open to correction below it.
    await open(teacher, "/classes/section-48/grades");
    await expect(
      main
        .getByRole("table")
        .first()
        .getByText(/Safiya/),
    ).toHaveCount(0);
    const gone = main.getByRole("region", { name: "Left the school" });
    await expect(gone).toContainText("Last day Tue, Dec 8");
    const final = gone.getByRole("textbox", { name: /Final grade for Safiya/ });
    const older = gone.locator('input:not([readonly])[aria-label^="Safiya"]').first();
    for (const [field, value] of [
      [final, "91"],
      [older, "9"],
    ] as const) {
      await field.fill(value);
      const saved = teacher.waitForResponse((r) => r.url().includes("/rpc/gradebook/set"));
      await field.press("Enter");
      expect((await saved).ok()).toBe(true);
    }
    await open(teacher, "/classes/section-48/grades");
    await expect(final).toHaveValue("91");
    await expect(older).toHaveValue("9");

    // Their own view asks for nothing more.
    await open(student, work);
    await expect(student.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(turnIn).toHaveCount(0);
    await open(student, "/grades");
    await expect(
      student.getByRole("alert").filter({ hasText: "You left the school" }),
    ).toBeVisible();

    for (const id of ["staff-office", "staff-principal"]) {
      const staff = await as(id);
      await open(staff, "/classes/section-48/people");
      await expect(
        staff.getByRole("main").getByRole("region", { name: "Left the school" }),
      ).toContainText("Safiya");
    }

    await open(family, "/grades");
    const notice = family.getByRole("alert").filter({ hasText: "left the school" });
    await expect(notice).toContainText("Safiya left the school");
    await expect(notice).toContainText("Last day was Tuesday, December 8");
    await expect(family.getByRole("link", { name: /Algebra I/ })).toBeVisible();
    await expect(family.getByRole("heading", { name: "To raise this grade" })).toHaveCount(0);
  } finally {
    host(leaver, "enable-person");
  }
  await open(teacher, "/classes/section-48/people");
  await expect(inClass).not.toContainText("Leaves");
  await expect(inClass).toHaveCount(1);
  await expect(leftList).toHaveCount(0);
  await open(family, "/grades");
  await expect(family.getByRole("alert").filter({ hasText: "left the school" })).toHaveCount(0);
});
