import { expect, type Page } from "@playwright/test";
import { open, test, toast } from "./people.ts";

// How the school does lunch (issue 831). The choice is the whole school's, so this runs alone and puts
// it back. The fake school's today is Dec 9, and its one lunch week starts on Monday, Dec 14.
test.describe.configure({ timeout: 180_000 });

const region = (page: Page, name: string | RegExp) =>
  page.getByRole("main").getByRole("region", { name });
const radio = (page: Page, name: string) =>
  region(page, "Lunch settings").getByRole("radio", { name, exact: true });
const lunchEntry = (page: Page) =>
  page.locator('[data-slot="sidebar"]').getByRole("link", { name: "Lunch", exact: true });

const fits = (page: Page) =>
  expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);

test("the office switches lunch to a menu only, and a parent and a student read it, then takes orders again", async ({
  as,
}) => {
  const office = await as("staff-office");
  const parent = await as("guardian-demo-1");
  const student = await as("student-demo-10");
  const save = office.getByRole("button", { name: "Save lunch settings" });
  const meals = parent.getByRole("main").getByRole("radio");
  const total = parent.getByText(/Week total/);

  await open(parent, "/lunch");
  await expect(parent.getByText(/^Order or change by Friday, December 11/)).toBeVisible();
  await expect(meals.first()).toBeEnabled();
  const ordered = await parent.getByRole("main").getByRole("radio", { checked: true }).count();
  await open(student, "/");
  await expect(lunchEntry(student)).toHaveCount(0);

  await open(office, "/lunch/manage");
  await expect(radio(office, "Order ahead")).toBeChecked();
  await expect(save).toBeDisabled();
  await radio(office, "Menu only").check();
  // How many orders it touches is there before saving.
  await expect(region(office, "Lunch settings").getByRole("status")).toContainText(
    /Lunches ordered for today or later: [1-9]\d*\. ?Those orders are kept/,
  );
  await save.click();
  await expect(toast(office, "Lunch settings saved.")).toBeVisible();
  await expect(office.getByLabel("Order deadline")).toHaveCount(0);

  await open(parent, "/lunch");
  await expect(
    parent.getByRole("heading", { name: "Monday, December 14", exact: true }),
  ).toBeVisible();
  await expect(parent.getByText("Chicken wrap").first()).toBeVisible();
  await expect(meals).toHaveCount(0);
  await expect(total).toHaveCount(0);
  await expect(parent.getByText(/Order or change|Ordering closed/)).toHaveCount(0);
  const arabicPhone = { phone: true, language: "ar" } as const;
  const home = await as("guardian-demo-1", arabicPhone);
  await open(home, "/lunch");
  await expect(home.getByText("ما يُقدَّم من طعام كل يوم.")).toBeVisible();
  await fits(home);
  const desk = await as("staff-office", arabicPhone);
  await open(desk, "/lunch/manage");
  await expect(desk.getByRole("radio", { name: "القائمة فقط" })).toBeChecked();
  await fits(desk);
  await open(student, "/");
  await lunchEntry(student).click();
  await expect(student.getByText("Chicken wrap").first()).toBeVisible();

  await radio(office, "Order ahead").check();
  await save.click();
  await expect(office.getByLabel("Order deadline").first()).toBeVisible();
  await open(parent, "/lunch");
  await expect(meals.first()).toBeEnabled();
  // Nothing was deleted.
  await expect(parent.getByRole("main").getByRole("radio", { checked: true })).toHaveCount(ordered);
});

