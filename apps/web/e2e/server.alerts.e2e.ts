import { expect, type Page } from "@playwright/test";
import { open, test, toast } from "./people.ts";

// Emergency alerts (issue 595). An alert puts an urgent notice on every family's Home, where the
// parallel journeys look for their own, so these run in the `server` project, one at a time.
// Texts go to a sender that sends nothing in development (apps/server/src/alerts.ts).
test.describe.configure({ timeout: 90_000 });

/** The principal deletes a notice this test made from Home. */
async function deleteNotice(principal: Page, title: string) {
  await principal
    .getByRole("region", { name: "Announcements" })
    .getByRole("button", { name: title })
    .click();
  const notice = principal.getByRole("dialog", { name: title });
  await notice.getByRole("button", { name: "Delete", exact: true }).click();
  await notice.getByRole("button", { name: "Delete for everyone" }).click();
  await expect(toast(principal, "Deleted")).toBeVisible();
  await expect(notice).toHaveCount(0);
}

/** Holds the answer to an alert until `arrive`, and counts the alerts sent. */
async function slowAnswer(page: Page) {
  let arrive = () => {};
  const answered = new Promise<void>((resolve) => (arrive = resolve));
  let sent = 0;
  await page.route("**/rpc/alerts/send", async (route) => {
    sent++;
    const response = await route.fetch();
    await answered;
    await route.fulfill({ response }).catch(() => {}); // A reload no longer waits for it.
  });
  return { arrive, sent: () => sent };
}

/** The alert is the first thing under the page title on this staff member's Home. */
async function leadsHome(staff: Page, section: string, message: string) {
  const first = staff.getByRole("main").getByRole("region").first();
  await expect(first).toHaveAccessibleName(section);
  await expect(first.getByRole("listitem").first()).toContainText(message);
}

