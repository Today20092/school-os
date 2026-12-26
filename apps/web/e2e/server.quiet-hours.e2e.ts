import { expect, type Page } from "@playwright/test";
import { open, test } from "./people.ts";

// Quiet hours (issue 759): everyone chooses their own in one place, and the school only sets where
// people start and the hours families read. Those are the whole school's, so this runs alone and
// puts everything back.
test.describe.configure({ timeout: 180_000 });

const hold = (page: Page) =>
  page.getByRole("checkbox", { name: "Hold my notifications during quiet hours" });
const times = (page: Page, name = "Hold my notifications during quiet hours") => {
  const group = page.getByRole("group", { name });
  return { from: group.getByLabel("From"), until: group.getByLabel("Until") };
};

/** Does `act` and waits for the server to save it, before a page load reads it. */
async function saving(page: Page, procedure: "setQuietHours" | "setHours", act: () => unknown) {
  const saved = page.waitForResponse((r) => r.url().includes(procedure) && r.ok());
  await act();
  await saved;
}

async function expectTimes(page: Page, from: string, until: string) {
  await expect(hold(page)).toBeChecked();
  await expect(times(page).from).toHaveValue(from);
  await expect(times(page).until).toHaveValue(until);
}

test("everyone sets their own quiet hours, and the school's start leaves those who chose alone", async ({
  as,
}) => {
  const principal = await as("staff-principal");
  const parent = await as("guardian-demo-1");
  const teacher = await as("staff-math");
  const student = await as("student-demo-10");
  const start = "Start everyone with quiet hours";

  // The parent finds them beside their messages, and turns them on with the keyboard.
  await open(parent, "/inbox");
  await parent.getByRole("link", { name: "Quiet hours for notifications" }).click();
  await expect(parent.getByRole("heading", { name: "Quiet hours", level: 1 })).toBeVisible();
  await expect(hold(parent)).not.toBeChecked();
  await saving(parent, "setQuietHours", () => hold(parent).press("Space"));
  await expectTimes(parent, "21:00", "07:00");
  // The same time twice says why it isn't saved.
  await times(parent).until.fill("21:00");
  await times(parent).until.press("Enter");
  await expect(parent.getByText("Enter two different times.")).toBeVisible();
  await times(parent).until.fill("06:15");
  await saving(parent, "setQuietHours", () => times(parent).until.press("Enter"));
  await expect(parent.getByText("Enter two different times.")).toHaveCount(0);

  // The teacher finds them in the account menu, and Staff Hub settings shows the same choice.
  await open(teacher, "/");
  await teacher.getByRole("button", { name: /Sara Mansour/ }).click();
  await teacher.getByRole("menuitem", { name: "Quiet hours" }).click();
  await saving(teacher, "setQuietHours", () => hold(teacher).click());
  await times(teacher).from.fill("20:30");
  await saving(teacher, "setQuietHours", () => times(teacher).from.blur());
  await open(teacher, "/staff-hub");
  await teacher.getByRole("button", { name: "Staff Hub settings" }).click();
  await expect(
    teacher.getByRole("dialog").getByText("Quiet hours are 8:30 PM to 7:00 AM."),
  ).toBeVisible();
  await teacher.getByRole("dialog").getByRole("link", { name: "Change quiet hours" }).click();
  await expectTimes(teacher, "20:30", "07:00");

  // The principal sets where people start: the student follows it, the other two keep their own.
  await open(principal, "/school-settings");
  const startSwitch = principal.getByRole("checkbox", { name: start });
  await expect(startSwitch).not.toBeChecked();
  await saving(principal, "setHours", () => startSwitch.click());
  await times(principal, start).from.fill("22:00");
  await saving(principal, "setHours", () => times(principal, start).from.press("Enter"));
  await open(student, "/quiet-hours");
  await expectTimes(student, "22:00", "07:00");
  await open(parent, "/quiet-hours");
  await expectTimes(parent, "21:00", "06:15");
  await open(teacher, "/quiet-hours");
  await expectTimes(teacher, "20:30", "07:00");

  // Turned off is the student's own choice, whatever the school starts with.
  await saving(student, "setQuietHours", () => hold(student).click());
  await student.reload();
  await expect(hold(student)).not.toBeChecked();
  await expect(times(student).from).toHaveCount(0);

  for (const page of [parent, teacher])
    await saving(page, "setQuietHours", () => hold(page).click());
  await saving(principal, "setHours", () => startSwitch.click());
});

test("on a phone the account menu opens quiet hours and gets out of the way", async ({ as }) => {
  const parent = await as("guardian-demo-1", { phone: true });
  await open(parent, "/");
  await parent.getByRole("button", { name: "Account and theme" }).click();
  const sheet = parent.getByRole("dialog", { name: "Account and theme" });
  await sheet.getByRole("button", { name: /Parent/ }).click();
  await parent.getByRole("menuitem", { name: "Quiet hours" }).click();
  await expect(sheet).toBeHidden();
  await saving(parent, "setQuietHours", () => hold(parent).click());
  await expect(times(parent).from).toBeVisible();
  await saving(parent, "setQuietHours", () => hold(parent).click());
});

test("a parent reads when staff usually reply: the school's hours, never one person's own", async ({
  as,
}) => {
  const usually = "Teachers and the office usually reply during school hours";
  const school = "Tell families the school’s hours";
  const principal = await as("staff-principal");
  const teacher = await as("staff-math");
  const parent = await as("guardian-demo-1", { phone: true });
  const conversation = async (page: Page) => {
    await open(page, "/inbox");
    await page.locator('main a[href*="c="]').first().click();
    await expect(page.getByRole("textbox", { name: "Reply" })).toBeVisible();
  };

  await open(teacher, "/quiet-hours");
  await saving(teacher, "setQuietHours", () => hold(teacher).click());
  await conversation(parent);
  await expect(parent.getByText(`${usually}, 8:00 AM to 3:30 PM.`)).toBeVisible();
  // It is for families: staff don't read it.
  await conversation(teacher);
  await expect(teacher.getByText(usually)).toHaveCount(0);
  // Daniel Toure teaches here too, but in this conversation about his daughter he is the parent.
  const father = await as("staff-homeroom-4");
  await open(father, "/inbox");
  await father.getByRole("link", { name: /Question about the field trip/ }).click();
  await expect(father.getByText(usually)).toBeVisible();

  await open(principal, "/school-settings");
  const until = times(principal, school).until;
  await until.fill("07:00");
  await until.press("Enter");
  await expect(
    principal.getByText("Enter both times, with the end after the start."),
  ).toBeVisible();
  await until.fill("14:45");
  await saving(principal, "setHours", () => until.press("Enter"));
  await conversation(parent);
  await expect(parent.getByText(`${usually}, 8:00 AM to 2:45 PM.`)).toBeVisible();

  const tell = principal.getByRole("checkbox", { name: school });
  await saving(principal, "setHours", () => tell.click());
  await conversation(parent);
  await expect(parent.getByText(`${usually}.`)).toBeVisible();

  await saving(principal, "setHours", () => tell.click());
  await until.fill("15:30");
  await saving(principal, "setHours", () => until.press("Enter"));
  await open(teacher, "/quiet-hours");
  await saving(teacher, "setQuietHours", () => hold(teacher).click());
});
