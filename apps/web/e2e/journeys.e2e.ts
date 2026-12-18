import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./sign-in.ts";

// The toast and the screen-reader announcer both show the text; strict mode needs just the toast.
const toast = (page: Page, text: string) =>
  page.getByRole("region", { name: "Notifications" }).getByText(text);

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
  await expect(toast(page, "Assignment saved")).toBeVisible();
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
  await expect(toast(page, "Rubric saved")).toBeVisible();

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
  await expect(
    page.getByRole("region", { name: "Notifications" }).getByText("Attendance saved"),
  ).toBeVisible();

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
  await expect(toast(page, "Reason saved")).toBeVisible();
  await expect(row).toContainText("Dentist appointment");
  await expect(row).toContainText("Reason given");

  // Parent: the register has its reason, so nothing is asked of them any more.
  await viewAs(page, parent);
  await go(page, "/?student=student-demo-7");
  await expect(page.getByRole("region", { name: "Abdur-Rahman's work due soon" })).toBeVisible();
  await expect(absentNotice).toHaveCount(0);
});

test("group attendance: the principal allows it, the coach switches it on and takes the register", async ({
  page,
}) => {
  // Principal: groups take no attendance until the school allows it (issue 511).
  await start(page, "staff-principal");
  await go(page, "/groups");
  const allow = page.getByRole("checkbox", { name: "Groups can take attendance" });
  // The box shows the saved setting, so it turns checked only once the save comes back.
  if (!(await allow.isChecked())) await allow.click();
  await expect(allow).toBeChecked();

  // Teacher: owns the soccer team, so turns its attendance off and on again.
  await viewAs(page, teacher);
  await go(page, "/groups");
  const takes = page.getByRole("checkbox", { name: "Take attendance in Soccer team" });
  const register = page.getByRole("link", { name: "Take attendance: Soccer team" });
  if (await takes.isChecked()) {
    await takes.click();
    await expect(register).toHaveCount(0);
  }
  await takes.click();
  await expect(takes).toBeChecked();

  // Teacher: takes the team's register, which meets today, and sees the mark kept.
  await register.click();
  await expect(page.getByRole("heading", { name: "Attendance: Soccer team" })).toBeVisible();
  await settled(page);
  const row = page.getByRole("group", { name: new RegExp(`^${student}`) });
  await row.getByRole("button", { name: "Late" }).click();
  await page.getByRole("button", { name: /^Save: \d+ not present$/ }).click();
  await expect(toast(page, "Attendance saved")).toBeVisible();
  // Away and back, so the register comes from the server again.
  await go(page, "/groups");
  await register.click();
  await settled(page);
  await expect(page.getByText("Already taken today.", { exact: false })).toBeVisible();
  await expect(row.getByRole("button", { name: "Late" })).toHaveAttribute("aria-pressed", "true");

  // Principal: manages groups but doesn't run the team, so can't open its register.
  await viewAs(page, principal);
  await go(page, "/groups/group-soccer/attendance");
  await expect(page.getByText("You don't have permission to do that.")).toBeVisible();
});

