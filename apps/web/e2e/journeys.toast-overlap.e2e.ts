import { expect, type Page } from "@playwright/test";
import * as z from "zod";
import { open, test } from "./people.ts";
import { surveys as en } from "../src/locales/en/surveys.ts";
import { surveys as ar } from "../src/locales/ar/surveys.ts";
import { shell as arShell } from "../src/locales/ar/shell.ts";
import { shell as enShell } from "../src/locales/en/shell.ts";
import { announcements } from "../src/locales/en/announcements.ts";
import { calendar } from "../src/locales/en/calendar.ts";
import { permissions } from "../src/locales/en/permissions.ts";
import { projects } from "../src/locales/en/projects.ts";
import { students } from "../src/locales/en/students.ts";

for (const language of ["en", "ar"] as const) {
  for (const width of [375, 1280]) {
    test(`a server error leaves the survey panel usable in ${language} at ${width}px`, async ({
      as,
    }) => {
      const text = language === "ar" ? ar : en;
      const shell = language === "ar" ? arShell : enShell;
      const page = await as("staff-principal", { language, phone: width === 375, refused: 500 });
      await page.setViewportSize({ width, height: 700 });
      await open(page, "/surveys");
      await page.getByRole("button", { name: text.new, exact: true }).click();
      const form = page.getByRole("dialog", { name: text.new });
      await form.getByLabel(text.titleLabel).fill("Toast geometry test");
      await form.getByRole("button", { name: text.audience.staff, exact: true }).click();
      await form
        .getByLabel(text.lastDay)
        .fill(new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10));
      await form.locator("#survey-text-0").fill("Can you read the error?");
      let attempts = 0;
      await page.route("**/rpc/surveys/create", (route) => {
        attempts++;
        return route.fulfill({ status: 500, json: {} });
      });
      const submit = form.getByRole("button", { name: text.sendSurvey });
      await submit.click();
      const inline = form.getByText(text.notSaved);
      const report = page.locator('[data-slot="toast"]').filter({
        hasText: shell.feedback.error.title,
      });
      await expect(report).toBeVisible();
      await expect(inline).toBeInViewport({ ratio: 1 });
      // Compare the positions even if modal layering currently happens to let the click through.
      const footer = form.locator('[data-slot="sheet-footer"]');
      await expect
        .poll(
          async () => {
            const reportBox = await report.boundingBox();
            const footerBox = await footer.boundingBox();
            return !!reportBox && !!footerBox && reportBox.y >= footerBox.y + footerBox.height;
          },
          { timeout: 3000 },
        )
        .toBe(true);
      const title = form.getByLabel(text.titleLabel);
      if (width === 375) await title.tap({ timeout: 5_000 });
      else await title.click({ timeout: 5_000 });
      await expect(title).toBeFocused();
      await title.fill("Revised survey");
      await submit.click({ timeout: 5_000 });
      await expect.poll(() => attempts).toBe(2);
      const close = form.getByRole("button", { name: shell.common.close, exact: true });
      if (width === 375) await close.tap({ timeout: 5_000 });
      else await close.click({ timeout: 5_000 });
      await expect(form).toBeHidden();
    });
  }
}

test("a failed announcement keeps its dialog usable and can be reported on a phone", async ({
  as,
}) => {
  const page = await as("staff-principal", { phone: true, refused: 500 });
  await open(page, "/");
  await page.getByRole("button", { name: "New announcement", exact: true }).tap();
  const form = page.getByRole("dialog", { name: "New announcement" });
  const title = form.getByLabel("Title");
  await title.fill("School update");
  await form.getByLabel("Message").fill("The library is open.");
  await form.getByRole("combobox", { name: "Send to" }).tap();
  await page.getByRole("option", { name: "All staff", exact: true }).tap();
  await page.route("**/rpc/announcements/create", (route) =>
    route.fulfill({ status: 500, json: {} }),
  );
  const post = form.getByRole("button", { name: "Post", exact: true });
  await post.tap();
  await expect(form.getByText(announcements.notPosted)).toBeInViewport({ ratio: 1 });
  await expect(post).toBeInViewport({ ratio: 1 });
  const report = page.getByRole("button", { name: enShell.feedback.error.report, exact: true });
  await expect(report).toBeInViewport({ ratio: 1 });
  await title.tap({ timeout: 5_000 });
  await expect(title).toBeFocused();
  await report.tap({ timeout: 5_000 });
  await expect(page.getByRole("dialog", { name: "Send feedback" })).toBeVisible();
});

