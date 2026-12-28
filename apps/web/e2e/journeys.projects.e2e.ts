import { expect, type Page } from "@playwright/test";
import * as z from "zod";
import { open, test } from "./people.ts";

// Who can see a project (issue 843): all staff, or only the people on it. The principal opens every one.

const cannotOpen =
  "You can't open that project. It may have been deleted, or only the people on it can see it.";
const Listed = z.object({
  json: z.object({ projects: z.array(z.object({ id: z.string(), title: z.string() })) }),
});
const asks = (page: Page) =>
  page.getByRole("dialog").getByRole("group", { name: "Who can see it?" });
const list = async (page: Page) => {
  await open(page, "/projects");
  await page.getByRole("group", { name: "View" }).getByText("List", { exact: true }).click();
  // The seeded projects are in, so one that isn't there is left out, not late.
  await expect(page.getByRole("button", { name: "Science fair", exact: true })).toBeVisible();
};

test("a teacher keeps a new project to the people on it, then opens it to all staff", async ({
  as,
}) => {
  const teacher = await as("staff-math");
  const title = `Journey: thank-you gifts ${crypto.randomUUID()}`;
  await list(teacher);
  await teacher.getByRole("button", { name: "New project" }).click();
  const form = teacher.getByRole("dialog", { name: "New project" });
  await expect(form.getByText(/Don't put student details here/).first()).toBeVisible();
  await expect(asks(teacher).getByRole("radio", { name: "All staff" })).toBeChecked();
  await expect(form.getByText("The principal can open every project.")).toBeVisible();
  await form.getByLabel("Title").fill(title);
  await asks(teacher).getByRole("radio", { name: "Only the people on it" }).check();
  await form.getByRole("button", { name: "Add project" }).click();
  const sheet = teacher.getByRole("dialog", { name: title });
  await expect(sheet.getByText("Only the people on it can see this.")).toBeVisible();

  // Another teacher doesn't find it on the list, and its link says nothing about it.
  const other = await as("staff-homeroom-2");
  await list(other);
  await expect(other.getByText(title)).toHaveCount(0);
  await expect(other.getByText(cannotOpen)).toHaveCount(0);
  // Nothing on screen links to a project by itself, so its ID comes from the list the app reads.
  const answer = await teacher.request.post("/rpc/projects/list", {
    headers: { origin: new URL(teacher.url()).origin },
    data: {},
  });
  const { projects } = Listed.parse(await answer.json()).json;
  const id = projects.find((p) => p.title === title)?.id;
  expect(id).toBeDefined();
  const link = `/projects?open=${id}`;
  await open(other, link);
  await expect(other.getByText(cannotOpen)).toBeVisible();
  await expect(other.getByRole("dialog")).toHaveCount(0);
  await expect(other.getByText(title)).toHaveCount(0);

  // The principal opens it by the same link.
  const principal = await as("staff-principal");
  await open(principal, link);
  await expect(
    principal.getByRole("dialog", { name: title }).getByText("Only the people on it can see this."),
  ).toBeVisible();

  // The teacher opens it up, and is told what that shows before saving.
  await sheet.getByRole("button", { name: "Edit details" }).click();
  await expect(asks(teacher).getByRole("radio", { name: "Only the people on it" })).toBeChecked();
  await asks(teacher).getByRole("radio", { name: "All staff" }).check();
  await expect(teacher.getByRole("dialog").getByRole("status")).toHaveText(
    "When you save, all staff will see this project with its files, steps, comments and history.",
  );
  await teacher.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
  await expect(sheet.getByText("All staff can see this.")).toBeVisible();
  await expect(sheet.getByText(`let all staff see ${title}`)).toBeVisible();

  await open(other, link);
  await expect(
    other.getByRole("dialog", { name: title }).getByText("All staff can see this."),
  ).toBeVisible();
  await expect(other.getByText(cannotOpen)).toHaveCount(0);
});

test("a helper still opens a project the principal closes; giving one away says it will be out of reach", async ({
  as,
}) => {
  // Seeded: the principal's, with Sara Mansour (staff-math) helping.
  const title = "Accreditation self-study";
  const link = "/projects?open=project-accreditation";
  const [principal, helper, office] = await Promise.all([
    as("staff-principal"),
    as("staff-math"),
    as("staff-office"),
  ]);
  const close = async (choice: "Only the people on it" | "All staff") => {
    await open(principal, link);
    await principal.getByRole("button", { name: "Edit details" }).click();
    await asks(principal).getByRole("radio", { name: choice }).check();
    await principal.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
    await expect(principal.getByRole("button", { name: "Edit details" })).toBeVisible();
  };
  await close("Only the people on it");
  await open(helper, link);
  await expect(helper.getByRole("dialog", { name: title })).toBeVisible();
  await open(office, link);
  await expect(office.getByText(cannotOpen)).toBeVisible();
  await expect(office.getByText(title)).toHaveCount(0);
  await close("All staff");
  await open(office, link);
  await expect(office.getByRole("dialog", { name: title })).toBeVisible();

  // The office gives its own project, kept to the people on it, to someone else: nothing is saved here.
  await open(office, "/projects?open=project-fundraiser");
  await office.getByRole("button", { name: "Edit details" }).click();
  await asks(office).getByRole("radio", { name: "Only the people on it" }).check();
  const says = office.getByRole("dialog").getByRole("status");
  await expect(says).toBeEmpty();
  await office.getByRole("dialog").getByLabel("Owner").click();
  await office.getByRole("option", { name: "Sara Mansour" }).click();
  await expect(says).toHaveText(
    "When you save, you won't be on this project, so you won't be able to open it.",
  );
});

test("on an Arabic phone the office picks who can see a project, and a refused link says so", async ({
  as,
}) => {
  const page = await as("staff-office", { phone: true, language: "ar" });
  /** Nothing is cut off or wider than the phone. */
  const fits = () =>
    expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
      .toBeLessThanOrEqual(0);
  await open(page, "/projects?open=project-none");
  await expect(
    page.getByText("لا يمكنك فتح هذا المشروع. ربما حُذف، أو أنه للمشاركين فيه فقط."),
  ).toBeInViewport({ ratio: 1 });
  await fits();

  const title = `Journey: phone project ${crypto.randomUUID()}`;
  await page.getByRole("button", { name: "مشروع جديد" }).click();
  const popup = page.getByRole("dialog");
  await popup.getByLabel("العنوان").fill(title);
  const choice = popup.getByRole("group", { name: "من يمكنه رؤيته؟" });
  await choice.getByRole("radio", { name: "المشاركون فيه فقط" }).check();
  await expect(choice.getByText("ويمكن للمدير فتح كل المشاريع.")).toBeInViewport({ ratio: 1 });
  await expect(popup.getByRole("button", { name: "أضف المشروع" })).toBeInViewport({ ratio: 1 });
  await fits();
  await popup.getByRole("button", { name: "أضف المشروع" }).click();
  const sheet = page.getByRole("dialog", { name: title });
  await expect(sheet.getByText("لا يراه إلا المشاركون فيه. ويمكن للمدير فتحه أيضًا.")).toBeInViewport({
    ratio: 1,
  });

  await sheet.getByRole("button", { name: "عدّل التفاصيل" }).click();
  // What saving does is on screen beside Save, wherever the form is scrolled to.
  const says = popup.getByRole("status");
  await popup.getByLabel("المسؤول").click();
  await page.getByRole("option", { name: "Sara Mansour" }).click();
  await expect(says).toHaveText(
    "عند الحفظ لن تكون من المشاركين في هذا المشروع، فلن تتمكن من فتحه.",
  );
  await expect(says).toBeInViewport({ ratio: 1 });
  await choice.getByRole("radio", { name: "كل الموظفين" }).check();
  await expect(says).toHaveText(
    "عند الحفظ سيرى كل الموظفين هذا المشروع بملفاته وخطواته وتعليقاته وسجله.",
  );
  await expect(says).toBeInViewport({ ratio: 1 });
  await expect(popup.getByRole("button", { name: "احفظ" })).toBeInViewport({ ratio: 1 });
  await fits();
  await popup.getByRole("button", { name: "احفظ" }).click();
  await expect(sheet.getByText("يمكن لكل الموظفين رؤية هذا.")).toBeVisible();
});

// Steps with a person and a day (issue 842). Today is Wednesday, December 9 on the server's clock.
const steps = (page: Page) => page.getByRole("dialog").getByRole("region", { name: "Steps" });
const row = (page: Page, step: string) =>
  steps(page).getByRole("listitem").filter({ hasText: step });
/** The steps' names, in order. */
const order = (page: Page) => steps(page).getByRole("listitem").getByRole("checkbox");
const says = (page: Page, text: string) =>
  page.getByRole("dialog").getByRole("status").getByText(text, { exact: true });
const undo = (page: Page) => page.getByRole("dialog").getByRole("button", { name: "Undo" }).click();
const menu = async (page: Page, step: string, item: string) => {
  await steps(page)
    .getByRole("button", { name: `Change, move or delete “${step}”` })
    .click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
};
/** A new project of this person's, open on screen, with its link. */
const start = async (page: Page, title: string, firstStep: string) => {
  await list(page);
  await page.getByRole("button", { name: "New project" }).click();
  const form = page.getByRole("dialog", { name: "New project" });
  await form.getByLabel("Title").fill(title);
  await form.getByLabel("What is the first step?").fill(firstStep);
  await form.getByRole("button", { name: "Add project" }).click();
  await expect(page.getByRole("dialog", { name: title })).toBeVisible();
};

test("a teacher adds, changes, reorders, ticks and deletes a project's steps, and undoes each", async ({
  as,
}) => {
  const page = await as("staff-math");
  await start(page, `Journey: steps ${crypto.randomUUID()}`, "Book the hall");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Next step · You")).toBeVisible();

  // Add: the title box is empty and ready for the next one.
  const box = steps(page).getByLabel("Add a step");
  await box.fill("Print the programs");
  await steps(page).getByLabel("By which day?").fill("2026-12-10");
  await steps(page).getByRole("button", { name: "Add step" }).click();
  await expect(says(page, "Step added.")).toBeVisible();
  await expect(box).toHaveValue("");
  await expect(box).toBeFocused();
  await expect(row(page, "Print the programs")).toContainText("You · by tomorrow");
  await undo(page);
  await expect(says(page, "Undone.")).toBeVisible();
  await expect(row(page, "Print the programs")).toHaveCount(0);
  await box.fill("Print the programs");
  await steps(page).getByRole("button", { name: "Add step" }).click();
  await expect(order(page)).toHaveCount(2);

  // Change, in its place: no second dialog.
  await menu(page, "Print the programs", "Change");
  const form = steps(page).getByRole("list");
  await expect(form.getByLabel("What has to happen?")).toBeFocused();
  await form.getByLabel("What has to happen?").fill("Print the posters");
  await form.getByLabel("By which day?").fill("2026-12-08");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(row(page, "Print the posters")).toContainText("You · was due yesterday");
  await expect(row(page, "Print the posters")).toContainText("Late");
  await undo(page);
  await expect(row(page, "Print the programs")).toContainText("You");
  await expect(row(page, "Print the programs")).not.toContainText("due");

  // Reorder: the next step is the first one not done.
  await menu(page, "Print the programs", "Move up");
  await expect(says(page, "“Print the programs” is now step 1 of 2.")).toBeVisible();
  await expect(order(page).first()).toHaveAccessibleName(/^Print the programs/);
  await undo(page);
  await expect(order(page).first()).toHaveAccessibleName(/^Book the hall/);

  // Tick: the next one moves up by itself, and Undo has the keyboard.
  const main = (name: string) => dialog.getByRole("button", { name, exact: true });
  await main("Mark as done").click();
  await expect(says(page, "“Book the hall” is done.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Undo" })).toBeFocused();
  await expect(row(page, "Book the hall").getByRole("checkbox")).toBeChecked();
  await expect(page.locator("#project-next-up")).toContainText("Print the programs");
  await page.keyboard.press("Enter");
  await expect(row(page, "Book the hall").getByRole("checkbox")).not.toBeChecked();
  await expect(page.locator("#project-next-up")).toContainText("Book the hall");

  // Delete.
  await menu(page, "Print the programs", "Delete");
  await expect(order(page)).toHaveCount(1);
  await undo(page);
  await expect(order(page)).toHaveCount(2);

  // Every step ticked: it asks whether the project is finished.
  await row(page, "Book the hall").getByRole("checkbox").click();
  await expect(says(page, "“Book the hall” is done.")).toBeVisible();
  await row(page, "Print the programs").getByRole("checkbox").click();
  await expect(dialog.getByText("Is it finished?")).toBeVisible();
  await main("Finish project").click();
  await expect(dialog.getByText(/^Finished · Owner: /)).toBeVisible();
  await expect(steps(page).getByLabel("Add a step")).toHaveCount(0);
  await expect(row(page, "Book the hall").getByRole("checkbox")).toBeDisabled();
  await main("Open it again").click();
  await expect(main("Finish project")).toBeVisible();
  // The history says who did what.
  await expect(
    dialog.getByRole("region", { name: "History" }).getByText(/finished “Print the programs” in/),
  ).toBeVisible();
});

test("a step given to the office waits on their Home until it is ticked, and not while the project waits", async ({
  as,
}) => {
  const teacher = await as("staff-math");
  const title = `Journey: give a step ${crypto.randomUUID()}`;
  const step = `Order the chairs ${crypto.randomUUID()}`;
  await start(teacher, title, "Choose the day");
  await steps(teacher).getByLabel("Add a step").fill(step);
  await steps(teacher).getByLabel("Who does it?").click();
  await teacher.getByRole("option", { name: "Dina Kamal" }).click();
  await steps(teacher).getByLabel("By which day?").fill("2026-12-10");
  await steps(teacher).getByRole("button", { name: "Add step" }).click();
  await expect(says(teacher, "Step added. Dina Kamal gets a notice.")).toBeVisible();
  // Which puts them on the project.
  await expect(teacher.getByRole("dialog").getByText("Helpers")).toBeVisible();

  const office = await as("staff-office");
  const waits = office.getByRole("region", { name: "Needs you" }).getByRole("link", { name: step });
  const more = office
    .getByRole("region", { name: "Needs you" })
    .getByRole("button", { name: /^Show all/ });
  const home = async () => {
    await open(office, "/");
    await expect(office.getByRole("region", { name: "Needs you" })).toBeVisible();
    if (await more.isVisible()) await more.click();
  };
  await home();
  await expect(waits).toContainText("due tomorrow");

  // The project waits for someone, so the step stops asking until they answered.
  await teacher.getByRole("button", { name: "Waiting for someone?" }).click();
  const who = teacher.getByLabel("Who or what are you waiting for?");
  await expect(who).toBeFocused();
  await who.fill("the hall to call back");
  await teacher.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  const next = teacher.locator("#project-next-up");
  await expect(next).toContainText("the hall to call back");
  await home();
  await expect(waits).toHaveCount(0);
  await next.getByRole("button", { name: "They answered" }).click();
  await expect(next).toContainText("Choose the day");

  // From Home the row opens the project, where they tick it: gone from Home, done for everyone.
  await home();
  await waits.click();
  await expect(office.getByRole("dialog", { name: title })).toBeVisible();
  await row(office, step).getByRole("checkbox").click();
  await expect(says(office, `“${step}” is done.`)).toBeVisible();
  await home();
  await expect(waits).toHaveCount(0);
  await open(teacher, new URL(teacher.url()).pathname);
  await teacher.getByRole("group", { name: "View" }).getByText("List", { exact: true }).click();
  await teacher.getByRole("button", { name: title, exact: true }).click();
  await expect(row(teacher, step).getByRole("checkbox")).toBeChecked();
});

test("a teacher who sets a step's day keeps the name and person the principal gave it meanwhile", async ({
  as,
}) => {
  const teacher = await as("staff-math");
  const title = `Journey: two at once ${crypto.randomUUID()}`;
  await start(teacher, title, "Book the hall");
  await steps(teacher).getByLabel("Add a step").fill("Print the programs");
  await steps(teacher).getByRole("button", { name: "Add step" }).click();
  await expect(order(teacher)).toHaveCount(2);
  await menu(teacher, "Print the programs", "Change");
  const form = (page: Page) => steps(page).getByRole("list");
  await expect(form(teacher).getByLabel("What has to happen?")).toBeFocused();

  const principal = await as("staff-principal");
  await list(principal);
  await principal.getByRole("button", { name: title, exact: true }).click();
  await menu(principal, "Print the programs", "Change");
  await form(principal).getByLabel("What has to happen?").fill("Print the posters");
  await form(principal).getByLabel("Who does it?").click();
  await principal.getByRole("option", { name: "Dina Kamal" }).click();
  await form(principal).getByRole("button", { name: "Save" }).click();
  await expect(row(principal, "Print the posters")).toContainText("Dina Kamal");

  // Another step ticked loads the principal's change behind the open form.
  await row(teacher, "Book the hall").getByRole("checkbox").click();
  await expect(teacher.getByRole("dialog").getByText("Helpers")).toBeVisible();
  await form(teacher).getByLabel("By which day?").fill("2026-12-10");
  await form(teacher).getByRole("button", { name: "Save" }).click();
  await expect(row(teacher, "Print the posters")).toContainText("Dina Kamal · by tomorrow");
});

test("staff who aren't on a project read its steps but can't change them; the principal can", async ({
  as,
}) => {
  // Seeded: the principal leads it, with the office and Grade 2's teacher helping.
  const link = "/projects?open=project-winter-concert";
  const other = await as("staff-math");
  await open(other, link);
  await expect(row(other, "Confirm the hall booking")).toBeVisible();
  await expect(row(other, "Confirm the hall booking").getByRole("checkbox")).toBeDisabled();
  await expect(steps(other).getByRole("button")).toHaveCount(0);
  await expect(steps(other).getByLabel("Add a step")).toHaveCount(0);
  await expect(other.locator("#project-next-up").getByRole("button")).toHaveCount(0);

  // Not on this one, which Sara Mansour leads, and still able to change it.
  const principal = await as("staff-principal");
  await open(principal, "/projects?open=project-math-night");
  await steps(principal).getByLabel("Add a step").fill("Ask for two volunteers");
  await steps(principal).getByRole("button", { name: "Add step" }).click();
  await expect(row(principal, "Ask for two volunteers")).toContainText("Nobody yet");
});

test("on an Arabic phone the office adds a step, ticks it and undoes that", async ({ as }) => {
  const page = await as("staff-office", { phone: true, language: "ar" });
  await open(page, "/projects");
  await page.getByRole("button", { name: "مشروع جديد" }).click();
  const popup = page.getByRole("dialog");
  await popup.getByLabel("العنوان").fill(`Journey: phone steps ${crypto.randomUUID()}`);
  await popup.getByRole("button", { name: "أضف المشروع" }).click();
  const part = popup.getByRole("region", { name: "الخطوات" });
  await part.getByLabel("أضف خطوة").fill("احجز القاعة");
  await part.getByRole("button", { name: "أضف الخطوة" }).click();
  const step = part.getByRole("listitem").filter({ hasText: "احجز القاعة" });
  await expect(step).toContainText("أنت");
  // Easy to press with a thumb, and nothing is wider than the phone.
  const size = await step.locator("label").boundingBox();
  expect(size?.height).toBeGreaterThanOrEqual(44);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
    .toBeLessThanOrEqual(0);
  await step.getByRole("checkbox").click();
  await expect(popup.getByText("هل انتهى المشروع؟")).toBeVisible();
  const back = popup.getByRole("button", { name: "تراجع" });
  await expect(back).toBeInViewport({ ratio: 1 });
  await back.click();
  await expect(step.getByRole("checkbox")).not.toBeChecked();
});

// The server answers with an error: the office is told so where they look, and loses nothing.
for (const [device, options, words] of [
  [
    "a computer",
    { language: "en" },
    {
      steps: "Steps",
      addStep: "Add a step",
      add: "Add step",
      failed: "That wasn't saved. Please try again.",
      needs: "Needs you",
      retry: "Try again",
    },
  ],
  [
    "an Arabic phone",
    { language: "ar", phone: true },
    {
      steps: "الخطوات",
      addStep: "أضف خطوة",
      add: "أضف الخطوة",
      failed: "لم يُحفظ ذلك. حاول مرة أخرى.",
      needs: "بانتظارك",
      retry: "حاول مرة أخرى",
    },
  ],
] as const)
  test(`steps that can't be saved or read say so, on ${device}`, async ({ as }) => {
    const page = await as("staff-office", { ...options, refused: 500 });
    const breaks = (call: string) =>
      page.route(`**/rpc/projects/${call}*`, (route) => route.fulfill({ status: 500, body: "{}" }));
    // Seeded: theirs, with one step that is late.
    const link = "/projects?open=project-open-house-flyers";
    const late = "Send the file to the printer";
    await breaks("addStep");
    await breaks("changeStep");
    await open(page, link);
    const dialog = page.getByRole("dialog");
    const part = dialog.getByRole("region", { name: words.steps });
    const said = dialog.getByRole("alert").filter({ hasText: words.failed });

    const typed = part.getByLabel(words.addStep);
    await typed.fill("Fold them");
    await part.getByRole("button", { name: words.add }).click();
    await expect(said).toBeInViewport({ ratio: 1 });
    await expect(typed).toHaveValue("Fold them");

    const box = part.getByRole("listitem").filter({ hasText: late }).getByRole("checkbox");
    await box.click();
    await expect(said).toBeInViewport({ ratio: 1 });
    await expect(box).not.toBeChecked();

    // The board itself can't be read, and then it can.
    await breaks("list");
    await page.goto(link);
    const retry = page.getByRole("main").getByRole("button", { name: words.retry });
    await expect(retry).toBeVisible();
    await page.unroute("**/rpc/projects/list*");
    await retry.click();
    await expect(box).toBeVisible();

    // Nor can what waits for them, on Home.
    await breaks("needs");
    await page.goto("/");
    const needs = page.getByRole("region", { name: words.needs });
    await expect(needs.getByRole("button", { name: words.retry })).toBeVisible();
    await page.unroute("**/rpc/projects/needs*");
    await needs.getByRole("button", { name: words.retry }).click();
    await expect(needs.getByRole("link", { name: late })).toBeVisible();
  });