// These post to the announcements on Home, which shows only the 3 newest: run in parallel, they
// push each other's notices off the list, so they run one at a time.
test.describe("announcements on Home", () => {
  test.describe.configure({ mode: "default" });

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
    await expect(
      page.getByRole("region", { name: "Notifications" }).getByText("Posted", { exact: true }),
    ).toBeVisible();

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
    await expect(
      page.getByRole("region", { name: "Notifications" }).getByText("Sent to 1 family"),
    ).toBeVisible();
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

  test("staff notice: the principal posts to all staff, a teacher reads it, the principal reminds the rest", async ({
    page,
  }) => {
    const title = "Journey: receive students in classrooms";
    await start(page, "staff-principal");

    // Principal: posts to all staff from Home.
    await page.getByRole("button", { name: "New announcement" }).click();
    const form = page.getByRole("dialog", { name: "New announcement" });
    // Even a cached count for the whole school must never label an unaddressed draft.
    await form.getByRole("combobox", { name: "Send to" }).click();
    await page.getByRole("option", { name: "Whole school", exact: true }).click();
    await expect(form.getByText(/families will see this/)).toBeVisible();
    await form.getByLabel("Title").fill("Journey families");
    await form.getByLabel("Message").fill("Classrooms open at eight.");
    await form.getByRole("button", { name: "Post" }).click();
    await expect(form).toHaveCount(0);
    await page.getByRole("button", { name: "New announcement" }).click();
    await expect(form.getByRole("combobox", { name: "Send to" })).toHaveText(
      "Choose who will receive this",
    );
    await expect(form.getByText(/will see this/)).toHaveCount(0);
    await form.getByRole("combobox", { name: "Send to" }).click();
    await page.getByRole("option", { name: "All staff", exact: true }).click();
    await form.getByLabel("Title").fill(title);
    await form.getByLabel("Message").fill("Rain today: students go straight to class.");
    await form.getByRole("button", { name: "Post" }).click();
    await expect(toast(page, "Posted")).toBeVisible();

    // Teacher: opens it under Announcements on Home, which marks it read.
    await viewAs(page, teacher);
    await page.getByRole("button", { name: new RegExp(title) }).click();
    await expect(page.getByRole("dialog", { name: title })).toBeVisible();
    await page.keyboard.press("Escape");

    // Principal: sees who has read it, and reminds only the rest.
    await viewAs(page, principal);
    await page.getByRole("button", { name: new RegExp(title) }).click();
    const notice = page.getByRole("dialog", { name: title });
    await expect(notice.getByText(/^Read by 1 of \d+\.$/)).toBeVisible();
    await notice.getByText(/^Not read yet/).click();
    await expect(notice.getByRole("listitem").first()).toBeVisible();
    await expect(notice.getByRole("listitem").filter({ hasText: teacher })).toHaveCount(0);
    await notice.getByRole("button", { name: "Remind those who haven't read it" }).click();
    await expect(toast(page, "Reminder sent")).toBeVisible();
  });

  test("group announcement: the office posts to a group's families and its staff, each reaches only them (issue 509)", async ({
    page,
  }) => {
    const notice = "Journey: soccer kit day";
    const staffNotice = "Journey: soccer coaches meet";
    await start(page, "staff-office");
    const post = async (sendTo: string, reach: RegExp, title: string) => {
      await page.getByRole("button", { name: "New announcement" }).click();
      const form = page.getByRole("dialog", { name: "New announcement" });
      await form.getByRole("combobox", { name: "Send to" }).click();
      await page.getByRole("option", { name: sendTo }).click();
      await expect(form.getByText(reach)).toBeVisible();
      await form.getByLabel("Title").fill(title);
      await form.getByLabel("Message").fill("Details at the field.");
      await form.getByRole("button", { name: "Post" }).click();
      await expect(form).toBeHidden();
    };
    await post("Soccer team families", /famil(y|ies) will see this in the app/, notice);
    await post("Soccer team staff", /staff members? will see this in the app/, staffNotice);

    // Each notice is named for the group and its half, never its members.
    await expect(page.getByText(/Soccer team families/).first()).toBeVisible();
    await expect(page.getByText(/Soccer team staff/).first()).toBeVisible();

    // The parent sees it for the child on the team, and not for the other child.
    await viewAs(page, parent);
    await go(page, "/?student=student-demo-7");
    await expect(page.getByText(notice)).toBeVisible();
    await expect(page.getByText(staffNotice)).toHaveCount(0);
    await go(page, "/?student=student-demo-k5");
    await expect(page.getByText(notice)).toHaveCount(0);
  });

  test("staff group notice: the principal posts to a group, a member reads it, an outsider doesn't see it", async ({
    page,
  }) => {
    const group = "Journey: Math team";
    const title = "Journey: Math team meets Thursday";
    await start(page, "staff-principal");

    // Principal: makes a staff group with only Sara in it (the fake school seeds none).
    await go(page, "/permissions");
    await page.getByRole("button", { name: "New group" }).click();
    const groupForm = page.getByRole("dialog", { name: "New group" });
    await groupForm.getByLabel("Group name").fill(group);
    await groupForm.getByRole("checkbox", { name: new RegExp(`^${teacher} `) }).check();
    await groupForm.getByRole("button", { name: "Save" }).click();
    await expect(groupForm).toHaveCount(0);

    // Principal: posts to that group from Home.
    await go(page, "/");
    await page.getByRole("button", { name: "New announcement" }).click();
    const form = page.getByRole("dialog", { name: "New announcement" });
    await form.getByRole("combobox", { name: "Send to" }).click();
    await page.getByRole("option", { name: group, exact: true }).click();
    await form.getByLabel("Title").fill(title);
    await form.getByLabel("Message").fill("Bring your unit plans.");
    await form.getByRole("button", { name: "Post" }).click();
    await expect(toast(page, "Posted")).toBeVisible();

    // Sara: finds it under Announcements on Home and opens it.
    await viewAs(page, teacher);
    const notices = page.getByRole("region", { name: "Announcements" });
    await notices.getByRole("button", { name: new RegExp(title) }).click();
    await expect(page.getByRole("dialog", { name: title })).toBeVisible();
    await page.keyboard.press("Escape");

    // Leila, a teacher outside the group, doesn't get it.
    await viewAs(page, "Leila");
    await expect(page.getByRole("region", { name: "Announcements" })).toBeVisible();
    await expect(page.getByRole("button", { name: new RegExp(title) })).toHaveCount(0);
  });

  test("a group gives its posting role to a teacher until the principal takes it away (issue 566)", async ({
    page,
  }) => {
    const role = "Journey publishing team";
    const group = "Journey planning committee";
    await start(page, "staff-principal");
    await go(page, "/permissions");
    await page.getByRole("button", { name: "New role", exact: true }).click();
    const roleForm = page.getByRole("dialog", { name: "New role" });
    await roleForm.getByLabel("Role name").fill(role);
    for (const label of [
      /^Post notices to all staff/,
      /^Post notices to their own/,
      /^Create staff channels/,
    ])
      await roleForm.getByRole("checkbox", { name: label }).check();
    await roleForm.getByRole("button", { name: "Save anyway" }).click();
    await expect(roleForm).toHaveCount(0);
    await page.getByRole("button", { name: "Edit " + role, exact: true }).click();
    const saved = page.getByRole("dialog", { name: "Edit " + role });
    for (const label of [
      /^Post notices to all staff/,
      /^Post notices to their own/,
      /^Create staff channels/,
    ])
      await expect(saved.getByRole("checkbox", { name: label })).toBeChecked();
    await saved.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "New group", exact: true }).click();
    const add = page.getByRole("dialog", { name: "New group" });
    await add.getByLabel("Group name").fill(group);
    await add.getByRole("checkbox", { name: /^Sara Mansour / }).check();
    await add.getByRole("checkbox", { name: role, exact: true }).check();
    await add.getByRole("button", { name: "Save", exact: true }).click();
    await expect(add).toHaveCount(0);

    await viewAs(page, teacher);
    const notices = page.getByRole("region", { name: "Staff notices" });
    await notices.getByRole("button", { name: "New announcement" }).click();
    const form = page.getByRole("dialog", { name: "New announcement" });
    const audience = form.getByRole("combobox", { name: "Send to" });
    await form.getByLabel("Title").fill("Journey faculty meeting");
    await form.getByLabel("Message").fill("Meet in the library.");
    await expect(audience).toHaveText("Choose who will receive this");
    await expect(form.getByRole("button", { name: "Post" })).toBeDisabled();
    await audience.click();
    await expect(page.getByRole("option", { name: "Whole school", exact: true })).toHaveCount(0);
    await page.getByRole("option", { name: "All staff", exact: true }).click();
    await expect(form.getByText(/staff members will see this in the app/)).toBeVisible();
    await form.getByRole("button", { name: "Post" }).click();
    await expect(toast(page, "Posted")).toBeVisible();

    await viewAs(page, principal);
    await go(page, "/permissions");
    await page.getByRole("button", { name: "Edit " + group, exact: true }).click();
    const edit = page.getByRole("dialog", { name: "Edit " + group });
    await edit.getByRole("checkbox", { name: role, exact: true }).uncheck();
    await edit.getByRole("button", { name: "Save", exact: true }).click();
    await expect(edit).toHaveCount(0);
    await viewAs(page, teacher);
    await notices.getByRole("button", { name: /Journey faculty meeting/ }).click();
    const notice = page.getByRole("dialog", { name: "Journey faculty meeting" });
    await expect(notice).toBeVisible();
    await expect(notice.getByRole("button", { name: "Edit" })).toHaveCount(0);
    await expect(notices.getByRole("button", { name: "New announcement" })).toHaveCount(0);
  });

  test("department head: the principal gives the role, the head posts only to their own group, a member reads it (issue 566)", async ({
    page,
  }) => {
    const group = "Journey: Science department";
    const title = "Journey: science fair judges";
    await start(page, "staff-principal");

    // Principal: makes the department's staff group, then gives Sara the Department head role.
    await go(page, "/permissions");
    await page.getByRole("button", { name: "New group" }).click();
    const groupForm = page.getByRole("dialog", { name: "New group" });
    await groupForm.getByLabel("Group name").fill(group);
    for (const name of [teacher, "Leila"])
      await groupForm.getByRole("checkbox", { name: new RegExp(`^${name} `) }).check();
    await groupForm.getByRole("button", { name: "Save" }).click();
    await expect(groupForm).toHaveCount(0);
    await page.getByRole("button", { name: "Give a role to Sara Mansour" }).click();
    const giving = page.getByRole("dialog", { name: "Give a role to Sara Mansour" });
    await giving.getByRole("combobox", { name: "Role" }).click();
    await page.getByRole("option", { name: "Department head" }).click();
    await giving.getByRole("button", { name: "Give a role" }).click();
    await expect(giving).toHaveCount(0);

    // Sara: posts from Staff notices on Home, offered only her own groups.
    await viewAs(page, teacher);
    const notices = page.getByRole("region", { name: "Staff notices" });
    await notices.getByRole("button", { name: "New announcement" }).click();
    const form = page.getByRole("dialog", { name: "New announcement" });
    await form.getByRole("combobox", { name: "Send to" }).click();
    await expect(page.getByRole("option", { name: "All staff" })).toHaveCount(0);
    await expect(page.getByRole("option", { name: "Whole school" })).toHaveCount(0);
    await page.getByRole("option", { name: group, exact: true }).click();
    await expect(form.getByText(/^2 staff members will see this in the app\.$/)).toBeVisible();
    await form.getByLabel("Title").fill(title);
    await form.getByLabel("Message").fill("Two judges per grade, please.");
    await expect(form.getByLabel(/urgent/i)).toHaveCount(0);
    await form.getByRole("button", { name: "Post" }).click();
    await expect(toast(page, "Posted")).toBeVisible();

    // Leila: a member reads it, and can't post to staff herself.
    await viewAs(page, "Leila");
    const hers = page.getByRole("region", { name: "Staff notices" });
    await hers.getByRole("button", { name: new RegExp(title) }).click();
    await expect(page.getByRole("dialog", { name: title })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(hers.getByRole("button", { name: "New announcement" })).toHaveCount(0);

    // Principal: takes the role back, so the other journeys see Sara as before.
    await viewAs(page, principal);
    await go(page, "/permissions");
    await page.getByRole("button", { name: "Change Department head for Sara Mansour" }).click();
    await page.getByRole("button", { name: "Take this role away" }).click();
    await expect(
      toast(page, "Saved. Sara Mansour sees the change on their next page."),
    ).toBeVisible();
  });
});

