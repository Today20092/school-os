import { expect, type Page } from "@playwright/test";
import * as z from "zod";
import { open, test } from "./people.ts";

// List and Month (issue 818). The view is saved on the account, so each test has its own people.
// The school's day is Wednesday, December 9, 2026, and its weeks start on Sunday.

async function call(page: Page, path: string, input: object = {}): Promise<unknown> {
  const response = await page.request.post(`/rpc/${path}`, {
    headers: { origin: new URL(page.url()).origin },
    data: { json: input },
  });
  expect(response.status(), await response.text()).toBe(200);
  return z.object({ json: z.unknown() }).parse(await response.json()).json;
}
const shared = async (page: Page, title: string, from: string, to = from, change: object = {}) =>
  z.object({ id: z.string() }).parse(
    await call(page, "calendar/saveSchoolEvent", {
      title,
      kind: "event",
      startsAt: `${from}T00:00:00`,
      endsAt: `${to}T00:00:00`,
      allDay: true,
      audience: { scope: "school" },
      ...change,
    }),
  ).id;

const main = (page: Page) => page.getByRole("main");
const heading = (page: Page, name: string | RegExp) =>
  main(page).getByRole("heading", { name, exact: typeof name === "string" });
const view = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const day = (page: Page, name: RegExp) =>
  main(page).locator("[data-day]").and(page.getByRole("button", { name }));
/** A day's whole cell: the button and the words drawn over it. */
const cell = (page: Page, name: RegExp) => day(page, name).locator("..");
const saved = (page: Page) => page.waitForResponse("**/rpc/core/setCalendarView");

test("a parent of two sees what is coming, picks a child and keeps their view", async ({ as }) => {
  const office = await as("staff-office");
  await open(office, "/calendar");
  // Began last week and still going on.
  const going = "Journey: spirit week";
  const id = await shared(office, going, "2026-12-02", "2026-12-11");

  const page = await as("guardian-49");
  await open(page, "/calendar");
  await expect(heading(page, "Coming up")).toBeVisible();
  await expect(heading(page, "This week")).toBeVisible();
  await expect(heading(page, "Next week")).toBeVisible();
  // It is listed once, under today, with the days it runs.
  const today = main(page)
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name: /Wednesday, December 9/ }) });
  await expect(heading(page, /Wednesday, December 9/)).toHaveText("TodayWednesday, December 9");
  await expect(today.getByRole("button", { name: new RegExp(going) })).toContainText(
    /Dec 2.+Dec 11 · Event · Whole school/,
  );
  await expect(main(page).getByRole("button", { name: new RegExp(going) })).toHaveCount(1);

  // One child's rows go; the school's stay.
  const children = page.getByRole("group", { name: "Choose a child" });
  const rows = main(page).getByRole("button", { name: /· (Ismail|Ali)\b/ });
  const alis = rows.filter({ hasText: /Ali\b/ });
  await expect(alis.first()).toBeVisible();
  await children.getByRole("button", { name: /Ismail/ }).click();
  await expect(alis.filter({ hasNotText: "Ismail" })).toHaveCount(0);
  await expect(rows.first()).toContainText("Ismail");
  await expect(main(page).getByRole("button", { name: new RegExp(going) })).toBeVisible();
  await children.getByRole("button", { name: "All my children" }).click();
  await expect(alis.first()).toBeVisible();

  // Earlier events wait to be asked for, and the list says how far it goes.
  await expect(heading(page, "Last 30 days")).toHaveCount(0);
  await view(page, "Show earlier events").click();
  await expect(heading(page, "Last 30 days")).toBeVisible();
  await view(page, "Hide earlier events").click();
  await expect(heading(page, "Last 30 days")).toHaveCount(0);
  await expect(main(page).getByText("Events up to Mar 18, 2027 are shown.")).toBeVisible();
  await view(page, "Show later events").click();
  await expect(main(page).getByText("Events up to Jun 26, 2027 are shown.")).toBeVisible();

  // Month is kept, after a reload and on a second device.
  const kept = saved(page);
  await view(page, "Month").click();
  await kept;
  await page.reload();
  await expect(heading(page, "December 2026")).toBeVisible();
  const second = await as("guardian-49", { phone: true });
  await open(second, "/calendar");
  await expect(heading(second, "December 2026")).toBeVisible();
  await expect(heading(second, "Coming up")).toHaveCount(0);

  await call(office, "calendar/deleteEvent", { id });
});

