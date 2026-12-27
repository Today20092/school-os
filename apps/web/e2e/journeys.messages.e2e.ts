import { expect, type Locator, type Page } from "@playwright/test";
import { open, test } from "./people.ts";

// What Enter does in a message box (issue 747). Only Grace Okafor changes the saved choice, and the
// family's parent; both put it back, since journeys share one school.
test.describe.configure({ timeout: 120_000 });

const box = (page: Page) => page.getByRole("textbox", { name: "Reply" });
const sent = (page: Page, text: string) => page.getByRole("article").getByText(text);
const enterSends = (page: Page) => page.getByRole("checkbox", { name: "Send with Enter" });

/** Writes to Abdur-Rahman's family on the open New message form; Enter in the message sends it. */
async function compose(page: Page, subject: string) {
  await open(page, "/inbox?compose=true");
  const form = page.getByRole("form", { name: "New message" });
  await form.getByRole("combobox", { name: "Class" }).click();
  await page.getByRole("option", { name: "Math 7" }).click();
  await form.getByRole("checkbox", { name: /^Abdur-Rahman/ }).check();
  await form.getByLabel("Subject").fill(subject);
  const message = form.getByRole("textbox", { name: "Message" });
  await message.fill("First line");
  await message.press("Shift+Enter");
  await message.pressSequentially("Second line");
  await message.press("Enter");
  await expect(page).toHaveURL(/[?&]c=/);
  await expect(sent(page, "First line\nSecond line")).toBeVisible();
}

/** Does `act` and waits for the server to save the choice it changes, before a page load reads it. */
async function saving(page: Page, act: () => Promise<void>) {
  const saved = page.waitForResponse((r) => r.url().includes("setEnterToSend") && r.ok());
  await act();
  await saved;
}

/** An Enter that confirms an input-method choice, which must never send. */
const composingEnter = (field: Locator) =>
  field.dispatchEvent("keydown", { key: "Enter", isComposing: true });

test("a teacher and a parent send with Enter, and the parent can turn it off", async ({ as }) => {
  const subject = "Journey: Enter sends";
  const teacher = await as("staff-math");
  await compose(teacher, subject);
  await box(teacher).fill("From the teacher");
  await composingEnter(box(teacher));
  await expect(box(teacher)).toHaveValue("From the teacher");
  await box(teacher).press("Enter");
  await expect(box(teacher)).toHaveValue("");
  await expect(sent(teacher, "From the teacher")).toBeVisible();

  const parent = await as("guardian-demo-1");
  await open(parent, "/inbox");
  await parent.getByRole("link", { name: new RegExp(subject) }).click();
  await expect(parent.getByText("Shift + Enter adds a line")).toBeVisible();
  await box(parent).fill("From the parent");
  await box(parent).press("Enter");
  await expect(box(parent)).toHaveValue("");
  await expect(sent(parent, "From the parent")).toBeVisible();

  await saving(parent, () => enterSends(parent).press("Space"));
  await expect(parent.getByText("Ctrl + Enter sends")).toBeVisible();
  await parent.reload();
  await expect(enterSends(parent)).not.toBeChecked();
  await box(parent).fill("Kept");
  await box(parent).press("Enter");
  await expect(box(parent)).toHaveValue("Kept\n");
  await box(parent).press("ControlOrMeta+Enter");
  await expect(box(parent)).toHaveValue("");
  await expect(sent(parent, "Kept")).toBeVisible();
  await saving(parent, () => enterSends(parent).click());
  await expect(parent.getByText("Shift + Enter adds a line")).toBeVisible();
});

test("staff have one choice for Messages and Staff Hub", async ({ as }) => {
  const page = await as("staff-homeroom-1");
  const openSettings = async () => {
    await open(page, "/staff-hub");
    await page.getByRole("button", { name: "Staff Hub settings" }).click();
    return page.getByRole("dialog", { name: "Preferences" });
  };
  const save = async (on: boolean) => {
    const dialog = await openSettings();
    await dialog.getByRole("checkbox", { name: "Send with Enter" }).setChecked(on);
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();
  };
  await save(false);
  await open(page, "/inbox?compose=true");
  await expect(enterSends(page)).not.toBeChecked();
  // check() would read before the choice re-renders.
  await saving(page, () => enterSends(page).click());
  await expect(enterSends(page)).toBeChecked();
  await expect(page.getByText("Shift + Enter adds a line")).toBeVisible();
  const dialog = await openSettings();
  await expect(dialog.getByRole("checkbox", { name: "Send with Enter" })).toBeChecked();
});

test("on a touch keyboard Enter adds a line, in Messages and in Staff Hub", async ({ as }) => {
  const page = await as("staff-math", { phone: true });
  await open(page, "/inbox?compose=true");
  const message = page.getByRole("textbox", { name: "Message" });
  await expect(page.getByText("Enter adds a line")).toBeVisible();
  await expect(enterSends(page)).toHaveCount(0);
  await message.fill("One");
  await message.press("Enter");
  await expect(message).toHaveValue("One\n");

  await open(page, "/staff-hub");
  await page.getByRole("button", { name: "New message" }).click();
  await page.getByRole("combobox", { name: "Who?" }).fill("grade 6");
  await page
    .getByRole("dialog")
    .getByRole("option", { name: /Grade 6 team/ })
    .click();
  const staff = page.getByRole("textbox", { name: "Message" });
  await staff.fill("One");
  await staff.press("Enter");
  await expect(staff).toHaveValue("One\n");
});
