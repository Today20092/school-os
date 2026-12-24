import { expect, test, type Locator, type Page } from "@playwright/test";
import * as z from "zod";
import { signIn } from "./sign-in.ts";

// The weekly memo (issues 481 and 856) across the roles that write, review and read it.

// The toast and the screen-reader announcer both show the text; strict mode needs just the toast.
const toast = (page: Page, text: string | RegExp) =>
  page.getByRole("region", { name: "Notifications" }).getByText(text);

const student = "Abdur-Rahman"; // grade 7, the parent's child
const parent = "Nadia";
const teacher = "Sara";
const principal = "Khadija";
const office = "Dina";

// One after the other: they change who may add and when the school's memo goes out.
test.describe.configure({ mode: "serial", timeout: 180_000 });

/** Loads the app once as `viewer`; later switches go through the account menu. */
async function start(page: Page, viewer: string) {
  await signIn(page, viewer);
  await page.goto("/");
  await settled(page);
}

/** Picks `option` in the dialog's select named `label`. */
async function choose(page: Page, dialog: Locator, label: string, option: string) {
  await dialog.getByRole("combobox", { name: label, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

/** Waits for the page heading and for every skeleton to go. */
async function settled(page: Page) {
  await expect(page.getByRole("main").getByRole("heading").first()).toBeVisible();
  await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0);
}

/** Moves to `path` inside the app, as a link would, without reloading it. */
async function go(page: Page, path: string) {
  await page.evaluate((to) => {
    history.pushState(history.state, "", to);
    dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
  }, path);
  await expect(page).toHaveURL((url) => `${url.pathname}${url.search}` === path);
  await settled(page);
}

/** Switches View as to the person whose given name starts the menu entry, as a person would. */
async function viewAs(page: Page, givenName: string) {
  const account = page
    .locator('[data-sidebar="footer"], [data-slot="sidebar-footer"]')
    .getByRole("button")
    .last();
  await account.click();
  await page.getByRole("menuitemradio", { name: new RegExp(`^${givenName}\\b`) }).click();
  // The switch lands once the menu has closed; the account button then names the new person.
  await expect(account).toContainText(givenName);
  await expect(page).toHaveURL((url) => url.pathname === "/" && url.search === "");
  await settled(page);
}

test("weekly memo: any teacher adds an item, the checker sends it back, the teacher fixes it from Home, it goes out and a parent reads it @staffing", async ({
  page,
  browser,
}) => {
  const heading = "Journey: library books";
  const week = "/memo?week=2027-05-03";
  const main = page.getByRole("main");
  const card = main.getByRole("listitem").filter({ hasText: heading });
  const row = (name: string | RegExp) => main.getByRole("link", { name });
  await start(page, "staff-math");
  // The fake school starts with one of Sara's sent back.
  await expect(row(/Sent back: Bring in a clean jar/)).toBeVisible();

  await go(page, week);
  const adding = page.getByRole("dialog", { name: "Add to the memo" });
  const open = page.getByRole("button", { name: "Add to the memo" });
  await open.click();
  await adding.getByLabel("Heading").fill(heading);
  // Neither Escape nor a stray click loses what was typed.
  await page.keyboard.press("Escape");
  await expect(adding).toHaveCount(0);
  await open.click();
  await expect(adding.getByLabel("Heading")).toHaveValue(heading);
  await adding.getByLabel("Text").fill("Bring them back.");
  await page.mouse.click(5, 5);
  await expect(adding).toHaveCount(0);
  await open.click();
  await expect(adding.getByLabel("Text")).toHaveValue("Bring them back.");
  await adding.getByRole("button", { name: "Send for review" }).click();
  await expect(toast(page, "Sent for review.")).toBeVisible();
  await expect(card).toContainText("Waiting to be checked");

  await viewAs(page, principal);
  await expect(row(/memo items to check/)).toBeVisible();
  await go(page, week);
  // The writer corrects the text while the checker changes the heading: both changes are kept.
  await card.getByRole("button", { name: "Change" }).click();
  const checking = page.getByRole("dialog", { name: "Change this item" });
  await expect(checking.getByLabel("Text")).toHaveValue("Bring them back.");
  await checking.getByLabel("Heading").fill(`${heading} today`);
  const other = await browser.newContext();
  const theirs = await other.newPage();
  await start(theirs, "staff-math");
  await go(theirs, week);
  await theirs
    .getByRole("main")
    .getByRole("listitem")
    .filter({ hasText: heading })
    .getByRole("button", { name: "Change" })
    .click();
  const correcting = theirs.getByRole("dialog", { name: "Change this item" });
  await correcting.getByLabel("Text").fill("Bring them back to the library.");
  await choose(theirs, correcting, "Date", "A day");
  await correcting.getByLabel("Day", { exact: true }).fill("2027-05-28");
  await correcting.getByRole("button", { name: "Save" }).click();
  await expect(correcting).toHaveCount(0);
  await other.close();
  // A date chosen and taken off again is no change: theirs stays.
  await choose(page, checking, "Date", "A day");
  await checking.getByLabel("Day", { exact: true }).fill("2027-05-27");
  await choose(page, checking, "Date", "No date");
  await checking.getByRole("button", { name: "Save" }).click();
  await expect(checking.getByRole("status")).toContainText("This changed after you started.");
  await expect(checking.getByLabel("Text")).toHaveValue("Bring them back to the library.");
  await expect(checking.getByLabel("Heading")).toHaveValue(`${heading} today`);
  await expect(checking.getByLabel("Day", { exact: true })).toHaveValue("2027-05-28");
  // Typing after the refused save goes in whole: focus doesn't jump back to the notice.
  await checking.getByLabel("Heading").press("End");
  await checking.getByLabel("Heading").pressSequentially(" now");
  await expect(checking.getByLabel("Heading")).toHaveValue(`${heading} today now`);
  const text = await checking.getByLabel("Heading").inputValue();
  await checking.getByLabel("Heading").fill("");
  await checking.getByRole("button", { name: "Save" }).click();
  await expect(checking.getByLabel("Heading")).toBeFocused();
  await checking.getByLabel("Heading").pressSequentially(text);
  await expect(checking.getByLabel("Heading")).toHaveValue(text);
  await checking.getByRole("button", { name: "Save" }).click();
  await expect(checking).toHaveCount(0);
  await expect(card).toContainText("to the library");
  await card.getByRole("button", { name: "Send back" }).click();
  const back = page.getByRole("dialog", { name: /^Send back to / });
  await back.getByLabel("What should change?").fill("Say by when.");
  await back.getByRole("button", { name: "Send back" }).click();
  await expect(toast(page, "Sent back.")).toBeVisible();

  await viewAs(page, teacher);
  await row(new RegExp(`Sent back: ${heading}`)).click();
  await settled(page);
  await expect(needsChange(page).getByRole("listitem").filter({ hasText: heading })).toContainText(
    "Say by when.",
  );
  await card.getByRole("button", { name: "Change" }).click();
  const fixing = page.getByRole("dialog", { name: "Change this item" });
  await fixing.getByLabel("Text").fill("Bring them back by Friday.");
  await fixing.getByRole("button", { name: "Save" }).click();
  await expect(fixing).toHaveCount(0);
  await expect(card).toContainText("Waiting to be checked");
  await go(page, "/");
  await expect(row(new RegExp(`Sent back: ${heading}`))).toHaveCount(0);

  // Checker: puts it in, takes that back from the keyboard, puts it in again and sends.
  await viewAs(page, principal);
  await go(page, week);
  await card.getByRole("button", { name: "Put it in" }).click();
  await expect(card).toContainText("Going out");
  await card.getByRole("button", { name: "Undo" }).press("Enter");
  await expect(toast(page, "Undone.")).toBeVisible();
  await expect(card).toContainText("Waiting to be checked");
  await card.getByRole("button", { name: "Put it in" }).click();
  await page.getByRole("button", { name: "Send it now" }).click();
  const sending = page.getByRole("dialog", { name: "Send the memo now?" });
  await sending.getByRole("button", { name: "Send it now" }).click();
  await expect(toast(page, "The memo is out.")).toBeVisible();
  await expect(main.getByRole("button", { name: "Undo" })).toHaveCount(0);

  await viewAs(page, parent);
  await go(page, week);
  await expect(main.getByRole("article").filter({ hasText: heading })).toContainText("by Friday");
});

test("weekly memo: a writer and a checker remove items, and undo removing and moving @staffing", async ({
  page,
}) => {
  const heading = "Journey: lost property";
  const week = "/memo?week=2027-05-10";
  const main = page.getByRole("main");
  const card = main.getByRole("listitem").filter({ hasText: heading });
  const gone = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "Removed or moved" }) })
    .getByRole("listitem")
    .filter({ hasText: heading });
  await start(page, "staff-math");
  await go(page, week);
  await page.getByRole("button", { name: "Add to the memo" }).click();
  const adding = page.getByRole("dialog", { name: "Add to the memo" });
  await adding.getByLabel("Heading").fill(heading);
  await adding.getByLabel("Text").fill("By the front door.");
  await adding.getByRole("button", { name: "Send for review" }).click();
  await expect(adding).toHaveCount(0);

  // The writer takes it out, and puts it back.
  await card.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(gone).toContainText("Removed");
  await gone.getByRole("button", { name: "Undo" }).click();
  await expect(toast(page, "Undone.")).toBeVisible();
  await expect(card).toContainText("Waiting to be checked");
  await expect(gone).toHaveCount(0);

  // The checker removes it and puts it back, then moves it on and takes that back.
  await viewAs(page, principal);
  await go(page, week);
  await card.getByRole("button", { name: "Remove", exact: true }).click();
  await gone.getByRole("button", { name: "Undo" }).click();
  await expect(gone).toHaveCount(0);
  await card.getByRole("button", { name: "Move to next week" }).click();
  await expect(gone).toContainText("In the memo for the week of Monday, May 17.");
  await gone.getByRole("button", { name: "Undo" }).click();
  await expect(gone).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Put it in" })).toBeVisible();
  await card.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(gone).toContainText("Removed");
  await viewAs(page, teacher);
  await go(page, week);
  // Its writer is told, and can't put it back.
  const taken = main.getByRole("listitem").filter({ hasText: heading });
  await expect(taken).toContainText("Removed");
  await expect(taken.getByRole("button")).toHaveCount(0);
});

