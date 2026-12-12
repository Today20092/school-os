import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./sign-in.ts";

// Multi-step journeys across roles on the built app and the server's seeded school (issue 321).
// Each journey loads the app once and then moves only inside it, as a person would: View as through
// the account menu (no reload, docs/development.md) and in-app navigation through `go`.

const teacher = "Sara";
const student = "Abdur-Rahman"; // grade 7, in the teacher's Math 7
const parent = "Nadia";
const office = "Dina";
const principal = "Khadija";
const course = "Math 7";

test.describe.configure({ timeout: 180_000 });

/** Loads the app once as `viewer` in `language`. */
async function start(page: Page, viewer: string, language: "en" | "ar" = "en") {
  // Later switches go through the account menu.
  await signIn(page, viewer, language);
  await page.goto("/");
  await settled(page);
}

/** Waits for the page heading and for every skeleton to go. */
async function settled(page: Page) {
  await expect(page.getByRole("main").getByRole("heading").first()).toBeVisible();
  await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0);
}

/** Moves to `path` inside the app, as a link would, without reloading it. */
async function go(page: Page, path: string) {
  await page.evaluate((to) => {
    history.pushState(history.state, "", to);
    dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
  }, path);
  await expect(page).toHaveURL((url) => `${url.pathname}${url.search}` === path);
  await settled(page);
}

/** Switches View as to the person whose given name starts the menu entry, as a person would. */
async function viewAs(page: Page, givenName: string) {
  const account = page
    .locator('[data-sidebar="footer"], [data-slot="sidebar-footer"]')
    .getByRole("button")
    .last();
  await account.click();
  await page.getByRole("menuitemradio", { name: new RegExp(`^${givenName}\\b`) }).click();
  // The switch lands once the menu has closed; the account button then names the new person.
  await expect(account).toContainText(givenName);
  await expect(page).toHaveURL((url) => url.pathname === "/" && url.search === "");
  await settled(page);
}

/** Opens the teacher's Math 7 and one of its tabs; returns the class path. */
async function openClass(page: Page, tab?: string) {
  await go(page, "/classes");
  await page.getByRole("main").getByRole("link", { name: course, exact: true }).first().click();
  await expect(page).toHaveURL(/\/classes\/[^/]+/);
  await settled(page);
  const classPath = new URL(page.url()).pathname.replace(/\/$/, "");
  if (tab) {
    await page.getByRole("link", { name: tab, exact: true }).click();
    await settled(page);
  }
  return classPath;
}

/** Creates an assignment in the open class's Assignments tab and opens its grading page. */
async function newAssignment(page: Page, title: string, kind?: { type: string; handIn: string }) {
  await page.getByRole("button", { name: "New assignment" }).click();
  const form = page.getByRole("dialog", { name: "New assignment" });
  await form.getByLabel("Title").fill(title);
  await form.getByLabel("Due").fill("2026-12-11T15:00");
  if (kind) {
    await form.getByRole("combobox", { name: "Type" }).click();
    await page.getByRole("option", { name: kind.type }).click();
    await form.getByRole("combobox", { name: "How students turn it in" }).click();
    await page.getByRole("option", { name: kind.handIn }).click();
  }
  await form.getByRole("button", { name: "Save assignment" }).click();
  await expect(page.getByText("Assignment saved")).toBeVisible();
  await page.getByRole("main").getByRole("link", { name: title }).first().click();
  await expect(page.getByRole("heading", { name: `Grade: ${title}` })).toBeVisible();
  // New work starts with scores held.
  await expect(
    page.getByText("Scores are held. Students and parents can't see them yet."),
  ).toBeVisible();
  return new URL(page.url()).pathname;
}