test("the office closes ordering day by day for new weeks, then for one week, and a parent sees each day's time", async ({
  as,
}) => {
  const office = await as("staff-office");
  const parent = await as("guardian-demo-1");
  const save = office.getByRole("button", { name: "Save lunch settings" });
  const newWeek = region(office, "Add a week");
  const week = region(office, "Week of Monday, December 14");
  /** Waits for this save's own answer: "Menu saved." may still show from the one before. */
  const saveWeek = async () => {
    const answer = office.waitForResponse("**/rpc/lunch/saveWeek");
    await week.getByRole("button", { name: "Save menu" }).click();
    expect((await answer).ok()).toBe(true);
    await expect(week.getByText("Menu saved.")).toBeVisible();
  };

  await open(office, "/lunch/manage");
  // A new week starts from the school's rule: Friday at noon.
  await expect(newWeek.getByLabel("Order deadline")).toHaveValue("2026-12-18T12:00");
  await radio(office, "Each day").check();
  await region(office, "Lunch settings").getByLabel("Time").fill("09:15");
  await save.click();
  await expect(toast(office, "Lunch settings saved.")).toBeVisible();
  await expect(newWeek.getByRole("radio", { name: "Each day" })).toBeChecked();
  await expect(newWeek.getByLabel("Time")).toHaveValue("09:15");
  // Trying the other kind and coming back lands on the school's rule again.
  await newWeek.getByRole("radio", { name: "Once for the whole week" }).check();
  await newWeek.getByRole("radio", { name: "Each day" }).check();
  await expect(newWeek.getByLabel("Time")).toHaveValue("09:15");
  // What the office picks for this week stays when its first day moves; a rule's date moves with it.
  await newWeek.getByRole("radio", { name: "Once for the whole week" }).check();
  await expect(newWeek.getByLabel("Order deadline")).toHaveValue("2026-12-18T12:00");
  await newWeek.getByLabel("First day").fill("2027-01-04");
  await expect(newWeek.getByLabel("Order deadline")).toHaveValue("2027-01-01T12:00");
  await newWeek.getByLabel("Order deadline").fill("2026-12-30T10:00");
  await newWeek.getByLabel("First day").fill("2027-01-05");
  await expect(newWeek.getByLabel("Order deadline")).toHaveValue("2026-12-30T10:00");
  await newWeek.getByRole("radio", { name: "Each day" }).check();
  await newWeek.getByLabel("Time").fill("15:00");
  await newWeek.getByLabel("First day").fill("2026-12-21");
  await expect(newWeek.getByLabel("Time")).toHaveValue("15:00");
  // A week already there keeps its closing until the office changes that week.
  await expect(week.getByLabel("Order deadline")).toHaveValue("2026-12-11T12:00");

  await week.getByRole("radio", { name: "Each day" }).check();
  await expect(week.getByLabel("Time")).toHaveValue("09:15");
  await week.getByRole("combobox", { name: "Day", exact: true }).click();
  await office.getByRole("option", { name: "The day before" }).click();
  await week.getByLabel("Time").fill("15:00");
  await saveWeek();

  await open(parent, "/lunch");
  await expect(parent.getByText("Ordering closes separately for each day.")).toBeVisible();
  await expect(
    parent.getByText("Order or change by Monday, December 14 at 3:00 PM.").first(),
  ).toBeVisible();

  const arabicPhone = { phone: true, language: "ar" } as const;
  const home = await as("guardian-demo-1", arabicPhone);
  await open(home, "/lunch");
  await expect(home.getByText("يُغلق الطلب لكل يوم على حدة.")).toBeVisible();
  await fits(home);
  const desk = await as("staff-office", arabicPhone);
  await open(desk, "/lunch/manage");
  await fits(desk);

  // Closed since yesterday: the choices lock, and the page says when and who to ask.
  await week.getByRole("radio", { name: "Once for the whole week" }).check();
  await week.getByLabel("Order deadline").fill("2026-12-08T12:00");
  await saveWeek();
  await open(parent, "/lunch");
  await expect(
    parent.getByText(/^Ordering closed Tuesday, December 8.*ask the school office\.$/),
  ).toBeVisible();
  await expect(parent.getByRole("main").getByRole("radio").first()).toBeDisabled();

  // Late orders open the week again until their own time.
  await week.getByLabel("Late orders until").fill("2026-12-10T09:00");
  await saveWeek();
  await open(parent, "/lunch");
  await expect(parent.getByText(/^Reopened for late orders until Thursday/)).toBeVisible();
  await expect(parent.getByRole("main").getByRole("radio").first()).toBeEnabled();

  await week.getByLabel("Late orders until").fill("");
  await week.getByLabel("Order deadline").fill("2026-12-11T12:00");
  await saveWeek();
  await radio(office, "Once for the whole week").check();
  await save.click();
  await newWeek.getByRole("radio", { name: "Once for the whole week" }).check();
  await expect(newWeek.getByLabel("Order deadline")).toHaveValue("2026-12-18T12:00");
  await open(parent, "/lunch");
  await expect(parent.getByRole("main").getByRole("radio").first()).toBeEnabled();
});

test("when lunch settings or menus don't load, the page says so and offers to try again", async ({
  as,
}) => {
  const office = await as("staff-office", { refused: 500 });
  await office.route("**/rpc/lunch/settings", (route) => route.fulfill({ status: 500 }));
  await office.goto("/lunch/manage");
  const retry = office.getByRole("main").getByRole("button", { name: "Try again" });
  await expect(retry).toBeVisible({ timeout: 30_000 });
  // The weeks already there still open; a new one waits for the school's rule.
  await expect(region(office, "Week of Monday, December 14")).toBeVisible();
  await expect(region(office, "Add a week")).toHaveCount(0);
  await office.unroute("**/rpc/lunch/settings");
  await retry.click();
  await expect(radio(office, "Order ahead")).toBeChecked();
  await expect(region(office, "Add a week")).toBeVisible();

  const parent = await as("guardian-demo-1", { refused: 500 });
  await parent.route("**/rpc/lunch/menus", (route) => route.fulfill({ status: 500 }));
  await parent.goto("/lunch");
  await expect(parent.getByRole("main").getByRole("button", { name: "Try again" })).toBeVisible({
    timeout: 30_000,
  });
  await expect(parent.getByText("No lunch menu yet")).toHaveCount(0);
});