test("the principal tests, sends and closes an emergency alert; families and staff see it, and only the principal can send one", async ({
  as,
}) => {
  const title = "Journey: burst pipe in the gym";
  const message = `${title}. Pick up your children at the front gate.`;
  const allClear = "Journey: the pipe is fixed";
  const principal = await as("staff-principal");
  const parent = await as("guardian-demo-1"); // Nadia, a parent of three
  const teacher = await as("staff-math"); // Sara, no child at the school
  const office = await as("staff-office");
  const attention = parent.getByRole("region", { name: "Needs you" });

  // Principal: from Home, writes the alert and first sends a test, which only the sender gets.
  await open(principal, "/");
  await principal.getByRole("link", { name: "Send emergency alert" }).click();
  await principal.getByRole("button", { name: "Write my own" }).click();
  const box = principal.getByRole("textbox", { name: "Message" });
  await expect(box).toHaveValue("");
  await expect(principal.getByRole("button", { name: "Review and send" })).toBeDisabled();
  await box.fill(message);
  await principal.getByRole("button", { name: "Send a test to me" }).click();
  await expect(toast(principal, "Test sent to your phone.")).toBeVisible();
  await open(parent, "/");
  await expect(attention).toBeVisible();
  await expect(parent.getByText(title)).toHaveCount(0);
  await open(teacher, "/");
  await expect(teacher.getByText(title)).toHaveCount(0);

  // Reviews who it reaches, goes back once to fix the wording, and sends it.
  await principal.getByRole("button", { name: "Review and send" }).click();
  await expect(principal.getByRole("heading", { name: "Send this alert?" })).toBeVisible();
  await expect(principal.getByText(message)).toBeVisible();
  await principal.getByRole("button", { name: "Back to edit" }).click();
  await box.fill(`${message} Thank you.`);
  await principal.getByRole("button", { name: "Review and send" }).click();
  await expect(principal.getByText(`${message} Thank you.`)).toBeVisible();
  const reach = await principal
    .getByText(/^This goes to \d+ phones in \d+ families\.$/)
    .innerText();
  const phones = /\d+/.exec(reach)?.[0] ?? "";
  expect(Number(phones)).toBeGreaterThan(0);
  await expect(
    principal.getByText("Staff see it in the app too, at the top of Home."),
  ).toBeVisible();
  // The texts take a while: the page says so and offers no second send.
  const slow = await slowAnswer(principal);
  await principal.getByRole("button", { name: `Send to ${phones} phones` }).click();
  await expect(principal.getByText(/^The alert is still being sent\./)).toBeVisible();
  await expect(principal.getByRole("button", { name: "Sending…" })).toBeDisabled();
  await expect(principal.getByRole("button", { name: "Back to edit" })).toBeDisabled();
  slow.arrive();
  await expect(principal.getByRole("heading", { name: "Alert sent" })).toBeVisible();
  expect(slow.sent()).toBe(1);

  // Parent: it leads Home, above everything about the child.
  await open(parent, "/");
  await expect(attention.getByRole("listitem").first()).toContainText(`${message} Thank you.`);

  // A teacher with no child here and the office see it first on Home too, but can't send one.
  for (const staff of [teacher, office]) {
    await open(staff, "/");
    await leadsHome(staff, "Emergency alerts", `${message} Thank you.`);
    await expect(staff.getByRole("link", { name: "Send emergency alert" })).toHaveCount(0);
  }
  for (const blocked of [office, teacher]) {
    await open(blocked, "/alerts");
    await expect(blocked.getByText("Only the principal can send emergency alerts.")).toBeVisible();
    await expect(blocked.getByRole("main").getByRole("textbox")).toHaveCount(0);
    await expect(blocked.getByRole("main").getByRole("button")).toHaveCount(0);
  }

  // Principal: Home says it is still open until the all clear goes out.
  await principal.getByRole("link", { name: "Back to home" }).click();
  await expect(principal.getByText(/^Today's alert is still open/)).toContainText(title);
  await principal.getByRole("link", { name: "Write “All clear”" }).click();
  await expect(box).toHaveValue(/All clear\. The situation is over/);
  await box.fill(`${allClear}. School is open.`);
  await principal.getByRole("button", { name: "Review and send" }).click();
  await principal.getByRole("button", { name: `Send to ${phones} phones` }).click();
  await expect(principal.getByRole("heading", { name: "Alert sent" })).toBeVisible();
  await open(parent, "/");
  await expect(attention.getByText(allClear, { exact: true })).toBeVisible();
  for (const staff of [teacher, office]) {
    await open(staff, "/");
    await leadsHome(staff, "Emergency alerts", `${allClear}. School is open.`);
  }
  await open(principal, "/");
  await expect(principal.getByText(/^Today's alert is still open/)).toHaveCount(0);

  // Deleting both notices clears the parent's Home for the tests that follow.
  await deleteNotice(principal, allClear);
  await deleteNotice(principal, title);
  await open(parent, "/");
  await expect(attention).toBeVisible();
  await expect(parent.getByText(title)).toHaveCount(0);
  await expect(parent.getByText(allClear)).toHaveCount(0);
  await open(teacher, "/");
  await expect(teacher.getByRole("region", { name: "Emergency alerts" })).toHaveCount(0);
});

test("with the school setting off, families get the alert and a teacher sees nothing, even once it is on again", async ({
  as,
}) => {
  const title = "Journey: ice on the car park";
  const principal = await as("staff-principal");
  const parent = await as("guardian-demo-1");
  const teacher = await as("staff-math");
  const setting = principal.getByRole("checkbox", { name: "Show emergency alerts to staff" });
  /** Switches the setting with the keyboard and waits until the server has saved it. */
  const toggle = async (on: boolean) => {
    await open(principal, "/school-settings");
    await expect(setting).toBeChecked({ checked: !on });
    await setting.focus();
    await principal.keyboard.press("Space");
    await expect(toast(principal, "Saved")).toBeVisible();
    await expect(setting).toBeChecked({ checked: on });
  };

  await toggle(false);
  await open(principal, "/alerts?template=custom");
  await principal
    .getByRole("textbox", { name: "Message" })
    .fill(`${title}. Use the side entrance.`);
  await principal.getByRole("button", { name: "Review and send" }).click();
  await expect(principal.getByText(/^This goes to \d+ phones in \d+ families\.$/)).toBeVisible();
  await expect(principal.getByText(/^Staff don't see it in the app/)).toBeVisible();
  await principal.getByRole("button", { name: /^Send to \d+ phones$/ }).click();
  await expect(principal.getByRole("heading", { name: "Alert sent" })).toBeVisible();
  await expect(principal.getByText(/^Staff don't see it in the app/)).toBeVisible();

  const attention = parent.getByRole("region", { name: "Needs you" });
  await open(parent, "/");
  await expect(attention.getByRole("listitem").first()).toContainText(title);
  await open(teacher, "/");
  await expect(teacher.getByText(title)).toHaveCount(0);

  // Put back for the tests that follow. It counts from the next alert, so this one stays hidden.
  await toggle(true);
  await open(teacher, "/");
  await expect(teacher.getByText(title)).toHaveCount(0);

  await open(principal, "/");
  await deleteNotice(principal, title);
  await open(parent, "/");
  await expect(attention).toBeVisible();
  await expect(parent.getByText(title)).toHaveCount(0);
});

test("after a reload during a send, the principal is warned before sending again, until they have checked", async ({
  as,
}) => {
  const title = "Journey: smoke in the kitchen";
  const second = "Journey: everyone is outside";
  const principal = await as("staff-principal");
  const warning = principal.getByText(
    /^We can't tell whether the alert you started on .+ went out\. It may still be going out\./,
  );
  await open(principal, "/alerts?template=custom");
  await principal.getByRole("textbox", { name: "Message" }).fill(`${title}. Stay outside.`);
  await principal.getByRole("button", { name: "Review and send" }).click();
  const slow = await slowAnswer(principal);
  await principal.getByRole("button", { name: /^Send to \d+ phones$/ }).click();
  await expect(principal.getByText(/^The alert is still being sent\./)).toBeVisible();
  await expect.poll(slow.sent).toBe(1);

  // The browser asks first; the principal reloads all the same.
  const asked: string[] = [];
  principal.on("dialog", (dialog) => {
    asked.push(dialog.type());
    void dialog.accept();
  });
  await principal.reload();
  expect(asked).toEqual(["beforeunload"]);
  slow.arrive();
  await expect(warning).toBeVisible();
  await expect(principal.getByText(/^The alert is still being sent\./)).toHaveCount(0);
  // A warning, not a lock: in an emergency they can still go on.
  await principal.getByRole("textbox", { name: "Message" }).fill(`${second}. Wait for news.`);
  await principal.getByRole("button", { name: "Review and send" }).click();
  await expect(warning).toBeVisible();
  expect(slow.sent()).toBe(1);
  const slowToo = await slowAnswer(principal);
  await principal.getByRole("button", { name: /^Send to \d+ phones$/ }).click();
  await expect(principal.getByText(/^The alert is still being sent\./)).toBeVisible();
  await expect.poll(slowToo.sent).toBe(1);
  await principal.reload();
  slowToo.arrive();

  // Home shows both went out, so they hide the warnings one at a time, with the keyboard.
  await open(principal, "/");
  for (const name of [title, second])
    await expect(
      principal.getByRole("region", { name: "Announcements" }).getByRole("button", { name }),
    ).toBeVisible();
  await open(principal, "/alerts");
  const hide = principal.getByRole("button", { name: "I've checked, hide this" });
  const next = principal.getByText(/^Another alert still needs checking\. We can't tell/);
  await expect(next).toHaveCount(0);
  await hide.focus();
  await principal.keyboard.press("Enter");
  await expect(next).toBeVisible();
  // Enter again does nothing until they move back to the button.
  await principal.keyboard.press("Enter");
  await expect(next).toBeVisible();
  await principal.keyboard.press("Tab");
  await expect(hide).toBeFocused();
  await principal.keyboard.press("Enter");
  await expect(hide).toHaveCount(0);
  await open(principal, "/alerts");
  await expect(warning).toHaveCount(0);

  await open(principal, "/");
  await deleteNotice(principal, second);
  await deleteNotice(principal, title);
});

test("on an Arabic phone the principal sends the closure alert; a parent and a teacher read it in Arabic", async ({
  as,
}) => {
  const title = "Cedar Hill: لا دوام اليوم";
  const principal = await as("staff-principal", { phone: true, language: "ar" });
  const parent = await as("guardian-demo-1", { phone: true, language: "ar" });
  const teacher = await as("staff-math", { phone: true, language: "ar" });
  const attention = parent.getByRole("region", { name: "بانتظارك" });
  await open(parent, "/");
  await expect(attention).toBeVisible();
  await expect(parent.getByText(title)).toHaveCount(0);

  await open(principal, "/");
  await principal.getByRole("link", { name: "أرسل تنبيه طوارئ" }).click();
  await expect(principal.getByRole("textbox", { name: "الرسالة" })).toHaveValue(
    new RegExp(`^${title}\\. أبقوا أبناءكم في البيت`),
  );
  await principal.getByRole("button", { name: "راجع وأرسل" }).click();
  await expect(
    principal.getByText("يراه الموظفون أيضًا في التطبيق، في أعلى الصفحة الرئيسية."),
  ).toBeVisible();
  const slow = await slowAnswer(principal);
  await principal.getByRole("button", { name: /^أرسل إلى/ }).click();
  await expect(principal.getByText(/^ما زال التنبيه يُرسل\./)).toBeVisible();
  await expect(principal.getByRole("button", { name: "جارٍ الإرسال…" })).toBeDisabled();
  slow.arrive();
  await expect(principal.getByRole("heading", { name: "أُرسل التنبيه" })).toBeVisible();
  await open(parent, "/");
  await expect(attention.getByRole("listitem").first()).toContainText(title);
  await open(teacher, "/");
  await leadsHome(teacher, "تنبيهات الطوارئ", title);

  // Deleting the notice clears the parent's Home for the tests that follow.
  await open(principal, "/");
  await principal
    .getByRole("region", { name: "الإعلانات" })
    .getByRole("button", { name: title })
    .click();
  const notice = principal.getByRole("dialog", { name: title });
  await notice.getByRole("button", { name: "حذف", exact: true }).click();
  await notice.getByRole("button", { name: "حذف للجميع" }).click();
  await expect(notice).toHaveCount(0);
  await open(parent, "/");
  await expect(attention).toBeVisible();
  await expect(parent.getByText(title)).toHaveCount(0);
});