test("a student moves about the month with the keyboard", async ({ as }) => {
  const page = await as("student-37");
  await open(page, "/calendar");
  await expect(heading(page, "Coming up")).toBeVisible();
  await view(page, "Month").focus();
  await page.keyboard.press("Enter");
  await expect(heading(page, "December 2026")).toBeVisible();

  // The grid is one tab stop, on today.
  await expect(main(page).locator('[data-day][tabindex="0"]')).toHaveCount(1);
  await page.keyboard.press("Tab");
  const today = day(page, /^Wednesday, December 9, \d+ events?, Today$/);
  await expect(today).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(day(page, /^Thursday, December 10/)).toBeFocused();
  await expect(heading(page, "Thursday, December 10")).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(day(page, /^Thursday, December 17/)).toBeFocused();
  await page.keyboard.press("Home");
  await expect(day(page, /^Sunday, December 13/)).toBeFocused();
  await page.keyboard.press("End");
  await expect(day(page, /^Saturday, December 19/)).toBeFocused();
  await page.keyboard.press("PageDown");
  await expect(heading(page, "January 2027")).toBeVisible();
  await expect(day(page, /^Tuesday, January 19/)).toBeFocused();
  await page.keyboard.press("PageUp");
  await page.keyboard.press("ArrowDown");
  // A day off says so, to the eye and to a screen reader.
  const off = day(page, /^Saturday, December 26, \d+ events?, No school$/);
  await expect(off).toBeFocused();
  await expect(off.locator("..")).toContainText("No school");
  await page.keyboard.press("Tab");
  await expect(main(page).locator("[data-day]:focus")).toHaveCount(0);

  // Pressing a day lists it under the month, with nothing on top.
  await view(page, "Today").click();
  await day(page, /^Friday, December 11/).click();
  await expect(heading(page, "Friday, December 11")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await view(page, "Add on this day").click();
  await expect(page.getByRole("dialog").getByLabel("Day", { exact: true })).toHaveValue(
    "2026-12-11",
  );
});

test("a teacher starts on the month, and old links still open", async ({ as }) => {
  const page = await as("staff-english");
  await open(page, "/calendar");
  await expect(heading(page, "December 2026")).toBeVisible();
  await view(page, "Month after").click();
  await expect(heading(page, "January 2027")).toBeVisible();
  await view(page, "Month before").click();
  await expect(heading(page, /Wednesday, December 9/)).toBeVisible();

  // A link to a day opens its month with that day listed, and saves no view.
  await open(page, "/calendar?date=2027-01-20");
  await expect(heading(page, "January 2027")).toBeVisible();
  await expect(heading(page, "Wednesday, January 20")).toBeVisible();

  // Week is gone: a browser that saved it, and a link naming it, open the list.
  const old = await as("staff-science");
  await old.addInitScript(() => localStorage.setItem("calendar-view", "week"));
  await open(old, "/calendar?view=week");
  await expect(heading(old, "Coming up")).toBeVisible();
  await expect(view(old, "Week")).toHaveCount(0);
});

test("the office's view changes even when saving it fails, and a failed load says so", async ({
  as,
}) => {
  const page = await as("staff-principal", { refused: 500 });
  await open(page, "/calendar");
  await expect(heading(page, "December 2026")).toBeVisible();
  // A day with more than fits says how many more.
  const office = await as("staff-office");
  await open(office, "/calendar");
  for (const n of [1, 2, 3, 4]) await shared(office, `Journey: busy ${n}`, "2027-04-06");
  await open(page, "/calendar?date=2027-04-01");
  await expect(cell(page, /^Tuesday, April 6, 4 events$/)).toContainText("3 more");
  await page.route("**/rpc/core/setCalendarView", (route) =>
    route.fulfill({ status: 500, body: "{}" }),
  );
  const refused = saved(page);
  await view(page, "List").click();
  await refused;
  await expect(heading(page, "Coming up")).toBeVisible();

  let down = true;
  await page.route("**/rpc/calendar/events", (route) =>
    down ? route.fulfill({ status: 500, body: "{}" }) : route.continue(),
  );
  await open(page, "/calendar?date=2027-04-01");
  await expect(main(page).getByRole("alert")).toContainText("The calendar could not load.");
  down = false;
  await view(page, "Try again").click();
  await expect(heading(page, "April 2027")).toBeVisible();
  await expect(heading(page, "Thursday, April 1")).toBeVisible();
});

test("a parent reads the calendar in Arabic on a phone", async ({ as }) => {
  const page = await as("guardian-56", { phone: true, language: "ar" });
  await open(page, "/calendar");
  await expect(heading(page, "القادم")).toBeVisible();
  await expect(heading(page, "هذا الأسبوع")).toBeVisible();
  await view(page, "شهر").tap();
  await expect(heading(page, "ديسمبر 2026")).toBeVisible();
  const at = (iso: string) => main(page).locator(`[data-day="${iso}"]`);
  await at("2026-12-09").tap();
  await at("2026-12-09").focus();
  // Right is the day before, as it is read.
  await page.keyboard.press("ArrowRight");
  await expect(at("2026-12-08")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await expect(at("2026-12-10")).toBeFocused();
  await expect(heading(page, "الخميس، 10 ديسمبر")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});
