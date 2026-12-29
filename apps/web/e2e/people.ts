import { expect, test as base, type BrowserContext, type Page } from "@playwright/test";
import { signIn } from "./sign-in.ts";

type Options = {
  /** Narrow touch screen, for the Arabic phone steps. */
  phone?: boolean;
  /** A touch screen of desktop shape, used with a mouse (an iPad in Split View). */
  touch?: boolean;
  language?: "en" | "ar";
  /** Another refusal or failure this person meets on purpose, besides 403. */
  refused?: 400 | 404 | 409 | 500;
};

/**
 * Tests where several people have the app open at once, each on their own device: `as` signs a
 * person in on a new one. The test fails on any console error except a refused call (403, or `refused`), which is
 * how the server turns someone away.
 */
export const test = base.extend<{ as: (personId: string, options?: Options) => Promise<Page> }>({
  as: async ({ browser }, provide) => {
    const devices: BrowserContext[] = [];
    const problems: string[] = [];
    await provide(async (personId, options = {}) => {
      const { phone = false, touch = false, language = "en", refused = 403 } = options;
      const device = await browser.newContext(
        phone
          ? { viewport: { width: 375, height: 700 }, isMobile: true, hasTouch: true }
          : { hasTouch: touch },
      );
      devices.push(device);
      const page = await device.newPage();
      page.on("console", (message) => {
        if (
          message.type() === "error" &&
          // Only a test that takes its own device offline can cause this.
          !message.text().includes("net::ERR_INTERNET_DISCONNECTED") &&
          ![403, refused].some((status) => message.text().includes(`status of ${status}`))
        )
          problems.push(`${personId}: ${message.text()}`);
      });
      page.on("pageerror", (error) => problems.push(`${personId}: ${error.message}`));
      await signIn(page, personId, language);
      return page;
    });
    await Promise.all(devices.map((device) => device.close()));
    expect(problems).toEqual([]);
  },
});

/** Opens `path` afresh, so what it shows comes from the server, and waits until it has loaded. */
export async function open(page: Page, path: string) {
  await page.goto(path);
  await expect(page.getByRole("main").getByRole("heading").first()).toBeVisible();
  await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0);
}

/** Presses "Post scores" on the grading page, and again in the question that says how many show. */
export async function postScores(page: Page) {
  await page.getByRole("button", { name: "Post scores" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Post scores" }).click();
  await expect(page.getByText(/^Scores are posted\./)).toBeVisible();
}

/** Hides posted scores again. */
export async function holdScores(page: Page) {
  await page.getByRole("button", { name: "When I post them" }).click();
  await expect(page.getByText(/^Scores are held\./)).toBeVisible();
}

/** A toast; the screen-reader announcer shows the same text, so this looks only in the toasts. */
export const toast = (page: Page, text: string | RegExp) =>
  page.getByRole("region", { name: "Notifications" }).getByText(text);