test("weekly memo: a school limits adding to the people it chose @staffing", async ({ page }) => {
  await start(page, "staff-principal");
  const call = async (path: string, json: object) => {
    const response = await page.request.post(`/rpc/${path}`, {
      headers: { origin: new URL(page.url()).origin },
      data: { json },
    });
    expect(response.status(), await response.text()).toBe(200);
    return z.object({ json: z.unknown() }).parse(await response.json()).json;
  };
  const role = z.object({ id: z.string() }).parse(
    await call("core/saveRole", {
      name: "Journey chosen writer",
      abilities: ["contributeToMemo"],
      confirmed: true,
    }),
  );
  await call("core/giveRole", {
    roleId: role.id,
    personId: "staff-office",
    scope: { kind: "school" },
  });
  const open = page.getByRole("button", { name: "Add to the memo" });
  const limit = async (checked: boolean) => {
    await go(page, "/school-settings");
    const all = page.getByLabel("All staff can add items");
    await all.click();
    await expect(all).toBeChecked({ checked });
  };
  await limit(false);
  await viewAs(page, teacher);
  await go(page, "/memo");
  await expect(open).toHaveCount(0);
  await viewAs(page, office);
  await go(page, "/memo");
  await expect(open).toBeVisible();
  await viewAs(page, principal);
  await limit(true);
  await viewAs(page, teacher);
  await go(page, "/memo");
  await expect(open).toBeVisible();
});

