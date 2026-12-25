import { expect, type Page } from "@playwright/test";
import * as z from "zod";
import { open, test } from "./people.ts";

// Adding an event (issue 820): one button, for every role. Each test uses its own March 2027 day, so
// none depends on what else a shared list holds.

const popup = (page: Page) => page.getByRole("dialog");
const pressed = (page: Page, name: string) =>
  popup(page).getByRole("button", { name, exact: true });
const add = async (page: Page) => {
  await page.getByRole("button", { name: "Add event", exact: true }).click();
  await expect(popup(page).getByLabel("Name")).toBeFocused();
};

async function call(page: Page, path: string, input: object = {}): Promise<unknown> {
  const response = await page.request.post(`/rpc/${path}`, {
    headers: { origin: new URL(page.url()).origin },
    data: { json: input },
  });
  expect(response.status(), await response.text()).toBe(200);
  return z.object({ json: z.unknown() }).parse(await response.json()).json;
}

test("the office picks who an event is for, sees who that reaches, and adds it", async ({ as }) => {
  const page = await as("staff-office");
  await open(page, "/calendar");
  // One way to add, and the month's own for the day it has selected.
  await expect(page.getByRole("button", { name: /^Add/ })).toHaveText([
    "Add event",
    "Add on this day",
  ]);
  await add(page);
  const sees = popup(page).getByRole("status");
  await expect(sees).toHaveText(
    /^Everyone at school will see this: families, staff and \d+ students\./,
  );
  // Who sees it and the buttons are on screen without scrolling; a field moved to stays above them.
  const save = popup(page).getByRole("button", { name: "Add to calendar" });
  await expect(sees).toBeInViewport({ ratio: 1 });
  await expect(save).toBeInViewport({ ratio: 1 });
  await popup(page).getByLabel("Note (optional)").focus();
  await expect
    .poll(async () => {
      const note = await popup(page).getByLabel("Note (optional)").boundingBox();
      const footer = await popup(page).locator('[data-slot="dialog-footer"]').boundingBox();
      return (note?.y ?? 0) + (note?.height ?? 0) - (footer?.y ?? 0);
    })
    .toBeLessThanOrEqual(1);
  await popup(page).getByLabel("Name").fill("Journey: science fair");
  await pressed(page, "One grade").click();
  await expect(sees).toHaveText("Choose a grade to see who it reaches.");
  await popup(page).getByRole("button", { name: "Add to calendar" }).click();
  await expect(popup(page).getByText("Choose which grade.")).toBeVisible();
  await popup(page).getByLabel("Which grade").click();
  await page.getByRole("option", { name: "Grade 7", exact: true }).click();
  await expect(sees).toHaveText(
    /^\u2068?\d+ students in \u2068Grade 7\u2069, their families and the school office will see this\./,
  );
  await pressed(page, "Trip").click();
  await popup(page).getByLabel("Day", { exact: true }).fill("2027-03-02");
  await popup(page).getByLabel("Start time (optional)").fill("17:00");
  await popup(page).getByLabel("Where (optional)").fill("Main hall");
  await popup(page).getByLabel("Note (optional)").fill("Doors at 4:30.\nBring a chair.");

  // Closing and changing the choices loses nothing.
  await page.keyboard.press("Escape");
  await expect(popup(page)).toBeHidden();
  await add(page);
  await pressed(page, "No school").click();
  await expect(popup(page).getByText(/^Teachers are still asked for attendance/)).toBeVisible();
  await pressed(page, "Whole school").click();
  await expect(popup(page).getByText(/^Teachers won't be asked for attendance/)).toBeVisible();
  await pressed(page, "One grade").click();
  await pressed(page, "Trip").click();
  await expect(popup(page).getByLabel("Name")).toHaveValue("Journey: science fair");
  await expect(popup(page).getByLabel("Where (optional)")).toHaveValue("Main hall");
  await expect(popup(page).getByLabel("Note (optional)")).toHaveValue(
    "Doors at 4:30.\nBring a chair.",
  );

  await popup(page).getByRole("button", { name: "Add to calendar" }).click();
  await expect(popup(page)).toBeHidden();
  await expect(page.getByRole("heading", { name: "March 2027" })).toBeVisible();
  await page.getByRole("button", { name: /Journey: science fair/ }).click();
  await expect(popup(page).getByText("Main hall")).toBeVisible();
  await expect(popup(page).getByText("Doors at 4:30.")).toBeVisible();
  await expect(popup(page).getByText("Grade 7")).toBeVisible();

  // The next one starts empty.
  await page.keyboard.press("Escape");
  await add(page);
  await expect(popup(page).getByLabel("Name")).toHaveValue("");
});

test("a teacher adds an event over two days that only they see", async ({ as }) => {
  const page = await as("staff-math");
  await open(page, "/calendar");
  await add(page);
  await expect(
    popup(page).getByText("This one is only for you. Add tests and homework inside the class."),
  ).toBeVisible();
  await expect(popup(page).getByRole("status")).toHaveText("Only you will see this.");
  await expect(popup(page).getByText("Who is it for?")).toHaveCount(0);
  await popup(page).getByLabel("Name").fill("Journey: grading weekend");
  await popup(page).getByLabel("Day", { exact: true }).fill("2027-03-06");
  await popup(page).getByRole("button", { name: "More than one day" }).click();
  await popup(page).getByLabel("Last day").fill("2027-03-07");
  await popup(page).getByRole("button", { name: "Add to calendar" }).click();
  await expect(popup(page)).toBeHidden();
  await expect(page.getByRole("heading", { name: "March 2027" })).toBeVisible();
  await page
    .getByRole("button", { name: /Journey: grading weekend/ })
    .first()
    .click();
  await expect(popup(page).getByText("Only you")).toBeVisible();
});

test("a parent adds an event on a day, told what is already on it", async ({ as }) => {
  const office = await as("staff-office");
  await open(office, "/calendar");
  await call(office, "calendar/saveSchoolEvent", {
    title: "Journey: picture day",
    kind: "event",
    startsAt: "2027-03-09T00:00:00",
    endsAt: "2027-03-09T23:59:00",
    allDay: true,
    audience: { scope: "school" },
  });
  const page = await as("guardian-demo-1");
  await open(page, "/calendar?date=2027-03-09");
  await page.getByRole("button", { name: "Month", exact: true }).click();
  await page.getByRole("button", { name: /^Tuesday, March 9/ }).click();
  await page.getByRole("button", { name: "Add on this day" }).click();
  await expect(popup(page).getByLabel("Day", { exact: true })).toHaveValue("2027-03-09");
  await expect(popup(page).getByText(/Also on .*Journey: picture day/)).toBeVisible();
  await popup(page).getByLabel("Name").fill("Journey: dentist");
  await popup(page).getByLabel("Start time (optional)").fill("09:00");
  await popup(page).getByRole("button", { name: "Add to calendar" }).click();
  await expect(popup(page)).toBeHidden();
  await expect(page.getByRole("button", { name: /Journey: dentist/ })).toBeVisible();

  // Several days name what is on any of them, three by name and the rest counted.
  for (const [n, on] of ["24", "24", "25", "26"].entries())
    await call(office, "calendar/saveSchoolEvent", {
      title: `Journey: range ${n + 1}`,
      kind: "event",
      startsAt: `2027-03-${on}T00:00:00`,
      endsAt: `2027-03-${on}T23:59:00`,
      allDay: true,
      audience: { scope: "school" },
    });
  await open(page, "/calendar");
  await add(page);
  await popup(page).getByLabel("Day", { exact: true }).fill("2027-03-23");
  await popup(page).getByRole("button", { name: "More than one day" }).click();
  await popup(page).getByLabel("Last day").fill("2027-03-26");
  await expect(
    popup(page).getByText(/^Also on these days: .*range 1.*, and \d+ more$/),
  ).toBeVisible();
});

test("a student adds an overnight event from search, on a phone", async ({ as }) => {
  const page = await as("student-demo-10", { phone: true });
  await open(page, "/calendar");
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("option", { name: "Add event" }).click();
  await expect(popup(page)).toHaveCount(1);
  await expect(popup(page).getByLabel("Name")).toBeFocused();
  await expect(popup(page).getByRole("status")).toHaveText("Only you will see this.");
  const box = await popup(page).boundingBox();
  expect(box).toMatchObject({ x: 0, y: 0, width: 375, height: 700 });
  await popup(page).getByLabel("Name").fill("Journey: sleepover");
  await popup(page).getByLabel("Day", { exact: true }).fill("2027-03-12");
  await popup(page).getByLabel("End time (optional)").fill("08:00");
  await popup(page).getByRole("button", { name: "Add to calendar" }).click();
  await expect(popup(page).getByText("Add a start time, or clear the end time.")).toBeVisible();
  await expect(popup(page).getByLabel("Start time (optional)")).toBeFocused();
  await popup(page).getByLabel("Start time (optional)").fill("20:00");
  await popup(page).getByRole("button", { name: "Add to calendar" }).click();
  await expect(popup(page).getByText("The event must not end before it starts.")).toBeVisible();
  await popup(page).getByRole("button", { name: "More than one day" }).click();
  await popup(page).getByLabel("Last day").fill("2027-03-13");
  await popup(page).getByRole("button", { name: "Add to calendar" }).click();
  await expect(popup(page)).toBeHidden();
});

test("an add whose answer is lost says so, keeps the words and makes one event", async ({ as }) => {
  const page = await as("staff-office", { refused: 500 });
  await open(page, "/calendar");
  await add(page);
  await popup(page).getByLabel("Name").fill("Journey: lost answer");
  await popup(page).getByLabel("Day", { exact: true }).fill("2027-03-16");
  let lost = true;
  await page.route("**/rpc/calendar/saveSchoolEvent", async (route) => {
    if (!lost) return route.continue();
    lost = false;
    // The server saves it, and the answer never arrives.
    await route.fetch();
    return route.fulfill({ status: 500, body: "{}" });
  });
  const save = popup(page).getByRole("button", { name: "Add to calendar" });
  await save.click();
  await expect(popup(page).getByText(/^We couldn't tell if this was saved/)).toBeVisible();
  await expect(popup(page).getByLabel("Name")).toHaveValue("Journey: lost answer");
  await save.click();
  await expect(popup(page)).toBeHidden();
  await expect(page.getByRole("button", { name: /Journey: lost answer/ })).toHaveCount(1);
});

test("words typed over an unanswered save never replace what it saved", async ({ as }) => {
  const page = await as("staff-office", { refused: 500 });
  await open(page, "/calendar");
  await add(page);
  await popup(page).getByLabel("Name").fill("Journey: book fair");
  await popup(page).getByLabel("Day", { exact: true }).fill("2027-03-17");
  let lost = true;
  await page.route("**/rpc/calendar/saveSchoolEvent", async (route) => {
    if (!lost) return route.continue();
    lost = false;
    await route.fetch();
    return route.fulfill({ status: 500, body: "{}" });
  });
  await popup(page).getByRole("button", { name: "Add to calendar" }).click();
  await expect(popup(page).getByText(/^We couldn't tell if this was saved/)).toBeVisible();
  await page.keyboard.press("Escape");
  // A reload too: nothing this page remembered is needed.
  await open(page, "/calendar");
  await add(page);
  await expect(popup(page).getByLabel("Name")).toHaveValue("Journey: book fair");
  await popup(page).getByLabel("Name").fill("Journey: parent night");
  await popup(page).getByLabel("Day", { exact: true }).fill("2027-03-18");
  await popup(page).getByRole("button", { name: "Add to calendar" }).click();
  await expect(popup(page)).toBeHidden();
  await expect(page.getByRole("button", { name: /Journey: parent night/ })).toBeVisible();
  // The list under the month is one day's: the first one's.
  await page.getByRole("button", { name: /^Wednesday, March 17/ }).click();
  await expect(page.getByRole("button", { name: /Journey: book fair/ })).toBeVisible();
});

test("an event typed while the last one is still saving is a second event", async ({ as }) => {
  const page = await as("staff-math");
  await open(page, "/calendar");
  await add(page);
  await popup(page).getByLabel("Name").fill("Journey: slow one");
  await popup(page).getByLabel("Day", { exact: true }).fill("2027-03-19");
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/rpc/calendar/createPersonal", async (route) => {
    await held;
    return route.continue();
  });
  const save = popup(page).getByRole("button", { name: "Add to calendar" });
  await save.click();
  await page.keyboard.press("Escape");
  await add(page);
  await popup(page).getByLabel("Name").fill("Journey: next one");
  release();
  await expect(page.getByText("“Journey: slow one” was added to the calendar.")).toBeVisible();
  await expect(popup(page).getByLabel("Name")).toHaveValue("Journey: next one");
  await save.click();
  await expect(popup(page)).toBeHidden();
  await expect(page.getByRole("button", { name: /Journey: slow one/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Journey: next one/ })).toBeVisible();
});

test("the pop-up fits a small phone in Arabic, at large text and with a long word", async ({
  as,
}) => {
  const page = await as("staff-office", { language: "ar", phone: true });
  await page.setViewportSize({ width: 320, height: 640 });
  await open(page, "/calendar");
  await page.addStyleTag({ content: "html { font-size: 200% }" });
  await page.getByRole("button", { name: "أضف مناسبة", exact: true }).click();
  await popup(page)
    .getByLabel("الاسم")
    .fill("Journey-" + "unbroken".repeat(14));
  await popup(page).getByRole("button", { name: "صف واحد", exact: true }).click();
  await popup(page).getByRole("button", { name: "أكثر من يوم" }).click();
  await expect
    .poll(() =>
      popup(page).evaluate((el) => {
        const edge = el.getBoundingClientRect();
        const out = [...el.querySelectorAll("button, input, textarea")].filter((part) => {
          const box = part.getBoundingClientRect();
          return box.width > 0 && (box.left < edge.left - 1 || box.right > edge.right + 1);
        });
        return [
          ...out.map((b) => b.outerHTML.slice(0, 120)),
          el.scrollWidth > el.clientWidth ? "wide" : "",
        ]
          .filter(Boolean)
          .join();
      }),
    )
    .toBe("");
});