/** The student's To do link for `title`, from their home. */
async function openTodo(page: Page, title: string) {
  await page
    .getByRole("region", { name: "To do" })
    .getByRole("link", { name: new RegExp(title) })
    .click();
  await expect(page).toHaveURL(/\/work\//);
  await settled(page);
  return new URL(page.url()).pathname;
}

test("grade loop: held work, turned in, graded with a rubric, posted, seen by the parent", async ({
  page,
}) => {
  const title = "Journey: slope practice";
  await start(page, "staff-math");

  // Teacher: a new held assignment with a one-criterion rubric.
  await openClass(page, "Assignments");
  const gradePath = await newAssignment(page, title);
  await page.getByRole("link", { name: "Rubric" }).click();
  await page.getByRole("textbox", { name: "Criterion 1", exact: true }).fill("Working shown");
  const levels = page.getByRole("group", { name: "Levels, best first" });
  for (const [n, name, points] of [
    [1, "Clear", "10"],
    [2, "Partly", "5"],
    [3, "Missing", "0"],
  ] as const) {
    await levels.getByRole("textbox", { name: `Level ${n} name` }).fill(name);
    await levels.getByRole("spinbutton", { name: `Level ${n} points` }).fill(points);
  }
  await page.getByRole("button", { name: "Save rubric" }).click();
  await expect(page.getByText("Rubric saved")).toBeVisible();

  // Student: finds it on Home and turns it in. No score while it is held.
  await viewAs(page, student);
  const workPath = await openTodo(page, title);
  await expect(page.getByText("Your teacher hasn't posted a score yet.")).toBeVisible();
  await page.getByLabel("Your answer").fill("Slope is rise over run: 3/4.");
  await page.getByRole("button", { name: "Turn in" }).click();
  await expect(page.getByText(/^Turned in \w/)).toBeVisible();

  // Parent: the child's work shows no score before it is posted.
  await viewAs(page, parent);
  await go(page, `${workPath}?student=student-demo-7`);
  await expect(page.getByText("Your teacher hasn't posted a score yet.")).toBeVisible();

  // Teacher: grades the student with the rubric, then posts.
  await viewAs(page, teacher);
  await go(page, gradePath);
  await page
    .getByRole("navigation", { name: "Students" })
    .getByRole("button", { name: new RegExp(`, ${student}`) })
    .click();
  // The level's radio is visually hidden inside its label, so pick the label as a person would.
  const criterion = page.getByRole("group", { name: "Working shown" });
  await criterion
    .locator("label")
    .filter({ hasText: /^Clear/ })
    .click();
  await expect(criterion.getByRole("radio", { name: /^Clear/ })).toBeChecked();
  await expect(page.getByRole("spinbutton", { name: "Score" })).toHaveValue("10");
  await page.getByRole("button", { name: "Save and next" }).click();
  // Saving moves on to the next student; the count shows this one was graded.
  await expect(page.getByText(/· 1 of \d+ graded$/)).toBeVisible();
  await page.getByRole("button", { name: "Post scores" }).click();
  await expect(
    page.getByText("Scores are posted. Students and parents can see them."),
  ).toBeVisible();

  // Parent: now sees the score.
  await viewAs(page, parent);
  await go(page, `${workPath}?student=student-demo-7`);
  const score = page.getByRole("region", { name: "Score and comment" });
  await expect(score.getByText("10 of 10", { exact: true })).toBeVisible();
  await expect(
    score
      .getByRole("region", { name: "Rubric" })
      .getByRole("listitem")
      .filter({ hasText: "Clear" })
      .last(),
  ).toContainText("(chosen)");
  await expect(page.getByText("Your teacher hasn't posted a score yet.")).toHaveCount(0);
});

test("attendance loop: teacher marks absent, office gives the reason, the parent's notice clears", async ({
  page,
}) => {
  await start(page, "staff-math");
  const absentNotice = page.getByText(`${student} was marked absent today`);

  // Teacher: marks the student absent in Math 7.
  await openClass(page, "Attendance");
  await page
    .getByRole("group", { name: new RegExp(`^${student}`) })
    .getByRole("button", { name: "Absent" })
    .click();
  await page.getByRole("button", { name: /^Save: \d+ not present$/ }).click();
  await expect(page.getByText("Attendance saved")).toBeVisible();

  // Parent: told the child was absent, on that child's home.
  await viewAs(page, parent);
  await go(page, "/?student=student-demo-7");
  await expect(absentNotice).toBeVisible();

  // Office: sees the absence today and records why.
  await viewAs(page, office);
  const absences = page.getByRole("region", { name: "Today's absences" });
  const row = absences.getByRole("listitem").filter({ hasText: student });
  await row
    .getByRole("textbox", { name: new RegExp(`^Reason ${student}.* is away$`) })
    .fill("Dentist appointment");
  await row.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Reason saved")).toBeVisible();
  await expect(row).toContainText("Dentist appointment");
  await expect(row).toContainText("Reason given");

  // Parent: the register has its reason, so nothing is asked of them any more.
  await viewAs(page, parent);
  await go(page, "/?student=student-demo-7");
  await expect(page.getByRole("region", { name: "Abdur-Rahman's work due soon" })).toBeVisible();
  await expect(absentNotice).toHaveCount(0);
});

test("messages: class announcement and a parent message, the parent replies, the principal oversees", async ({
  page,
}) => {
  const announcement = "Journey: calculators on Friday";
  const subject = "Journey: Abdur-Rahman's homework";
  const reply = "Thank you, we will check it tonight.";
  await start(page, "staff-math");

  // Teacher: posts to the class, then writes to the student's family.
  await openClass(page, "Announcements");
  await page.getByRole("button", { name: "New announcement" }).click();
  const form = page.getByRole("dialog", { name: "New announcement" });
  await form.getByLabel("Title").fill(announcement);
  await form.getByLabel("Message").fill("Please bring a calculator.");
  await form.getByRole("button", { name: "Post" }).click();
  await expect(page.getByText("Posted", { exact: true })).toBeVisible();

  await go(page, "/inbox");
  await page
    .getByRole("link", { name: "New message" })
    .or(page.getByRole("button", { name: "New message" }))
    .first()
    .click();
  const compose = page.getByRole("form", { name: "New message" });
  await compose.getByRole("combobox", { name: "Class" }).click();
  await page.getByRole("option", { name: course }).click();
  await compose
    .getByRole("group", { name: "To" })
    .getByRole("checkbox", { name: new RegExp(`^${student}`) })
    .check();
  await compose.getByLabel("Subject").fill(subject);
  await compose.getByLabel("Message").fill("He missed two questions on the homework.");
  await compose.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText("Sent to 1 family")).toBeVisible();
  await expect(page).toHaveURL(/[?&]c=/);
  const threadPath = `/inbox${new URL(page.url()).search}`;

  // Parent: sees the announcement on Home, reads the message and replies.
  await viewAs(page, parent);
  await go(page, "/?student=student-demo-7");
  await expect(page.getByText(announcement)).toBeVisible();
  await go(page, "/inbox");
  await page.getByRole("link", { name: new RegExp(subject) }).click();
  await expect(
    page.getByRole("article").getByText("He missed two questions on the homework."),
  ).toBeVisible();
  await page.getByRole("textbox", { name: "Reply" }).fill(reply);
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("textbox", { name: "Reply" })).toHaveValue("");
  await expect(page.getByRole("article").getByText(reply)).toBeVisible();

  // Principal: opens the conversation with a reason and reads it, without replying.
  await viewAs(page, principal);
  await go(page, threadPath);
  await expect(page.getByRole("heading", { name: "Open this conversation" })).toBeVisible();
  await page.getByLabel("Why are you opening it?").fill("Checking a family concern");
  await page.getByRole("button", { name: "Open conversation" }).click();
  await expect(
    page.getByText("You're reading this conversation as staff. You can't reply here."),
  ).toBeVisible();
  await expect(page.getByText(reply)).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Reply" })).toHaveCount(0);
});

