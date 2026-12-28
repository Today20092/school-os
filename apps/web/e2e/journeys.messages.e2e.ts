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
  await page.getByRole("searchbox", { name: "To", exact: true }).fill("grade 6");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /Grade 6 team/ })
    .click();
  const staff = page.getByRole("textbox", { name: "Message" });
  await staff.fill("One");
  await staff.press("Enter");
  await expect(staff).toHaveValue("One\n");
});

/** Who waits for this person's reply, and one conversation wherever it is in the list. */
const needs = (page: Page) => page.getByRole("list", { name: /^Needs a reply/ });
const row = (page: Page, subject: string) =>
  page.getByRole("main").getByRole("listitem").filter({ hasText: subject });
const noReply = (within: Locator) => within.getByRole("button", { name: /^No reply needed/ });
const undo = (page: Page) => page.getByRole("button", { name: "Undo" });

/** The parent answers in the conversation, which their list calls by the child's first name. */
async function answer(parent: Page, subject: string, text: string) {
  await open(parent, "/inbox");
  await parent.getByRole("link", { name: subject }).click();
  await box(parent).fill(text);
  await box(parent).press("Enter");
  await expect(sent(parent, text)).toBeVisible();
}

test("a teacher sees which families wait, and clears one by replying or with No reply needed (issue 760)", async ({
  as,
}) => {
  const subject = `Journey: who waits ${crypto.randomUUID().slice(0, 8)}`;
  const teacher = await as("staff-math");
  const parent = await as("guardian-demo-1");
  await compose(teacher, subject);
  // Theirs is the last word, so nobody waits.
  await open(teacher, "/inbox");
  await expect(row(teacher, subject)).toBeVisible();
  await expect(needs(teacher).filter({ hasText: subject })).toHaveCount(0);

  await answer(parent, subject, "Is it due Monday?");
  await open(teacher, "/inbox");
  const waiting = row(teacher, subject);
  const group = needs(teacher).filter({ hasText: subject });
  await expect(group).toBeVisible();
  await expect(waiting.getByRole("link")).toHaveAccessibleName(
    /^Abdur-Rahman Haddad-Al-Rashidi · Parent · .*Nadia.*Math 7/,
  );
  // The count is that of the rows under it, and those are as high as any other row.
  await expect(async () => {
    const count = await needs(teacher).getByRole("listitem").count();
    await expect(teacher.getByRole("heading", { name: `Needs a reply ${count}` })).toBeVisible({
      timeout: 1000,
    });
  }).toPass();
  const other = teacher
    .getByRole("list", { name: "Everything else" })
    .getByRole("listitem")
    .first();
  const height = async (of: Locator) => Math.round((await of.boundingBox())?.height ?? 0);
  // A line between rows is one pixel.
  expect(Math.abs((await height(waiting)) - (await height(other)))).toBeLessThanOrEqual(1);

  // Reading it leaves it there: no longer unread, still waiting.
  await expect(waiting.getByRole("link")).toHaveAccessibleName(/Unread/);
  await waiting.getByRole("link").click();
  await expect(sent(teacher, "Is it due Monday?")).toBeVisible();
  await expect(waiting.getByRole("link")).not.toHaveAccessibleName(/Unread/);
  await expect(group).toBeVisible();

  // Marked in the open conversation, and taken back there.
  const article = teacher.getByRole("article");
  await noReply(article).click();
  await expect(article.getByText("Marked as no reply needed.")).toBeVisible();
  await expect(group).toHaveCount(0);
  await expect(undo(teacher)).toBeFocused();
  await undo(teacher).press("Enter");
  await expect(noReply(article)).toBeFocused();
  await expect(group).toBeVisible();

  // On the row: unseen until it is hovered or focused, and it all works from the keyboard.
  await open(teacher, "/inbox");
  await expect(group).toBeVisible();
  await expect(noReply(waiting)).toHaveCSS("opacity", "0");
  await waiting.hover();
  await expect(noReply(waiting)).toHaveCSS("opacity", "1");
  await teacher.mouse.move(0, 0);
  await expect(noReply(waiting)).toHaveCSS("opacity", "0");
  await waiting.getByRole("link").focus();
  await teacher.keyboard.press("Tab");
  await expect(noReply(waiting)).toBeFocused();
  await expect(noReply(waiting)).toHaveCSS("opacity", "1");
  await teacher.keyboard.press("Enter");
  await expect(undo(teacher)).toBeFocused();
  await expect(group).toHaveCount(0);
  await teacher.keyboard.press("Enter");
  await expect(waiting.getByRole("link")).toBeFocused();
  await expect(group).toBeVisible();
  await noReply(waiting).click();
  await expect(group).toHaveCount(0);
  // Undo with the row searched away: the focus goes to the search and stays there as they type on.
  const search = teacher.getByRole("searchbox", { name: "Search messages" });
  await search.fill("no such words");
  await expect(teacher.getByText("Nothing matches your search.")).toBeVisible();
  await undo(teacher).click();
  await expect(search).toBeFocused();
  await search.fill("");
  await teacher.keyboard.type(subject.slice(0, 20));
  await expect(group).toBeVisible();
  await teacher.keyboard.type(subject.slice(20));
  await expect(search).toHaveValue(subject);
  await expect(group).toBeVisible();
  await noReply(waiting).click();
  await expect(undo(teacher)).toBeFocused();

  // The family sees none of it: no group, no mark, no button.
  await open(parent, "/inbox");
  await expect(row(parent, subject)).toBeVisible();
  await expect(parent.getByText(/needs a reply|no reply needed|waiting for your/i)).toHaveCount(0);

  // They write again, so it is back, and a reply moves it out.
  await answer(parent, subject, "One more thing");
  await expect(parent.getByText(/no reply needed/i)).toHaveCount(0);
  await waiting.getByRole("link").click();
  await expect(sent(teacher, "One more thing")).toBeVisible();
  await expect(group).toBeVisible();
  await expect(undo(teacher)).toHaveCount(0);
  // Marked on the row and answered after all: a slow save leaves the focus where they type, and the
  // offer to undo goes away with the reply.
  let save = () => {};
  const saved = new Promise<void>((resolve) => (save = resolve));
  await teacher.route("**/rpc/messaging/update", async (route) => {
    await saved;
    await route.continue();
  });
  await waiting.hover();
  await noReply(waiting).click();
  await box(teacher).click();
  await teacher.keyboard.type("Yes, ");
  save();
  await expect(undo(teacher)).toBeVisible();
  await teacher.keyboard.type("Monday");
  await expect(box(teacher)).toHaveValue("Yes, Monday");
  await box(teacher).press("Enter");
  await expect(sent(teacher, "Yes, Monday")).toBeVisible();
  await expect(group).toHaveCount(0);
  await expect(noReply(article)).toHaveCount(0);
  await expect(undo(teacher)).toHaveCount(0);
});