// The tallest dialogs, and the two whose Save had no footer: a failed save leaves each one whole on the
// screen, above the notification, with its error and Save in view.
for (const { name, person, path, save, start, submit, failed } of [
  {
    name: "Edit role",
    person: "staff-principal",
    path: "/permissions",
    save: "core/saveRole",
    start: async (page: Page) => {
      await page.getByRole("button", { name: "Edit Office", exact: true }).click();
    },
    submit: "Save",
    failed: permissions.saveFailed,
  },
  {
    // Its error comes after the notification.
    name: "New group",
    person: "staff-principal",
    path: "/permissions",
    save: "core/saveGroup",
    start: async (page: Page) => {
      await page.getByRole("button", { name: permissions.newGroup, exact: true }).click();
      const form = page.getByRole("dialog");
      await form.getByLabel("Group name").fill("Journey: never saved");
      await form.getByRole("checkbox").first().check();
    },
    submit: "Save",
    failed: permissions.saveFailed,
  },
  {
    // Its fields scroll apart from its buttons.
    name: "New project",
    person: "staff-principal",
    path: "/projects",
    save: "projects/create",
    start: async (page: Page) => {
      await page.getByRole("button", { name: projects.new, exact: true }).click();
      await page.getByRole("dialog").getByLabel(projects.titleLabel).fill("Journey: never saved");
    },
    submit: projects.add,
    failed: projects.notSaved,
  },
  {
    // Its buttons sit in the window itself, not in a form.
    name: "Calendar event",
    person: "staff-office",
    path: "/calendar",
    save: "calendar/deleteEvent",
    start: async (page: Page) => {
      const response = await page.request.post("/rpc/calendar/saveSchoolEvent", {
        headers: { origin: new URL(page.url()).origin },
        data: {
          json: {
            title: "Journey: never deleted",
            kind: "event",
            startsAt: "2027-03-22T17:00:00",
            endsAt: "2027-03-22T19:00:00",
            allDay: false,
            place: "Main hall",
            note: "Doors open at 4:30. Bring a chair. ".repeat(10),
            audience: { scope: "school" },
          },
        },
      });
      const event = z.object({ json: z.object({ id: z.string() }) }).parse(await response.json());
      await open(page, `/calendar?date=2027-03-22&event=${event.json.id}`);
    },
    submit: calendar.popup.deleteAll,
    failed: "“Journey: never deleted” was not deleted. Try again.",
  },
  {
    name: "Stop messages",
    person: "staff-office",
    path: "/students/student-demo-7",
    save: "students/setNoContact",
    start: async (page: Page) => {
      await page
        .getByRole("button", { name: /^Stop messages about/ })
        .first()
        .click();
      await page.getByRole("textbox", { name: /^Reason/ }).fill("Court order on file");
    },
    submit: /^Stop messages about/,
    failed: students.noContact.failed,
  },
  {
    name: "Last day",
    person: "staff-office",
    path: "/students/student-demo-7",
    save: "students/setLeaving",
    start: async (page: Page) => {
      await page.getByRole("button", { name: /is leaving the school$/ }).click();
    },
    submit: students.leaving.save,
    failed: students.leaving.failed,
  },
])
  for (const width of [375, 1280])
    test(`a failed save leaves "${name}" whole above the notification at ${width}px`, async ({
      as,
    }) => {
      const page = await as(person, { phone: width === 375, refused: 500 });
      // As tall as a small phone between its browser bars, or a laptop zoomed in.
      await page.setViewportSize({ width, height: 560 });
      await open(page, path);
      await start(page);
      const form = page.getByRole("dialog");
      let attempts = 0;
      await page.route(`**/rpc/${save}`, (route) => {
        attempts++;
        return route.fulfill({ status: 500, json: {} });
      });
      const again = form.getByRole("button", { name: submit, exact: true });
      await again.click();
      const report = page
        .locator('[data-slot="toast"]')
        .filter({ hasText: enShell.feedback.error.title });
      await expect(report).toBeVisible();
      await expect(async () => {
        const dialog = await form.boundingBox();
        const notice = await report.boundingBox();
        expect(dialog?.y).toBeGreaterThanOrEqual(0);
        expect((dialog?.y ?? 0) + (dialog?.height ?? 0)).toBeLessThanOrEqual(notice?.y ?? 0);
      }).toPass({ timeout: 5000 });
      // What went wrong is there without scrolling, and so is the way to try again.
      await expect(form.getByText(failed)).toBeInViewport({ ratio: 1 });
      await expect(again).toBeInViewport({ ratio: 1 });
      // It leaves by itself, and then there is room again: the checks above count only while it is here.
      await expect(report).toBeVisible();
      await again.click({ timeout: 5000 });
      await expect.poll(() => attempts).toBe(2);
      // Some of these refuse to close while they save, so press again as a person would.
      const close = form.getByRole("button", { name: enShell.common.close, exact: true });
      await expect(async () => {
        await close.click({ timeout: 1000 });
        await expect(form).toBeHidden({ timeout: 1000 });
      }).toPass();
    });

