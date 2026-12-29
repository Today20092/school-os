import { expect, test, type Locator, type Page } from "@playwright/test";
import { signIn } from "./sign-in.ts";

// Keyboard-only checks: every step here uses keys, never a click (docs/usability.md).

const teacher = "staff-math";

/** Opens `path` as `viewer` and waits for the page heading. */
async function open(page: Page, viewer: string, path = "/", language = "en") {
  await signIn(page, viewer, language);
  await page.goto(path);
  await expect(page.getByRole("main").getByRole("heading").first()).toBeVisible();
}

/** Presses Tab until `target` has focus, as someone without a mouse would. */
async function tabTo(page: Page, target: Locator, max = 80) {
  for (let i = 0; i < max; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error(`Tab never reached ${target.toString()}`);
}

const focused = (page: Page) => page.locator("*:focus");

test("skip link is the first Tab stop and moves focus to main", async ({ page }) => {
  await open(page, teacher);
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to content" });
  await expect(skip).toBeFocused();
  await expect(skip).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
});

test("landmarks: one main, a navigation, one h1", async ({ page }) => {
  await open(page, teacher, "/classes");
  await expect(page.getByRole("main")).toHaveCount(1);
  await expect(page.getByRole("navigation").first()).toBeAttached();
  await expect(page.locator("h1")).toHaveCount(1);
});

test("sidebar links work by keyboard", async ({ page }) => {
  await open(page, teacher);
  await tabTo(page, page.getByRole("link", { name: "Classes", exact: true }));
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/classes$/);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
});

test("View as switcher works by keyboard, and Escape returns focus", async ({ page }) => {
  await open(page, teacher);
  const trigger = page.locator("[data-sidebar=footer] button[aria-haspopup]").first();
  await tabTo(page, trigger);
  const before = await trigger.textContent();

  await page.keyboard.press("Enter");
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(trigger).toBeFocused();

  // Open again, move to someone else and pick them.
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menu")).toBeVisible();
  for (let i = 0; i < 10; i++) {
    await page.keyboard.press("ArrowDown");
    const item = focused(page);
    if (
      (await item.getAttribute("role")) === "menuitemradio" &&
      (await item.getAttribute("aria-checked")) === "false"
    )
      break;
  }
  await page.keyboard.press("Enter");
  await expect(trigger).not.toHaveText(before ?? "");
  // A radio menu stays open after a choice; Escape closes it.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
});