test("on a phone No reply needed always shows, within a row's two lines (issue 760)", async ({
  as,
}) => {
  const subject = `Journey: phone waits ${crypto.randomUUID().slice(0, 8)}`;
  await compose(await as("staff-math"), subject);
  await answer(await as("guardian-demo-1"), subject, "Thanks, that answers it.");
  for (const language of ["en", "ar"] as const) {
    const teacher = await as("staff-math", { phone: true, language });
    await open(teacher, "/inbox");
    const waiting = row(teacher, subject);
    const button = waiting.getByRole("button");
    await expect(button).toHaveCSS("opacity", "1");
    expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    expect((await waiting.boundingBox())?.height).toBeLessThan(75);
    // Pressing the middle of the narrowest row opens it: the button isn't in the way.
    if (language === "en") {
      await teacher.setViewportSize({ width: 320, height: 640 });
      await waiting.getByRole("link").tap();
      await expect(sent(teacher, "Thanks, that answers it.")).toBeVisible();
      continue;
    }
    // An English subject on an Arabic page is cut at its end, not at its beginning.
    await expect(waiting.getByText(subject, { exact: true })).toHaveCSS("direction", "ltr");
    await button.tap();
    await expect(teacher.getByRole("button", { name: "تراجع" })).toBeVisible();
    await expect(waiting.getByRole("button")).toHaveCount(0);
  }
});

test("a parent's list leads with each child and can show one child (issue 760)", async ({ as }) => {
  const parent = await as("guardian-demo-1", { phone: true });
  await open(parent, "/inbox");
  const link = (name: RegExp) => parent.getByRole("main").getByRole("link", { name });
  const [layla, maryam] = [link(/^Layla · Sara Mansour/), link(/^Maryam · /)];
  const show = async (name: string) => {
    await parent.getByRole("group", { name: "Child" }).getByRole("button", { name }).tap();
  };
  const folder = async (name: string) => {
    await parent.getByRole("combobox", { name: "Show" }).tap();
    await parent.getByRole("option", { name, exact: true }).tap();
  };
  await show("Maryam");
  await expect(maryam.first()).toBeVisible();
  await expect(layla).toHaveCount(0);
  await show("Layla");
  await expect(layla.first()).toBeVisible();
  await expect(maryam).toHaveCount(0);
  // The folders stay in reach, for that child.
  await folder("Archived");
  await expect(parent.getByText("Nothing here yet.")).toBeVisible();
  await folder("Starred");
  await expect(layla.first()).toBeVisible();
  await folder("Inbox");
  await show("All");
  await expect(link(/^Abdur-Rahman · /).first()).toBeVisible();

  // When the other parent wrote last, the row says so, not that the teacher did.
  const father = await as("guardian-5");
  await open(father, "/inbox");
  await expect(row(father, "Missed homework this week")).toContainText(
    /Omar.*Sara Mansour.*(Samira: |You: )/,
  );
});