test("teaching: quiz and unit built, the student takes the quiz, the parent books and cancels a conference", async ({
  page,
}) => {
  const quiz = "Journey: quick quiz";
  const unit = "Journey: Unit 9, ratios";
  await start(page, "staff-math");

  // Teacher: a quiz with one question.
  await openClass(page, "Assignments");
  await newAssignment(page, quiz, { type: "Quiz", handIn: "A quiz taken here" });
  await page.getByRole("link", { name: "Questions" }).click();
  await page.getByRole("textbox", { name: "Question", exact: true }).fill("What is 2 + 2?");
  await page.getByRole("textbox", { name: "Option 1" }).fill("4");
  await page.getByRole("textbox", { name: "Option 2" }).fill("5");
  await page.getByRole("button", { name: "Save questions" }).click();
  await expect(page.getByText("Questions saved")).toBeVisible();

  // Teacher: a unit for the class.
  await openClass(page, "Units");
  await page.getByRole("button", { name: "New unit" }).click();
  await page.getByLabel("Unit title").fill(unit);
  await page.getByRole("button", { name: "Save unit" }).click();
  await expect(page.getByRole("main").getByText(unit)).toBeVisible();

  // Teacher: offers conference times.
  await go(page, "/conferences");
  await page.getByRole("button", { name: "Offer times" }).click();
  await expect(
    page.getByRole("region", { name: "Your times" }).getByText("Open").first(),
  ).toBeVisible();

  // Student: takes the quiz and hands it in; the score waits for the teacher.
  await viewAs(page, student);
  await openTodo(page, quiz);
  await page.getByRole("button", { name: "Start the quiz" }).click();
  await page
    .getByRole("group", { name: /^1\. What is 2 \+ 2\?/ })
    .getByRole("radio", { name: "4" })
    .check();
  await page.getByRole("button", { name: "Hand in" }).click();
  await expect(
    page.getByText(/handed in\. Your score shows once the teacher posts it\./),
  ).toBeVisible();

  // Parent: books a time with the teacher, sees it, then cancels it.
  await viewAs(page, parent);
  await go(page, "/conferences");
  const card = page
    .getByRole("region", { name: "Book a time" })
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name: `${student} with Sara Mansour` }) });
  await card
    .getByRole("button", { name: /^Book / })
    .first()
    .click();
  await expect(card.getByText(/^Booked: /)).toBeVisible();
  await card.getByRole("button", { name: "Cancel booking" }).click();
  await expect(card.getByText(/^Booked: /)).toHaveCount(0);
  await expect(card.getByRole("button", { name: /^Book / }).first()).toBeVisible();
});