test("phone account sheet opens and closes by keyboard, focus returns", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await open(page, teacher);
  const button = page.getByRole("button", { name: "Account and theme" });
  await tabTo(page, button);
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole("group", { name: "Colour theme" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(button).toBeFocused();
});

test("phone bottom menu goes to a place by keyboard", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await open(page, teacher);
  const menu = page.getByRole("navigation", { name: "Menu" });
  await tabTo(page, menu.getByRole("link", { name: "Classes" }), 200);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Your classes" })).toBeVisible();
  await expect(menu.locator('[aria-current="page"]')).toHaveText("Classes");
  // Text at twice the size still fits the screen.
  await page.addStyleTag({ content: "html { font-size: 200% }" });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

/** The gradebook of the teacher's first class. */
async function gradebook(page: Page, language = "en") {
  await open(page, teacher, "/classes", language);
  const href = await page.locator('main a[href*="/classes/"]').first().getAttribute("href");
  await page.goto(`${href ?? "/classes"}/grades`);
  await expect(page.locator("[data-cell]").first()).toBeVisible();
}

test("gradebook dialog closes with Escape, focus returns to its button", async ({ page }) => {
  await gradebook(page);
  const button = page.getByRole("button", { name: "Grading rules" });
  await tabTo(page, button, 200);
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Grading rules" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(button).toBeFocused();
});

test("gradebook: Enter saves a score and moves down the column", async ({ page }) => {
  await gradebook(page);
  const first = page.locator("[data-cell]").first();
  await first.focus();
  const cell = await first.getAttribute("data-cell");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("7");
  await page.keyboard.press("Enter");
  await expect(focused(page)).toHaveAttribute("data-cell", /.+/);
  await expect(focused(page)).not.toHaveAttribute("data-cell", cell ?? "");
  await expect(first).toHaveValue("7");
  await expect(first).toHaveAttribute("data-saving", "false");
});

/** The gradebook with every column held, without holding work other tests read. */
async function heldGradebook(page: Page, language = "en") {
  await page.route("**/rpc/gradebook/section*", async (route) => {
    const response = await route.fetch();
    const body: { json: { lineItems: { id: string }[]; held: string[] } } = await response.json();
    body.json.held = body.json.lineItems.map((li) => li.id);
    await route.fulfill({ response, json: body });
  });
  await gradebook(page, language);
}

for (const { name, width, language, text } of [
  { name: "a phone", width: 375, language: "en", text: 100 },
  { name: "a phone in Arabic", width: 375, language: "ar", text: 100 },
  { name: "a phone with large text", width: 375, language: "en", text: 200 },
  { name: "a phone with large text in Arabic", width: 375, language: "ar", text: 200 },
  { name: "a tablet", width: 800, language: "en", text: 100 },
  { name: "a tablet in Arabic", width: 800, language: "ar", text: 100 },
  { name: "a tablet with large text", width: 800, language: "en", text: 200 },
  { name: "a tablet with large text in Arabic", width: 800, language: "ar", text: 200 },
  { name: "a small computer with large text", width: 1152, language: "en", text: 200 },
  { name: "a small computer with large text in Arabic", width: 1152, language: "ar", text: 200 },
  { name: "a small computer", width: 1000, language: "en", text: 100 },
  { name: "a computer in Arabic", width: 1280, language: "ar", text: 100 },
] as const)
  test(`gradebook on ${name}: focus stays between the pinned names and the far edge`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await heldGradebook(page, language);
    await page.addStyleTag({ content: `html { font-size: ${text}% }` });
    if (text === 200) await expect(page.locator("html")).toHaveAttribute("data-large-text", "");
    // On a computer the menu is open, which leaves the grid the least room.
    if (width >= 768)
      await expect(page.locator("[data-slot=sidebar][data-state=expanded]")).toBeVisible();
    /** How much of what has the focus is behind the names or past an edge, in pixels. */
    const covered = () =>
      page.evaluate(() => {
        const names = document.querySelector("thead th");
        const grid = document.querySelector("table")?.parentElement?.getBoundingClientRect();
        const box = document.activeElement?.getBoundingClientRect();
        if (!names || !grid || !box) throw new Error("no focus, names or grid");
        // Where there is no room for both, the names scroll away with the scores.
        const pinned = getComputedStyle(names).position === "sticky";
        const { left, right } = pinned
          ? names.getBoundingClientRect()
          : { left: grid.right, right: grid.left };
        const hidden =
          document.dir === "rtl"
            ? Math.max(box.right - left, grid.left - box.left)
            : Math.max(right - box.left, box.right - grid.right);
        // A box wider than the whole grid can only fill it.
        return hidden - Math.max(0, box.width - grid.width);
      });
    /** How far down the page has scrolled, in whichever element scrolls. */
    const down = () =>
      page.locator("table").evaluate((el) => {
        let sum = 0;
        for (let at: Element | null = el; at; at = at.parentElement) sum += at.scrollTop;
        return sum;
      });
    const links = page.locator("thead th a");
    const cells = page.locator('[data-cell^="0:"]');
    for (const row of [links, cells]) {
      const count = await row.count();
      expect(count).toBeGreaterThan(5);
      await row.first().focus();
      // The page above the grid takes a moment to settle after the text size changes.
      let top = -1;
      await expect.poll(async () => top === (top = await down()), { intervals: [100] }).toBe(true);
      const forward = Array.from({ length: count - 1 }, (_, i) => i + 1);
      const back = forward.map((i) => i - 1).reverse();
      for (const [key, stops] of [
        ["Tab", forward],
        ["Shift+Tab", back],
      ] as const)
        for (const i of stops) {
          await page.keyboard.press(key);
          await expect(row.nth(i)).toBeFocused();
          expect.soft(await covered(), `${key} to column ${i + 1}`).toBeLessThanOrEqual(1);
          expect(await down(), `${key} to column ${i + 1}`).toBe(top);
        }
    }
    // Down the column, the scores stay where they are.
    await cells.nth(2).focus();
    const scrolled = () => page.locator("table").evaluate((el) => el.parentElement?.scrollLeft);
    const before = await scrolled();
    await page.keyboard.press("ArrowDown");
    await expect(page.locator('[data-cell="1:2"]')).toBeFocused();
    expect(await scrolled()).toBe(before);
  });

test.describe("gradebook by pointer", () => {
  test.use({ hasTouch: true, viewport: { width: 800, height: 900 } });
  for (const language of ["en", "ar"])
    for (const edge of ["names", "far edge"])
      for (const pointer of ["mouse", "touchscreen"] as const)
        test(`a ${pointer} press on a posting link half past the ${edge} follows it (${language})`, async ({
          page,
        }) => {
          await heldGradebook(page, language);
          const link = page.locator("thead th a").nth(3);
          const href = (await link.getAttribute("href")) ?? "no link";
          // Leaves 16 px of the link in view, and gives the middle of those.
          const at = await link.evaluate((el, atNames) => {
            const grid = el.closest("table")?.parentElement;
            const names = document.querySelector("thead th")?.getBoundingClientRect();
            if (!grid || !names) throw new Error("no grid");
            const rtl = document.dir === "rtl";
            const fromLeft = atNames !== rtl;
            const room = grid.getBoundingClientRect();
            const line = atNames ? (rtl ? names.left : names.right) : rtl ? room.left : room.right;
            const box = el.getBoundingClientRect();
            grid.scrollLeft += fromLeft ? box.right - line - 16 : box.left - line + 16;
            const now = el.getBoundingClientRect();
            return {
              shown: fromLeft ? now.right - line : line - now.left,
              x: fromLeft ? line + 8 : line - 8,
              y: now.top + now.height / 2,
            };
          }, edge === "names");
          expect(Math.abs(at.shown - 16)).toBeLessThan(2);
          if (pointer === "mouse") await page.mouse.click(at.x, at.y, { delay: 100 });
          else await page.touchscreen.tap(at.x, at.y);
          await expect(page).toHaveURL(new RegExp(`${href}$`));
        });
});

test("fast grading: Enter in the score saves and opens the next student", async ({ page }) => {
  await open(page, teacher);
  await tabTo(page, page.getByRole("button", { name: /^Show all/ }), 200);
  await page.keyboard.press("Enter");
  await tabTo(page, page.getByRole("link", { name: /pieces of work to grade/ }), 200);
  await page.keyboard.press("Enter");

  const progress = page.getByText(/\d+ of \d+ graded/);
  await expect(progress).toBeVisible();
  const graded = Number(/(\d+) of/.exec((await progress.textContent()) ?? "")?.[1]);
  const score = page.getByRole("spinbutton", { name: "Score" });
  for (let i = 0; i < 2; i++) {
    // The score has focus on arrival, so a teacher types, presses Enter, and types again.
    await expect(score).toBeFocused();
    const student = await page.locator("main form h3").textContent();
    await page.keyboard.type(String(14 + i));
    await page.keyboard.press("Enter");
    await expect(progress).toContainText(`${graded + i + 1} of 3 graded`);
    await expect(page.locator("main form h3")).not.toHaveText(student ?? "");
  }
});