test("weekly memo: a contributor adds parts, the principal sends one back, approves, publishes and corrects, a parent and a student see only theirs, and buttons open their pages @staffing", async ({
  page,
}) => {
  const forFamilies = "Journey: grade 7 uniforms";
  const forStudents = "Journey: grade 7 reading survey";
  const forStaff = "Journey: exam proctoring rota";
  const forConferences = "Journey: conference times";
  const forCalendar = "Journey: report cards";
  const january = "Journey: January report day";
  const forGrade2 = "Journey: grade 2 library day";
  await start(page, "staff-principal");
  // Set up: a school-wide event in a later month than the memo's.
  const added = await page.request.post("/rpc/calendar/saveSchoolEvent", {
    headers: { origin: new URL(page.url()).origin },
    data: {
      json: {
        title: january,
        kind: "event",
        startsAt: "2027-01-20T23:00:00",
        endsAt: "2027-01-20T23:30:00",
        allDay: false,
        audience: { scope: "school" },
      },
    },
  });
  expect(added.status(), await added.text()).toBe(200);

  // A part linked to a grade's event from before the memo's week still warns when it is for more.
  const post = async (path: string, json: object) => {
    const response = await page.request.post(`/rpc/${path}`, {
      headers: { origin: new URL(page.url()).origin },
      data: { json },
    });
    expect(response.status(), await response.text()).toBe(200);
    return z.object({ json: z.object({ id: z.string() }) }).parse(await response.json()).json.id;
  };
  const eventId = await post("calendar/saveSchoolEvent", {
    title: "Journey: grade 7 museum trip",
    kind: "event",
    startsAt: "2026-11-10T09:00:00",
    endsAt: "2026-11-10T12:00:00",
    allDay: false,
    audience: { scope: "grade", gradeLevel: 7 },
  });
  await post("memo/add", {
    weekOf: "2027-03-01",
    heading: "Journey: museum thank-you",
    body: "Thank you, drivers.",
    audience: { scope: "school", to: "both" },
    when: { kind: "event", eventId },
  });
  await go(page, "/memo?week=2027-03-01");
  await page
    .getByRole("listitem")
    .filter({ hasText: "Journey: museum thank-you" })
    .getByRole("button", { name: "Change" })
    .click();
  const widened = page.getByRole("dialog", { name: "Change this item" });
  await expect(widened.getByText(/Some readers can’t see this event/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(widened).toHaveCount(0);

  // Principal: lets a new staff member contribute to the memo (beyond the usual limits, so "Save anyway").
  await go(page, "/permissions");
  await page.getByRole("button", { name: "New role" }).click();
  const editor = page.getByRole("dialog", { name: "New role" });
  await editor.getByLabel("Role name").fill("Journey memo contributor");
  await editor.getByLabel("Add items to the weekly memo").check();
  await editor.getByRole("button", { name: "Save anyway" }).click();
  await expect(editor).toHaveCount(0);
  await page.getByRole("button", { name: "Give a role to Yusuf Nasser" }).click();
  const giving = page.getByRole("dialog", { name: "Give a role to Yusuf Nasser" });
  await giving.getByRole("combobox", { name: "Role" }).click();
  await page.getByRole("option", { name: "Journey memo contributor" }).click();
  await giving.getByRole("button", { name: "Give a role" }).click();
  await expect(giving).toHaveCount(0);

  // Contributor: a dated part for grade 7 parents, one for its students, one for staff; all wait.
  await viewAs(page, "Yusuf");
  await go(page, "/memo");
  for (const [heading, audience, readers, button, day] of [
    [forFamilies, "Grade 7", "Parents only", "Order lunch", "2026-12-11"],
    [forStudents, "Grade 7", "Students only", "Answer the survey", undefined],
    [forStaff, "All staff", undefined, undefined, undefined],
    [forGrade2, "Grade 2", "Parents only", undefined, undefined],
    [forConferences, "Whole school", "Parents only", "Pick your times", undefined],
  ] as const) {
    await page.getByRole("button", { name: "Add to the memo" }).click();
    const item = page.getByRole("dialog", { name: "Add to the memo" });
    await item.getByLabel("Heading").fill(heading);
    await item.getByLabel("Text").fill("Details in the office.");
    await item.getByRole("combobox", { name: "For" }).click();
    await page.getByRole("option", { name: audience, exact: true }).click();
    if (readers) await choose(page, item, "Who reads it", readers);
    if (button) await choose(page, item, "Button", button);
    if (day) {
      await choose(page, item, "Date", "A day");
      await item.getByLabel("Day", { exact: true }).fill(day);
    }
    await item.getByRole("button", { name: "Send for review" }).click();
    await expect(toast(page, "Sent for review.").first()).toBeVisible();
    await expect(item).toHaveCount(0);
  }

  // Principal: sends the staff item back with a note.
  const note = "Add the room numbers.";
  await viewAs(page, principal);
  await go(page, "/memo");
  await page
    .getByRole("listitem")
    .filter({ hasText: forStaff })
    .getByRole("button", { name: "Send back" })
    .click();
  const sendBack = page.getByRole("dialog", { name: "Send back to Yusuf Nasser" });
  await sendBack.getByLabel("What should change?").fill(note);
  await sendBack.getByRole("button", { name: "Send back" }).click();
  await expect(toast(page, "Sent back.")).toBeVisible();

  // Contributor: reads the note, changes the item and sends it again.
  await viewAs(page, "Yusuf");
  await go(page, "/memo");
  const returned = page.getByRole("listitem").filter({ hasText: forStaff });
  await expect(returned.getByText(note)).toBeVisible();
  await returned.getByRole("button", { name: "Change" }).click();
  const fixing = page.getByRole("dialog", { name: "Change this item" });
  await fixing.getByLabel("Text").fill("Rooms 4 and 5. Details in the office.");
  await fixing.getByRole("button", { name: "Save" }).click();
  await expect(toast(page, "Saved.")).toBeVisible();
  await expect(returned.getByText("Waiting to be checked")).toBeVisible();

  // Principal: approves all five and publishes.
  await viewAs(page, principal);
  await go(page, "/memo");
  for (const heading of [forFamilies, forStudents, forStaff, forConferences, forGrade2]) {
    await page
      .getByRole("listitem")
      .filter({ hasText: heading })
      .getByRole("button", { name: "Put it in" })
      .click();
    await expect(toast(page, "It’s in the memo.").first()).toBeVisible();
  }
  // Principal: adds an item of her own and moves it to next week, so it stays out of this memo.
  const later = "Journey: trip forms";
  await page.getByRole("button", { name: "Add to the memo" }).click();
  const own = page.getByRole("dialog", { name: "Add to the memo" });
  await own.getByLabel("Heading").fill(later);
  await own.getByLabel("Text").fill("Due next Friday.");
  // A part may show a calendar event's own day instead of one typed here.
  await choose(page, own, "Date", "A calendar event");
  await own.getByRole("combobox", { name: "Event" }).click();
  await page.getByRole("option", { name: january }).click();
  await own.getByRole("button", { name: "Save" }).click();
  await expect(toast(page, "Added to the memo.")).toBeVisible();
  await page
    .getByRole("listitem")
    .filter({ hasText: later })
    .getByRole("button", { name: "Move to next week" })
    .click();
  await expect(toast(page, /^Moved to the memo for the week of /)).toBeVisible();
  await page.getByRole("button", { name: "Next week", exact: true }).click();
  await expect(page.getByRole("listitem").filter({ hasText: later })).toBeVisible();
  await page.getByRole("button", { name: "Previous week", exact: true }).click();
  await settled(page);
  await expect(
    page.getByRole("region", { name: "Ready to send" }).getByRole("listitem").filter({
      hasText: later,
    }),
  ).toHaveCount(0);
  // And one that shows the January event's day, with a button to it on the calendar.
  await page.getByRole("button", { name: "Add to the memo" }).click();
  await own.getByLabel("Heading").fill(forCalendar);
  await own.getByLabel("Text").fill("See the calendar.");
  await choose(page, own, "Date", "A calendar event");
  await own.getByRole("combobox", { name: "Event" }).click();
  await page.getByRole("option", { name: january }).click();
  await choose(page, own, "Button", "Open the calendar");
  await own.getByRole("button", { name: "Save" }).click();
  await expect(own).toHaveCount(0);

  // Printed before publishing, the reviewer's paper carries no item still under review.
  await stubPrint(page);
  await page.getByRole("button", { name: "Print" }).click();
  await expect(page.locator("body[data-printed]")).toHaveCount(1);
  await page.emulateMedia({ media: "print" });
  await expect(page.locator("[data-print-report]")).toBeAttached();
  await expect(page.locator("[data-print-report]")).not.toContainText(forFamilies);
  await expect(page.locator("[data-print-report]")).not.toContainText(forStaff);
  await page.emulateMedia({ media: "screen" });
  // Sending asks first and says who gets it; afterwards there is nothing left to send.
  await page.getByRole("button", { name: "Send it now" }).click();
  const sending = page.getByRole("dialog", { name: "Send the memo now?" });
  await expect(sending).toContainText(/7 items will go to \d+ parents/);
  await sending.getByRole("button", { name: "Send it now" }).click();
  await expect(toast(page, "The memo is out.")).toBeVisible();
  await expect(page.getByText(/^Sent \w+day,/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Send it now" })).toHaveCount(0);

  // A parent with children in grades 2 and 7: their parts, and neither staff's nor students'.
  await viewAs(page, parent);
  await go(page, "/memo");
  await expect(page.getByRole("main").getByText(forFamilies)).toBeVisible();
  await expect(page.getByRole("main").getByText(forStaff)).toHaveCount(0);
  await expect(page.getByRole("main").getByText(forStudents)).toHaveCount(0);
  await expect(page.getByRole("main").getByText(/Changed/)).toHaveCount(0);
  const uniforms = page.getByRole("article").filter({ hasText: forFamilies });
  await expect(page.getByRole("heading", { name: "Dates" })).toBeVisible();
  await expect(uniforms).toContainText("Friday, December 11");
  // Each grade's part says which child it is about; a whole-school part says nothing.
  await expect(uniforms.getByText("Grade 7", { exact: true })).toBeVisible();
  const library = page.getByRole("article").filter({ hasText: forGrade2 });
  await expect(library.getByText("Grade 2", { exact: true })).toBeVisible();
  const everyone = page.getByRole("article").filter({ hasText: forConferences });
  await expect(everyone).not.toContainText(/Grade|All parents|families/);
  await expect(uniforms).not.toContainText("parents");
  await uniforms.getByRole("link", { name: "Order lunch" }).click();
  await expect(page).toHaveURL(/\/lunch$/);
  await settled(page);
  await go(page, "/memo");
  await page
    .getByRole("article")
    .filter({ hasText: forConferences })
    .getByRole("link", { name: "Pick your times" })
    .click();
  await expect(page).toHaveURL(/\/conferences$/);
  await settled(page);

  // A teacher: the button opens the January event on the calendar, though today is in December.
  await viewAs(page, teacher);
  await go(page, "/memo");
  await page
    .getByRole("article")
    .filter({ hasText: forCalendar })
    .getByRole("link", { name: "Open the calendar" })
    .click();
  await expect(page).toHaveURL(/date=2027-01-20/);
  await expect(page.getByRole("dialog").getByText(january)).toBeVisible();
  await page.keyboard.press("Escape");

  // The student: their own part, under Good to know, and its button opens the surveys.
  await viewAs(page, student);
  await go(page, "/memo");
  await expect(page.getByRole("heading", { name: "Good to know" })).toBeVisible();
  await expect(page.getByRole("main").getByText(forFamilies)).toHaveCount(0);
  await expect(page.getByRole("main").getByText(forStaff)).toHaveCount(0);
  await page
    .getByRole("article")
    .filter({ hasText: forStudents })
    .getByRole("link", { name: "Answer the survey" })
    .click();
  await expect(page).toHaveURL(/\/surveys$/);
  await settled(page);

  // Principal: corrects the published family item; the parent sees it marked Changed.
  await viewAs(page, principal);
  await go(page, "/memo");
  await page
    .getByRole("article")
    .filter({ hasText: forFamilies })
    .getByRole("button", { name: "Change" })
    .click();
  const correcting = page.getByRole("dialog", { name: "Change this item" });
  await correcting.getByLabel("Text").fill("Details in the office, from Monday.");
  await correcting.getByRole("button", { name: "Save" }).click();
  await expect(toast(page, "Saved.")).toBeVisible();
  await viewAs(page, parent);
  await go(page, "/memo");
  const corrected = page.getByRole("article").filter({ hasText: forFamilies });
  await expect(corrected.getByText("from Monday.")).toBeVisible();
  await expect(corrected.getByText("Changed today")).toBeVisible();

  // On paper (issue 672): the parent prints the memo; only the published items, no edit tools, no confidential line.
  await stubPrint(page);
  await page.getByRole("button", { name: "Print" }).click();
  await expect(page.locator("body[data-printed]")).toHaveCount(1);
  await page.emulateMedia({ media: "print" });
  const memoPaper = page.locator("[data-print-report]");
  await expect(memoPaper.getByText("from Monday.")).toBeVisible();
  await expect(memoPaper).not.toContainText(forStaff);
  await expect(memoPaper.getByRole("button")).toHaveCount(0);
  await expect(memoPaper.getByRole("link")).toHaveCount(0);
  await expect(memoPaper).not.toContainText("Confidential");
  await expect(page.getByRole("main")).toBeHidden();
  await page.emulateMedia({ media: "screen" });
});

test("weekly memo: the office sets the time, previews it as a parent, sends it now, and a parent reads it @staffing", async ({
  page,
}) => {
  const heading = "Journey: picture day";
  const forStaff = "Journey: duty rota";
  const unfinished = "Journey: bus lanes";
  await start(page, "staff-principal");
  // Set up: the school lets its office run the memo and change school settings.
  const call = async (path: string, json: object) => {
    const response = await page.request.post(`/rpc/${path}`, {
      headers: { origin: new URL(page.url()).origin },
      data: { json },
    });
    expect(response.status(), await response.text()).toBe(200);
    return z.object({ json: z.unknown() }).parse(await response.json()).json;
  };
  const role = z.object({ id: z.string() }).parse(
    await call("core/saveRole", {
      name: "Journey memo office",
      abilities: ["contributeToMemo", "reviewMemo", "changeSchoolSettings"],
      confirmed: true,
    }),
  );
  await call("core/giveRole", {
    roleId: role.id,
    personId: "staff-office",
    scope: { kind: "school" },
  });
  await viewAs(page, office);

  // The school's time: Thursday at 2:30 pm in place of Friday at 4:00.
  await go(page, "/school-settings");
  const goesOut = page.getByRole("group", { name: "Goes out" });
  await choose(page, goesOut, "Day", "Thursday");
  await expect(toast(page, "Saved").first()).toBeVisible();
  const time = goesOut.getByLabel("Time");
  await time.fill("14:30");
  await time.blur();
  await expect(toast(page, "Saved")).toHaveCount(2);
  await expect(time).toHaveValue("14:30");
  const addBy = page.getByRole("group", { name: "Last time to add an item" });
  await choose(page, addBy, "Day", "Wednesday");
  // The saved value itself, read back from the server, before moving on.
  await expect(addBy.getByRole("combobox", { name: "Day" })).toContainText("Wednesday");
  await expect(toast(page, "Saved")).not.toHaveCount(0);

  // A week of its own, so the other journey's memo stays as it is.
  const week = "/memo?week=2027-02-01";
  await go(page, week);
  const main = page.getByRole("main");
  await expect(main.getByText("Goes out Thursday, February 4 at 2:30 PM")).toBeVisible();
  await expect(main.getByText(/add until Wednesday, February 3/)).toBeVisible();
  await page.getByRole("button", { name: "Add to the memo" }).click();
  const adding = page.getByRole("dialog", { name: "Add to the memo" });
  await adding.getByLabel("Heading").fill(heading);
  await adding.getByLabel("Text").fill("Wear the school shirt.");
  await choose(page, adding, "Who reads it", "Parents only");
  await adding.getByRole("button", { name: "Save" }).click();
  await expect(adding).toHaveCount(0);
  const post = await page.request.post("/rpc/memo/add", {
    headers: { origin: new URL(page.url()).origin },
    data: {
      json: {
        weekOf: "2027-02-01",
        heading: forStaff,
        body: "Rooms.",
        audience: { scope: "staff" },
      },
    },
  });
  expect(post.status(), await post.text()).toBe(200);

  await call("memo/add", {
    weekOf: "2027-02-01",
    heading: unfinished,
    body: "Still drawing it.",
    audience: { scope: "school", to: "both" },
  });
  // Added behind the page's back, so read the week again.
  await page.reload();
  await settled(page);
  await page
    .getByRole("listitem")
    .filter({ hasText: unfinished })
    .getByRole("button", { name: "Send back" })
    .click();
  const back = page.getByRole("dialog", { name: /^Send back to / });
  await back.getByLabel("What should change?").fill("Add the map.");
  await back.getByRole("button", { name: "Send back" }).click();
  await expect(toast(page, "Sent back.")).toBeVisible();

  // What people will get, as a grade 7 parent and then as a staff member.
  await page.getByRole("button", { name: "What people will get" }).click();
  const preview = page.getByRole("dialog", { name: "What people will get" });
  await choose(page, preview, "See it as", "A Grade 7 parent");
  await expect(preview.getByText(heading)).toBeVisible();
  await expect(preview.getByText(forStaff)).toHaveCount(0);
  await choose(page, preview, "See it as", "A staff member");
  await expect(preview.getByText(forStaff)).toBeVisible();
  await expect(preview.getByText(heading)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(preview).toHaveCount(0);

  await page.getByRole("button", { name: "Send it now" }).click();
  const sending = page.getByRole("dialog", { name: "Send the memo now?" });
  await expect(sending).toContainText(/2 items will go to \d+ parents/);
  await expect(sending.getByRole("button", { name: /Wait until Thursday/ })).toBeVisible();
  await sending.getByRole("button", { name: "Send it now" }).click();
  await expect(toast(page, "The memo is out.")).toBeVisible();
  await expect(main.getByText(/^Sent \w+day,/)).toBeVisible();

  // The item sent back stays where it was, and tops this week's page until someone changes it.
  await go(page, "/memo");
  await expect(
    needsChange(page).getByRole("listitem").filter({ hasText: unfinished }),
  ).toContainText("Add the map.");

  // Sending by itself off: the next week says someone sends it, and offers to.
  await go(page, "/school-settings");
  await page.getByLabel("Goes out by itself").click();
  await expect(toast(page, "Saved").first()).toBeVisible();
  await go(page, "/memo?week=2027-02-08");
  await expect(main.getByText("Goes out when someone who checks it sends it.")).toBeVisible();
  await page.getByRole("button", { name: "Add to the memo" }).click();
  await adding.getByLabel("Heading").fill("Journey: office hours");
  await adding.getByLabel("Text").fill("Open until four.");
  await adding.getByRole("button", { name: "Save" }).click();
  await expect(adding).toHaveCount(0);
  await expect(main.getByRole("button", { name: "Send it now" })).toBeVisible();
  await go(page, "/school-settings");
  await page.getByLabel("Goes out by itself").click();
  await expect(page.getByLabel("Goes out by itself")).toBeChecked();

  await viewAs(page, parent);
  await go(page, week);
  await expect(main.getByText(heading)).toBeVisible();
  await expect(main.getByText(forStaff)).toHaveCount(0);
  await expect(main.getByRole("button", { name: "Send it now" })).toHaveCount(0);
});

test("weekly memo: an item that needs a change tops this week's page for its writer and the checkers until one of them changes it @staffing", async ({
  page,
}) => {
  const bake = "Journey: bake sale";
  const coins = "Journey: coin drive";
  await start(page, "staff-principal");
  const call = async (path: string, json: object) => {
    const response = await page.request.post(`/rpc/${path}`, {
      headers: { origin: new URL(page.url()).origin },
      data: { json },
    });
    expect(response.status(), await response.text()).toBe(200);
    return z.object({ json: z.unknown() }).parse(await response.json()).json;
  };
  const role = z.object({ id: z.string() }).parse(
    await call("core/saveRole", {
      name: "Journey needs-change writer",
      abilities: ["contributeToMemo"],
      confirmed: true,
    }),
  );
  await call("core/giveRole", {
    roleId: role.id,
    personId: "staff-math",
    scope: { kind: "school" },
  });

  // Writer: adds two parts dated before the memo can go out; both are held at once.
  await viewAs(page, teacher);
  await go(page, "/memo");
  const adding = page.getByRole("dialog", { name: "Add to the memo" });
  for (const heading of [bake, coins]) {
    await page.getByRole("button", { name: "Add to the memo" }).click();
    await adding.getByLabel("Heading").fill(heading);
    await adding.getByLabel("Text").fill("Bring a little something.");
    await choose(page, adding, "Date", "A day");
    await adding.getByLabel("Day", { exact: true }).fill("2026-12-09");
    await adding.getByRole("button", { name: "Send for review" }).click();
    await expect(adding).toHaveCount(0);
  }
  const item = (heading: string) =>
    needsChange(page).getByRole("listitem").filter({ hasText: heading });
  await expect(item(bake)).toContainText("Its date is over before it can go out.");
  await expect(item(bake).getByRole("button", { name: "Change" })).toBeVisible();
  await expect(item(bake).getByRole("button", { name: "Put it in" })).toHaveCount(0);
  // Removing the date, from the keyboard, lets it go to be checked.
  await item(bake).getByRole("button", { name: "Remove the date" }).press("Enter");
  // This week's memo has gone, so the toast says which one it joins.
  const joined = "Saved. It’s now in the memo for the week of Monday, December 14.";
  await expect(toast(page, joined).first()).toBeVisible();
  await expect(item(bake)).toHaveCount(0);
  await expect(item(coins)).toBeFocused();
  await page.getByRole("button", { name: "Next week", exact: true }).click();
  await expect(page.getByRole("listitem").filter({ hasText: bake })).toContainText(
    "Waiting to be checked",
  );

  // Checker: finds the other one, whoever wrote it, and removes its date.
  await viewAs(page, principal);
  await go(page, "/memo");
  await expect(item(coins)).toContainText("From Sara");
  await expect(item(coins).getByRole("button", { name: "Put it in" })).toHaveCount(0);
  await item(coins).getByRole("button", { name: "Remove the date" }).click();
  await expect(item(coins)).toHaveCount(0);
  await expect(page.locator("main :focus")).toHaveCount(1);
  await page.getByRole("button", { name: "Next week", exact: true }).click();
  // Sent back, it needs a change again, until its writer answers.
  await page
    .getByRole("listitem")
    .filter({ hasText: bake })
    .getByRole("button", { name: "Send back" })
    .click();
  const back = page.getByRole("dialog", { name: /^Send back to / });
  await back.getByLabel("What should change?").fill("Say which day.");
  await back.getByRole("button", { name: "Send back" }).click();
  await expect(item(bake)).toContainText("Say which day.");

  await viewAs(page, teacher);
  await go(page, "/memo");
  await item(bake).getByRole("button", { name: "Change" }).click();
  const fixing = page.getByRole("dialog", { name: "Change this item" });
  await fixing.getByLabel("Text").fill("On Friday, in the hall.");
  await fixing.getByRole("button", { name: "Save" }).click();
  await expect(toast(page, "Saved.").first()).toBeVisible();
  await expect(item(bake)).toHaveCount(0);

  // Checker: approves it from the keyboard, and focus stays in the list.
  await viewAs(page, principal);
  await go(page, "/memo?week=2026-12-14");
  const waiting = page.getByRole("listitem").filter({ hasText: bake });
  await waiting.getByRole("button", { name: "Put it in" }).press("Enter");
  await expect(toast(page, "It’s in the memo.")).toBeVisible();
  await expect(page.locator("main :focus")).toHaveCount(1);

  // A week without school has no send time to wait for.
  await call("calendar/saveSchoolEvent", {
    title: "Journey: spring break",
    kind: "holiday",
    startsAt: "2027-04-05T00:00:00",
    endsAt: "2027-04-09T23:59:00",
    allDay: true,
    audience: { scope: "school" },
  });
  await call("memo/add", {
    weekOf: "2027-04-05",
    heading: "Journey: break reading",
    body: "Enjoy.",
    audience: { scope: "school", to: "both" },
  });
  await go(page, "/memo?week=2027-04-05");
  await expect(
    page.getByText("No school this week, so the memo won’t go out by itself."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Send it now" }).click();
  const sending = page.getByRole("dialog", { name: "Send the memo now?" });
  await expect(sending.getByRole("button", { name: "Cancel" })).toBeVisible();
  await expect(sending.getByRole("button", { name: /Wait until/ })).toHaveCount(0);
});

/** The top section of the memo page: what somebody has to change. */
function needsChange(page: Page) {
  return page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "Needs a change" }) });
}

/** Swaps the browser's print dialog for a marker, so a test can click Print and read the paper. */
async function stubPrint(page: Page) {
  await page.evaluate(() => {
    // A fresh marker per print: an earlier print's never stands in for this one.
    document.body.removeAttribute("data-printed");
    window.print = () => document.body.setAttribute("data-printed", "");
  });
}

test("weekly memo: a checker moves a sent item's day and takes it out, and a teacher and a parent see what changed @staffing", async ({
  page,
}) => {
  const heading = "Journey: science fair";
  // A run sends its week, so each repeat takes one of its own.
  const later = (date: string) =>
    new Date(Date.parse(date) + test.info().repeatEachIndex * 7 * 86_400_000)
      .toISOString()
      .slice(0, 10);
  const week = `/memo?week=${later("2027-05-17")}`;
  const main = page.getByRole("main");
  const article = main.getByRole("article").filter({ hasText: heading });
  const stub = main.getByRole("listitem").filter({ hasText: "was taken out of this memo" });
  const dialog = (name: string) => page.getByRole("dialog", { name });

  await start(page, "staff-principal");
  await go(page, week);
  await page.getByRole("button", { name: "Add to the memo" }).click();
  const adding = dialog("Add to the memo");
  await adding.getByLabel("Heading").fill(heading);
  await adding.getByLabel("Text").fill("Tables are in the hall.");
  await choose(page, adding, "Date", "A day");
  await adding.getByLabel("Day", { exact: true }).fill(later("2027-05-21"));
  await adding.getByRole("button", { name: "Save" }).click();
  await page.getByRole("button", { name: "Send it now" }).click();
  await dialog("Send the memo now?").getByRole("button", { name: "Send it now" }).click();
  await expect(toast(page, "The memo is out.")).toBeVisible();

  // Checker: changes the day of what went out, told first what readers will get.
  await article.getByRole("button", { name: "Change" }).click();
  const changing = dialog("Change this item");
  await expect(changing).toContainText("after 10 minutes without more changes");
  await changing.getByLabel("Day", { exact: true }).fill(later("2027-05-28"));
  await changing.getByRole("button", { name: "Save" }).click();
  await expect(article).toContainText("Changed today");

  // A teacher reads the change and can't make one.
  await viewAs(page, teacher);
  await go(page, week);
  await expect(article).toContainText("Changed today");
  await expect(article.getByRole("button", { name: "Change" })).toHaveCount(0);

  await viewAs(page, parent);
  await go(page, week);
  await expect(article).toContainText("Changed today");

  // Checker: takes it out, from the keyboard.
  await viewAs(page, principal);
  await go(page, week);
  await article.getByRole("button", { name: "Change" }).click();
  // Asking first and changing your mind keeps what was typed, with focus back where it was.
  await changing.getByLabel("Text").fill("Tables are in the gym.");
  await changing.getByRole("button", { name: "Take it out" }).press("Enter");
  await dialog("Take this item out?").getByRole("button", { name: "Cancel" }).press("Enter");
  await expect(changing.getByLabel("Text")).toHaveValue("Tables are in the gym.");
  await expect(changing.getByRole("button", { name: "Take it out" })).toBeFocused();
  await changing.getByLabel("Text").fill("Tables are in the hall.");
  await changing.getByRole("button", { name: "Take it out" }).press("Enter");
  const taking = dialog("Take this item out?");
  await expect(taking.getByRole("checkbox", { name: "Say which item it was" })).toBeChecked();
  await taking.getByRole("button", { name: "Take it out" }).press("Enter");
  await expect(toast(page, "Taken out. You can put it back.")).toBeVisible();
  await expect(article).toHaveCount(0);
  await expect(main.getByRole("heading", { level: 1 })).toBeFocused();

  await viewAs(page, parent);
  await go(page, week);
  await expect(article).toHaveCount(0);
  await expect(stub).toContainText(`“${heading}” was taken out of this memo.`);
  await expect(stub).not.toContainText("Tables are in the hall.");

  await viewAs(page, principal);
  await go(page, week);
  await main.getByRole("button", { name: /^Put back/ }).click();
  await expect(toast(page, "Put back.")).toBeVisible();
  await expect(article).toContainText("Tables are in the hall.");

  await viewAs(page, parent);
  await go(page, week);
  await expect(article).toContainText("Tables are in the hall.");
  await expect(stub).toHaveCount(0);

  // Two checkers have it open. While one's removal is saving, the pop-up can't be closed.
  await viewAs(page, principal);
  await go(page, week);
  await article.getByRole("button", { name: "Change" }).click();
  await changing.getByRole("button", { name: "Take it out" }).click();
  const other = await page.context().newPage();
  await start(other, "staff-principal");
  await go(other, week);
  await other
    .getByRole("article")
    .filter({ hasText: heading })
    .getByRole("button", { name: "Change" })
    .click();
  await other.getByRole("dialog").getByRole("button", { name: "Take it out" }).click();
  const theirs = other.getByRole("dialog", { name: "Take this item out?" });
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await other.route("**/rpc/memo/remove", async (route) => {
    await held;
    await route.continue();
  });
  await theirs.getByRole("button", { name: "Take it out" }).press("Enter");
  await expect(theirs.getByRole("button", { name: "Cancel" })).toBeDisabled();
  // Focus stays in the pop-up while it saves.
  await expect(theirs.getByRole("button", { name: "Take it out" })).toBeFocused();
  await other.keyboard.press("Escape");
  await expect(theirs).toBeVisible();
  release();
  await expect(toast(other, "Taken out. You can put it back.")).toBeVisible();
  await other.close();

  // The other checker is told what happened, not to try again.
  await taking.getByRole("button", { name: "Take it out" }).press("Enter");
  await expect(taking).toContainText("Someone else has already taken it out");
  await expect(taking.getByRole("button", { name: "Cancel" })).toBeFocused();
  await expect(taking.getByRole("button", { name: "Take it out" })).toBeDisabled();
  await taking.getByRole("button", { name: "Cancel" }).click();
  await expect(changing).toContainText("removed");
});

test("weekly memo: a part for a group's families and one for its staff reach only them (issue 609)", async ({
  page,
  browser,
}) => {
  test.setTimeout(30_000);
  const week = "/memo?week=2027-06-07";
  const [forFamilies, forStaff] = ["Journey: reading books", "Journey: reading rota"];
  const main = page.getByRole("main");
  await start(page, "staff-principal");
  await go(page, week);
  const adding = page.getByRole("dialog", { name: "Add to the memo" });
  for (const [heading, to] of [
    [forFamilies, "Reading intervention families"],
    [forStaff, "Reading intervention staff"],
  ] as const) {
    await page.getByRole("button", { name: "Add to the memo" }).click();
    await adding.getByLabel("Heading").fill(heading);
    await adding.getByLabel("Text").fill("This week.");
    await choose(page, adding, "For", to);
    await adding.getByRole("button", { name: "Save" }).click();
    await expect(adding).toHaveCount(0);
    await expect(main.getByRole("listitem").filter({ hasText: heading })).toContainText(to);
  }
  await page.getByRole("button", { name: "Send it now" }).click();
  await page
    .getByRole("dialog", { name: "Send the memo now?" })
    .getByRole("button", { name: "Send it now" })
    .click();
  await expect(toast(page, "The memo is out.")).toBeVisible();
  await expect(main.getByText("Printing leaves out items for private groups.")).toBeVisible();

  // A family in the group, one outside it, and the teacher who runs it.
  for (const [personId, sees, hidden] of [
    ["guardian-demo-1", [forFamilies], [forStaff]],
    ["guardian-2", [], [forFamilies, forStaff]],
    ["staff-homeroom-2", [forFamilies, forStaff], []],
  ] as const) {
    const context = await browser.newContext();
    const theirs = await context.newPage();
    await signIn(theirs, personId);
    await theirs.goto(week);
    await settled(theirs);
    for (const heading of sees)
      await expect(theirs.getByRole("heading", { name: heading })).toBeVisible();
    for (const heading of hidden) await expect(theirs.getByText(heading)).toHaveCount(0);
    // A writer's paper copy has neither item, and says why rather than that there is nothing.
    if (personId === "staff-homeroom-2") {
      await theirs.evaluate(() => (window.print = () => {}));
      await theirs.getByRole("button", { name: "Print" }).click();
      await theirs.emulateMedia({ media: "print" });
      const paper = theirs.locator("[data-print-report]");
      await expect(paper.getByText("Printing leaves out items for private groups.")).toBeVisible();
      await expect(paper.getByText("Nothing for you")).toHaveCount(0);
    }
    await context.close();
  }
});

test("weekly memo: the office adds an item for a group's families and it waits to be checked (issue 609)", async ({
  page,
}) => {
  test.setTimeout(30_000);
  const heading = "Journey: office to readers";
  const card = page.getByRole("main").getByRole("listitem").filter({ hasText: heading });
  await start(page, "staff-office");
  await go(page, "/memo?week=2027-06-14");
  await page.getByRole("button", { name: "Add to the memo" }).click();
  const adding = page.getByRole("dialog", { name: "Add to the memo" });
  await adding.getByLabel("Heading").fill(heading);
  await adding.getByLabel("Text").fill("This week.");
  await choose(page, adding, "For", "Reading intervention families");
  await adding.getByRole("button", { name: "Send for review" }).click();
  await expect(toast(page, "Sent for review.")).toBeVisible();
  await expect(card).toContainText("Reading intervention families");
  await expect(card).toContainText("Waiting to be checked");
});

test("weekly memo: a deleted group is said so, and a new audience recovers its item (issue 609)", async ({
  page,
}) => {
  test.setTimeout(30_000);
  const [group, saved, unsaved] = ["Journey club", "Journey: club news", "Journey: club kit"];
  const week = "/memo?week=2027-06-21";
  const main = page.getByRole("main");
  const card = main.getByRole("listitem").filter({ hasText: saved });
  await start(page, "staff-principal");
  await go(page, "/groups");
  await page.getByRole("button", { name: "New group", exact: true }).click();
  const making = page.getByRole("dialog", { name: "New group", exact: true });
  await making.getByLabel("Name", { exact: true }).fill(group);
  await making.getByRole("button", { name: "Make the group" }).click();
  await expect(page.getByRole("heading", { name: group, exact: true, level: 1 })).toBeVisible();

  // A fresh load: the group list may be held from before the group was made.
  await page.goto(week);
  const adding = page.getByRole("dialog", { name: "Add to the memo" });
  const addFor = async (heading: string) => {
    await page.getByRole("button", { name: "Add to the memo" }).click();
    await adding.getByLabel("Heading").fill(heading);
    await adding.getByLabel("Text").fill("This week.");
    await choose(page, adding, "For", `${group} families`);
  };
  await addFor(saved);
  await adding.getByRole("button", { name: "Save" }).click();
  await expect(adding).toHaveCount(0);
  await addFor(unsaved);

  // Someone deletes the group while the second item is still being written.
  const other = await page.context().newPage();
  await other.goto("/groups");
  await other.getByRole("main").getByRole("link", { name: group }).click();
  await other.getByRole("button", { name: "Change the group", exact: true }).click();
  await other.getByRole("button", { name: "Delete group" }).click();
  await expect(other.getByText(`${group} is deleted.`)).toBeVisible();
  await other.close();

  await adding.getByRole("button", { name: "Save" }).click();
  await expect(adding).toContainText("That group is gone: choose who this is for.");
  await expect(adding.getByLabel("Heading")).toHaveValue(unsaved);
  await choose(page, adding, "For", "Whole school");
  await adding.getByRole("button", { name: "Save" }).click();
  await expect(adding).toHaveCount(0);

  await page.reload();
  await expect(card).toContainText("Group deleted");
  await card.getByRole("button", { name: "Change" }).click();
  const changing = page.getByRole("dialog", { name: "Change this item" });
  await choose(page, changing, "For", "Whole school");
  await changing.getByRole("button", { name: "Save" }).click();
  await expect(changing).toHaveCount(0);
  await expect(card).toContainText("All families");
  await expect(card).not.toContainText("Group deleted");
});