test("weekly memo: a contributor adds items, the principal sends one back, approves, publishes and corrects, a parent sees only theirs", async ({
  page,
}) => {
  const forFamilies = "Journey: grade 7 uniforms";
  const forStaff = "Journey: exam proctoring rota";
  await start(page, "staff-principal");

  // Principal: lets a new staff member contribute to the memo (beyond the usual limits, so "Save anyway").
  await go(page, "/permissions");
  await page.getByRole("button", { name: "New role" }).click();
  const editor = page.getByRole("dialog", { name: "New role" });
  await editor.getByLabel("Role name").fill("Journey memo contributor");
  await editor.getByLabel("Add items to the weekly memo").check();
  await editor.getByRole("button", { name: "Save anyway" }).click();
  await expect(editor).toHaveCount(0);
  await page.getByRole("button", { name: "Give a role to Yusuf Nasser" }).click();
  const giving = page.getByRole("dialog", { name: "Give a role to Yusuf Nasser" });
  await giving.getByRole("combobox", { name: "Role" }).click();
  await page.getByRole("option", { name: "Journey memo contributor" }).click();
  await giving.getByRole("button", { name: "Give a role" }).click();
  await expect(giving).toHaveCount(0);

  // Contributor: adds one item for grade 7 families and one for staff; both wait for review.
  await viewAs(page, "Yusuf");
  await go(page, "/memo");
  for (const [heading, audience] of [
    [forFamilies, "Grade 7 families"],
    [forStaff, "All staff"],
  ] as const) {
    await page.getByRole("button", { name: "Add item" }).click();
    const item = page.getByRole("dialog", { name: "Add an item" });
    await item.getByLabel("Heading").fill(heading);
    await item.getByLabel("Text").fill("Details in the office.");
    await item.getByRole("combobox", { name: "For" }).click();
    await page.getByRole("option", { name: audience, exact: true }).click();
    await item.getByRole("button", { name: "Send for review" }).click();
    await expect(toast(page, "Sent for review.")).toBeVisible();
    await expect(item).toHaveCount(0);
  }

  // Principal: sends the staff item back with a note.
  const note = "Add the room numbers.";
  await viewAs(page, principal);
  await go(page, "/memo");
  await page
    .getByRole("listitem")
    .filter({ hasText: forStaff })
    .getByRole("button", { name: "Send back" })
    .click();
  const sendBack = page.getByRole("dialog", { name: "Send back to Yusuf Nasser" });
  await sendBack.getByLabel("What should change?").fill(note);
  await sendBack.getByRole("button", { name: "Send back" }).click();
  await expect(toast(page, "Sent back.")).toBeVisible();

  // Contributor: reads the note, changes the item and sends it again.
  await viewAs(page, "Yusuf");
  await go(page, "/memo");
  const returned = page.getByRole("listitem").filter({ hasText: forStaff });
  await expect(returned.getByText(note)).toBeVisible();
  await returned.getByRole("button", { name: "Edit" }).click();
  const fixing = page.getByRole("dialog", { name: "Edit item" });
  await fixing.getByLabel("Text").fill("Rooms 4 and 5. Details in the office.");
  await fixing.getByRole("button", { name: "Save" }).click();
  await expect(toast(page, "Saved.")).toBeVisible();
  await expect(returned.getByText("Waiting for review")).toBeVisible();

  // Principal: approves both and publishes.
  await viewAs(page, principal);
  await go(page, "/memo");
  for (const heading of [forFamilies, forStaff]) {
    await page
      .getByRole("listitem")
      .filter({ hasText: heading })
      .getByRole("button", { name: "Approve" })
      .click();
    await expect(toast(page, "Approved.").first()).toBeVisible();
  }
  // Principal: adds an item of her own and moves it to next week, so it stays out of this memo.
  const later = "Journey: trip forms";
  await page.getByRole("button", { name: "Add item" }).click();
  const own = page.getByRole("dialog", { name: "Add an item" });
  await own.getByLabel("Heading").fill(later);
  await own.getByLabel("Text").fill("Due next Friday.");
  await own.getByRole("button", { name: "Save" }).click();
  await expect(toast(page, "Added to the memo.")).toBeVisible();
  await page
    .getByRole("listitem")
    .filter({ hasText: later })
    .getByRole("button", { name: "Move to next week" })
    .click();
  await expect(toast(page, "Moved to next week.")).toBeVisible();
  await page.getByRole("button", { name: "Next week", exact: true }).click();
  await expect(page.getByRole("listitem").filter({ hasText: later })).toBeVisible();
  await page.getByRole("button", { name: "Previous week", exact: true }).click();
  await expect(page.getByRole("listitem").filter({ hasText: later })).toHaveCount(0);
  await page.getByRole("button", { name: "Publish 2 items" }).click();
  await expect(toast(page, "2 items published.")).toBeVisible();

  // Parent of a grade 7 student: sees the family item, never the staff one.
  await viewAs(page, parent);
  await go(page, "/memo");
  await expect(page.getByRole("main").getByText(forFamilies)).toBeVisible();
  await expect(page.getByRole("main").getByText(forStaff)).toHaveCount(0);
  await expect(page.getByRole("main").getByText("Updated")).toHaveCount(0);

  // Principal: corrects the published family item; the parent sees it marked Updated.
  await viewAs(page, principal);
  await go(page, "/memo");
  await page
    .getByRole("article")
    .filter({ hasText: forFamilies })
    .getByRole("button", { name: "Edit" })
    .click();
  const correcting = page.getByRole("dialog", { name: "Edit item" });
  await correcting.getByLabel("Text").fill("Details in the office, from Monday.");
  await correcting.getByRole("button", { name: "Save" }).click();
  await expect(toast(page, "Saved.")).toBeVisible();
  await viewAs(page, parent);
  await go(page, "/memo");
  const corrected = page.getByRole("article").filter({ hasText: forFamilies });
  await expect(corrected.getByText("from Monday.")).toBeVisible();
  await expect(corrected.getByText(/Updated/)).toBeVisible();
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
  await expect(toast(page, "Questions saved")).toBeVisible();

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

test("palette search: the office finds a student and opens their class (issue 476)", async ({
  page,
}) => {
  const palette = page.getByRole("dialog");
  await start(page, "staff-office");
  await page.keyboard.press("Control+k");
  await palette.getByRole("combobox").fill(student);
  await palette
    .getByRole("group", { name: "Students" })
    .getByRole("option", { name: new RegExp(student) })
    .first()
    .click();
  await expect(page).toHaveURL(/\/classes\/[^/]+\/people$/);
  await settled(page);
  await expect(page.getByRole("main").getByText(new RegExp(student)).first()).toBeVisible();
});

test("palette search: a parent finds only their own child, in Arabic with harakat (issue 476)", async ({
  page,
}) => {
  const palette = page.getByRole("dialog");
  await start(page, "guardian-demo-1", "ar");
  await page.keyboard.press("Control+k");
  await palette.getByRole("combobox").fill("مَرْيَم");
  // Her own Maryam, never the other Maryam in grade 3.
  const own = palette.getByRole("option", { name: /مريم حداد الراشدي/ });
  await expect(own).toBeVisible();
  await expect(palette.getByRole("option", { name: /مريم صالح/ })).toHaveCount(0);
  await own.click();
  await expect(page).toHaveURL(/[?&]student=student-demo-k5/);
  await expect(palette).toHaveCount(0);
});

test("drills: the principal records a drill and a new kind, office can't open the log", async ({
  page,
}) => {
  const run = Date.now();
  await start(page, "staff-principal");
  const nav = page.locator('[data-sidebar="sidebar"], [data-slot="sidebar"]').first();
  await nav.getByRole("link", { name: "Drills and training" }).click();
  await settled(page);
  const year = page.getByRole("region", { name: "This school year" });
  const log = page.getByRole("region", { name: "All drills and training" });
  const held = async (kind: string) => {
    const row = year.getByRole("listitem").filter({ hasText: kind });
    if ((await row.count()) === 0) return 0;
    return Number((await row.textContent())?.match(/(\d+) held/)?.[1] ?? 0);
  };

  /** Fills the form below the kind and presses Record. */
  async function record(ledBy: string, startsAt: string) {
    await page.getByLabel("Start time").fill(startsAt);
    await page.getByLabel("Run by").fill(ledBy);
    await page.getByLabel("Minutes it took").fill("12");
    await page.getByRole("button", { name: "Record", exact: true }).click();
  }

  // A fire drill: the toast shows, it tops the log and this year's count goes up by one.
  const fires = await held("Fire drill");
  await page.getByRole("combobox", { name: "Kind" }).click();
  await page.getByRole("option", { name: "Fire drill" }).click();
  const marshal = `Marshal ${run}`;
  await record(marshal, "10:00");
  await expect(toast(page, "Fire drill recorded")).toBeVisible();
  await expect(log.getByRole("listitem").first()).toContainText(marshal);
  await expect.poll(() => held("Fire drill")).toBe(fires + 1);

  // Another kind: the new name joins the kind list.
  const kind = `Evacuation ${run}`;
  await page.getByRole("combobox", { name: "Kind" }).click();
  await page.getByRole("option", { name: "Another kind…" }).click();
  await page.getByLabel("Name of the new kind").fill(kind);
  // Later the same day, so it tops the log.
  await record(`Coach ${run}`, "11:00");
  await expect(toast(page, `${kind} recorded`)).toBeVisible();
  await expect(log.getByRole("listitem").first()).toContainText(kind);
  await expect(year.getByRole("listitem").filter({ hasText: kind })).toContainText("1 held");
  await page.getByRole("combobox", { name: "Kind" }).click();
  await expect(page.getByRole("option", { name: kind })).toBeVisible();
  await page.keyboard.press("Escape");

  // Office doesn't hold the ability: no menu entry, and the page refuses.
  await viewAs(page, office);
  await expect(nav.getByRole("link", { name: "Drills and training" })).toHaveCount(0);
  await go(page, "/drills");
  await expect(
    page.getByText("Only staff whose role includes recording drills can open this page."),
  ).toBeVisible();
  await expect(log).toHaveCount(0);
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

// The command palette by keyboard, in English and Arabic (issue 477).
for (const [language, palette, search, calendar] of [
  ["en", "Search or jump to", "calend", "Calendar"],
  // With harakat, which the palette's search must ignore.
  ["ar", "ابحث أو انتقل إلى", "التَّقويم", "التقويم"],
] as const) {
  test(`command palette: open, move with the arrows, search and go, by keyboard (${language})`, async ({
    page,
  }) => {
    await start(page, "staff-math", language);
    const dialog = page.getByRole("dialog", { name: palette });
    const input = dialog.getByRole("combobox");
    // What a screen reader hears: the shortcut hint inside an option is aria-hidden (issue 475).
    const highlighted = () =>
      input.evaluate((el) => {
        const option = document.getElementById(el.getAttribute("aria-activedescendant") ?? "");
        const copy = option?.cloneNode(true);
        if (!(copy instanceof HTMLElement)) return undefined;
        for (const hidden of copy.querySelectorAll("[aria-hidden='true']")) hidden.remove();
        return copy.textContent;
      });

    await page.keyboard.press("ControlOrMeta+k");
    await expect(input).toBeFocused();
    const first = await highlighted();
    expect(first).toBeTruthy();
    await page.keyboard.press("ArrowDown");
    await expect.poll(highlighted).not.toBe(first);
    await page.keyboard.press("ArrowUp");
    await expect.poll(highlighted).toBe(first);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    // Ctrl+K on an Arabic layout: the K key types "ن", so the palette must match the physical key.
    await page.evaluate(() =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ن",
          code: "KeyK",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    await expect(input).toBeFocused();
    await input.fill(search);
    await expect(dialog.getByRole("option")).toHaveCount(1);
    await expect(dialog.getByRole("option", { name: calendar, exact: true })).toBeVisible();
    await expect.poll(highlighted).toBe(calendar);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/calendar$/);
    await expect(dialog).toBeHidden();
  });
}

// "⌘K" inside Arabic text: the ⌘ must stay left of the K, as on the key cap (issue 477).
for (const [platform, hint] of [
  ["MacIntel", "⌘K"],
  ["Win32", "Ctrl+K"],
] as const) {
  test(`the palette's shortcut hint reads ${hint} in Arabic`, async ({ page }) => {
    await page.addInitScript(
      (p) => Object.defineProperty(Navigator.prototype, "platform", { get: () => p }),
      platform,
    );
    await start(page, "staff-math", "ar");
    const kbd = page.getByRole("button", { name: "ابحث أو انتقل إلى" }).locator("kbd");
    // UI SDK wraps the hint in invisible isolate marks.
    await expect(kbd).toContainText(hint);
    // The hint's first character is drawn left of its last one.
    const inOrder = await kbd.evaluate((el, shown) => {
      const text = el.firstChild;
      const from = text?.textContent?.indexOf(shown) ?? -1;
      if (!text || from < 0) return false;
      const left = (at: number) => {
        const range = document.createRange();
        range.setStart(text, at);
        range.setEnd(text, at + 1);
        return range.getBoundingClientRect().left;
      };
      return left(from) < left(from + shown.length - 1);
    }, hint);
    expect(inOrder).toBe(true);
  });
}