test.describe("role isolation", () => {
  test("Billing has no Messages", async ({ page }) => {
    await start(page, "staff-billing");
    const nav = page.locator('[data-sidebar="sidebar"], [data-slot="sidebar"]').first();
    await expect(nav.getByRole("link", { name: "Home" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Messages" })).toHaveCount(0);
    await expect(page.getByText("Billing stays in your current tool for now")).toBeVisible();
  });

  test("a student can't use the admin screens", async ({ page }) => {
    await start(page, "student-demo-7");
    for (const [path, refusal] of [
      ["/import", "Only the office and the principal can import."],
      ["/permissions", "Only the principal can change staff permissions."],
      ["/exports", "Only the principal can export data, because it leaves the school."],
      ["/webhooks", "Only the principal can manage webhooks."],
      ["/feedback", "Only the principal can read feedback."],
    ] as const) {
      await go(page, path);
      await expect(page.getByText(refusal)).toBeVisible();
    }
  });

  test("a K-5 student gets the simple home", async ({ page }) => {
    await start(page, "student-demo-k5");
    await expect(page.getByRole("heading", { name: /^Hi, Maryam!/ })).toBeVisible();
    await expect(page.getByRole("region", { name: "To do" })).toHaveCount(0);
  });

  for (const [language, group, dueSoon, anyDueSoon] of [
    ["en", "Choose a child", (name: string) => `${name}'s work due soon`, /'s work due soon$/],
    ["ar", "اختر الطفل", (name: string) => `واجبات ${name} القادمة`, /^واجبات .+ القادمة$/],
  ] as const) {
    test(`a parent switches between children (${language})`, async ({ page }) => {
      await start(page, "guardian-demo-1", language);
      await expect(page.locator("html")).toHaveAttribute("lang", language);
      const switcher = page.getByRole("group", { name: group });
      for (const [id, names] of [
        ["student-demo-7", /Abdur-Rahman|عبد الرحمن/],
        ["student-demo-10", /Layla|ليلى/],
        ["student-demo-k5", /Maryam|مريم/],
      ] as const) {
        const child = switcher.getByRole("button", { name: names });
        await child.click();
        await expect(child).toHaveAttribute("aria-pressed", "true");
        await expect(page).toHaveURL(new RegExp(`[?&]student=${id}`));
        const shown = (await child.textContent())?.match(names)?.[0] ?? "";
        await expect(page.getByRole("region", { name: dueSoon(shown) })).toBeVisible();
        // Only the picked child's work is on the page.
        await expect(page.getByRole("region", { name: anyDueSoon })).toHaveCount(1);
      }
    });
  }
});
