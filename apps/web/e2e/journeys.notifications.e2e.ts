import { expect, type Locator, type Page } from "@playwright/test";
import { open, test, toast } from "./people.ts";

// A message in the corner never keeps the next button from the person (issue 902).
test.describe.configure({ timeout: 90_000 });

const messages = (page: Page) => page.locator('[data-slot="toast"]');

/** The middle of `target` on screen. */
async function middle(target: Locator) {
  const box = await target.boundingBox();
  if (!box) throw new Error("not on screen");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/**
 * Records a drill of a new kind from the keyboard, with the pointer resting where the message comes
 * up, or out of its way. Ends with the message on top of that kind's Rename button.
 */
async function coveredRename(page: Page, kind: string, language: "en" | "ar", rest: boolean) {
  const ar = language === "ar";
  await page.setViewportSize({ width: 900, height: 700 });
  // Another journey can write to this person at any time, and a Staff Hub alert on screen makes the
  // saved messages beside it stay too. Left unanswered, neither live call brings one or fails.
  await page.route("**/staff-hub/events**", () => {});
  await page.route("**/rpc/staffHub/pulse", () => {});
  await open(page, "/drills");
  // Room to bring the last button of the page up to the message.
  await page.addStyleTag({ content: "main { padding-bottom: 12rem }" });
  await page.getByRole("combobox", { name: ar ? "النوع" : "Kind", exact: true }).click();
  await page.getByRole("option", { name: ar ? "نوع آخر…" : "Another kind…" }).click();
  await page.getByLabel(ar ? "اسم النوع الجديد" : "Name of the new kind").fill(kind);
  await page.getByLabel(ar ? "وقت البدء" : "Start time").fill("08:00");
  await page.getByLabel(ar ? "أداره" : "Run by").fill("Hana");
  const minutes = page.getByLabel(ar ? "المدة بالدقائق" : "Minutes it took");
  await minutes.fill("7");
  const at = { x: ar ? 200 : 700, y: 655 };
  if (rest) await page.mouse.move(at.x, at.y);
  else await page.mouse.move(450, 200);
  await minutes.press("Enter");
  const message = messages(page).filter({ hasText: kind });
  await expect(message).toBeVisible();
  const rename = page.getByRole("button", { name: ar ? `تغيير اسم ${kind}` : `Rename ${kind}` });
  await expect(rename).toBeVisible();
  await rename.evaluate((el, y) => {
    const box = el.getBoundingClientRect();
    window.scrollBy(0, box.y + box.height / 2 - y);
  }, at.y);
  const spot = await middle(rename);
  await expect
    .poll(async () => {
      const box = await message.boundingBox();
      return (
        !!box &&
        spot.x > box.x &&
        spot.x < box.x + box.width &&
        spot.y > box.y &&
        spot.y < box.y + box.height
      );
    })
    .toBe(true);
  return { message, rename, spot };
}
const newName = (page: Page, kind: string, ar = false) =>
  page.getByLabel(ar ? `الاسم الجديد لـ ${kind}` : `New name for ${kind}`);

for (const language of ["en", "ar"] as const)
  test(`a saved message that comes up under a resting pointer leaves, and the button under it works, in ${language}`, async ({
    as,
  }) => {
    const page = await as("staff-principal", { language });
    const kind = `Rest ${language} ${Date.now()}`;
    const { message, rename, spot } = await coveredRename(page, kind, language, true);
    // A hand on the mouse is never quite still.
    await page.mouse.move(language === "ar" ? 202 : 702, 656);
    await expect(message).toHaveCount(0, { timeout: 10_000 });
    await page.mouse.click(spot.x, spot.y);
    await expect(newName(page, kind, language === "ar")).toBeFocused();
    await expect(rename).toHaveCount(0);
  });

test("a pointer that goes to a button under a saved message doesn't hold the message", async ({
  as,
}) => {
  const page = await as("staff-principal");
  const kind = `Reach ${Date.now()}`;
  const { message, rename, spot } = await coveredRename(page, kind, "en", false);
  await page.mouse.move(spot.x, spot.y, { steps: 8 });
  await expect(message).toHaveCount(0, { timeout: 10_000 });
  await rename.click();
  await expect(newName(page, kind)).toBeFocused();
});

for (const touch of [false, true])
  test(`the first press reaches a button under a saved message, by ${touch ? "touch" : "mouse"}`, async ({
    as,
  }) => {
    const page = await as("staff-principal", { touch });
    const kind = `Press ${touch ? "touch" : "mouse"} ${Date.now()}`;
    const { spot } = await coveredRename(page, kind, "en", false);
    const press = () =>
      touch ? page.touchscreen.tap(spot.x, spot.y) : page.mouse.click(spot.x, spot.y);
    await press();
    await expect(newName(page, kind)).toBeFocused();
  });

test("a saved message stays while it is hovered or focused on purpose, and closes by its button", async ({
  as,
}) => {
  test.slow();
  const page = await as("staff-principal");
  const kind = `Hold ${Date.now()}`;
  const { message } = await coveredRename(page, kind, "en", false);
  // Its title, with no button of the page under it.
  await page.evaluate(() => window.scrollTo(0, 0));
  const title = await middle(toast(page, `${kind} recorded`));
  await page.mouse.move(title.x, title.y, { steps: 8 });
  await page.waitForTimeout(7000);
  await expect(message).toBeVisible();
  await page.mouse.move(450, 200);
  await page.keyboard.press("F6");
  await expect(message).toBeFocused();
  await page.waitForTimeout(7000);
  await expect(message).toBeVisible();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(message).toHaveCount(0);
});

test("a saved message is held again once the button under it scrolls away", async ({ as }) => {
  const page = await as("staff-principal");
  const { message, spot } = await coveredRename(page, `Scroll ${Date.now()}`, "en", false);
  await page.mouse.move(spot.x, spot.y, { steps: 8 });
  // The pointer stays put; only empty page is under the message now.
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForTimeout(7000);
  await expect(message).toBeVisible();
  await page.mouse.move(450, 200);
  await expect(message).toHaveCount(0, { timeout: 10_000 });
});

test("a message with a button stays while it is hovered on purpose, and its button works", async ({
  as,
}) => {
  test.slow();
  const reader = await as("staff-homeroom-2", { touch: true });
  await open(reader, "/");
  // A button of the page behind the whole message.
  await reader.evaluate(() => {
    const under = document.createElement("button");
    under.style.cssText = "position:fixed;inset:auto 0 0;height:12rem";
    document.querySelector("main")?.append(under);
  });
  const text = `Journey: the message with a button ${Date.now()}`;
  const writer = await as("staff-homeroom-5");
  await open(writer, "/staff-hub");
  await writer.getByRole("main").getByRole("button", { name: "New message", exact: true }).click();
  const dialog = writer.getByRole("dialog", { name: "New message" });
  const name = "Leila Barakat";
  await dialog.getByRole("searchbox", { name: "To", exact: true }).fill(name);
  await dialog.getByRole("button", { name: new RegExp(name) }).click();
  await dialog.getByRole("button", { name: "Start a private chat" }).click();
  await dialog.getByRole("textbox", { name: "Message" }).fill(text);
  await dialog.getByRole("button", { name: "Send", exact: true }).click();

  // Other journeys can write to this person too: the newest alert is first, and any of them will do.
  const alerts = messages(reader).filter({ hasText: "New Staff Hub alerts" });
  const title = alerts.first().getByText("New Staff Hub alerts");
  await expect(title).toBeVisible();
  /** The alert that is in front now is still there `ms` after `act`, whatever else came in. */
  async function stays(act: () => Promise<void>, ms: number) {
    await alerts.evaluateAll((all) => all.forEach((el, i) => el.toggleAttribute("data-mark", !i)));
    await act();
    await reader.waitForTimeout(ms);
    // Three show at once, so only three newer ones may have taken its place.
    const stayed = await alerts.evaluateAll(
      (all) => all.length >= 3 || all.some((el) => el.hasAttribute("data-mark")),
    );
    expect(stayed).toBe(true);
  }
  await stays(() => title.hover(), 7000);
  await stays(() => title.tap(), 1000);
  await alerts.first().getByRole("button", { name: "Open message" }).click();
  await expect(reader).toHaveURL(/\/staff-hub\?/);
  await expect(reader.getByRole("article").first()).toBeVisible();
});