test("a failed survey leaves its error and Send on screen at 200% text on a phone", async ({
  as,
}) => {
  const page = await as("staff-principal", { phone: true, refused: 500 });
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, "/surveys");
  await page.addStyleTag({ content: "html { font-size: 200% }" });
  await page.getByRole("button", { name: en.new, exact: true }).click();
  const form = page.getByRole("dialog", { name: en.new });
  await form.getByLabel(en.titleLabel).fill("Large text");
  await form.getByRole("button", { name: en.audience.staff, exact: true }).click();
  await form
    .getByLabel(en.lastDay)
    .fill(new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10));
  await form.locator("#survey-text-0").fill("Can you read the error?");
  await page.route("**/rpc/surveys/create", (route) => route.fulfill({ status: 500, json: {} }));
  const send = form.getByRole("button", { name: en.sendSurvey });
  await send.click();
  const report = page.locator('[data-slot="toast"]');
  await expect(report).toBeVisible();
  await expect(async () => {
    const button = await send.boundingBox();
    const notice = await report.boundingBox();
    expect((button?.y ?? 0) + (button?.height ?? 0)).toBeLessThanOrEqual(notice?.y ?? 0);
  }).toPass({ timeout: 3000 });
  await expect(send).toBeInViewport({ ratio: 1 });
  await expect(form.getByText(en.notSaved)).toBeInViewport({ ratio: 1 });
  await expect(report).toBeVisible();
});

test("a form with buttons that always show doesn't jump while the notification is up", async ({
  as,
}) => {
  const page = await as("staff-office", { phone: true, refused: 500 });
  await page.setViewportSize({ width: 375, height: 667 });
  await open(page, "/calendar");
  await page.getByRole("button", { name: "Add event", exact: true }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Name").fill("Journey: never added");
  await page.route("**/rpc/calendar/saveSchoolEvent", (route) =>
    route.fulfill({ status: 500, json: {} }),
  );
  await form.getByRole("button", { name: "Add to calendar" }).click();
  const report = page.locator('[data-slot="toast"]');
  await expect(report).toBeVisible();
  const grade = form.getByRole("button", { name: "One grade", exact: true });
  await grade.scrollIntoViewIfNeeded();
  const before = await form.evaluate((panel) => panel.scrollTop);
  await grade.tap();
  await expect(form.getByLabel("Which grade")).toBeVisible();
  expect(await form.evaluate((panel) => panel.scrollTop)).toBe(before);
  await expect(report).toBeVisible();
});
