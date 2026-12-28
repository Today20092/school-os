import { expect, type Locator, type Page } from "@playwright/test";
import { open, test, toast } from "./people.ts";

// Home for teachers (issue 766) and for parents (issue 768, at the end). The server's clock starts at 10:00 on Wednesday, December 9, when Sara's
// Math 8 is on. No other journey takes Math 8's register or opens what this one opens.
test.describe.configure({ timeout: 120_000 });

const needs = (page: Page) => page.getByRole("region", { name: "Needs you" });
const countdown = (page: Page) => page.getByRole("region", { name: "Math 8" });

/** Shows the rows behind "Show all", if more wait than fit, until `row` is there. */
async function showAll(page: Page, row: Locator) {
  const more = needs(page).getByRole("button", { name: /^Show all/ });
  await expect(row.or(more).first()).toBeVisible();
  if (await more.isVisible()) await more.click();
}

test("a teacher takes attendance from Home and opens exactly what waits for them", async ({
  as,
}) => {
  const page = await as("staff-math");
  await open(page, "/");

  // The class that is on now, how long is left, and the clock can be put away for good.
  await expect(countdown(page).getByText("Now", { exact: true })).toBeVisible();
  await expect(countdown(page).getByText(/^\d+ minutes left$/)).toBeAttached();
  await countdown(page).getByRole("button", { name: "Hide clock" }).click();
  await open(page, "/");
  await expect(countdown(page).getByText(/minutes left/)).toHaveCount(0);
  await countdown(page).getByRole("button", { name: "Show clock" }).click();
  await expect(countdown(page).getByText(/minutes left/)).toBeAttached();

  // The page's one main button. Saved, it settles into a quiet line with "Change".
  await page.getByRole("link", { name: "Take attendance: Math 8" }).click();
  await page.getByRole("button", { name: "Save: everyone present" }).click();
  await expect(toast(page, "Attendance saved")).toBeVisible();
  await open(page, "/");
  await expect(countdown(page).getByText("Attendance taken")).toBeVisible();
  await expect(countdown(page).getByRole("link", { name: "Change: Math 8" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Take attendance: Math 8" })).toHaveCount(0);
  await expect(needs(page).getByRole("link", { name: /Math 8: attendance/ })).toHaveCount(0);
  // An earlier class that still misses its register is a row that opens it. Sara took hers already.
  await expect(needs(page).getByRole("link", { name: /attendance not taken/ })).toHaveCount(0);
  const colleague = await as("staff-english");
  await open(colleague, "/");
  await needs(colleague)
    .getByRole("link", { name: /^English 6: attendance not taken/ })
    .click();
  await expect(colleague).toHaveURL(/\/classes\/section-32\/attendance$/);

  // A family's row says who wrote, and opens that conversation.
  await open(page, "/");
  const family = needs(page)
    .getByRole("link", { name: / · Parent/ })
    .first();
  const words = (await family.locator("bdi").textContent()) ?? "";
  await family.click();
  await expect(page).toHaveURL(/\/inbox\?c=/);
  await expect(page.getByRole("article").getByText(words)).toBeVisible();

  // A Staff Hub mention opens that message.
  await open(page, "/");
  const mention = needs(page).getByRole("link", {
    name: /^Imran Siddiqui · Staff Hub.*does Wednesday the 16th work/,
  });
  await showAll(page, mention);
  await mention.click();
  await expect(page).toHaveURL(/\/staff-hub\?topic=demo-tests-six&message=/);
  await expect(
    page.getByRole("main").getByText("does Wednesday the 16th work for math?").first(),
  ).toBeVisible();

  // Grading is one line that opens the oldest work.
  await open(page, "/");
  const grading = needs(page).getByRole("link", {
    name: /pieces of work to grade.*Linear equations/,
  });
  await showAll(page, grading);
  await grading.click();
  await expect(page.getByRole("heading", { name: "Grade: Linear equations" })).toBeVisible();
});

test("on a phone the main button stays at the bottom of the screen", async ({ as }) => {
  const page = await as("staff-science", { phone: true });
  await open(page, "/");
  const button = page.getByRole("link", { name: /^Take attendance: / });
  await expect(button).toBeInViewport();
  await page.mouse.wheel(0, 4000);
  await expect(button).toBeInViewport();
  const box = await button.boundingBox();
  expect(box?.height).toBeGreaterThanOrEqual(44);
  // Just above the bottom menu (issue 840).
  const bar = await page.getByRole("navigation", { name: "Menu" }).boundingBox();
  const gap = (bar?.y ?? 0) - ((box?.y ?? 0) + (box?.height ?? 0));
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThan(24);
});

// Nadia has Maryam (grade 2), Abdur-Rahman (grade 7) and Layla (grade 10).
test("a parent sees all their children at once, and each row opens what it is about", async ({
  as,
}) => {
  const page = await as("guardian-demo-1");
  await open(page, "/");
  const main = page.getByRole("main");
  const comingUp = main.getByRole("region", { name: "Coming up" });
  const doing = main.getByRole("region", { name: "How they are doing" });
  const children = main.getByRole("group", { name: "Choose a child" });
  await expect(children.getByRole("button", { name: "All my children" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  // The parent has no filled button to press: nothing here is more urgent than reading.
  await expect(needs(page).getByRole("listitem").first()).toContainText("Maryam");

  // Missing work opens that child's grades, with the attendance beside them.
  const missing = needs(page).getByRole("link", { name: /^Abdur-Rahman · \d+ missing/ });
  await showAll(page, missing);
  await missing.click();
  await expect(page).toHaveURL(/\/grades\?student=student-demo-7/);
  const attendance = main.getByRole("region", { name: "Attendance" });
  await expect(attendance.locator("dl > div").filter({ hasText: "Present" })).toHaveText(
    /^Present[1-9]\d*$/,
  );
  await page.goBack();

  // A conversation opens as itself.
  const message = needs(page)
    .getByRole("link", { name: /^Abdur-Rahman · Message from / })
    .first();
  await showAll(page, message);
  await message.click();
  await expect(page).toHaveURL(/\/inbox\?c=/);
  await expect(page.getByRole("article").first()).toBeVisible();
  await page.goBack();

  const conference = needs(page).getByRole("link", { name: /Pick a conference time/ });
  await showAll(page, conference);
  await conference.click();
  await expect(page.getByRole("heading", { level: 1, name: "Conferences" })).toBeVisible();
  await page.goBack();

  // The week, for all of them: a piece of work, an event, then the calendar.
  await comingUp.getByRole("button", { name: /^Show all \d+$/ }).click();
  for (const name of ["Maryam", "Abdur-Rahman", "Layla"])
    await expect(
      comingUp.getByRole("link", { name: new RegExp(`^${name} · `) }).first(),
    ).toBeVisible();
  const work = comingUp.locator('a[href^="/work/"]').filter({ hasText: "Layla" }).first();
  const title = (await work.locator("bdi").nth(1).textContent()) ?? "";
  await work.click();
  await expect(page).toHaveURL(/student=student-demo-10/);
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
  await page.goBack();
  await comingUp.getByRole("button", { name: /^Show all \d+$/ }).click();
  await comingUp
    .getByRole("link", { name: /^Whole family · Parent–teacher conferences/ })
    .first()
    .click();
  await expect(page.getByRole("dialog", { name: /Parent–teacher conferences/ })).toBeVisible();
  await open(page, "/");
  await comingUp.getByRole("link", { name: "See the whole calendar" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Calendar" })).toBeVisible();
  await page.goBack();

  // One child: every section is theirs, the address says so, and Back shows them all again.
  await children.getByRole("button", { name: /Layla/ }).click();
  await expect(page).toHaveURL(/\?student=student-demo-10$/);
  await expect(doing.getByRole("listitem")).toHaveCount(1);
  await expect(main).not.toContainText(/Maryam ·|Abdur-Rahman ·|Maryam was marked/);
  await page.reload();
  await expect(doing.getByRole("listitem")).toHaveCount(1);
  await page.goBack();
  await expect(doing.getByRole("listitem")).toHaveCount(3);
  await expect(page).toHaveURL(/\/$/);

  // Each child's line leads to how they are doing.
  await doing.getByRole("link", { name: /^Layla/ }).click();
  await expect(page).toHaveURL(/\/grades\?student=student-demo-10/);
  await expect(attendance).toBeVisible();
});

test("a parent's Home fits a phone in Arabic, and shows a guardian only what they may see", async ({
  as,
}) => {
  const phone = await as("guardian-demo-1", { phone: true, language: "ar" });
  await phone.setViewportSize({ width: 360, height: 740 });
  await open(phone, "/");
  const main = phone.getByRole("main");
  await expect(main.getByRole("button", { name: "كل أطفالي" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await main
    .getByRole("region", { name: "كيف حالهم" })
    .getByRole("listitem")
    .nth(1)
    .getByRole("link")
    .scrollIntoViewIfNeeded();
  expect(
    await phone.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBe(0);
  const small = await main
    .getByRole("link")
    .evaluateAll((links) =>
      links.flatMap((a) => (a.getBoundingClientRect().height < 44 ? [a.textContent] : [])),
    );
  expect(small).toEqual([]);

  // Abdur-Rahman's grades, best first, read from right to left.
  const line = main.getByRole("region", { name: "كيف حالهم" }).getByRole("listitem").nth(1);
  const places = await line
    .locator("bdi")
    .filter({ hasText: "A" })
    .first()
    .evaluate((bdi) => {
      const text = bdi.firstChild;
      return Array.from((text?.textContent ?? "").matchAll(/[A-F]/g), ({ index }) => {
        const range = document.createRange();
        if (text) {
          range.setStart(text, index);
          range.setEnd(text, index + 1);
        }
        return range.getBoundingClientRect().left;
      });
    });
  expect(places.length).toBeGreaterThan(2);
  expect(places).toEqual(places.toSorted((a, b) => b - a));

  // Safiya's second home: a court order keeps her grades and work from Waleed.
  const waleed = await as("guardian-62");
  await open(waleed, "/");
  const his = waleed.getByRole("main");
  await expect(his.getByRole("group", { name: "Choose a child" })).toHaveCount(0);
  await expect(his.getByRole("region", { name: "How they are doing" })).toContainText("Safiya");
  await expect(his.locator('a[href^="/work/"], a[href^="/grades"]')).toHaveCount(0);
  await expect(his).not.toContainText(/missing|grade/i);
});
