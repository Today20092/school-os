import { readFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import * as z from "zod";
import { open, test, toast } from "./people.ts";

// An event over Calendar (issue 819). Each test makes its own events on a February day no other
// journey uses, so none depends on what else a shared list holds.

/** A call to the server as the person `page` is signed in as, to set the scene. */
async function call(page: Page, path: string, input: object = {}): Promise<unknown> {
  const response = await page.request.post(`/rpc/${path}`, {
    headers: { origin: new URL(page.url()).origin },
    data: { json: input },
  });
  expect(response.status(), await response.text()).toBe(200);
  return z.object({ json: z.unknown() }).parse(await response.json()).json;
}
const Saved = z.object({ id: z.string() });
const shared = async (page: Page, title: string, day: string, change: object = {}) =>
  Saved.parse(
    await call(page, "calendar/saveSchoolEvent", {
      title,
      kind: "event",
      startsAt: `${day}T17:00:00`,
      endsAt: `${day}T18:00:00`,
      allDay: false,
      audience: { scope: "school" },
      ...change,
    }),
  ).id;

/** The Agenda from `day`: every event is a row there, however many share a day. */
async function agenda(page: Page, day: string) {
  await open(page, `/calendar?date=${day}`);
  await page.getByRole("button", { name: "Agenda", exact: true }).click();
}
const row = (page: Page, title: string) => page.getByRole("main").getByText(title, { exact: true });
const popup = (page: Page) => page.getByRole("dialog");

test("the month grid and sidebar highlight the same date and share the school's today", async ({
  as,
}) => {
  const page = await as("staff-math");
  await page.clock.setFixedTime(new Date("2026-12-30T15:00:00Z"));
  await open(page, "/calendar");
  const month = page.getByRole("region", { name: "December 2026" });
  const sidebar = page.getByRole("complementary", { name: "Calendars" });
  const selected = month.getByRole("button", { name: /Selected date$/ });
  const today = month.locator('[aria-current="date"]');
  const sidebarToday = sidebar.locator("[data-today]");

  await expect(today).toHaveText("9");
  await expect(sidebarToday).toHaveText("9");
  await expect(selected).toHaveText("9");
  await sidebar.getByRole("button", { name: /December 19/ }).click();
  await expect(selected).toHaveText("19");
  await expect(sidebar.locator('[aria-selected="true"]')).toHaveText("19");
  await expect(today).toHaveText("9");

  await month.getByRole("button", { name: "Today", exact: true }).click();
  await expect(selected).toHaveText("9");
  await expect(sidebar.locator('[aria-selected="true"]')).toHaveText("9");

  // Pressing a day in the grid selects it too, and closing its list gives focus back to it.
  await month.getByRole("button", { name: /^Tuesday, December 15,/ }).click();
  await expect(popup(page).getByRole("heading", { name: /December 15/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(selected).toHaveText("15");
  await expect(selected).toBeFocused();
  await expect(sidebar.locator('[aria-selected="true"]')).toHaveText("15");
  await expect(today).toHaveText("9");

  // A grey day of the next month opens its list; the month and the selected day stay.
  await month.getByRole("button", { name: /^Friday, January 1,/ }).click();
  await expect(popup(page).getByRole("heading", { name: /January 1/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(popup(page)).toBeHidden();
  await expect(selected).toHaveText("15");
});

test("a parent on a phone goes to the next month and the day they tap stays selected", async ({
  as,
}) => {
  const page = await as("guardian-demo-1", { phone: true });
  await open(page, "/calendar");
  await page.getByRole("button", { name: "Month", exact: true }).click();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  const month = page.getByRole("region", { name: "January 2027" });
  const selected = month.getByRole("button", { name: /Selected date$/ });
  await expect(selected).toHaveText("1");

  await month.getByRole("button", { name: /^Wednesday, January 20,/ }).click();
  await popup(page).getByRole("button", { name: "Close" }).click();
  await expect(popup(page)).toBeHidden();
  await expect(selected).toHaveText("20");
});

test("a parent looks at an event over the calendar and saves it to their phone", async ({ as }) => {
  const office = await as("staff-office");
  await open(office, "/calendar");
  const title = "Journey: parent concert";
  const id = await shared(office, title, "2027-02-02");

  const page = await as("guardian-demo-1", { refused: 404 });
  await agenda(page, "2027-02-02");
  await row(page, title).click();
  await expect(page).toHaveURL(new RegExp(`event=${id}&date=2027-02-02`));
  await expect(popup(page).getByRole("heading", { name: title })).toBeVisible();
  await expect(popup(page).getByText("Tuesday, February 2, 5:00 – 6:00 PM")).toBeVisible();
  await expect(popup(page).getByText("in 8 weeks")).toBeVisible();
  await expect(popup(page).getByText("Whole school")).toBeVisible();
  await expect(popup(page).getByRole("button", { name: /^(Change|Delete)/ })).toHaveCount(0);

  const download = page.waitForEvent("download");
  await popup(page).getByRole("button", { name: "Save to my phone" }).click();
  const file = await readFile(await (await download).path(), "utf8");
  expect(file).toContain(`UID:${id}@`);
  // 5 PM in New York.
  expect(file).toContain("DTSTART:20270202T220000Z");

  // Escape and Back both leave the calendar where it was, on the event that was pressed.
  await page.keyboard.press("Escape");
  await expect(popup(page)).toBeHidden();
  await expect(page).toHaveURL(/\/calendar\?date=2027-02-02$|\/calendar$/);
  await expect(page.getByRole("button", { name: new RegExp(title) })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(popup(page).getByRole("heading", { name: title })).toBeVisible();
  await page.goBack();
  await expect(popup(page)).toBeHidden();
  await expect(row(page, title)).toBeVisible();

  // A reload keeps the event over the same calendar, and the close button goes back to it.
  await row(page, title).click();
  await page.reload();
  await expect(popup(page).getByRole("heading", { name: title })).toBeVisible();
  await popup(page).getByRole("button", { name: "Close" }).click();
  await expect(row(page, title)).toBeVisible();
  // Nothing was pressed after the reload, so focus goes to the range's name, not the page's body.
  await expect(page.locator("#calendar-range")).toBeFocused();

  // One they may not see is answered like one that isn't there.
  const theirs = z
    .array(z.object({ id: z.string() }))
    .parse(await call(page, "calendar/sections"))
    .map((s) => s.id);
  const other = z
    .array(z.object({ id: z.string() }))
    .parse(await call(office, "core/sections"))
    .find((s) => !theirs.includes(s.id))?.id;
  const hidden = await shared(office, "Journey: another class trip", "2027-02-02", {
    audience: { scope: "section", sectionId: other },
  });
  for (const unknown of [hidden, "event-never"]) {
    await page.goto(`/calendar?event=${unknown}&date=2027-02-02`);
    await expect(popup(page).getByRole("alert")).toHaveText(
      "This event isn't here. It may have been deleted, or you don't have access to it.",
    );
  }
});

test("a student changes their own event, deletes it and brings it back", async ({ as }) => {
  const page = await as("student-demo-10");
  await open(page, "/calendar");
  await call(page, "calendar/createPersonal", {
    title: "Journey: study",
    date: "2027-02-03",
    time: "16:00",
  });
  await agenda(page, "2027-02-03");
  await row(page, "Journey: study").click();
  await expect(popup(page).getByText("Only you")).toBeVisible();

  await popup(page).getByRole("button", { name: "Change" }).click();
  await expect(popup(page)).toHaveCount(1);
  await popup(page).getByLabel("Name").fill("Journey: study fractions");
  // Leaving loses nothing.
  await page.keyboard.press("Escape");
  await expect(popup(page)).toBeHidden();
  await row(page, "Journey: study").click();
  await popup(page).getByRole("button", { name: "Change" }).click();
  await expect(popup(page).getByLabel("Name")).toHaveValue("Journey: study fractions");
  await popup(page).getByRole("button", { name: "Save changes" }).click();
  await expect(
    popup(page).getByRole("heading", { name: "Journey: study fractions" }),
  ).toBeVisible();

  await popup(page).getByRole("button", { name: "Delete", exact: true }).click();
  await expect(popup(page)).toBeHidden();
  await expect(page.getByText("Deleted “Journey: study fractions”.")).toBeVisible();
  await expect(row(page, "Journey: study fractions")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Undo" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(toast(page, "“Journey: study fractions” is back.")).toBeVisible();
  await row(page, "Journey: study fractions").click();
  await expect(
    popup(page).getByRole("heading", { name: "Journey: study fractions" }),
  ).toBeVisible();
});

test("a teacher sees a test's class and what else the grade has that day", async ({ as }) => {
  const office = await as("staff-office");
  await open(office, "/calendar");
  const Sections = z.array(z.object({ id: z.string(), gradeLevel: z.number() }));
  const page = await as("staff-math");
  await open(page, "/calendar");
  const mine = Sections.parse(await call(page, "calendar/sections"))[0];
  const theirs = Sections.parse(await call(page, "calendar/otherSections")).find(
    (s) => s.gradeLevel === mine?.gradeLevel,
  );
  const exam = (title: string, sectionId: string | undefined) =>
    shared(office, title, "2027-02-04", {
      kind: "exam",
      audience: { scope: "section", sectionId },
    });
  await exam("Journey: my test", mine?.id);
  await exam("Journey: their test", theirs?.id);

  await agenda(page, "2027-02-04");
  await row(page, "Journey: my test").click();
  await expect(
    popup(page).getByRole("heading", { name: `Grade ${mine?.gradeLevel} also has this day` }),
  ).toBeVisible();
  await expect(popup(page).getByRole("listitem")).toContainText(["Journey: their test"]);
  await expect(popup(page).getByRole("button", { name: /^(Change|Delete)/ })).toHaveCount(0);
  await popup(page).getByRole("link", { name: "Open the class" }).click();
  await expect(page).toHaveURL(new RegExp(`/classes/${mine?.id}$`));
  // Back comes back to the event over the calendar.
  await page.goBack();
  await expect(popup(page).getByRole("heading", { name: "Journey: my test" })).toBeVisible();
});

test("the office changes a shared event without losing another change, and deletes it", async ({
  as,
}) => {
  const page = await as("staff-office", { refused: 400 });
  await open(page, "/calendar");
  const id = await shared(page, "Journey: book fair", "2027-02-05");
  await open(page, "/calendar?date=2027-02-05");
  await expect(page.getByRole("heading", { name: "February 2027" })).toBeVisible();
  await page.getByRole("button", { name: /Journey: book fair/ }).click();
  await popup(page).getByRole("button", { name: "Change" }).click();
  await popup(page).getByLabel("Name").fill("Journey: book fair and bake sale");

  // The principal changes it meanwhile.
  const principal = await as("staff-principal");
  await open(principal, "/calendar");
  await shared(principal, "Journey: book fair moved", "2027-02-05", { id });
  await popup(page).getByRole("button", { name: "Save changes" }).click();
  await expect(popup(page).getByRole("group", { name: /changed/i })).toBeVisible();
  await expect(popup(page).getByLabel("Name")).toHaveValue("Journey: book fair and bake sale");
  await popup(page).getByRole("button", { name: "Save mine" }).click();
  await expect(
    popup(page).getByRole("heading", { name: "Journey: book fair and bake sale" }),
  ).toBeVisible();

  await popup(page).getByRole("button", { name: "Delete for everyone" }).click();
  await expect(popup(page)).toBeHidden();
  await expect(page.getByRole("heading", { name: "February 2027" })).toBeVisible();
  await expect(
    page.getByText("Deleted “Journey: book fair and bake sale” for everyone."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /Journey: book fair/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(
    page.getByRole("button", { name: /Journey: book fair and bake sale/ }),
  ).toBeVisible();
});

test("an event fills a small phone in Arabic", async ({ as }) => {
  const office = await as("staff-office");
  await open(office, "/calendar");
  const id = await shared(office, "Journey: phone picnic", "2027-02-06");
  const page = await as("guardian-demo-1", { phone: true, language: "ar" });
  await page.setViewportSize({ width: 320, height: 640 });
  await open(page, `/calendar?event=${id}&date=2027-02-06`);
  const shown = popup(page);
  await expect(shown.getByRole("button", { name: "احفظ في هاتفي" })).toBeVisible();
  await expect(shown.getByText("المدرسة كلها")).toBeVisible();
  const box = await shown.boundingBox();
  expect(box).toMatchObject({ x: 0, y: 0, width: 320, height: 640 });
  expect(await shown.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await shown.getByRole("button", { name: "إغلاق" }).click();
  await expect(shown).toBeHidden();
  await expect(page).toHaveURL(/\/calendar$/);
});

/** Lets 31 seconds pass and comes back to the tab, which fetches what is on screen again. */
async function comeBack(page: Page) {
  await page.clock.fastForward(31_000);
  const again = page.waitForResponse((r) => r.url().endsWith("/rpc/calendar/event"));
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await again;
}

test("a change made meanwhile is asked about, even after the open event was fetched again", async ({
  as,
}) => {
  const page = await as("staff-office", { refused: 400 });
  await page.clock.install();
  await open(page, "/calendar");
  const id = await shared(page, "Journey: fun run", "2027-02-09");
  const own = Saved.parse(
    await call(page, "calendar/createPersonal", { title: "Journey: call", date: "2027-02-09" }),
  ).id;
  const elsewhere = {
    [id]: () => shared(page, "Journey: fun run moved", "2027-02-09", { id }),
    [own]: () =>
      call(page, "calendar/updatePersonal", {
        id: own,
        title: "Journey: call moved",
        date: "2027-02-09",
      }),
  };
  for (const [event, change] of Object.entries(elsewhere)) {
    await open(page, `/calendar?event=${event}&date=2027-02-09`);
    await popup(page).getByRole("button", { name: "Change" }).click();
    await change();
    await comeBack(page);
    await popup(page).getByLabel("Name").fill("Journey: typed here");
    await popup(page).getByRole("button", { name: "Save changes" }).click();
    await expect(popup(page).getByRole("group", { name: /changed/i })).toBeVisible();
    await popup(page).getByRole("button", { name: "load the other version" }).click();
    await expect(popup(page).getByLabel("Name")).toHaveValue(/ moved$/);
  }
});

test("what was typed stays when the event is deleted meanwhile", async ({ as }) => {
  const page = await as("staff-office", { refused: 404 });
  await page.clock.install();
  await open(page, "/calendar");
  const id = await shared(page, "Journey: car wash", "2027-02-10");
  await open(page, `/calendar?event=${id}&date=2027-02-10`);
  await popup(page).getByRole("button", { name: "Change" }).click();
  await popup(page).getByLabel("Name").fill("Journey: car wash at noon");
  await call(page, "calendar/deleteEvent", { id });
  await comeBack(page);
  await popup(page).getByRole("button", { name: "Save changes" }).click();
  await expect(popup(page).getByText(/^This was deleted while you were editing/)).toBeVisible();
  await expect(popup(page).getByLabel("Name")).toHaveValue("Journey: car wash at noon");
});

test("a delete answered after the pop-up is closed still offers Undo, or says it failed", async ({
  as,
}) => {
  const page = await as("staff-office", { refused: 500 });
  await open(page, "/calendar");
  const Sections = z.array(z.object({ id: z.string() }));
  const sectionId = Sections.parse(await call(page, "core/sections"))[0]?.id;
  await shared(page, "Journey: slow fair", "2027-02-11", {
    audience: { scope: "section", sectionId },
  });
  await shared(page, "Journey: other fair", "2027-02-11");
  await agenda(page, "2027-02-11");
  let answer: (fail: boolean) => void = () => {};
  await page.route("**/rpc/calendar/deleteEvent", async (route) => {
    const fail = await new Promise<boolean>((resolve) => {
      answer = resolve;
      held();
    });
    await (fail ? route.fulfill({ status: 500, body: "{}" }) : route.continue());
  });
  // Set anew by each press. The browser's own request event can come before the route has this delete's
  // `answer`, and then the test would answer the one before it (issue 998).
  let held = () => {};
  const press = async () => {
    await row(page, "Journey: slow fair").click();
    const sent = new Promise<void>((resolve) => (held = resolve));
    await popup(page).getByRole("button", { name: "Delete for everyone" }).click();
    await sent;
  };
  const deleteAndLeave = async () => {
    await press();
    await page.keyboard.press("Escape");
    await expect(popup(page)).toBeHidden();
  };
  await deleteAndLeave();
  answer(true);
  await expect(page.getByText("“Journey: slow fair” was not deleted. Try again.")).toBeVisible();
  await deleteAndLeave();
  answer(false);
  await expect(page.getByText("Deleted “Journey: slow fair” for everyone.")).toBeVisible();
  const undo = page.getByRole("button", { name: "Undo" });
  await expect(undo).toBeFocused();
  await undo.click();
  await expect(row(page, "Journey: slow fair")).toBeVisible();

  // Answered while the pop-up waits for it: the pop-up closes and Undo takes focus.
  await press();
  answer(false);
  await expect(undo).toBeFocused();
  await undo.click();

  // Answered while another event is being changed: typing there goes on.
  await deleteAndLeave();
  await row(page, "Journey: other fair").click();
  await popup(page).getByRole("button", { name: "Change" }).click();
  const title = popup(page).getByLabel("Name");
  await title.fill("Journey: typing");
  answer(false);
  await expect(page.getByText("Deleted “Journey: slow fair” for everyone.")).toBeVisible();
  // Past the moment Undo would take focus.
  await page.waitForTimeout(500);
  await expect(title).toBeFocused();
  await page.keyboard.press("Escape");
  await undo.click();

  // Answered after leaving Calendar: the person stays where they went.
  await press();
  await popup(page).getByRole("link", { name: "Open the class" }).click();
  await expect(page).toHaveURL(/\/classes\//);
  const answered = page.waitForResponse("**/rpc/calendar/deleteEvent");
  answer(false);
  await answered;
  await page.waitForTimeout(500);
  await expect(page).toHaveURL(/\/classes\//);
});

/** Every button is inside the pop-up, and nothing in it scrolls sideways. */
async function expectFits(page: Page) {
  await expect
    .poll(() =>
      popup(page).evaluate((el) => {
        const edge = el.getBoundingClientRect();
        const out = [...el.querySelectorAll("button")].filter((button) => {
          const box = button.getBoundingClientRect();
          return box.left < edge.left - 1 || box.right > edge.right + 1;
        });
        return [...out.map((b) => b.textContent), el.scrollWidth > el.clientWidth ? "wide" : ""]
          .filter(Boolean)
          .join();
      }),
    )
    .toBe("");
}

test("an event's buttons and long words stay inside the pop-up, at any size", async ({ as }) => {
  const office = await as("staff-office");
  await open(office, "/calendar");
  const Sections = z.array(z.object({ id: z.string(), gradeLevel: z.number() }));
  const page = await as("staff-math");
  await open(page, "/calendar");
  const mine = Sections.parse(await call(page, "calendar/sections"))[0];
  const long = "Journey-" + "unbroken".repeat(14);
  const exam = { kind: "exam", audience: { scope: "section", sectionId: mine?.id } };
  const night = await shared(office, `${long}-night`, "2027-02-12", {
    ...exam,
    startsAt: "2027-02-12T20:00:00",
    endsAt: "2027-02-13T06:00:00",
  });
  await shared(office, long, "2027-02-12", exam);
  for (const [who, language] of [
    ["staff-office", "en"],
    ["staff-office", "ar"],
    ["staff-math", "en"],
  ] as const) {
    const viewer = await as(who, { language });
    for (const [width, text] of [
      [1280, 100],
      [1280, 200],
      [320, 100],
      [320, 200],
    ] as const) {
      await viewer.setViewportSize({ width, height: 800 });
      await open(viewer, `/calendar?event=${night}&date=2027-02-12`);
      await viewer.addStyleTag({ content: `html { font-size: ${text}% }` });
      await expect(popup(viewer).locator("time")).toBeVisible();
      if (language === "en")
        await expect(popup(viewer).locator("time")).toHaveText(
          "Friday, February 12, 8:00 PM – Saturday, February 13, 6:00 AM",
        );
      await expectFits(viewer);
    }
  }
});
