import { readFile } from "node:fs/promises";
import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import { ThreadWithPeople } from "@school-os/contract";
import { postScores } from "./people.ts";
import { signIn } from "./sign-in.ts";
import { slowFrames } from "./slow-frames.ts";

// The toast and the screen-reader announcer both show the text; strict mode needs just the toast.
const toast = (page: Page, text: string | RegExp) =>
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
    // The class list can still be on screen, with a link of the same name for every class.
    const link = page.getByRole("link", { name: tab, exact: true });
    await link.and(page.locator(`[href^="${classPath}/"]`)).click();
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

/** The student's link for work called `title`, from what waits or comes up on their Home. */
async function openTodo(page: Page, title: string) {
  await page
    .getByRole("region", { name: /^(Needs you|Coming up)/ })
    .getByRole("link", { name: new RegExp(title) })
    .click();
  await expect(page).toHaveURL(/\/work\//);
  await settled(page);
  return new URL(page.url()).pathname;
}

test("What’s new stays on the current screen and opens the public timeline only on request", async ({
  page,
  context,
}) => {
  const timeline = "https://school-os-site.ayoub-abedrabbo.workers.dev/changes/";
  const visits: string[] = [];
  await context.route("https://school-os-site.ayoub-abedrabbo.workers.dev/**", async (route) => {
    visits.push(route.request().url());
    await route.fulfill({ contentType: "text/html", body: "<p>Public timeline</p>" });
  });
  await start(page, "staff-math");
  await openClass(page);
  const before = page.url();
  const trigger = page.getByRole("button", { name: /What’s new/ });
  const recap = page.getByRole("dialog", { name: "What’s new" });
  await expect(recap).toBeHidden();
  await expect(trigger).toHaveAccessibleName(/Unread updates/);
  await trigger.press("Enter");
  await expect(recap.getByRole("button", { name: "Close" })).toBeFocused();
  await expect(recap.getByRole("listitem")).toHaveCount(4);
  for (const kind of ["New", "Improved", "Faster", "Fixed"]) {
    const item = recap.getByRole("listitem").filter({ has: page.getByText(kind, { exact: true }) });
    await expect(item.locator("time")).toHaveAttribute("datetime", /^\d{4}-\d\d-\d\d$/);
    await expect(item.locator("p")).not.toBeEmpty();
  }
  await page.keyboard.press("Escape");
  await expect(recap).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAccessibleName("What’s new");
  await context.setOffline(true);
  await trigger.click();
  await expect(recap.getByRole("listitem").first()).toBeVisible();
  await recap.getByRole("button", { name: "Close" }).click();
  await expect(trigger).toBeFocused();
  await context.setOffline(false);
  await trigger.click();
  expect(visits).toEqual([]);
  const opened = page.waitForEvent("popup");
  await recap.getByRole("link", { name: /See all updates/ }).click();
  const tab = await opened;
  await expect(tab.getByText("Public timeline")).toBeVisible();
  expect(visits).toEqual([timeline]);
  expect(await tab.evaluate(() => [document.referrer, window.opener])).toEqual(["", null]);
  await tab.close();
  await expect(page).toHaveURL(before);
  await page.reload();
  await expect(trigger).toHaveAccessibleName("What’s new");
  for (const name of [parent, student, office, principal, "Samir", "Huda"]) {
    await viewAs(page, name);
    await trigger.click();
    await expect(recap.getByRole("listitem").first()).toBeVisible();
    await recap.getByRole("button", { name: "Close" }).click();
    await expect(trigger).toBeFocused();
  }
});

test("What’s new fits an Arabic phone and returns to the account sheet", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await start(page, "guardian-demo-1", "ar");
  await page.addStyleTag({ content: "html { font-size: 200% }" });
  const account = page.getByRole("button", { name: "الحساب والمظهر" });
  await account.click();
  const trigger = page.getByRole("button", { name: /ما الجديد/ });
  await trigger.click();
  const recap = page.getByRole("dialog", { name: "ما الجديد؟" });
  await expect(recap).toBeInViewport({ ratio: 1 });
  await expect(recap).toHaveCSS("direction", "rtl");
  await expect(recap.getByRole("listitem").first().locator("p")).toHaveText(/\p{Script=Arabic}/u);
  expect(await recap.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.keyboard.press("Tab");
  await expect(recap.getByRole("link", { name: /عرض كل التحديثات/ })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  // Turn the phone sideways. The account controls below the recap must still be reachable.
  await page.setViewportSize({ width: 568, height: 320 });
  await trigger.click();
  await recap.getByRole("button", { name: "إغلاق" }).click();
  await expect(trigger).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(account).toBeFocused();
  await account.click();
  await page.getByRole("button", { name: "داكن" }).click();
  const person = page.getByRole("button", { name: /Nadia/ });
  await person.scrollIntoViewIfNeeded();
  await expect(person).toBeInViewport({ ratio: 1 });
  await person.click();
  await page.getByRole("menuitem", { name: "تسجيل الخروج" }).click({ trial: true });
});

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
  // The only one who turned it in; the count shows this one was graded.
  await expect(page.getByText(/· 1 of 1 graded$/)).toBeVisible();
  await postScores(page);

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

/** One server call as whoever is signed in on `page`, for what no screen shows. */
async function call(page: Page, procedure: string, input?: unknown) {
  const res = await page.request.post(`/rpc/${procedure}`, {
    data: input === undefined ? {} : { json: input },
    headers: { origin: new URL(page.url()).origin },
  });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).json;
}

// Math 5 and Math K: no other journey takes these registers.
test("offline attendance: an absence corrected before it is sent tells nobody, a real one tells the family once (issue 907)", async ({
  page,
  browser,
}) => {
  await start(page, "staff-homeroom-5");
  await go(page, "/classes/section-26/attendance");
  const mark = (name: string, status: string) =>
    page.getByRole("group", { name }).getByRole("button", { name: status });
  const save = (name: string) => page.getByRole("button", { name });
  const onDevice = page.getByText(/^Saved on this device\./).first();

  // Offline: two children marked absent and saved, then one of them corrected and saved again.
  await page.context().setOffline(true);
  await mark("Inaya Aziz", "Absent").click();
  await mark("Tariq Barakat", "Absent").click();
  await save("Save: 2 not present").click();
  await expect(onDevice).toBeVisible();
  await mark("Tariq Barakat", "Absent").click();
  await expect(page.getByRole("group", { name: "Tariq Barakat Present" })).toBeVisible();
  await save("Save: 1 not present").click();
  await expect(page.getByText("You're offline")).toBeVisible();
  const waiting = () => page.evaluate(() => localStorage.getItem("school-os:queue"));
  await expect.poll(async () => JSON.parse((await waiting()) ?? "[]").length).toBe(2);

  // Back online, both are sent, and the register opened afresh shows the corrected marks.
  await page.context().setOffline(false);
  await expect.poll(waiting).toBeNull();
  await page.reload();
  await settled(page);
  await expect(mark("Inaya Aziz", "Absent")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("group", { name: "Tariq Barakat Present" })).toBeVisible();
  await expect(mark("Tariq Barakat", "Absent")).toHaveAttribute("aria-pressed", "false");

  for (const [guardian, child, told] of [
    ["guardian-6", "Inaya", 1],
    ["guardian-61", "Tariq", 0],
  ] as const) {
    const home = await browser.newPage();
    await start(home, guardian);
    const inbox: { title: string }[] = await call(home, "core/inbox");
    expect(inbox.filter((n) => n.title.startsWith(`${child} was marked absent`))).toHaveLength(
      told,
    );
    const { students }: { students: { id: string; givenName: string }[] } = await call(
      home,
      "core/me",
    );
    await go(home, `/?student=${students.find((s) => s.givenName === child)?.id}`);
    await expect(home.getByText(`${child} was marked absent today`)).toHaveCount(told);
    await home.close();
  }
});

test("offline attendance: an absence and its correction stored by an older version tell nobody (issue 907)", async ({
  page,
  browser,
}) => {
  await start(page, "staff-homeroom-1");
  const sectionId = "section-6"; // Math 1
  const { date, entries } = await call(page, "attendance/sectionToday", { sectionId });
  const { id: studentId, givenName } = entries[0].student;
  // What the version before issue 907 left in storage when the page closed offline.
  await page.evaluate(
    ([section, day, child]) => {
      const save = (key: string, status: string) => ({
        key,
        path: "attendance.take",
        personId: "staff-homeroom-1",
        input: { sectionId: section, date: day, entries: [{ studentId: child, status }] },
      });
      const both = [save(crypto.randomUUID(), "absent"), save(crypto.randomUUID(), "present")];
      localStorage.setItem("school-os:queue", JSON.stringify(both));
    },
    [sectionId, date, studentId],
  );
  await page.reload();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("school-os:queue"))).toBeNull();
  const saved = await call(page, "attendance/sectionToday", { sectionId });
  expect(saved.entries[0].status).toBe("present");

  const classes: {
    students: { student: { id: string }; guardians: { id: string }[] }[];
  }[] = await call(page, "messaging/recipients");
  const guardian = classes.flatMap((c) => c.students).find((s) => s.student.id === studentId)
    ?.guardians[0]?.id;
  const home = await browser.newPage();
  await start(home, guardian ?? "");
  const inbox: { title: string }[] = await call(home, "core/inbox");
  expect(inbox.filter((n) => n.title.startsWith(`${givenName} was marked absent`))).toEqual([]);
  await home.close();
});

test("offline attendance: a corrected absence stays gone when the device is full and the page closes (issue 907)", async ({
  page,
}) => {
  await start(page, "staff-homeroom-0");
  await go(page, "/classes/section-0/attendance");
  const before = await call(page, "attendance/sectionToday", { sectionId: "section-0" });
  const { id: studentId, givenName, familyName } = before.entries[0].student;
  const group = page.getByRole("group", { name: `${givenName} ${familyName}` });
  await page.context().setOffline(true);
  await group.getByRole("button", { name: "Absent" }).click();
  await page.getByRole("button", { name: "Save: 1 not present" }).click();
  await expect(toast(page, "Saved on this device. It will be sent")).toBeVisible();

  // Fill what is left of the browser's storage, to the last character.
  await page.evaluate(() => {
    let filler = "";
    for (let size = 4_000_000; size >= 1; size = Math.floor(size / 2))
      for (;;)
        try {
          localStorage.setItem("filler", filler + "x".repeat(size));
          filler += "x".repeat(size);
        } catch {
          break;
        }
  });
  await group.getByRole("button", { name: "Absent" }).click();
  await page.getByRole("button", { name: "Save: everyone present" }).click();
  await expect(page.getByText("Not sent yet — this device couldn't store it")).toBeVisible();
  await expect(toast(page, "Keep this page open until the connection comes back.")).toBeVisible();

  // The page closes before the connection is back, and the teacher opens the school again.
  const context = page.context();
  await page.close();
  await context.setOffline(false);
  const reopened = await context.newPage();
  await reopened.goto("/");
  await settled(reopened);
  await expect
    .poll(() => reopened.evaluate(() => localStorage.getItem("school-os:queue")))
    .toBeNull();
  const { entries }: { entries: { student: { id: string }; status: string | null }[] } = await call(
    reopened,
    "attendance/sectionToday",
    { sectionId: "section-0" },
  );
  expect(entries.find((e) => e.student.id === studentId)?.status).toBeNull();
  expect(entries.filter((e) => e.status === "absent")).toEqual([]);
});

test("offline attendance: a save that another tab sends shows as saved in the first tab too", async ({
  page,
}) => {
  await start(page, "staff-homeroom-2");
  await go(page, "/classes/section-11/attendance");
  const { entries } = await call(page, "attendance/sectionToday", { sectionId: "section-11" });
  const { givenName, familyName } = entries[0].student;
  const excused = page
    .getByRole("group", { name: `${givenName} ${familyName}` })
    .getByRole("button", { name: "Excused" });
  await page.route("**/rpc/attendance/take", (route) => route.fulfill({ status: 503 }));
  await excused.click();
  await page.getByRole("button", { name: "Save: 1 not present" }).click();
  await expect(toast(page, /^Saved on this device\./)).toBeVisible();

  // Only the second tab reaches the school; the first still can't send.
  const reads: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/rpc/attendance/sectionToday")) reads.push(r.url());
  });
  const second = await page.context().newPage();
  const sent = second.waitForResponse("**/rpc/attendance/take");
  await second.goto("/");
  expect((await sent).status()).toBe(200);
  await expect
    .poll(() => second.evaluate(() => localStorage.getItem("school-os:queue")))
    .toBeNull();

  await page.bringToFront();
  await expect(page.getByText("Not sent yet")).toHaveCount(0);
  await expect.poll(() => reads.length).toBeGreaterThan(0);
  await expect(page.getByRole("main").getByRole("button", { name: "Try again" })).toHaveCount(0);
  // Every row shows the mark the school has: the others are present, so nothing else is pressed.
  await expect(page.getByRole("main").locator('[aria-pressed="true"]')).toHaveCount(1);
  await expect(page.getByRole("group", { name: / Present$/ })).toHaveCount(entries.length - 1);
  await expect(excused).toHaveAttribute("aria-pressed", "true");
  await second.close();
});

test("attendance that can't reload after a save says so, and the teacher can still change a mark", async ({
  page,
}) => {
  await start(page, "staff-homeroom-0");
  await go(page, "/classes/section-1/attendance");
  const register = () => call(page, "attendance/sectionToday", { sectionId: "section-1" });
  const { date, entries } = await register();
  const { id: studentId, givenName, familyName } = entries[0].student;
  const child = page.getByRole("group", { name: `${givenName} ${familyName}` });
  await expect(child).toBeVisible();

  // Someone else marks the first child absent, and this register can't be loaded again.
  await call(page, "attendance/take", {
    sectionId: "section-1",
    date,
    entries: [{ studentId, status: "absent" }],
  });
  await page.route("**/rpc/attendance/sectionToday*", (route) => route.fulfill({ status: 500 }));
  await page.getByRole("button", { name: "Save: everyone present" }).click();
  const retry = page.getByRole("main").getByRole("button", { name: "Try again" });
  await expect(retry).toBeVisible({ timeout: 30_000 });

  const present = child.getByRole("button", { name: "Present" });
  const unchecked = async () => {
    await expect(present).toHaveAttribute("aria-pressed", "false");
    await expect(child).toHaveAccessibleDescription(/^Couldn't check the saved mark/);
    await expect(retry).toBeVisible();
  };
  await unchecked();
  await expect(toast(page, "Attendance saved")).toHaveCount(0);

  // Another child's mark has to wait on the device: the first child's is still unknown.
  const second = entries[1].student;
  await page.route("**/rpc/attendance/take", (route) => route.fulfill({ status: 503 }));
  await page
    .getByRole("group", { name: `${second.givenName} ${second.familyName}` })
    .getByRole("button", { name: "Late" })
    .click();
  await page.getByRole("button", { name: "Save chosen marks" }).click();
  await expect(toast(page, /^Saved on this device\./)).toBeVisible();
  await unchecked();
  await page.unroute("**/rpc/attendance/take");

  // The child is here after all: the teacher's own choice reaches the school.
  await present.click();
  await expect(present).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Save chosen marks" }).click();
  await expect
    .poll(async () =>
      (await register()).entries.map((e: { status: string }) => e.status).slice(0, 2),
    )
    .toEqual(["present", "tardy"]);

  await page.unroute("**/rpc/attendance/sectionToday*");
  await page.reload();
  await settled(page);
  await expect(retry).toHaveCount(0);
  // Checked again, the row is back to three marks, none of them pressed.
  await expect(child).toHaveAccessibleName(`${givenName} ${familyName} Present`);
  await expect(child.getByRole("button")).toHaveCount(3);
});

test("group attendance: the principal allows it, the coach switches it on and takes the register", async ({
  page,
}) => {
  // Principal: groups take no attendance until the school allows it (issue 511).
  await start(page, "staff-principal");
  await go(page, "/groups/settings");
  const allow = page.getByRole("checkbox", { name: "Groups can take attendance" });
  // The box shows the saved setting, so it turns checked only once the save comes back.
  if (!(await allow.isChecked())) await allow.click();
  await expect(allow).toBeChecked();

  // Teacher: owns the soccer team, so turns its attendance off and on again.
  await viewAs(page, teacher);
  await go(page, "/groups/group-soccer");
  const takes = page.getByRole("checkbox", { name: "Take attendance in this group" });
  const register = page.getByRole("link", { name: /^(Take|Change) attendance: Soccer team$/ });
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
  await go(page, "/groups/group-soccer");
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
    const recipients = compose.getByRole("searchbox", { name: "Find a student or parent" });
    await recipients.fill("Sara Mansour");
    await expect(compose.getByText("No one matches.")).toBeVisible();
    await expect(compose.getByRole("group", { name: "To" }).getByRole("checkbox")).toHaveCount(0);
    await recipients.fill("Nadi");
    await expect(compose.getByRole("checkbox", { name: /Abdur-Rahman.*Nadia/ })).toBeVisible();
    await recipients.fill("عَبْد");
    await compose
      .getByRole("group", { name: "To" })
      .getByRole("checkbox", { name: new RegExp(`^${student}`) })
      .check();
    await compose.getByLabel("Subject").fill(subject);
    await compose.getByLabel("Message").fill("He missed two questions on the homework.");
    await compose.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByRole("region", { name: "Notifications" }).getByText("Sent in 1 conversation"),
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

    const conversation = page.getByRole("link", { name: new RegExp(subject) });
    async function folder(name: string) {
      await page.getByRole("main").getByRole("combobox").click();
      await page.getByRole("option", { name, exact: true }).click();
    }
    await page.getByRole("button", { name: /^Star: keep/ }).click();
    await expect(page.getByRole("button", { name: "Remove star" })).toBeVisible();
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    await expect(conversation).toHaveCount(0);
    await page
      .getByRole("searchbox", { name: "Search messages" })
      .fill("two questions on the homework");
    await expect(page.getByText("Nothing matches your search.")).toBeVisible();
    for (const group of ["Starred", "Sent", "Archived"]) {
      await folder(group);
      await expect(conversation).toBeVisible();
    }
    await conversation.click();
    await page.getByRole("button", { name: "Move to inbox" }).click();
    await expect(page.getByText("Nothing matches your search.")).toBeVisible();
    await folder("Inbox");
    await conversation.click();
    await page.getByRole("button", { name: "Remove star" }).click();
    await expect(page.getByRole("button", { name: /^Star: keep/ })).toBeVisible();
    for (const group of ["Starred", "Unread"]) {
      await folder(group);
      await expect(page.getByText("Nothing matches your search.")).toBeVisible();
    }

    // Teacher: sees the reply, and in words that a parent wrote it.
    await viewAs(page, teacher);
    await go(page, "/inbox");
    const fromParent = new RegExp(`Parent · ${student}`);
    await expect(conversation).toContainText(fromParent);
    await conversation.click();
    await expect(page.getByRole("article").getByText(fromParent).first()).toBeVisible();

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

    // Teacher: opens it under Announcements on Home, which marks it read; opening it again doesn't
    // ask the server a second time (issue 613).
    await viewAs(page, teacher);
    const marks: string[] = [];
    page.on("request", (r) => {
      if (new URL(r.url()).pathname === "/rpc/announcements/markRead") marks.push(r.url());
    });
    for (let i = 0; i < 2; i++) {
      await page.getByRole("button", { name: new RegExp(title) }).click();
      await expect(page.getByRole("dialog", { name: title })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog", { name: title })).toBeHidden();
    }
    expect(marks).toHaveLength(1);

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
    browser,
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

    // A private group's notice (issue 1005): its family reads it, Billing doesn't find it.
    const support = "Journey: reading folder day";
    await viewAs(page, office);
    await go(page, "/");
    await post("Reading intervention families", /famil(y|ies) will see this in the app/, support);
    await viewAs(page, parent);
    await go(page, "/?student=student-demo-k5");
    await expect(page.getByText(support)).toBeVisible();

    const billing = await browser.newPage();
    try {
      await start(billing, "staff-billing");
      const notices = billing.getByRole("region", { name: "Announcements" });
      await expect(notices.getByText(notice).first()).toBeVisible();
      await expect(billing.getByRole("main")).not.toContainText(support);
      await billing.keyboard.press("ControlOrMeta+k");
      const palette = billing.getByRole("dialog");
      await palette.getByRole("combobox").fill("type:announcement reading folder day");
      await expect(palette.getByText("No results", { exact: true }).first()).toBeVisible();
    } finally {
      await billing.close();
    }
  });

  test("staff group notice: the palette drops a former member's result and recent link", async ({
    page,
    browser,
  }) => {
    const group = "Journey: Math team";
    const title = "Journey: Math team meets Thursday";
    await start(page, "staff-principal");

    // Principal: makes a staff group with only Sara in it.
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

    // Leave a recent result open in Sara's session. The principal changes the
    // group in another session, so neither a reload nor View as clears her list.
    const phrase = "type:announcement Math team meets Thursday";
    await openResult(page, phrase, /Math team meets Thursday/);
    await expect(page.getByText("Bring your unit plans.")).toBeVisible();
    const source = page.url();
    await go(page, "/calendar");
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByRole("dialog");
    const recent = palette.getByRole("group", { name: "Recently opened" });
    await expect(recent.getByRole("option", { name: /Math team meets Thursday/ })).toBeVisible();
    const manager = await browser.newPage();
    try {
      await start(manager, "staff-principal");
      await go(manager, "/permissions");
      await manager.getByRole("button", { name: "Edit " + group, exact: true }).click();
      const edit = manager.getByRole("dialog", { name: "Edit " + group });
      await edit.getByRole("checkbox", { name: /^Sara Mansour / }).uncheck();
      // Keep the notice visible to another teacher outside Sara and Imran's private chat.
      // A group for Imran alone would let him turn that chat into a channel topic.
      await edit.getByRole("checkbox", { name: /^Ustadha Mona Fadel / }).check();
      await edit.getByRole("button", { name: "Save", exact: true }).click();
      await expect(edit).toHaveCount(0);
    } finally {
      await manager.close();
    }
    await page.bringToFront();
    // Keep the input and focus where they were while the open palette refreshes.
    await expect(recent).toHaveCount(0, { timeout: 25_000 });
    await expect(palette.getByRole("combobox")).toBeFocused();
    await palette.getByRole("combobox").fill(phrase);
    await expect(palette.getByText("No results", { exact: true }).first()).toBeVisible();
    await expect(palette).not.toContainText("Bring your unit plans.");
    await page.keyboard.press("Escape");
    await go(page, "/" + new URL(source).search);
    await expect(page.getByText("No announcements.", { exact: true })).toBeVisible();
    await expect(page.getByRole("main")).not.toContainText("Bring your unit plans.");
    await go(page, "/");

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
    const notices = page.getByRole("region", { name: "Announcements" });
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

    // Sara: posts from Announcements on Home, offered only her own groups.
    await viewAs(page, teacher);
    const notices = page.getByRole("region", { name: "Announcements" });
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
    const hers = page.getByRole("region", { name: "Announcements" });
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

/** Swaps the browser's print dialog for a marker, so a test can click Print and read the paper. */
async function stubPrint(page: Page) {
  await page.evaluate(() => {
    // A fresh marker per print: an earlier print's never stands in for this one.
    document.body.removeAttribute("data-printed");
    window.print = () => document.body.setAttribute("data-printed", "");
  });
}

// Both print with the school's confidential line, which the second turns off for a while: run them
// one after the other, never side by side.
test.describe("printing with school settings (issue 672)", () => {
  test.describe.configure({ mode: "serial" });

  test("lunch hand-out: the office prints who gets which meal, never part of the list (issue 672)", async ({
    page,
  }) => {
    await start(page, "staff-office");
    // A week's orders fail to load: Print stays off and paper says so rather than print part of it.
    await page.route("**/rpc/lunch/list", (route) => route.fulfill({ status: 500 }));
    await go(page, "/lunch/manage");
    const print = page.getByRole("button", { name: "Print" });
    const paper = page.locator("[data-print-report]");
    await expect(page.getByRole("main").getByRole("button", { name: "Try again" })).toBeVisible({
      timeout: 30_000,
    });
    await expect(print).toBeDisabled();
    await page.emulateMedia({ media: "print" });
    // Printed from the browser's menu instead, paper only says to use the Print button.
    await expect(
      paper.getByText("To print this, use the Print button on the page.", { exact: false }),
    ).toBeVisible();
    await expect(paper.getByRole("table")).toHaveCount(0);
    await expect(paper.getByRole("heading", { name: "Lunch hand-out list" })).toBeHidden();
    await page.emulateMedia({ media: "screen" });

    // Loaded again: the office prints the list with each meal's total and who gets it.
    await page.unroute("**/rpc/lunch/list");
    await page.getByRole("main").getByRole("button", { name: "Try again" }).click();
    await expect(print).toBeEnabled();
    await stubPrint(page);
    // Offline when printing: nothing prints from what the page had, and the office is told why.
    await page.context().setOffline(true);
    await print.click();
    const notFresh = page.locator('[data-slot="toast-content"]').filter({
      hasText: "Couldn't get the latest information, so nothing was printed.",
    });
    await expect(notFresh).toBeVisible();
    await expect(page.locator("body[data-printed]")).toHaveCount(0);
    await page.context().setOffline(false);
    await notFresh.getByRole("button", { name: "Close" }).click();
    await expect(notFresh).toHaveCount(0);
    await expect(print).toBeEnabled();
    // The connection drops mid-refresh: that print is cancelled, and reconnecting doesn't revive it.
    await page.route("**/rpc/lunch/menus", async (route) => {
      await new Promise((later) => setTimeout(later, 1_500));
      await route.continue().catch(() => undefined);
    });
    await print.click();
    await page.context().setOffline(true);
    await expect(notFresh).toBeVisible({ timeout: 15_000 });
    await page.context().setOffline(false);
    await page.unroute("**/rpc/lunch/menus");
    await page.waitForTimeout(2_000);
    await expect(page.locator("body[data-printed]")).toHaveCount(0);
    await expect(print).toBeEnabled();
    await print.click();
    await expect(page.locator("body[data-printed]")).toHaveCount(1);
    await page.emulateMedia({ media: "print" });
    await expect(paper.getByRole("heading", { name: "Lunch hand-out list" })).toBeVisible();
    await expect(
      paper.getByRole("row", { name: "Chicken wrap Green Olive Kitchen 1" }),
    ).toBeVisible();
    await expect(
      paper.getByRole("row", { name: "Veggie pasta Green Olive Kitchen 1" }),
    ).toBeVisible();
    await expect(paper.getByRole("heading", { name: "Staff" })).toBeVisible();
    // Each hand-out table's header names its day and group, so it repeats on every printed page.
    await expect(paper.locator("thead").getByText(/^\w+day, \w+ \d+ · Staff$/)).toBeVisible();
    await expect(
      paper
        .locator("thead")
        .getByText(/^\w+day, \w+ \d+$/)
        .first(),
    ).toBeVisible();
    await expect(
      paper.getByRole("row", { name: new RegExp(`^${teacher} .*Veggie pasta$`) }),
    ).toBeVisible();
    await expect(paper.getByRole("row", { name: /Chicken wrap$/ }).last()).toBeVisible();
    await expect(
      paper.getByText("Confidential: contains student information").first(),
    ).toBeVisible();
    // In the dark theme the paper still prints dark text, the confidential line included.
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    const ink = await paper
      .getByText("Confidential: contains student information")
      .first()
      .evaluate((el) => getComputedStyle(el).color);
    expect(ink).toBe("rgb(0, 0, 0)"); // design-system-allow: CanvasText on paper, read back in a test
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
    await page.emulateMedia({ media: "screen" });
  });

  test("school settings: the principal sets A4 and the confidential line, the lunch list prints with them, the office can't change them (issue 672)", async ({
    page,
  }) => {
    await start(page, "staff-principal");
    await go(page, "/school-settings");
    const paper = page.getByRole("combobox", { name: "Paper size" });
    await paper.click();
    await page.getByRole("option", { name: "A4" }).click();
    await expect(toast(page, "Saved")).toBeVisible();
    await expect(paper).toContainText("A4");
    const line = page.getByRole("checkbox", {
      name: "Mark printouts that show student details as confidential",
    });
    await expect(line).toBeChecked();

    // The lunch hand-out list has names, so it prints marked confidential, on A4.
    await go(page, "/lunch/manage");
    await stubPrint(page);
    await page.getByRole("button", { name: "Print" }).click();
    await expect(page.locator("body[data-printed]")).toHaveCount(1);
    await page.emulateMedia({ media: "print" });
    const lunchPaper = page.locator("[data-print-report]");
    await expect(lunchPaper.getByRole("heading", { name: "Lunch hand-out list" })).toBeVisible();
    await expect(lunchPaper.getByText("Cedar Hill Academy")).toBeVisible();
    await expect(
      lunchPaper.getByText("Confidential: contains student information").first(),
    ).toBeVisible();
    // A <style> has no rendered text, so read its source.
    expect(await lunchPaper.locator("style").textContent()).toContain("size: A4");
    await expect(page.getByRole("main")).toBeHidden();
    await page.emulateMedia({ media: "screen" });

    // Turned off, the line leaves the paper.
    await go(page, "/school-settings");
    // It shows the new state once the server has saved it.
    await line.click();
    await expect(line).not.toBeChecked();
    await go(page, "/lunch/manage");
    await stubPrint(page);
    await page.getByRole("button", { name: "Print" }).click();
    await expect(page.locator("body[data-printed]")).toHaveCount(1);
    await page.emulateMedia({ media: "print" });
    await expect(lunchPaper.getByRole("heading", { name: "Lunch hand-out list" })).toBeVisible();
    await expect(lunchPaper).not.toContainText("Confidential");
    await page.emulateMedia({ media: "screen" });

    // Put back for the other journeys, which share the school.
    await go(page, "/school-settings");
    await line.click();
    await expect(line).toBeChecked();
    await paper.click();
    await page.getByRole("option", { name: "Letter" }).click();
    await expect(paper).toContainText("Letter");

    // The office has no Change school settings: no menu entry, and the page says why.
    await viewAs(page, office);
    await expect(page.getByRole("link", { name: "School settings" })).toHaveCount(0);
    await go(page, "/school-settings");
    await expect(
      page.getByText("Only staff who may change school settings can open this page."),
    ).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Paper size" })).toHaveCount(0);
  });
});

// Both book the same child with Sara, who may hold one booking with a teacher, so never at once.
test.describe("conference bookings", () => {
  test.describe.configure({ mode: "default" });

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

  test("conferences: the teacher offers and removes times, the parent books, the teacher cancels and the parent is told (issue 595)", async ({
    page,
  }) => {
    // Its own afternoon, so it never overlaps the times other journeys offer.
    await start(page, "staff-math");
    await go(page, "/conferences");
    const offer = page.getByRole("region", { name: "Offer times" });
    await offer.getByLabel("Date").fill("2026-12-17");
    await offer.getByLabel("First time starts").fill("16:00");
    await offer.getByLabel("Minutes each").fill("15");
    await offer.getByLabel("How many times").fill("3");
    await offer.getByRole("button", { name: "Offer times" }).click();
    const yours = page.getByRole("region", { name: "Your times" });
    const at = (time: RegExp) => yours.getByRole("listitem").filter({ hasText: time });
    for (const time of [/4:00\sPM/, /4:15\sPM/, /4:30\sPM/])
      await expect(at(time)).toContainText("Open");

    // Teacher: removes the last time, which nobody has booked.
    await yours.getByRole("button", { name: /^Remove 4:30\sPM$/ }).click();
    await expect(at(/4:30\sPM/)).toHaveCount(0);

    // Parent: books the first of them.
    await viewAs(page, parent);
    await go(page, "/conferences");
    const card = page
      .getByRole("region", { name: "Book a time" })
      .getByRole("listitem")
      .filter({ has: page.getByRole("heading", { name: `${student} with Sara Mansour` }) });
    await card.getByRole("button", { name: /^Book .* at 4:00\sPM$/ }).click();
    await expect(card.getByText(/^Booked: .* at 4:00\sPM$/)).toBeVisible();
    await expect(card.getByRole("button", { name: /at 4:30\sPM$/ })).toHaveCount(0);

    // Teacher: sees who booked it, and cancels the conference.
    await viewAs(page, teacher);
    await go(page, "/conferences");
    const booked = at(/4:00\sPM/);
    await expect(booked).toContainText(student);
    await booked
      .getByRole("button", { name: new RegExp(`^Cancel conference at 4:00\\sPM with ${student}`) })
      .click();
    // Cancelling takes the time away, so nobody else books it by surprise.
    await expect(booked).toHaveCount(0);
    await expect(at(/4:15\sPM/)).toContainText("Open");

    // Parent: the booking is gone, the other time is still there, and a message says why.
    await viewAs(page, parent);
    await go(page, "/conferences");
    await expect(card.getByText(/^Booked: /)).toHaveCount(0);
    await expect(card.getByRole("button", { name: /^Book .* at 4:00\sPM$/ })).toHaveCount(0);
    await expect(card.getByRole("button", { name: /^Book .* at 4:15\sPM$/ })).toBeVisible();
    await go(page, "/inbox");
    await expect(
      page
        .getByRole("main")
        .getByText(`Conference cancelled: ${student} with Sara Mansour`)
        .first(),
    ).toBeVisible();
  });
});

const longQuestion =
  "I feel supported by the school's leadership, my department and the families I work with, and https://example.org/a-very-long-unbroken-link-that-must-wrap-on-paper-too explains why.";

test("survey: the principal sends a staff survey, five answer, and the counts download as CSV and print (issues 517, 584)", async ({
  page,
}) => {
  const title = "Journey: staff wellbeing";
  const secret = "Journey: a written answer that names someone";
  await start(page, "staff-principal");
  await go(page, "/surveys");
  await page.getByRole("button", { name: "New survey" }).click();
  const form = page.getByRole("dialog", { name: "New survey" });
  await form.getByLabel("Title").fill(title);
  await form.getByRole("button", { name: "Staff" }).click();
  // A week ahead, so the last day hasn't passed whenever this runs; the principal closes it early.
  const lastDay = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  await form.getByLabel("Last day to answer").fill(lastDay);
  await form.locator("#survey-text-0").fill(longQuestion);
  await form.getByRole("button", { name: "Add a question" }).click();
  await form
    .getByRole("group", { name: "Question 2" })
    .getByRole("button", { name: "Long answer" })
    .click();
  await form.locator("#survey-text-1").fill("Anything else?");
  await form.getByRole("button", { name: "Send survey" }).click();
  await expect(form).toBeHidden();

  // Five staff answer: results show for 5 or more.
  for (const [i, person] of [principal, teacher, "Leila", "Daniel", office].entries()) {
    // The principal is already signed in.
    if (i > 0) {
      await viewAs(page, person);
      await go(page, "/surveys");
    }
    // Staff who are also parents may have a family survey from another journey beside it.
    await page
      .getByRole("article")
      .filter({ hasText: title })
      .getByRole("button", { name: "Answer" })
      .click();
    const sheet = page.getByRole("dialog", { name: title });
    await sheet.getByRole("radio", { name: "Agree", exact: true }).check();
    await sheet.getByRole("textbox").fill(i === 0 ? secret : `Answer ${i}`);
    await sheet.getByRole("button", { name: "Send answers" }).click();
    await expect(sheet).toBeHidden();
  }

  // The office was asked, but doesn't run surveys: no sent surveys, no results.
  await expect(page.getByRole("heading", { name: "Surveys sent" })).toHaveCount(0);

  await viewAs(page, principal);
  await go(page, "/surveys");
  const card = page.getByRole("article").filter({ hasText: title });
  await card.getByRole("button", { name: "Close now" }).click();
  await page
    .getByRole("dialog", { name: "Close this survey now?" })
    .getByRole("button", { name: "Close now" })
    .click();
  await expect(toast(page, "Survey closed")).toBeVisible();
  await card.getByRole("button", { name: "Results" }).click();
  const results = page.getByRole("dialog", { name: title });
  // Kept 2 years after its last day, which closing early doesn't change.
  const keptUntil = new Date(`${lastDay}T00:00:00Z`);
  keptUntil.setUTCFullYear(keptUntil.getUTCFullYear() + 2);
  const kept = new Intl.DateTimeFormat("en-US", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(keptUntil);
  await expect(results.getByText(`Kept until ${kept}, then deleted.`)).toBeVisible();

  const downloading = page.waitForEvent("download");
  await results.getByRole("button", { name: "Download CSV" }).click();
  const file = await readFile(await (await downloading).path(), "utf8");
  // A byte-order mark first, so Excel reads Arabic; counts and percentages, never a written answer.
  expect(file.startsWith("\uFEFF")).toBe(true);
  expect(file).toContain(`"1","${longQuestion}","Agree","5","100"`);
  expect(file).toContain('"2","Anything else?","Written answers aren\'t exported","5",""');
  expect(file).not.toContain(secret);

  // The printed report (issue 584): the same counts on paper, the app and the sheet left off.
  await stubPrint(page);
  await results.getByRole("button", { name: "Print" }).click();
  await expect(page.locator("body[data-printed]")).toHaveCount(1);
  await page.emulateMedia({ media: "print" });
  const report = page.locator("[data-print-report]");
  await expect(report.getByRole("heading", { name: title })).toBeVisible();
  await expect(report.getByText("Staff · 5 of")).toBeVisible();
  await expect(report.getByRole("row", { name: "Agree 5 100%", exact: true })).toBeVisible();
  // A long question wraps inside the page: the share column stays on paper (issue 672).
  await expect(report.getByRole("columnheader", { name: longQuestion })).toBeVisible();
  const [paperRight, shareRight] = await Promise.all([
    report.evaluate((el) => el.getBoundingClientRect().right),
    report
      .getByRole("cell", { name: "100%" })
      .first()
      .evaluate((el) => el.getBoundingClientRect().right),
  ]);
  expect(shareRight).toBeLessThanOrEqual(paperRight);
  await expect(
    report.getByText("5 people wrote an answer. Written answers aren't printed."),
  ).toBeVisible();
  await expect(report).not.toContainText(secret);
  await expect(results).toBeHidden();
  await expect(page.getByRole("main")).toBeHidden();
  await page.emulateMedia({ media: "screen" });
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

test("palette and School map: approve a class name, follow the teaching assignment and run a class command", async ({
  page,
  browser,
}) => {
  await start(page, "staff-principal");
  const dialog = page.getByRole("dialog");
  const query = dialog.getByRole("combobox");
  const search = async (text: string) => {
    await page.keyboard.press("ControlOrMeta+k");
    await query.fill(text);
  };
  const alias = "Gr. 8 boys";
  const edit = async () => {
    await search("Math 8");
    await dialog.getByRole("option", { name: "Nicknames for Math 8", exact: true }).click();
    await expect(dialog.getByRole("textbox", { name: "Nickname" })).toBeVisible();
  };
  await edit();
  await dialog.getByRole("textbox", { name: "Nickname" }).fill(alias);
  await dialog.getByRole("button", { name: "Add nickname" }).click();
  await expect(dialog.getByText("Approved", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await viewAs(page, teacher);
  await search(alias);
  await expect(dialog.getByRole("option", { name: "Math 8", exact: true })).toBeVisible();
  await expect(dialog.getByRole("option", { name: /Nicknames for/ })).toHaveCount(0);
  await query.fill("Who teaches Grade 8 boys maths?");
  await expect(dialog.getByRole("option", { name: /Math 8.*Sara Mansour/ })).toBeVisible();
  await query.press("Enter");
  await expect(page).toHaveURL(/\/classes\/section-42\/people$/);
  await settled(page);
  await search("");
  await expect(
    dialog.getByRole("group", { name: "Recently opened" }).getByRole("option", { name: "Math 8" }),
  ).toBeVisible();
  await query.fill("gradebook");
  await dialog.getByRole("option", { name: "Open a gradebook" }).click();
  await dialog.getByRole("option", { name: /Math 8/ }).click();
  await expect(page).toHaveURL(/\/classes\/section-42\/grades$/);
  await settled(page);

  // Repeat from a second device in Arabic, including the accessible result
  // label, the highlighted option and keyboard activation at phone width.
  const phone = await browser.newPage({ viewport: { width: 320, height: 640 } });
  try {
    await start(phone, "staff-math", "ar");
    await phone.getByRole("button", { name: /ابحث أو انتقل/ }).click();
    const sheet = phone.getByRole("dialog");
    const input = sheet.getByRole("combobox");
    await input.fill(alias);
    await expect(sheet.getByRole("option", { name: "Math 8", exact: true })).toBeVisible();
    await input.fill("من يدرّس الرياضيات الصف ٨؟");
    const answer = sheet.getByRole("option", { name: /Math 8.*Sara Mansour/ });
    await expect(answer).toBeVisible();
    await expect(input).toHaveAttribute(
      "aria-activedescendant",
      await answer.evaluate((option) => option.id),
    );
    await input.press("Enter");
    await expect(phone).toHaveURL(/\/classes\/section-42\/people$/);
    await settled(phone);
    await phone.keyboard.press("ControlOrMeta+k");
    await input.fill("فتح سجل الدرجات");
    await sheet.getByRole("option", { name: "فتح سجل الدرجات" }).click();
    await sheet.getByRole("option", { name: /Math 8/ }).click();
    await expect(phone).toHaveURL(/\/classes\/section-42\/grades$/);
    await settled(phone);
  } finally {
    await phone.close();
  }
  await viewAs(page, parent);
  await search("");
  await expect(dialog.getByRole("group", { name: "Recently opened" })).toHaveCount(0);
  await query.fill("Who teaches Grade 8 boys maths?");
  await expect(dialog.getByText("No results", { exact: true }).first()).toBeVisible();
  await expect(dialog.getByText(/Sara Mansour/)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await viewAs(page, principal);
  await edit();
  await dialog.getByRole("button", { name: "Remove " + alias }).click();
  await expect(dialog.getByText(alias, { exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await search(alias);
  await expect(dialog.getByText("No results", { exact: true }).first()).toBeVisible();
});

test("palette filters: remove a bad date by keyboard and follow the matching grade", async ({
  page,
}) => {
  await start(page, "staff-math");
  await page.keyboard.press("ControlOrMeta+k");
  const dialog = page.getByRole("dialog");
  const query = dialog.getByRole("combobox");
  await query.fill("type:student grade:8 before:tomorrow");
  await expect(dialog.getByRole("alert")).toContainText("Check the filters");
  const remove = dialog.getByRole("button", { name: "Remove before:tomorrow" });
  await remove.press("Enter");
  await expect(query).toBeFocused();
  await expect(query).toHaveValue("type:student grade:8");
  const first = dialog.getByRole("option").first();
  await expect(first).toContainText("Grade 8");
  await query.press("Enter");
  await expect(page).toHaveURL(/\/classes\/[^/]+\/people$/);
  await settled(page);
});

test("palette on a phone: set and remove a personal nickname", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await start(page, "staff-homeroom-2");
  await page.getByRole("button", { name: /Search or jump/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox").fill("My nicknames");
  await dialog.getByRole("option", { name: "My nicknames" }).click();
  const nickname = dialog.getByRole("textbox", { name: "Nickname" });
  await nickname.fill("Teacher of the oaks");
  await nickname.press("Enter");
  const remove = dialog.getByRole("button", { name: "Remove Teacher of the oaks" });
  await expect(remove).toBeVisible();
  await expect(nickname).toBeFocused();
  await remove.click();
  await expect(remove).toHaveCount(0);
  await dialog.getByRole("button", { name: "Close", exact: true }).last().click();
  await expect(dialog).toHaveCount(0);
});

test("palette on an Arabic phone: remove a filter and open a class answer", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await start(page, "staff-math", "ar");
  await page.getByRole("button", { name: /ابحث أو انتقل/ }).click();
  const dialog = page.getByRole("dialog");
  const query = dialog.getByRole("combobox");
  await query.fill("type:class grade:٨");
  await dialog.getByRole("button", { name: /إزالة.*grade:٨/ }).click();
  await expect(query).toHaveValue("type:class");
  await query.fill("من يدرّس الرياضيات الصف ٨؟");
  const hit = dialog.getByRole("option", { name: /Math 8.*Sara Mansour/ });
  await expect(hit).toBeVisible();
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await hit.click();
  await expect(page).toHaveURL(/\/classes\/section-42\/people$/);
  await settled(page);
});

async function openResult(page: Page, term: string, title: RegExp) {
  await page.keyboard.press("ControlOrMeta+k");
  const dialog = page.getByRole("dialog", { name: "Search or jump to", exact: true });
  await dialog.getByRole("combobox").fill(term);
  const hit = dialog.getByRole("option", { name: title }).first();
  await expect(hit).toBeVisible();
  await hit.click({ timeout: 8_000 });
  await expect(dialog).toBeHidden();
}

test("palette sources: a parent opens an exact family message, older announcement and meal", async ({
  page,
}) => {
  await start(page, "guardian-demo-1");
  await openResult(
    page,
    'from:"Sara Mansour" before:2026-12-05 "Friday the 18th"',
    /Geometry project question/,
  );
  await expect(page.locator('li[aria-current="true"]')).toContainText("Friday the 18th");
  await page.getByRole("button", { name: "Latest messages", exact: true }).click();
  await expect(page).toHaveURL(/inbox\?c=thread-geometry$/);
  await openResult(page, "type:announcement School closes at noon", /Winter break/);
  await expect(page).toHaveURL(/announcement=ann-winter-break/);
  await expect(page.getByText(/Classes start again on Monday/)).toBeVisible();
  await openResult(page, "type:meal Green Olive Kitchen", /Chicken wrap/);
  await expect(page.locator("#meal-2026-12-14")).toBeFocused();
  await openResult(page, "type:event museum trip", /7th grade museum trip/);
  await expect(page.getByRole("dialog", { name: /7th grade museum trip/ })).toBeVisible();
});

test("palette sources: a teacher opens a lesson at the phrase, a group, a note and a project", async ({
  page,
}) => {
  await start(page, "staff-math");
  await openResult(page, "type:document two-column proof", /What we will learn/);
  await expect(
    page.locator("details[open]").filter({ hasText: "ruler and a protractor" }),
  ).toBeVisible();
  await openResult(page, "When does the soccer team meet?", /Soccer team.*Field/);
  await expect(page).toHaveURL(/\/groups\/group-soccer$/);
  await expect(page.getByRole("heading", { level: 1, name: "Soccer team" })).toBeVisible();
  await openResult(page, "type:note First aid refresher", /Training sign-up/);
  await expect(page.getByRole("listitem").filter({ hasText: "First aid refresher" })).toBeFocused();
  await openResult(page, "type:project Confirm the hall booking", /Winter concert/);
  await expect(page.getByRole("dialog").filter({ hasText: "Winter concert" })).toBeVisible();
});

test("palette sources: a student reaches a discussion prompt", async ({ page }) => {
  await start(page, "student-demo-10");
  await openResult(page, "type:document unit tests 50%", /Geometry/);
  await expect(page.locator("#syllabus")).toBeFocused();
  await expect(page.getByText(/Late work loses 10% a day/)).toBeVisible();
  await openResult(page, "type:discussion Congruent shapes", /Congruent shapes around you/);
  await expect(page).toHaveURL(/discussions.*open=/);
  await expect(
    page.getByText("Congruent shapes around you", { exact: true }).first(),
  ).toBeVisible();
});

test("named and anonymous surveys: a parent is told which is which, and the principal sees a name only on the named one (issue 594)", async ({
  page,
}) => {
  const lastDay = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const surveys = [
    { title: "Journey: field trip, named", named: true, answer: "Journey: I can drive" },
    { title: "Journey: lunch, anonymous", named: false, answer: "Journey: less salt" },
  ];
  const form = page.getByRole("dialog", { name: "New survey" });
  const choice = form.getByRole("group", { name: "Names on answers" });
  await start(page, "staff-principal");
  await go(page, "/surveys");
  for (const s of surveys) {
    await page.getByRole("button", { name: "New survey" }).click();
    await form.getByLabel("Title").fill(s.title);
    // Anonymous until the principal picks otherwise, also after sending a named survey.
    await expect(choice.getByRole("button", { name: "Anonymous" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // The school keeps student surveys anonymous until the principal allows named ones.
    await form.getByRole("button", { name: "Students", exact: true }).click();
    await expect(choice.getByRole("button", { name: "Named" })).toBeDisabled();
    await expect(form.getByText("The school keeps student surveys anonymous.")).toBeVisible();
    await form.getByRole("button", { name: "Families", exact: true }).click();
    if (s.named) await choice.getByRole("button", { name: "Named" }).click();
    await form.getByLabel("Last day to answer").fill(lastDay);
    await form
      .getByRole("group", { name: "Question 1" })
      .getByRole("button", { name: "Short answer" })
      .click();
    await form.locator("#survey-text-0").fill("What should we know?");
    await form.getByRole("button", { name: "Send survey" }).click();
    await expect(form).toBeHidden();
  }

  await viewAs(page, parent);
  await go(page, "/surveys");
  for (const s of surveys) {
    const card = page.getByRole("article").filter({ hasText: s.title });
    await expect(card).toContainText(s.named ? "Shows your name" : "Anonymous");
    await card.getByRole("button", { name: "Answer" }).click();
    const sheet = page.getByRole("dialog", { name: s.title });
    await expect(sheet).toContainText(
      s.named
        ? "This survey is not anonymous"
        : "Your answers are anonymous: staff see totals and written answers, never your name.",
    );
    await sheet.getByRole("textbox").fill(s.answer);
    await sheet.getByRole("button", { name: "Send answers" }).click();
    await expect(sheet).toBeHidden();
    await expect(card).toHaveCount(0);
  }
  await expect(page.getByRole("heading", { name: "Surveys sent" })).toHaveCount(0);

  await viewAs(page, principal);
  await go(page, "/surveys");
  for (const s of surveys) {
    const card = page.getByRole("article").filter({ hasText: s.title });
    await card.getByRole("button", { name: "Close now" }).click();
    const confirm = page.getByRole("dialog", { name: "Close this survey now?" });
    await confirm.getByRole("button", { name: "Close now" }).click();
    await expect(confirm).toBeHidden();
    await card.getByRole("button", { name: "Results" }).click();
    const results = page.getByRole("dialog", { name: s.title });
    if (s.named) {
      const row = results.getByRole("list", { name: "Answers by name" }).getByRole("listitem");
      await expect(row).toHaveCount(1);
      await expect(row).toContainText(parent);
      await expect(row).toContainText(s.answer);
      // The download keeps to counts: no names, no written answers.
      const downloading = page.waitForEvent("download");
      await results.getByRole("button", { name: "Download CSV" }).click();
      const file = await readFile(await (await downloading).path(), "utf8");
      expect(file).not.toContain(parent);
      expect(file).not.toContain(s.answer);
    } else {
      await expect(
        results.getByText("Only 1 answered. Results show when at least 5 people answer."),
      ).toBeVisible();
      await expect(results).not.toContainText(parent);
      await expect(results).not.toContainText(s.answer);
    }
    await page.keyboard.press("Escape");
    await expect(results).toBeHidden();
  }

  // The principal allows named student surveys, and the form then offers them.
  const allow = page.getByRole("checkbox", { name: "Allow named surveys of students" });
  const save = page.getByRole("button", { name: "Save rules" });
  await allow.click();
  await save.click();
  await expect(page.getByText("Rules saved.")).toBeVisible();
  try {
    await page.getByRole("button", { name: "New survey" }).click();
    await form.getByRole("button", { name: "Students", exact: true }).click();
    await choice.getByRole("button", { name: "Named" }).click();
    await expect(form.getByText("People are told this before they answer.")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(form).toBeHidden();
  } finally {
    await allow.click();
    await save.click();
    await expect(save).toHaveCount(0);
  }
});

test("survey rules: the principal sets the youngest grade, the survey form follows it, office can't change it (issue 516)", async ({
  page,
}) => {
  await start(page, "staff-principal");
  await go(page, "/surveys");
  const rules = page.getByRole("region", { name: "School rules for surveys" });
  const youngest = rules.getByRole("combobox", { name: "Youngest grade students can be asked in" });

  /** Picks the youngest grade and saves the rules. */
  async function setYoungest(option: string) {
    await youngest.click();
    await page.getByRole("option", { name: option, exact: true }).click();
    await rules.getByRole("button", { name: "Save rules" }).click();
    await expect(rules.getByText("Rules saved.")).toBeVisible();
    await expect(rules.getByRole("button", { name: "Save rules" })).toHaveCount(0);
  }

  await setYoungest("Grade 9");
  try {
    // A student survey offers only grade 9 and up, and says why; families of younger students still can be asked.
    await page.getByRole("button", { name: "New survey" }).click();
    const form = page.getByRole("dialog", { name: "New survey" });
    await form.getByRole("button", { name: "Students", exact: true }).click();
    await expect(form.getByRole("button", { name: "Grade 9", exact: true })).toBeVisible();
    await expect(form.getByRole("button", { name: "Grade 8", exact: true })).toHaveCount(0);
    await expect(form.getByText("The school asks students from Grade 9 up.")).toBeVisible();
    await form.getByRole("button", { name: "Families", exact: true }).click();
    await expect(form.getByRole("button", { name: "Grade 1", exact: true })).toBeVisible();
    await expect(form.getByText("The school asks students from Grade 9 up.")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(form).toBeHidden();
  } finally {
    // Back to any grade, so other journeys see the seeded school.
    await setYoungest("Any grade");
  }

  // Office doesn't run surveys or hold full access: no rules to change.
  await viewAs(page, office);
  await go(page, "/surveys");
  await expect(rules).toHaveCount(0);
});

test("drills: the principal records a drill, office marks themselves present, the principal sees who missed", async ({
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

  // Office doesn't hold recordDrills: only their own attendance (issue 541), no form, log or setting.
  await viewAs(page, office);
  await nav.getByRole("link", { name: "Drills and training" }).click();
  await settled(page);
  const mine = page.getByRole("region", { name: "Your drills and training" });
  const myCard = mine.getByRole("listitem").filter({ hasText: kind });
  await expect(page.getByRole("button", { name: "Record", exact: true })).toHaveCount(0);
  await expect(log).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Marking attendance" })).toHaveCount(0);
  await myCard.getByRole("button", { name: "I was there" }).click();
  await expect(myCard).toContainText("You were there.");
  const followUp = `Check the assembly point sign ${run}`;
  await myCard.getByLabel("Your follow-up action").fill(followUp);
  await myCard.getByRole("button", { name: "Save follow-up" }).click();
  await expect(toast(page, "Follow-up saved")).toBeVisible();

  // The principal sees Dina present with her follow-up, then turns self-marking off.
  await viewAs(page, principal);
  await go(page, "/drills");
  const entry = log.getByRole("listitem").filter({ hasText: kind });
  await entry.getByText(/^Present: \d+ · Missed: \d+$/).click();
  await expect(entry.getByRole("checkbox", { name: /^Dina\b/ })).toBeChecked();
  await expect(entry).toContainText(followUp);
  // Ticking someone who missed it counts them present.
  const summary = entry.getByText(/^Present: \d+ · Missed: \d+$/);
  const present = async () => Number((await summary.textContent())?.match(/Present: (\d+)/)?.[1]);
  const before = await present();
  await entry.getByRole("checkbox", { name: /^Sara\b/ }).click();
  await expect(entry.getByRole("checkbox", { name: /^Sara\b/ })).toBeChecked();
  await expect.poll(present).toBe(before + 1);
  const selfMark = page.getByRole("checkbox", { name: "Staff can mark themselves present" });
  await selfMark.click();
  await expect(selfMark).not.toBeChecked();

  // Now only the organiser marks: Dina keeps her mark but can't take it back.
  await viewAs(page, office);
  await go(page, "/drills");
  await expect(mine).toContainText("The organiser marks who was there.");
  await expect(myCard).toContainText("You were there.");
  await expect(myCard.getByRole("button", { name: "I wasn't there" })).toHaveCount(0);

  // Back to the default for later runs.
  await viewAs(page, principal);
  await go(page, "/drills");
  await selfMark.click();
  await expect(selfMark).toBeChecked();
});

test.describe("Staff Hub", () => {
  // These journeys share the school's forwarding setting, live alerts, staff and topics.
  test.describe.configure({ mode: "default" });
  const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
  const box = (page: Page, name: string) => page.getByRole("textbox", { name, exact: true });
  async function swipe(target: Locator, dx: number, dy = 0) {
    const touch = {
      pointerType: "touch",
      pointerId: 17,
      isPrimary: true,
      clientX: 175,
      clientY: 285,
    };
    await target.dispatchEvent("pointerdown", touch);
    const end = { ...touch, clientX: touch.clientX + dx, clientY: touch.clientY + dy };
    await target.dispatchEvent("pointermove", end);
    await target.dispatchEvent("pointerup", end);
  }
  async function compose(page: Page, audience: RegExp, query: string) {
    await button(page, "New message").click();
    const dialog = page.getByRole("dialog", { name: "New message" });
    await dialog.getByRole("searchbox", { name: "To", exact: true }).fill(query);
    await dialog.getByRole("button", { name: audience }).click();
    return dialog;
  }

  /**
   * Starts a topic in a new channel with only Sara Mansour. Other journeys import staff and give roles, which
   * changes who reads All staff, and the hub then rightly refuses a reply written for the old audience.
   */
  async function postToOwnChannel(page: Page, channel: string, subject: string, message: string) {
    const panel = page.getByRole("dialog");
    await go(page, "/staff-hub");
    await button(page, "More options").click();
    await page.getByRole("menuitem", { name: "New channel" }).click();
    // Channel names are unique, and a repeated run meets the last one's.
    await box(page, "Channel name").fill(`${channel} ${crypto.randomUUID().slice(0, 8)}`);
    await panel.getByRole("searchbox", { name: "Find a colleague" }).fill("Sara");
    await panel.getByRole("button", { name: /Sara Mansour Math teacher/ }).click();
    await button(page, "Save").click();
    await expect(panel).toHaveCount(0);
    await button(page, "New topic").click();
    await box(page, "Topic title (optional)").fill(subject);
    await box(page, "Message").fill(message);
    await panel.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByRole("heading", { name: subject, exact: true })).toBeVisible();
    return "/staff-hub" + new URL(page.url()).search;
  }

  test("a teacher pins, follows and mutes a topic, sets a reminder and jumps to a date", async ({
    page,
  }) => {
    await start(page, "staff-math");
    await go(page, "/staff-hub?topic=demo-cover");
    const post = page.getByRole("article").filter({ hasText: "Could someone cover the courtyard" });
    const menu = button(page, "Conversation actions");
    const item = (name: string) => page.getByRole("menuitem", { name, exact: true });
    const change = async (name: string, next: string) => {
      await menu.click();
      await item(name).click();
      await expect(item(name)).toHaveCount(0);
      await menu.click();
      await expect(item(next)).toBeVisible();
      await page.keyboard.press("Escape");
    };
    const actions = post.getByRole("button", { name: /Message actions for/ });
    await change("Pin for me", "Unpin for me");
    await change("Follow", "Unfollow");
    await actions.click();
    await item("Remind me").click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("input[type=datetime-local]").fill("2026-12-12T12:30");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    const clock = post.locator('[aria-label="Remind me"]');
    await expect(clock).toBeVisible();
    await page.reload();
    await expect(clock).toBeVisible();
    await menu.click();
    await expect(item("Unpin for me")).toBeVisible();
    await expect(item("Unfollow")).toBeVisible();
    await item("Mute").click();
    await expect(item("Mute")).toHaveCount(0);
    await menu.click();
    await expect(item("Unmute")).toBeVisible();
    await page.reload();
    await menu.click();
    await expect(item("Unmute")).toBeVisible();
    await expect(item("Follow")).toBeVisible();
    await item("Jump to date").click();
    await dialog.locator("input[type=date]").fill("2026-12-09");
    const jumped = page.waitForResponse(
      (r) =>
        r.url().endsWith("/rpc/staffHub/history") &&
        !!r.request().postData()?.includes("2026-12-09"),
    );
    await dialog.getByRole("button", { name: "Jump", exact: true }).click();
    expect((await jumped).ok()).toBe(true);
    await expect(post).toBeInViewport();
    await actions.click();
    await item("Remove reminder").click();
    await expect(clock).toHaveCount(0);
    await change("Unmute", "Mute");
    await change("Unpin for me", "Pin for me");
  });

  async function expiredUpload(page: Page) {
    // A restored draft can point to an upload that expired during the break.
    await page.route(
      "**/files",
      (route) => route.fulfill({ status: 201, json: { key: "expired.pdf" } }),
      { times: 1 },
    );
    await page.locator("input[type=file][multiple]").setInputFiles({
      name: "expired.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.7\n% Old lunch duty document\n%%EOF\n"),
    });
    await expect(button(page, "Remove expired.pdf")).toBeVisible();
  }

  test("a writer can recover a queued reply if an upload expires before reconnecting", async ({
    page,
  }) => {
    await start(page, "staff-math");
    await go(page, "/staff-hub?topic=demo-cover");
    const text = "Cover the west entrance until noon.";
    await box(page, "Reply to Lunch duty").fill(text);
    await expiredUpload(page);
    await box(page, "Caption or transcript for expired.pdf").fill("West gate plan");
    await page.route("**/rpc/staffHub/send", (route) => route.abort("failed"));
    await button(page, "Send").click();
    await expect(button(page, "Outbox (1)")).toBeVisible();
    await page.unroute("**/rpc/staffHub/send");
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(page.getByText(/Copy your text into a new message/)).toBeVisible();
    await expect(button(page, "Try again")).toHaveCount(0);
    await page.getByText("Show unsent message", { exact: true }).click();
    const recovered = page.getByRole("alert").locator("details p");
    await expect(recovered).toHaveText(text + "\nexpired.pdf\nWest gate plan");
    await expect(page.locator("article").filter({ hasText: text })).toHaveCount(0);
    // The recovery notice must leave the conversation usable on a short screen.
    const reply = box(page, "Reply to Lunch duty");
    for (const [width, height] of [
      [568, 320],
      [667, 390],
      [710, 401],
      [1024, 320],
      [1024, 420],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollHeight))
        .toBe(height);
      await expect(reply).toBeInViewport({ ratio: 1 });
      // With nothing written, a narrow screen has the microphone where Send comes.
      await expect(button(page, width < 768 ? "Record a voice message" : "Send")).toBeInViewport({
        ratio: 1,
      });
    }
    await button(page, "Dismiss").click();
    await expect(recovered).toHaveCount(0);
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(text);
  });

  test("a direct chat resumes privately, retries a document, records audio, and checks access before adding someone", async ({
    page,
  }) => {
    // Start from Imran. A parallel announcements journey creates a single-member
    // group for Sara, which would be an eligible, narrower destination for her.
    await start(page, "staff-science");
    await go(page, "/staff-hub");
    const modal = page.getByRole("dialog");
    const direct = async () => {
      await compose(page, /Sara Mansour/, "sara");
      await button(page, "Start a private chat").click();
      await expect(modal.locator("summary")).toContainText("2 people");
    };
    await direct();
    await box(page, "Message").fill("Please check the canteen rota.");
    await button(page, "Send").click();
    const title = page.getByRole("heading", { name: "Sara Mansour" });
    await expect(title).toBeVisible();
    const link = page.url();
    await button(page, "Back").first().click();
    await direct();
    await box(page, "Message").fill("Today's printed copy and a voice note.");
    await expiredUpload(page);
    const unavailable = modal.getByText(
      "An attachment is unavailable. Remove it and attach it again.",
    );
    await button(page, "Send").click();
    await expect(unavailable).toBeVisible();
    await expect(box(page, "Message")).toHaveValue("Today's printed copy and a voice note.");
    await button(page, "Remove expired.pdf").click();
    await expect(unavailable).toHaveCount(0);
    await page.route("**/files", (route) => route.abort("failed"), { times: 1 });
    await modal.locator("input[type=file][multiple]").setInputFiles({
      name: "canteen.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.7\n% Fake school duty document\n%%EOF\n"),
    });
    const retry = button(page, "Try again");
    await expect(retry).toBeVisible();
    await expect(button(page, "Send")).toBeDisabled();
    await retry.click();
    await box(page, "Caption or transcript for canteen.pdf").fill("Post at lunch");
    // A synthetic source exercises the actual recorder without opening a physical microphone.
    await page.evaluate(() => {
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
        configurable: true,
        value: async () => {
          const ctx = new AudioContext();
          await ctx.resume();
          const output = ctx.createMediaStreamDestination();
          const oscillator = ctx.createOscillator();
          oscillator.connect(output);
          oscillator.start();
          return output.stream;
        },
      });
    });
    await button(page, "Record a voice message").click();
    await expect(modal.getByText(/Recording · [1-9]/)).toBeVisible();
    await button(page, "Stop and preview").click();
    await modal
      .getByRole("textbox", { name: /Caption or transcript for Voice/ })
      .fill("The second bell");
    await modal.getByRole("combobox", { name: "Playback speed" }).click();
    await page.getByRole("option", { name: "1.5×", exact: true }).click();
    const audio = modal.locator("audio");
    await expect(audio).toHaveJSProperty("playbackRate", 1.5);
    await audio.evaluate(async (el: HTMLAudioElement) => {
      el.muted = true;
      await el.play();
    });
    await expect
      .poll(() => audio.evaluate((el: HTMLAudioElement) => el.currentTime))
      .toBeGreaterThan(0);
    await button(page, "Send").click();
    await expect(modal).toHaveCount(0);
    await expect(title).toBeVisible();
    await expect(page).toHaveURL(link);
    await expect(page.locator("article")).toHaveCount(2);
    await expect(page.locator("article").getByText("Post at lunch")).toBeVisible();
    const voice = await page.locator("article audio").getAttribute("src");
    const pdf = await page.getByRole("link", { name: "canteen.pdf" }).getAttribute("href");
    if (!voice || !pdf) throw new Error("Message lost a file");
    const first = await page.request.get(voice, { headers: { Range: "bytes=0-3" } });
    expect(first.status()).toBe(206);
    expect(first.headers()["content-range"]).toMatch(/^bytes 0-3\/\d+$/);
    expect((await first.body()).length).toBe(4);
    expect(
      (await page.request.get(voice, { headers: { Range: "bytes=99999999-" } })).status(),
    ).toBe(416);
    await button(page, "Conversation actions").click();
    await page.getByRole("menuitem", { name: "Make this a channel topic" }).click();
    await expect(modal).toContainText("No eligible destination");
    await button(page, "Cancel").click();
    await button(page, "Conversation actions").click();
    await page.getByRole("menuitem", { name: "Add participants" }).click();
    await expect(modal).toContainText("all earlier messages and files");
    await modal.getByRole("searchbox", { name: "Find a colleague" }).fill("Dina");
    await modal.getByRole("button", { name: /Dina Kamal/ }).click();
    await expect(button(page, "Save")).toBeDisabled();
    await modal.getByRole("checkbox", { name: /checked who/ }).click();
    await button(page, "Save").click();
    await expect(page.getByRole("heading", { name: /Dina Kamal/ })).toBeVisible();
    await viewAs(page, office);
    await go(page, "/staff-hub" + new URL(link).search);
    await expect(page.locator("article audio")).toBeVisible();
    expect((await page.request.get(pdf)).status()).toBe(200);
    await viewAs(page, principal);
    await go(page, "/staff-hub" + new URL(link).search);
    await expect(
      page.getByRole("alert").filter({ hasText: "conversation is unavailable" }),
    ).toBeVisible();
    for (const item of await Promise.all(
      [voice, pdf].map((path) => page.request.get(path, { headers: { Range: "bytes=0-3" } })),
    )) {
      expect(item.status()).toBe(404);
      expect(item.headers()["content-range"]).toBeUndefined();
    }
  });

  test("a formatted reply stays safe, supports keyboard and pointer actions, and quotes across formatting", async ({
    page,
  }) => {
    // Keys typed right after a format button must replace what it selected, also on a slow device.
    await slowFrames(page);
    await start(page, "staff-math");
    await go(page, "/staff-hub?topic=demo-cover");
    const entry = box(page, "Reply to Lunch duty");
    await entry.fill("Gate");
    await entry.press("Control+a");
    await button(page, "Bold").click();
    await page.keyboard.type("Door");
    await expect(entry).toHaveValue("**Door**");
    // After the link dialog closes the box has focus again, and what is typed follows the link.
    await entry.fill("Gate");
    await entry.press("Control+a");
    await button(page, "Insert link").click();
    const linking = page.getByRole("dialog");
    await linking.getByRole("textbox", { name: "Web address" }).fill("https://example.org/gate");
    await expect(linking.getByRole("textbox", { name: "Link text" })).toHaveValue("Gate");
    await linking.getByRole("button", { name: "Insert link" }).click();
    await expect(entry).toBeFocused();
    await page.keyboard.type("Open");
    await expect(entry).toHaveValue("[Gate](https://example.org/gate) Open");
    await entry.fill("Lunch schedule");
    await entry.press("Control+a");
    await expect(button(page, "Bold")).toBeVisible();
    await button(page, "Bold").click();
    await expect(entry).toHaveValue("**Lunch schedule**");
    await entry.press("End");
    await entry.press("Control+Enter");
    const sent = page
      .locator("article")
      .filter({ has: page.locator("strong", { hasText: "Lunch schedule" }) });
    await expect(sent).toHaveCount(1);
    // The reply shows at once; its actions arrive once the school confirms it.
    await expect(sent.getByRole("button", { name: /Message actions/ })).toBeVisible();
    await sent.getByRole("button", { name: /Message actions/ }).press("Shift+F10");
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    const edit = page.getByRole("dialog");
    const external: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("example.invalid")) external.push(request.url());
    });
    await edit
      .getByRole("textbox")
      .fill(
        "**Lunch schedule** from _Sara_. ++New++ ~~Friday~~\n- North\n- South\n\n[Web](https://example.org/lunch) [Unsafe](javascript:alert(1))\n<img src='https://example.invalid/no-load'>\n![cell](https://example.invalid/no-download)",
      );
    await edit.getByRole("button", { name: "Save", exact: true }).click();
    await expect(sent.locator("em")).toHaveText("Sara");
    await expect(sent.locator("u")).toHaveText("New");
    await expect(sent.locator("del")).toHaveText("Friday");
    await expect(sent.locator("li")).toHaveCount(2);
    await expect(sent.locator("a")).toHaveCount(1);
    await expect(sent.locator("a")).toHaveAttribute("href", "https://example.org/lunch");
    await expect(sent.locator("img[src*=invalid]")).toHaveCount(0);
    expect(external).toEqual([]);
    await sent.evaluate((row) => {
      const first = row.querySelector("strong")?.firstChild;
      const end = row.querySelector("em")?.firstChild;
      if (!first || !end) throw new Error("Missing formatted span");
      const range = document.createRange();
      range.setStart(first, 6);
      range.setEnd(end, 4);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
    });
    await sent.locator("em").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Quote selection" }).click();
    await expect(page.locator("fieldset")).toContainText("schedule from Sara");
    await entry.fill("I can help.");
    await button(page, "Send").click();
    const quoted = button(page, "Jump to quote");
    await expect(quoted).toContainText("schedule from Sara");
    await entry.fill("Check again at lunch");
    await quoted.click();
    const focus = page.locator("[data-seq][aria-current]");
    await expect(focus.locator("mark")).toHaveText(["schedule", " from ", "Sara"], {
      useInnerText: true,
    });
    await button(page, "Back").first().click();
    await expect(focus).toContainText("I can help.");
    await expect(entry).toHaveValue("Check again at lunch");
    await entry.clear();
    await entry.evaluate((el) => {
      const transfer = new DataTransfer();
      transfer.setData(
        "text/plain",
        location.origin + "/staff-hub?topic=demo-cover&as=staff-office",
      );
      el.dispatchEvent(
        new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer }),
      );
    });
    await expect(edit).toContainText("Some recipients may not have access");
    await box(page, "Link text").fill("Review lunch");
    await button(page, "Show as a card").click();
    await expect(entry).not.toHaveValue(/staff-office/);
    await button(page, "Send").click();
    await expect(
      page.locator("article").getByRole("link", { name: "Review lunch" }),
    ).toHaveAttribute("href", "/staff-hub?topic=demo-cover");
  });

  test("a teacher stays in grade entry, links the class, edits a silent scheduled message and cancels it", async ({
    page,
    browser,
  }) => {
    await start(page, "staff-math");
    const classPath = await openClass(page, "Gradebook");
    const grade = box(page, "Inaya Wahid, Ratios").first();
    await expect(grade).toBeVisible();
    const previous = await grade.inputValue();
    await grade.fill("4");
    await button(page, "New staff message").click();
    const composeDialog = page.getByRole("dialog", { name: "New staff message" });
    await composeDialog.getByRole("searchbox", { name: "To", exact: true }).fill("grade 6");
    await composeDialog.getByRole("button", { name: /^Grade 6 team/ }).click();
    await expect(composeDialog).toContainText("6 people can read this");
    await button(page, "Link this class · Math 7").click();
    const title = box(page, "Topic title (optional)");
    await expect(title).toHaveValue("Math 7");
    await expect(box(page, "Message")).toHaveValue(classPath + " ");
    await title.fill("Lunch duty");
    const related = button(page, "Lunch duty");
    await expect(related).toBeVisible();
    await related.click();
    await expect(composeDialog).toContainText("Grade 6 team · Lunch duty");
    await expect(box(page, "Reply to Grade 6 team · Lunch duty")).toBeVisible();
    await button(page, "Change recipients").click();
    await composeDialog.getByRole("searchbox", { name: "To", exact: true }).fill("grade 6");
    await composeDialog.getByRole("button", { name: /^Grade 6 team/ }).click();
    await expect(title).toHaveValue("Lunch duty");
    await title.fill("Math club tomorrow");
    await box(page, "Message").fill("Math club " + classPath);
    await button(page, "Delivery").click();
    const delivery = page.getByRole("dialog", { name: "Delivery" });
    await delivery.getByRole("checkbox", { name: "Send silently" }).click();
    await delivery.locator("input[type=datetime-local]").fill("2026-12-11T11:30");
    await delivery.getByRole("button", { name: "Done" }).click();
    await expect(composeDialog).toContainText("Send silently");
    await button(page, "Schedule send").click();
    await expect(composeDialog).not.toBeVisible();
    await expect(page).toHaveURL(/\/grades$/);
    await expect(grade).toHaveValue("4");
    await grade.fill(previous);
    await go(page, "/staff-hub");
    const open = async () => {
      await button(page, "More options").click();
      await page.getByRole("menuitem", { name: "Pending and scheduled" }).click();
    };
    const outbox = page.getByRole("dialog", { name: "Pending and scheduled" });
    await open();
    const field = outbox.getByRole("textbox", { name: "Message", exact: true });
    await expect(field).toHaveValue("Math club " + classPath);
    await field.fill("After the lesson " + classPath);
    await outbox.locator("input[type=datetime-local]").fill("2026-12-11T12:45");
    const saved = page.waitForResponse((r) => r.url().endsWith("/staffHub/reschedule") && r.ok());
    await button(page, "Save").click();
    await saved;
    await page.keyboard.press("Escape");
    await open();
    await expect(field).toHaveValue("After the lesson " + classPath);
    await expect(outbox.locator("input[type=datetime-local]")).toHaveValue("2026-12-11T12:45");
    const travel = await browser.newPage({ timezoneId: "Asia/Tokyo" });
    await start(travel, "staff-math");
    await go(travel, "/staff-hub");
    await button(travel, "More options").click();
    await travel.getByRole("menuitem", { name: "Pending and scheduled" }).click();
    const abroad = travel.getByRole("dialog", { name: "Pending and scheduled" });
    await expect(abroad).toContainText("Asia/Tokyo");
    await expect(abroad.locator("summary")).toHaveText(
      await outbox.locator("summary").innerText(),
      { useInnerText: true },
    );
    const instant = (panel: Locator) =>
      panel
        .locator("input[type=datetime-local]")
        .evaluate((input: HTMLInputElement) => new Date(input.value).toISOString());
    expect(await instant(abroad)).toBe(await instant(outbox));
    await travel.close();
    await button(page, "Cancel scheduled send").click();
    await expect(outbox).toContainText("No messages waiting to send");
  });

  test("a reported edit is visible only after a recorded reason, with independent review, hold and redaction", async ({
    page,
    browser,
  }) => {
    await start(page, "staff-math");
    await go(page, "/staff-hub");
    await compose(page, /^Grade 6 team/, "grade 6");
    await box(page, "Topic title (optional)").fill("Planning cover");
    const initial = "Confirm duty at the front desk.";
    const revised = "Confirm duty at the reception desk.";
    await box(page, "Message").fill(initial);
    await button(page, "Send").click();
    // The hidden activity pane may hold the same post: only the open conversation counts.
    const original = page.locator("article").filter({ hasText: initial, visible: true });
    await expect(original).toBeVisible();
    const link = "/staff-hub" + new URL(page.url()).search;
    await original.getByRole("button", { name: /Message actions/ }).click();
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    await page.getByRole("dialog").getByRole("textbox").fill(revised);
    await button(page, "Save").click();
    await expect(page.locator("article")).toContainText(revised);
    const colleague = await browser.newPage();
    await start(colleague, "staff-science");
    await go(colleague, link);
    const reported = colleague.locator("article").filter({ hasText: revised });
    await reported.getByRole("button", { name: /Message actions/ }).click();
    await colleague.getByRole("menuitem", { name: "Report message" }).click();
    const concern = "Room change needs confirmation";
    await box(colleague, "Reason").fill(concern);
    await button(colleague, "Report message").click();
    await expect(colleague.getByRole("dialog")).toHaveCount(0);
    const reviewer = await browser.newPage();
    await start(reviewer, "staff-principal");
    await go(reviewer, "/staff-hub");
    await expect(reviewer.getByText(revised)).toHaveCount(0);
    await button(reviewer, "More options").click();
    await reviewer.getByRole("menuitem", { name: "Review reports" }).click();
    const modal = reviewer.getByRole("dialog", { name: "Review reports" });
    await expect(modal).not.toContainText(concern);
    await expect(modal).not.toContainText("Imran Siddiqui");
    const open = async () => {
      await modal
        .getByRole("button", { name: /Needs review|Reviewed/ })
        .first()
        .click();
      await expect(modal).not.toContainText(revised);
      await expect(button(reviewer, "Open for review")).toBeDisabled();
      await box(reviewer, "Reason").fill("Verify the duty assignment");
      await button(reviewer, "Open for review").click();
      await expect(modal).toContainText(concern);
    };
    const decide = async (name: string) => {
      await modal.getByRole("combobox", { name: "Decision" }).click();
      await reviewer.getByRole("option", { name, exact: true }).click();
      await box(reviewer, "Reason").fill("Confirm the authorised duty location");
      await button(reviewer, "Record decision").click();
      await expect(modal.getByRole("button", { name: /Needs review|Reviewed/ })).toBeVisible();
    };
    await open();
    await expect(modal).toContainText(revised);
    await modal.locator("summary").filter({ hasText: "Earlier versions" }).click();
    await expect(modal).toContainText(initial);
    await decide("Place on legal hold");
    await expect(modal).toContainText("On legal hold");
    await open();
    await decide("Redact message");
    await expect(page.locator("article")).toContainText("Message removed");
    await expect(colleague.locator("article")).not.toContainText(revised);
    await open();
    await decide("Release legal hold");
    await expect(modal).not.toContainText("On legal hold");
    await colleague.close();
    await reviewer.close();
  });

  test("removing a colleague clears the open channel, draft and queued send, and rejoining only shows new topics", async ({
    page,
    browser,
  }) => {
    const owner = page;
    const colleague = await browser.newPage();
    await start(owner, "staff-principal");
    await go(owner, "/staff-hub");
    await button(owner, "More options").click();
    await owner.getByRole("menuitem", { name: "New channel" }).click();
    const panel = owner.getByRole("dialog");
    const chooseSara = async () => {
      await panel.getByRole("searchbox", { name: "Find a colleague" }).fill("Sara");
      await panel.getByRole("button", { name: /Sara Mansour Math teacher/ }).click();
      await button(owner, "Save").click();
      await expect(panel).toHaveCount(0);
    };
    await box(owner, "Channel name").fill("Cover committee");
    await chooseSara();
    const post = async (subject: string) => {
      await button(owner, "New topic").click();
      await box(owner, "Topic title (optional)").fill(subject);
      await box(owner, "Message").fill("Check the roster in the office.");
      await panel.getByRole("button", { name: "Send", exact: true }).click();
      await expect(owner.getByRole("heading", { name: subject, exact: true })).toBeVisible();
      return "/staff-hub" + new URL(owner.url()).search;
    };
    const original = await post("First assignment");
    await start(colleague, "staff-math");
    await go(colleague, original);
    const reply = box(colleague, "Reply to First assignment");
    await expect(reply).toBeVisible();
    await colleague.route("**/rpc/staffHub/send", (route) => route.abort("failed"));
    await reply.fill("Unsent roster reply");
    await button(colleague, "Send").click();
    await expect(reply).toHaveValue("");
    await reply.fill("Second roster reply");
    await button(colleague, "Send").click();
    await expect(reply).toHaveValue("");
    await reply.fill("Roster draft on this device");
    await button(colleague, "Outbox (2)").click();
    await expect(colleague.getByRole("dialog")).toContainText("Unsent roster reply");
    await button(owner, "Channel members (2)").click();
    await button(owner, "Manage members").click();
    await button(owner, "Sara Mansour Remove").click();
    await button(owner, "Save").click();
    await expect(button(owner, "Channel members (1)")).toBeVisible();
    await expect(colleague.getByText("Unsent roster reply")).toHaveCount(0);
    await colleague.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
    await expect(colleague.getByText(/We cleared 2 messages/)).toBeVisible({ timeout: 20000 });
    await expect(button(colleague, "Dismiss")).toHaveCount(1);
    await expect(colleague.getByText(/This conversation is unavailable/)).toBeVisible();
    await expect(button(colleague, "Try again")).toHaveCount(0);
    expect(await colleague.evaluate(() => JSON.stringify(localStorage))).not.toMatch(
      /Unsent roster reply|Second roster reply|Roster draft/,
    );
    await colleague.unroute("**/rpc/staffHub/send");
    await button(colleague, "Dismiss").click();
    await expect(colleague.getByText(/We cleared/)).toHaveCount(0);
    await button(owner, "Channel members (1)").click();
    await button(owner, "Manage members").click();
    await expect(panel).toContainText("Only new topics");
    await chooseSara();
    await colleague.reload();
    await expect(colleague.getByText(/This conversation is unavailable/)).toBeVisible();
    // The reply is newer than Sara's admission. It belongs to the old audience,
    // even when moved into its own topic.
    await owner.getByRole("button", { name: /^First assignment / }).click();
    await expect(button(owner, "Channel members (2)")).toBeVisible();
    await expect(
      owner.getByRole("button", { name: "Only you can read this. Conversation details" }),
    ).toBeVisible();
    await box(owner, "Reply to First assignment").fill("Previously agreed duty swap");
    await button(owner, "Send").click();
    await owner
      .locator("article")
      .filter({ hasText: "Previously agreed duty swap" })
      .getByRole("button", { name: /Message actions for/ })
      .click();
    await owner.getByRole("menuitem", { name: "Split from this message" }).click();
    await box(owner, "Topic title").fill("Restricted swap");
    await panel.getByRole("button", { name: "Split from this message" }).click();
    await expect(owner.getByRole("heading", { name: "Restricted swap" })).toBeVisible();
    await go(colleague, "/staff-hub" + new URL(owner.url()).search);
    await expect(colleague.getByText(/This conversation is unavailable/)).toBeVisible();
    await expect(colleague.getByText(/Previously agreed|Restricted swap/)).toHaveCount(0);
    const visible = await post("Second assignment");
    await button(owner, "Conversation actions").click();
    await owner.getByRole("menuitem", { name: "Merge into a topic" }).click();
    await expect(panel.getByText("No eligible destination")).toBeVisible();
    await go(colleague, visible);
    await expect(box(colleague, "Reply to Second assignment")).toBeVisible();
    await expect(colleague.getByText(/First assignment|Unsent roster reply/)).toHaveCount(0);
    await colleague.close();
  });

  test("a principal pastes a plan, adds a camera photo and drops a video, then finds each by type", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await start(page, "staff-principal");
    const subject = "Friday handover points";
    await postToOwnChannel(page, "Entrance duty", subject, "Use these entrances for lunch duty.");
    const entry = box(page, "Reply to " + subject);
    await expect(entry).toBeVisible();
    await entry.fill("North and west gates. https://example.org/plan");
    const camera = page.locator('input[capture="environment"][accept="image/*"]');
    await expect(camera).toHaveCount(1);
    const image = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 320;
      canvas.height = 180;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Missing canvas");
      ctx.fillText("North entrance", 15, 60);
      return canvas.toDataURL().slice("data:image/png;base64,".length);
    });
    await camera.setInputFiles({
      name: "gate.png",
      mimeType: "image/png",
      buffer: Buffer.from(image, "base64"),
    });
    const caption = (name: string) => box(page, "Caption or transcript for " + name);
    await caption("gate.png").fill("North gate");
    await entry.evaluate(async (el) => {
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Missing canvas");
      ctx.fillText("West entrance", 24, 50);
      const picture = await new Promise<Blob | null>((done) => canvas.toBlob(done));
      if (!picture) throw new Error("Missing image");
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File([picture], "west.png", { type: "image/png" }));
      el.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    });
    await caption("west.png").fill("West gate");
    await entry.evaluate(async (el) => {
      const canvas = document.createElement("canvas");
      canvas.width = 320;
      canvas.height = 180;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Missing canvas");
      const stream = canvas.captureStream(12);
      const recorder = new MediaRecorder(stream, { mimeType: "video/webm" });
      const frames: Blob[] = [];
      recorder.ondataavailable = (e) => frames.push(e.data);
      const stopped = new Promise<void>((done) => {
        recorder.onstop = () => done();
      });
      recorder.start();
      for (let frame = 0; frame < 6; frame++) {
        ctx.fillText("Station " + (frame + 1), 15, 20 + frame * 20);
        await new Promise((done) => setTimeout(done, 160));
      }
      recorder.stop();
      await stopped;
      stream.getTracks().forEach((track) => track.stop());
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File(frames, "tour.webm", { type: "video/webm" }));
      el.dispatchEvent(new DragEvent("drop", { dataTransfer, bubbles: true, cancelable: true }));
    });
    await caption("tour.webm").fill("Six lunch stations");
    await page.locator("input[type=file][multiple]").setInputFiles({
      name: "plan.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4\n% Generated lunch plan\n%%EOF\n"),
    });
    await caption("plan.pdf").fill("Plan for the entrance");
    const send = button(page, "Send");
    // A scrolling preview and a save notification must both leave the action in reach.
    for (const viewport of [
      { width: 1024, height: 768 },
      { width: 390, height: 844 },
      { width: 896, height: 414 },
    ]) {
      await page.setViewportSize(viewport);
      if (viewport.width === 1024) {
        await button(page, "Staff Hub settings").click();
        await button(page, "Save").click();
        await expect(page.getByRole("dialog")).toHaveCount(0);
      }
      await send.click({ trial: true });
      expect(
        await send.evaluate((el) => {
          const rect = el.getBoundingClientRect();
          return (
            el.contains(
              document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
            ) &&
            document.documentElement.scrollWidth === innerWidth &&
            document.documentElement.scrollHeight === innerHeight
          );
        }),
      ).toBe(true);
    }
    // Open the photo while the reply still waits for the school's copy, then let that copy replace it.
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    await page.route("**/rpc/staffHub/history", async (route) => {
      await held;
      await route.continue();
    });
    await send.click();
    const article = page.locator("article").filter({ hasText: "North and west gates" });
    await expect(article.getByRole("link", { name: "plan.pdf" })).toBeVisible();
    await article.getByRole("button", { name: "Preview gate.png" }).click();
    const gallery = page.getByRole("dialog");
    await expect(gallery.getByRole("img", { name: "North gate" })).toBeVisible();
    const waiting = page.locator('[data-message^="pending:"]');
    await expect(waiting).toHaveCount(1);
    release();
    await expect(waiting).toHaveCount(0);
    await expect(gallery.getByRole("img", { name: "North gate" })).toBeVisible();
    // Tab and reverse Tab stay inside the photo viewer, even with a composer underneath.
    for (const key of ["Tab", "Tab", "Tab", "Shift+Tab"]) {
      await page.keyboard.press(key);
      await expect
        .poll(() => gallery.evaluate((el) => el.contains(document.activeElement)))
        .toBe(true);
    }
    await expect(button(page, "Previous photo")).toBeDisabled();
    const north = gallery.getByRole("img", { name: "North gate" });
    const size = () => north.evaluate((photo: HTMLImageElement) => photo.offsetWidth);
    const original = await size();
    await button(page, "Zoom in").click();
    await expect.poll(size).toBeGreaterThan(original);
    await swipe(north, -105);
    await expect(north).toBeVisible();
    await button(page, "Zoom out").click();
    await expect.poll(size).toBe(original);
    await swipe(north, -105);
    await swipe(gallery.getByRole("img", { name: "West gate" }), 105);
    await expect(north).toBeVisible();
    await button(page, "Next photo").click();
    await expect(gallery.getByRole("img", { name: "West gate" })).toBeVisible();
    await expect(button(page, "Next photo")).toBeDisabled();
    await button(page, "Previous photo").click();
    await page.keyboard.press("Escape");
    await expect(gallery).toHaveCount(0);
    await expect(article.getByRole("button", { name: "Preview gate.png" })).toBeFocused();
    const video = article.locator("video");
    await video.evaluate(async (el: HTMLVideoElement) => {
      el.muted = true;
      await el.play();
    });
    await expect
      .poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime))
      .toBeGreaterThan(0);
    await expect(video).toHaveJSProperty("videoWidth", 320);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: /Conversation details$/ }).click();
    const filter = gallery.getByRole("combobox", { name: "Files, links, polls and pins" });
    for (const [type, images, videos, documents] of [
      ["Photos", 2, 0, 0],
      ["Videos", 0, 1, 0],
      ["Documents", 0, 0, 1],
    ] as const) {
      await filter.click();
      await page.getByRole("option", { name: type, exact: true }).click();
      await expect(gallery.getByRole("button", { name: /^Preview / })).toHaveCount(images);
      await expect(gallery.locator("video")).toHaveCount(videos);
      await expect(gallery.getByRole("link", { name: "plan.pdf" })).toHaveCount(documents);
    }
    await gallery.getByRole("button", { name: / · plan\.pdf$/ }).click();
    await expect(gallery).toHaveCount(0);
    await expect(page).toHaveURL(/[?&]message=/);
    await expect(article).toBeVisible();
  });

  test("a teacher resizes panels by keyboard and drag and can focus on an unsent reply in both directions", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1390, height: 850 });
    // The language menu saves to this teacher's account; signIn keeps every other journey off it.
    await start(page, "staff-arabic");
    await go(page, "/staff-hub?topic=demo-cover");
    const draft = "I can cover the west entrance.";
    const entry = box(page, "Reply to Lunch duty");
    await entry.fill(draft);
    const grip = page.getByRole("slider", { name: "Conversation list width" });
    const drag = async (dx: number) => {
      const bounds = await page.getByRole("slider").boundingBox();
      if (!bounds) throw new Error("No panel divider");
      const x = bounds.x + bounds.width / 2;
      const y = bounds.y + bounds.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y, { steps: 5 });
      await page.mouse.up();
    };
    await grip.press("Home");
    await expect(grip).toHaveValue("17");
    await grip.press("ArrowRight");
    await expect(grip).toHaveValue("18");
    await drag(64);
    await expect(grip).toHaveValue("22");
    const focus = button(page, "Focus on conversation");
    await focus.click();
    await expect(grip).toBeHidden();
    await expect(focus).toHaveAttribute("aria-pressed", "true");
    await expect(entry).toHaveValue(draft);
    await focus.click();
    await expect(grip).toHaveValue("22");
    await page.getByRole("button", { name: /Conversation details$/ }).click();
    await expect(page.getByRole("dialog")).toContainText("can read this");
    await page.keyboard.press("Escape");
    await page.reload();
    await expect(grip).toHaveValue("22");
    await page.getByRole("button", { name: /English$/ }).click();
    await page.getByRole("menuitemradio", { name: "العربية" }).click();
    // The menu stays open after a choice; while it closes, it would take the key meant for the slider.
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: /العربية$/ })).toBeFocused();
    const rtl = page.getByRole("slider", { name: "عرض قائمة المحادثات" });
    await expect(rtl).toHaveValue("22");
    await rtl.press("ArrowLeft");
    await expect(rtl).toHaveValue("23");
    await drag(-64);
    await expect(rtl).toHaveValue("27");
    await button(page, "التركيز على المحادثة").click();
    const reply = box(page, "الرد على Lunch duty");
    await expect(reply).toHaveValue(draft);
    await page.setViewportSize({ width: 360, height: 760 });
    await expect(rtl).toBeHidden();
    await expect(reply).toHaveValue(draft);
    await page.setViewportSize({ width: 1390, height: 850 });
    await page.getByRole("button", { name: /العربية$/ }).click();
    await page.getByRole("menuitemradio", { name: "English" }).click();
    await expect(focus).toBeVisible();
    await box(page, "Reply to Lunch duty").clear();
  });

  test("a teacher uses a shared device without keeping drafts or an offline copy in another tab", async ({
    page,
    context,
  }) => {
    await start(page, "staff-math");
    const topic = "/staff-hub?topic=demo-cover";
    await go(page, topic);
    const entry = (tab: Page) => box(tab, "Reply to Lunch duty");
    const shared = page.getByRole("checkbox", { name: "Shared device mode until sign-out" });
    const consent = page.getByRole("checkbox", { name: /Clear my saved Staff Hub drafts/ });
    const save = button(page, "Save");
    const enable = async () => {
      await button(page, "Staff Hub settings").click();
      await shared.click();
      await expect(save).toBeDisabled();
      await consent.click();
      await save.click();
    };
    // Keep the queue intact until the sender decides what to do with it.
    const held = "Wait at the marked entrance.";
    await page.route("**/rpc/staffHub/send", (route) => route.abort("failed"));
    await entry(page).fill(held);
    await button(page, "Send").click();
    const outbox = button(page, "Outbox (1)");
    await expect(outbox).toBeVisible();
    await enable();
    await expect(page.getByRole("dialog")).toContainText("Send or cancel pending");
    await page.keyboard.press("Escape");
    await outbox.click();
    await expect(page.getByRole("dialog")).toContainText(held);
    await button(page, "Cancel retry").click();
    await expect(outbox).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.unroute("**/rpc/staffHub/send");

    const saved = () => page.evaluate(() => JSON.stringify(localStorage));
    await entry(page).fill("Tentative locations");
    const second = await context.newPage();
    try {
      await second.goto(topic);
      await expect(entry(second)).toHaveValue("Tentative locations");
      await enable();
      const notice = /Shared device\. Send while connected/;
      await expect(page.getByText(notice)).toBeVisible();
      await expect(second.getByText(notice)).toBeVisible();
      expect(await saved()).not.toContain("Tentative locations");
      await expect(entry(second)).toHaveValue("Tentative locations");
      const secret = "One spot by the west gate";
      await entry(second).fill(secret);
      await second.route("**/rpc/staffHub/send", (route) => route.abort("failed"), { times: 1 });
      await button(second, "Send").click();
      await expect(button(second, "Send")).toBeEnabled();
      await expect(entry(second)).toHaveValue(secret);
      await expect(button(second, "Outbox (1)")).toHaveCount(0);
      expect(await saved()).not.toContain(secret);
      await button(second, "Send").click();
      await expect(second.locator("article").filter({ hasText: secret })).toHaveCount(1);
      await entry(second).fill("Leave this in memory");
      await second.reload();
      await expect(entry(second)).toHaveValue("");
      await expect(second.getByText(notice)).toBeVisible();
      expect(await saved()).not.toContain("Leave this in memory");
      await button(page, "Staff Hub settings").click();
      await shared.click();
      await save.click();
      await expect(second.getByText(notice)).toHaveCount(0);
      await entry(second).fill("Switch back to normal");
      expect(await saved()).toContain("Switch back to normal");
    } finally {
      await second.close();
    }
  });

  test("five staff cast an anonymous multiple-choice poll and only the final totals are public", async ({
    page,
    browser,
  }) => {
    await start(page, "staff-principal");
    await go(page, "/staff-hub");
    const subject = "Improving the lunch break";
    const question = "Which additions would help?";
    const shade = "More shade",
      seats = "Extra seating";
    await compose(page, /All staff/, "All staff");
    await box(page, "Topic title (optional)").fill(subject);
    await button(page, "Create a poll").click();
    await expect(page.getByRole("checkbox", { name: "Anonymous results" })).toBeChecked();
    await page.getByRole("combobox", { name: "Answer type" }).click();
    await page.getByRole("option", { name: "Choose several" }).click();
    await box(page, "Question").fill(question);
    await box(page, "Option 1").fill(shade);
    await box(page, "Option 2").fill(seats);
    const limit = page.getByRole("checkbox", { name: "Limit who can vote" });
    await limit.click();
    await expect(page.getByText(/Anonymous polls need at least 5 eligible voters/)).toBeVisible();
    await expect(button(page, "Add poll")).toBeDisabled();
    await limit.click();
    await button(page, "Add poll").click();
    await button(page, "Send").click();
    await expect(page.getByRole("heading", { name: subject })).toBeVisible();
    const link = "/staff-hub" + new URL(page.url()).search;
    const card = (p: Page) => p.locator("article").filter({ hasText: question });
    async function cast(p: Page, choices: string[]) {
      await expect(card(p)).toHaveCount(1);
      await expect(card(p)).toContainText("Names hidden");
      for (const choice of choices) await button(p, choice).click();
      await button(p, "Vote").click();
      await expect(card(p).getByText(/Vote recorded/)).toBeVisible();
      await expect(card(p).getByRole("button", { name: shade, exact: true })).toBeVisible();
      await expect(card(p).getByRole("button", { name: seats, exact: true })).toBeVisible();
      await expect(card(p).getByText("Voters", { exact: true })).toHaveCount(0);
    }
    await cast(page, [shade, seats]);
    await button(page, "Withdraw vote").click();
    await expect(button(page, "Vote")).toBeDisabled();
    await cast(page, [shade]);
    for (const person of ["staff-math", "staff-science", "staff-billing", "staff-office"]) {
      const voter = await browser.newPage();
      try {
        await start(voter, person);
        await go(voter, link);
        await cast(voter, person === "staff-math" ? [shade, seats] : [seats]);
      } finally {
        await voter.close();
      }
    }
    await expect(button(page, seats)).toBeVisible();
    await button(page, "Close poll").click();
    await page
      .getByRole("dialog", { name: "End voting now?" })
      .getByRole("button", { name: "Close poll" })
      .click();
    await expect(card(page)).toHaveCount(1);
    await expect(card(page)).toContainText("Voting closed");
    await expect(card(page).getByRole("button", { name: /More shade.*2 votes/ })).toBeDisabled();
    await expect(card(page).getByRole("button", { name: /Extra seating.*4 votes/ })).toBeDisabled();
    await expect(card(page).getByText("Voters", { exact: true })).toHaveCount(0);
    await expect(card(page)).not.toContainText(/Sara Mansour|Dina Kamal/);
    await expect(button(page, "Reopen poll")).toHaveCount(0);
  });

  test("a principal confirms a group alert and a teacher forwards two attributed messages to an existing audience", async ({
    page,
    browser,
  }) => {
    await start(page, "staff-principal");
    await go(page, "/staff-hub");
    const teacherPage = await browser.newPage();
    await start(teacherPage, "staff-math");
    await go(teacherPage, "/staff-hub");
    async function forwarding(active: boolean) {
      await button(page, "More options").click();
      await page.getByRole("menuitem", { name: "School settings" }).click();
      const policy = page.getByRole("dialog", { name: "School settings" });
      const checkbox = policy.getByRole("checkbox", {
        name: "Allow forwarding to people with existing access",
      });
      if (active) await expect(checkbox).not.toBeChecked();
      else await expect(checkbox).toBeChecked();
      await checkbox.click();
      await policy.getByRole("button", { name: "Save", exact: true }).click();
      await expect(policy).toBeHidden();
    }
    await forwarding(true);
    try {
      const subject = "Canteen door arrangements";
      const original = "The west door will open at noon.";
      const followup = "Please leave space for the lunch carts.";
      const composer = await compose(page, /All staff/, "All staff");
      const reach = await composer
        .locator("summary")
        .filter({ hasText: /people can read/ })
        .innerText();
      // The roster can grow during another journey. The author gets no self-alert.
      const recipients = Number.parseInt(reach, 10) - 1;
      expect(recipients).toBeGreaterThan(1);
      await box(page, "Topic title (optional)").fill(subject);
      await box(page, "Message").fill(original + " @Ever");
      await button(page, `Notify everyone (${recipients})`).click();
      await button(page, "Send").click();
      const confirm = page.getByRole("dialog", {
        name: `Notify ${recipients} people in All staff?`,
      });
      await expect(confirm.getByText("Sara Mansour", { exact: true })).toBeVisible();
      await expect(
        teacherPage.getByRole("button", { name: /Canteen door arrangements/ }),
      ).toHaveCount(0);
      await confirm.getByRole("button", { name: "Send", exact: true }).click();
      await box(page, "Reply to " + subject).fill(followup);
      await button(page, "Send").click();
      await expect(page.locator("article").getByText(followup)).toBeVisible();
      await teacherPage.getByRole("button", { name: /^Alerts: / }).click();
      const alerts = teacherPage
        .getByRole("listitem")
        .filter({ hasText: subject })
        .filter({ has: button(teacherPage, "Mark read") });
      await expect(alerts).toHaveCount(1);
      await expect(alerts).toContainText(original);
      await alerts.getByRole("button", { name: /All staff · Canteen door arrangements/ }).click();
      const reply = box(teacherPage, "Reply to " + subject);
      await reply.fill("@Ever");
      await expect(teacherPage.getByRole("button", { name: /^Notify everyone/ })).toHaveCount(0);
      await reply.fill("");
      for (const body of [followup, original]) {
        await teacherPage
          .locator("article")
          .filter({ hasText: body })
          .getByRole("button", { name: /Message actions for/ })
          .click();
        const select = teacherPage.getByRole("menuitem", { name: "Select for forwarding" });
        await select.click();
        await expect(select).toHaveCount(0);
      }
      await expect(teacherPage.getByText("2 selected", { exact: true })).toBeVisible();
      await button(teacherPage, "Forward").click();
      const sheet = teacherPage.getByRole("dialog", { name: "Forward", exact: true });
      await sheet.getByRole("searchbox").fill("Lunch duty");
      await expect(
        sheet.getByRole("combobox", { name: "Choose a destination topic" }),
      ).toBeVisible();
      await sheet.getByRole("combobox").click();
      await teacherPage
        .getByRole("option", { name: "Grade 6 team · Lunch duty", exact: true })
        .click();
      await sheet.locator("summary").filter({ hasText: "6 people can read this" }).click();
      await expect(sheet.getByText("Imran Siddiqui", { exact: true })).toBeVisible();
      await sheet.getByRole("button", { name: "Forward to this topic" }).click();
      await expect(sheet).toBeHidden();
      await button(teacherPage, "All conversations").click();
      await teacherPage
        .getByRole("list", { name: "Conversations" })
        .getByRole("button", { name: /^Lunch duty\b/ })
        .click();
      const forwarded = teacherPage
        .locator("article")
        .filter({ has: button(teacherPage, "Forwarded by Sara Mansour") });
      await expect(forwarded).toHaveCount(2);
      await expect(forwarded.first()).toContainText(original);
      await expect(forwarded.last()).toContainText(followup);
      await expect(forwarded.first()).toContainText("Khadija Abdullah-Rahman");
      await forwarded.first().getByRole("button", { name: "Forwarded by Sara Mansour" }).click();
      await expect(teacherPage.getByRole("heading", { name: subject })).toBeVisible();
      await expect(teacherPage.locator("[data-seq][aria-current]")).toContainText(original);
    } finally {
      await teacherPage.close();
      await forwarding(false);
    }
  });

  test("a moderator schedules closure, locks replies, splits and merges, and narrows the audience without breaking links", async ({
    page,
    browser,
  }) => {
    await start(page, "staff-principal");
    await go(page, "/staff-hub");
    const dialog = page.getByRole("dialog");
    const channel = "Canteen planning desk";
    const title = "Canteen preparations";
    const update = "Planning for the north entrance";
    const first = "Meet at the entrance at noon.";
    const second = "Ask reception for the spare key.";
    const split = "Collecting the spare key";
    const heading = (name: string) => page.getByRole("heading", { name, exact: true });
    const menu = async (name: string) => {
      await button(page, "Conversation actions").click();
      const item = page.getByRole("menuitem", { name, exact: true });
      await item.click();
      await expect(item).toHaveCount(0);
    };
    const submit = async () => {
      await dialog.getByRole("button", { name: "Save", exact: true }).click();
      await expect(dialog).toHaveCount(0);
    };
    await button(page, "More options").click();
    await page.getByRole("menuitem", { name: "New channel" }).click();
    await box(page, "Channel name").fill(channel);
    const history = dialog.getByRole("combobox", { name: "History visible to new members" });
    await history.click();
    await page.getByRole("option", { name: "From a date" }).click();
    const startDate = dialog.getByLabel("From date");
    await startDate.fill("2026-12-10");
    await expect(
      dialog.getByText("Choose today or an earlier date in the school’s time zone."),
    ).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
    await startDate.fill("2026-12-09");
    await expect(dialog.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
    await submit();
    await button(page, "Channel members (1)").click();
    await button(page, "Edit channel").click();
    await history.click();
    await page.getByRole("option", { name: "Since joining" }).click();
    await expect(dialog.getByText(/Changing the history window/)).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
    await dialog.getByRole("checkbox", { name: /checked who/ }).click();
    await submit();
    await expect(button(page, "New topic")).toBeVisible();
    await go(page, "/staff-hub");
    await compose(page, /All staff/, "All staff");
    await box(page, "Topic title (optional)").fill(title);
    await box(page, "Message").fill(first);
    await button(page, "Send").click();
    await expect(heading(title)).toBeVisible();
    await menu("Rename");
    await box(page, "Topic title").fill(update);
    await submit();
    await expect(heading(update)).toBeVisible();
    await menu("Schedule closure");
    await dialog.locator("input[type=datetime-local]").fill("2026-12-12T12:25");
    await submit();
    await page.getByRole("button", { name: /Conversation details$/ }).click();
    await expect(dialog.getByText(/^Closes /)).toBeVisible();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await menu("Lock replies");
    await expect(page.getByText("Locked by a moderator")).toBeVisible();
    const reply = box(page, "Reply to " + update);
    await expect(reply).toHaveCount(0);
    await menu("Unlock replies");
    await reply.fill(second);
    await button(page, "Send").click();
    await page
      .locator("article")
      .filter({ hasText: second })
      .getByRole("button", { name: /Message actions for/ })
      .click();
    await page.getByRole("menuitem", { name: "Split from this message" }).click();
    await box(page, "Topic title").fill(split);
    await dialog.getByRole("button", { name: "Split from this message" }).click();
    await expect(heading(split)).toBeVisible();
    const old = "/staff-hub" + new URL(page.url()).search;
    await expect(page.locator("article")).toHaveCount(1);
    await expect(page.locator("article")).toContainText(second);
    await menu("Merge into a topic");
    await dialog.getByRole("searchbox").fill(update);
    await dialog.getByRole("combobox", { name: "Topic", exact: true }).click();
    await page.getByRole("option", { name: update, exact: true }).click();
    await submit();
    await expect(heading(update)).toBeVisible();
    await expect(page.locator("article")).toHaveCount(2);
    await menu("Move to a channel");
    await dialog.getByRole("combobox").click();
    await page.getByRole("option", { name: channel, exact: true }).click();
    await expect(dialog.getByText("Only you can read this")).toBeVisible();
    await submit();
    await expect(page.getByRole("region", { name: update })).toContainText(channel);
    await expect(button(page, "Channel members (1)")).toBeVisible();
    await button(page, "New topic").click();
    await expect(dialog.getByText(channel, { exact: true })).toBeVisible();
    await expect(dialog).toContainText("Only you can read this");
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await go(page, old);
    await expect(heading(update)).toBeVisible();
    await expect(page.locator("article").first()).toContainText(first);
    await expect(page.locator("article").last()).toContainText(second);
    const outsider = await browser.newPage();
    await start(outsider, "staff-office");
    await go(outsider, old);
    await expect(outsider.getByText(/This conversation is unavailable/)).toBeVisible();
    await expect(outsider.getByText(second)).toHaveCount(0);
    await outsider.close();
  });

  async function postToAllStaff(page: Page, body: string) {
    await go(page, "/staff-hub");
    await compose(page, /All staff/, "All staff");
    await box(page, "Message").fill(body);
    await button(page, "Send").click();
    await expect(page.getByRole("heading", { name: body, exact: true })).toBeVisible();
    return "/staff-hub" + new URL(page.url()).search;
  }

  async function mergeTopics(page: Page, oldLink: string, into: string) {
    await go(page, oldLink);
    await button(page, "Conversation actions").click();
    await page.getByRole("menuitem", { name: "Merge into a topic" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("searchbox").fill(into);
    await dialog.getByRole("combobox", { name: "Topic", exact: true }).click();
    await page.getByRole("option", { name: into, exact: true }).click();
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("heading", { name: into, exact: true })).toBeVisible();
  }

  test("a teacher reviews a merged reply without overwriting the other topic’s draft", async ({
    page,
    browser,
  }) => {
    await start(page, "staff-principal");
    const source = "Unlocking the library";
    const into = "Library opening hours";
    const oldLink = await postToAllStaff(page, source);
    const currentLink = await postToAllStaff(page, into);
    const writer = await browser.newPage();
    await start(writer, "staff-math");
    await go(writer, currentLink);
    const reply = box(writer, "Reply to " + into);
    const current = "I can stay until four.";
    const original = "I will bring the key.";
    await reply.fill(current);
    await go(writer, oldLink);
    await button(writer, "Quote").click();
    await box(writer, "Reply to " + source).fill(original);
    await mergeTopics(page, oldLink, into);
    await expect(page.getByRole("article")).toHaveCount(2);
    await expect(reply).toHaveValue(original);
    await expect(button(writer, "Send")).toBeDisabled();
    await writer.reload();
    await expect(reply).toHaveValue(original);
    await expect(button(writer, "Remove quote")).toBeVisible();
    await go(writer, currentLink);
    await expect(reply).toHaveValue(current);
    await button(writer, "More options").click();
    await writer.getByRole("menuitem", { name: "Drafts", exact: true }).click();
    const drafts = writer.getByRole("dialog", { name: "Drafts" });
    await expect(drafts.getByRole("listitem")).toHaveCount(2);
    await drafts.getByRole("button", { name: /^Merged draft/ }).click();
    await expect(reply).toHaveValue(original);
    await expect(button(writer, "Send")).toBeDisabled();
    await button(writer, "Who can read this?").click();
    await expect(writer.getByRole("dialog")).toContainText(into);
    await button(writer, "Use this audience").click();
    await expect(page.getByRole("article")).toHaveCount(2);
    await button(writer, "Send").click();
    await expect(page.getByRole("article").filter({ hasText: original })).toHaveCount(1);
    await expect(page.getByRole("article").filter({ hasText: current })).toHaveCount(0);
    await expect(reply).toHaveValue(current);
    // Even the accessible Sent label on a message below the fold belongs
    // to the scrolling history. It must not add a second page scrollbar.
    await writer.setViewportSize({ width: 568, height: 320 });
    await expect.poll(() => writer.evaluate(() => document.documentElement.scrollHeight)).toBe(320);
    await expect(button(writer, "Send")).toBeInViewport({ ratio: 1 });
    await writer.setViewportSize({ width: 1280, height: 800 });
    await writer.reload();
    await expect(reply).toHaveValue(current);
    expect(await writer.evaluate(() => JSON.stringify(localStorage))).not.toContain(original);
    // A refused message link is not proof of access loss to a topic in the same URL.
    await go(writer, currentLink + "&message=missing-library-note");
    await expect(writer.getByText(/This conversation is unavailable/)).toBeVisible();
    await go(writer, currentLink);
    await expect(reply).toHaveValue(current);
    await writer.close();
  });

  // Let just the first send reach the school, then lose its response and block every retry.
  async function loseReceipt(writer: Page) {
    let delivered = false;
    await writer.route("**/rpc/staffHub/send", async (route) => {
      if (!delivered) {
        delivered = true;
        const receipt = await route.fetch();
        expect(receipt.ok()).toBe(true);
      }
      await route.abort("failed");
    });
  }

  async function shareDevice(writer: Page) {
    await button(writer, "Staff Hub settings").click();
    await writer.getByRole("checkbox", { name: "Shared device mode until sign-out" }).click();
    await writer.getByRole("checkbox", { name: /Clear my saved Staff Hub drafts/ }).click();
    await button(writer, "Save").click();
    await expect(writer.getByText(/Shared device\. Send while connected/)).toBeVisible();
  }

  test("a merge between delivery and reconnect keeps one copy and recovers the unsent reply", async ({
    page,
    browser,
  }) => {
    await start(page, "staff-principal");
    const source = "Hall seating on Friday";
    const into = "Assembly seating plan";
    const oldLink = await postToAllStaff(page, source);
    await postToAllStaff(page, into);
    const writer = await browser.newPage({ viewport: { width: 390, height: 800 } });
    await start(writer, "staff-math");
    await go(writer, oldLink);
    const reply = box(writer, "Reply to " + source);
    const accepted = "I can bring ten chairs.";
    const waiting = "Please leave space for another row.";
    await loseReceipt(writer);
    await button(writer, "Quote").click();
    await reply.fill(accepted);
    await button(writer, "Send").click();
    await expect(button(writer, "Outbox (1)")).toBeVisible();
    await expect(reply).toHaveValue("");
    await reply.fill(waiting);
    await button(writer, "Send").click();
    await expect(button(writer, "Outbox (2)")).toBeVisible();
    await mergeTopics(page, oldLink, into);
    await expect(box(writer, "Reply to " + into)).toBeVisible();
    await expect(writer.getByText(/This topic was merged into/)).toHaveCount(0);
    await expect(button(writer, "Outbox (2)")).toBeVisible();
    await go(writer, "/staff-hub");
    await writer.unroute("**/rpc/staffHub/send");
    await writer.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(writer.getByText(/This topic was merged\./)).toBeVisible();
    await expect(button(writer, "Try again")).toHaveCount(0);
    await writer.getByText("Show unsent message", { exact: true }).click();
    const recovery = writer.getByRole("alert").locator("details");
    await expect(recovery.locator("p")).toHaveText(waiting);
    await recovery.getByRole("link", { name: "Open topic" }).click();
    await expect(box(writer, "Reply to " + into)).toBeVisible();
    await expect(writer.getByRole("article").filter({ hasText: accepted })).toHaveCount(1);
    await expect(page.getByRole("article").filter({ hasText: waiting })).toHaveCount(0);
    await button(writer, "Dismiss").click();
    await writer.reload();
    await expect(writer.getByRole("article").filter({ hasText: accepted })).toHaveCount(1);
    await expect(writer.getByRole("article").filter({ hasText: waiting })).toHaveCount(0);
    await writer.close();
  });

  test("a lost receipt and a removed quotation leave one sent reply and no failure notice", async ({
    page,
    browser,
  }) => {
    await start(page, "staff-principal");
    const source = "Collect the sports keys from reception";
    const link = await postToAllStaff(page, source);
    const writer = await browser.newPage({ viewport: { width: 390, height: 800 } });
    await start(writer, "staff-math");
    await go(writer, link);
    const body = "I will open the gym at eight.";
    const sent = writer.getByRole("article").filter({ hasText: body });
    await loseReceipt(writer);
    await button(writer, "Quote").click();
    await box(writer, "Reply to " + source).fill(body);
    await button(writer, "Send").click();
    await expect(button(writer, "Outbox (1)")).toBeVisible();
    await expect(page.getByRole("article").filter({ hasText: body })).toHaveCount(1);
    await page
      .getByRole("article")
      .first()
      .getByRole("button", { name: /Message actions/ })
      .click();
    await page.getByRole("menuitem", { name: "Remove message" }).click();
    await box(page, "Reason").fill("Changed plan");
    await page.getByRole("dialog").getByRole("button", { name: "Remove message" }).click();
    await expect(writer.getByRole("heading", { name: "Message removed" })).toBeVisible();
    await expect(button(writer, "Outbox (1)")).toHaveCount(0);
    await expect(sent).toHaveCount(1);
    expect(await writer.evaluate(() => JSON.stringify(localStorage))).not.toContain(source);
    await expect(writer.getByText(/We cleared the local copy/)).toHaveCount(0);
    await writer.unroute("**/rpc/staffHub/send");
    await writer.reload();
    await expect(sent).toHaveCount(1);
    await expect(
      writer.getByText(/A conversation or quote is unavailable|Some changes were not saved/),
    ).toHaveCount(0);
    await writer.close();
  });

  test("on a shared device, sending again after a lost receipt shows the reply once", async ({
    page,
    browser,
  }) => {
    await start(page, "staff-principal");
    const source = "Return the library trolley";
    const link = await postToAllStaff(page, source);
    const writer = await browser.newPage();
    await start(writer, "staff-math");
    await go(writer, link);
    // A shared device keeps no outbox, so the unconfirmed reply stays in the box to send again.
    await shareDevice(writer);
    const body = "I will return it before lunch.";
    const reply = box(writer, "Reply to " + source);
    const sent = writer.getByRole("article").filter({ hasText: body });
    await loseReceipt(writer);
    await reply.fill(body);
    await button(writer, "Send").click();
    await expect(button(writer, "Send")).toBeEnabled();
    await expect(reply).toHaveValue(body);
    await expect(sent).toHaveCount(1);
    await expect(writer.locator('[data-message^="pending:"]')).toHaveCount(0);
    await writer.unroute("**/rpc/staffHub/send");
    // Hold the second attempt, so the page is read while the reply waits for its receipt.
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    await writer.route("**/rpc/staffHub/send", async (route) => {
      await held;
      await route.continue();
    });
    const again = writer.waitForRequest("**/rpc/staffHub/send");
    await button(writer, "Send").click();
    await again;
    await writer.evaluate(
      () => new Promise((drawn) => setTimeout(() => requestAnimationFrame(drawn))),
    );
    expect(await sent.count()).toBe(1);
    release();
    await expect(reply).toHaveValue("");
    await expect(sent).toHaveCount(1);
    await expect(page.getByRole("article").filter({ hasText: body })).toHaveCount(1);
    await writer.close();
  });

  test("removing a merged post clears its title, draft quote and scheduled quote but keeps a decision searchable", async ({
    page,
    browser,
  }) => {
    await start(page, "staff-principal");
    const first = await postToAllStaff(page, "Morning handover at the entrance");
    const source = "Outdated route through the side entrance";
    const newer = await postToAllStaff(page, source);
    await mergeTopics(page, first, source);
    const dialog = page.getByRole("dialog");
    await expect(page.locator("article")).toHaveCount(2);
    const colleague = await browser.newPage();
    await start(colleague, "staff-math");
    await go(colleague, newer);
    const quote = colleague
      .getByRole("article")
      .filter({ hasText: source })
      .getByRole("button", { name: "Quote", exact: true });
    const reply = box(colleague, "Reply to " + source);
    await quote.click();
    await reply.fill("For the afternoon shift");
    await button(colleague, "Delivery").click();
    const panel = colleague.getByRole("dialog");
    await panel.locator("input[type=datetime-local]").fill("2026-12-12T11:30");
    await panel.getByRole("button", { name: "Done" }).click();
    await button(colleague, "Schedule send").click();
    await expect(reply).toHaveValue("");
    // A queued send must stop on removal. A newer draft at the same address
    // should keep the teacher's own words, without the removed passage.
    const queued = "Wait for the new entrance plan";
    await colleague.route("**/rpc/staffHub/send", (route) => route.abort("failed"));
    await quote.click();
    await reply.fill(queued);
    await button(colleague, "Send").click();
    await expect(button(colleague, "Outbox (1)")).toBeVisible();
    await expect(reply).toHaveValue("");
    await quote.click();
    await expect(button(colleague, "Remove quote")).toBeVisible();
    const text = "Keep this unsent reply";
    await reply.fill(text);
    const postToRemove = page.getByRole("article").filter({ hasText: source });
    await postToRemove.getByRole("button", { name: /Message actions/ }).click();
    await page.getByRole("menuitem", { name: "Remove message" }).click();
    await box(page, "Reason").fill("Incorrect instructions");
    await dialog.getByRole("button", { name: "Remove message" }).click();
    await expect(colleague.getByRole("heading", { name: "Message removed" })).toBeVisible();
    await expect(button(colleague, "Remove quote")).toHaveCount(0);
    await expect(colleague.getByText(/We cleared the local copy/)).toBeVisible();
    await expect(button(colleague, "Outbox (1)")).toHaveCount(0);
    const storage = await colleague.evaluate(() => JSON.stringify(localStorage));
    expect(storage).not.toContain(queued);
    expect(storage).not.toContain(source);
    // Locking or resolving hides the reply box. When it comes back it must keep the
    // teacher's words and must not bring back the removed passage.
    const retained = box(colleague, "Reply to Message removed");
    const reappears = async () => {
      await expect(retained).toHaveValue(text);
      await expect(button(colleague, "Remove quote")).toHaveCount(0);
      await expect(colleague.getByText(source, { exact: true })).toHaveCount(0);
      expect(await colleague.evaluate(() => JSON.stringify(localStorage))).not.toContain(source);
    };
    const moderate = async (name: string) => {
      await button(page, "Conversation actions").click();
      await page.getByRole("menuitem", { name, exact: true }).click();
    };
    await moderate("Lock replies");
    await expect(retained).toHaveCount(0);
    await moderate("Unlock replies");
    await reappears();
    await page.getByRole("button", { name: /^Resolve for everyone/ }).click();
    await expect(retained).toHaveCount(0);
    await button(page, "Reopen and reply").click();
    await reappears();
    await colleague.unroute("**/rpc/staffHub/send");
    await colleague.reload();
    await expect(retained).toHaveValue(text);
    await expect(colleague.getByText(queued)).toHaveCount(0);
    await expect(colleague.getByText(source, { exact: true })).toHaveCount(0);
    await expect(button(colleague, "Remove quote")).toHaveCount(0);
    await retained.fill("");
    await button(colleague, "More options").click();
    await colleague.getByRole("menuitem", { name: "Pending and scheduled" }).click();
    await expect(panel).toContainText("The conversation or quote is no longer available");
    await button(colleague, "Cancel scheduled send").click();
    await expect(panel).toContainText("No messages waiting to send");
    await colleague.keyboard.press("Escape");
    const decision = "Keep the new gate closed until noon";
    await page.getByRole("button", { name: /^Resolve for everyone/ }).click();
    await button(page, "What was decided?").click();
    await box(page, "What was decided?").fill(decision);
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(button(page, "Reopen and reply")).toBeVisible();
    await go(colleague, "/staff-hub");
    const search = colleague.getByRole("searchbox", { name: "Search messages" });
    await search.fill(source);
    await expect(colleague.getByText("No messages found")).toBeVisible();
    await search.fill(decision);
    const result = colleague.getByRole("listitem").filter({ hasText: decision });
    await expect(result).toHaveCount(1);
    await expect(result).toContainText("Morning handover at the entrance");
    const last = page.getByRole("article").filter({ hasText: "Morning handover at the entrance" });
    await last.getByRole("button", { name: /Message actions/ }).click();
    await page.getByRole("menuitem", { name: "Remove message" }).click();
    await box(page, "Reason").fill("The decision replaces these notes");
    await dialog.getByRole("button", { name: "Remove message" }).click();
    await expect(result).not.toContainText("Morning handover at the entrance");
    await expect(result.getByRole("article")).toContainText("Message removed");
    await expect(result).toHaveCount(1);
    await result.getByRole("button", { name: /All staff/ }).click();
    await expect(colleague.getByRole("region", { name: "Message removed" })).toContainText(
      decision,
    );
    await colleague.close();
  });

  for (const { shared, language, words } of [
    {
      shared: true,
      language: "en",
      words: { reply: "Reply to ", send: "Send", sending: "Sending…", sent: "Sent" },
    },
    {
      shared: false,
      language: "ar",
      words: { reply: "الرد على ", send: "إرسال", sending: "جار الإرسال…", sent: "تم الإرسال" },
    },
  ] as const)
    test(`a reply says it is still being sent until the school has it, ${shared ? "on a shared device" : "in Arabic"}`, async ({
      page,
      browser,
    }) => {
      await start(page, "staff-principal");
      const source = shared ? "Bring in the garden chairs" : "Water the courtyard plants";
      const link = await postToAllStaff(page, source);
      const writer = await browser.newPage();
      // The longest author name, for the narrow phone below.
      await start(writer, "staff-principal", language);
      await go(writer, link);
      if (shared) await shareDevice(writer);
      const body = "I will do it after school.";
      const reply = box(writer, words.reply + source);
      const row = writer.getByRole("article").filter({ hasText: body });
      const hold = async (path: string) => {
        let end: (how: "continue" | "abort") => void = () => {};
        const held = new Promise<"continue" | "abort">((done) => (end = done));
        await writer.route(path, async (route) => {
          await ((await held) === "abort" ? route.abort("failed") : route.continue());
        });
        return end;
      };
      const isSending = async () => {
        await expect(row).toContainText(words.sending);
        await expect(row).not.toContainText(words.sent);
        // The words fade in, so a fast send never flashes them.
        await expect(row.getByText(words.sending)).toHaveCSS("opacity", "1");
      };

      // On a narrow phone a long name and a wide time leave the least room for the words.
      await writer.setViewportSize({ width: 320, height: 740 });
      await writer.clock.setFixedTime(new Date(2026, 11, 9, 10, 37));
      const height = () => row.evaluate((el) => el.getBoundingClientRect().height);

      let answer = await hold("**/rpc/staffHub/send");
      await reply.fill(body);
      await button(writer, words.send).click();
      await isSending();
      if (shared) {
        // The connection drops: nothing claims it was sent, and the text is there to send again.
        answer("abort");
        await expect(row).toHaveCount(0);
        await expect(writer.getByRole("alert").first()).toBeVisible();
        await expect(reply).toHaveValue(body);
        answer = await hold("**/rpc/staffHub/send");
        await button(writer, words.send).click();
        await isSending();
      }

      // The receipt is enough to call it sent, before the school's copy loads.
      const copy = await hold("**/rpc/staffHub/history");
      const before = await height();
      answer("continue");
      await expect(row).toContainText(words.sent);
      await expect(row).not.toContainText(words.sending);
      expect(await height()).toBe(before);
      await expect(writer.locator('[data-message^="pending:"]')).toHaveCount(1);
      copy("continue");
      await expect(writer.locator('[data-message^="pending:"]')).toHaveCount(0);
      await expect(row).toHaveCount(1);
      await expect(row).toContainText(words.sent);
      await expect(page.getByRole("article").filter({ hasText: body })).toHaveCount(1);
      await writer.close();
    });

  for (const shared of [true, false])
    test(`a conversation someone was removed from stays closed when the next reload fails, ${shared ? "on a shared device" : "in normal mode"}`, async ({
      page,
      browser,
    }) => {
      await start(page, "staff-principal");
      const source = shared ? "Sort the lost property" : "Label the lab shelves";
      const link = await postToOwnChannel(page, source + " crew", source, "Please check today.");
      const reader = await browser.newPage();
      await start(reader, "staff-math");
      // Without the channel in the address, only the conversation itself can tell that access ended.
      const topic = new URLSearchParams(link.slice(link.indexOf("?"))).get("topic");
      await go(reader, `/staff-hub?topic=${topic}`);
      if (shared) await shareDevice(reader);
      const rows = reader.locator("article");
      // A reply still being sent must not bring the conversation back either.
      await reader.route("**/rpc/staffHub/send", () => {});
      await box(reader, "Reply to " + source).fill("On my way.");
      await button(reader, "Send").click();
      await expect(rows).toHaveCount(2);

      await button(page, "Channel members (2)").click();
      await button(page, "Manage members").click();
      await button(page, "Sara Mansour Remove").click();
      await button(page, "Save").click();
      const closed = reader.getByText(/This conversation is unavailable/);
      await expect(closed).toBeVisible();
      await expect(rows).toHaveCount(0);

      const history = "**/rpc/staffHub/history";
      let answering = true;
      await reader.route(history, (route) =>
        answering ? route.fulfill({ status: 429 }) : undefined,
      );
      await reader.clock.setFixedTime(Date.now() + 2 * 60_000);
      await reader.evaluate(() => void window.dispatchEvent(new Event("visibilitychange")));
      const retry = button(reader, "Try again");
      await expect(retry).toBeVisible();
      await expect(rows).toHaveCount(0);
      await expect(box(reader, "Reply to " + source)).toHaveCount(0);
      // Someone posts elsewhere. That must not restart the failed load and take Try again away.
      answering = false;
      const heard = reader.waitForResponse("**/rpc/staffHub/front");
      await postToAllStaff(page, source + " can wait");
      await heard;
      await expect(retry).toBeVisible();
      await reader.setViewportSize({ width: 390, height: 800 });
      await expect.poll(async () => (await retry.boundingBox())?.height).toBeGreaterThanOrEqual(44);
      await reader.unroute(history);
      await retry.click();
      await expect(closed).toBeVisible();
      await reader.close();
    });

  test("a reaction that fails late leaves newer messages on screen, and takes only failed marks back", async ({
    page,
    browser,
  }) => {
    await start(page, "staff-principal");
    const source = "Water the front garden";
    const link = await postToOwnChannel(page, source + " crew", source, "Please check today.");
    const reader = await browser.newPage();
    await start(reader, "staff-math");
    await go(reader, link);
    const rows = reader.locator("article");
    const retry = button(reader, "Try again");
    const history = "**/rpc/staffHub/history";
    const acts: Route[] = [];
    await reader.route("**/rpc/staffHub/act", (route) => void acts.push(route));
    const react = async (emoji: string) => {
      const before = acts.length;
      await rows.first().getByRole("button", { name: "React", exact: true }).click();
      await button(reader, "React with " + emoji).click();
      await expect(button(reader, emoji + " · 1 reaction")).toBeVisible();
      await expect.poll(() => acts.length).toBe(before + 1);
    };
    // The reaction is refused, and the reload that follows fails too.
    const refuse = async (n: number) => {
      await reader.route(history, (route) => route.fulfill({ status: 429 }));
      await acts[n]?.fulfill({ status: 429 });
      await expect(retry).toBeVisible();
    };

    await react("👍");
    await box(page, "Reply to " + source).fill("The hose is in the shed.");
    await button(page, "Send").click();
    await expect(rows).toHaveCount(2);
    await refuse(0);
    await expect(rows).toHaveCount(2);
    await expect(button(reader, "👍 · 1 reaction")).toHaveCount(0);
    await reader.unroute(history);
    // The conversation also reloads by itself when its stream reconnects, which can take the button away first.
    await retry.click({ timeout: 5_000 }).catch(() => undefined);
    await expect(retry).toHaveCount(0);
    await expect(rows).toHaveCount(2);

    // Two quick reactions: the first fails, the second is saved.
    await react("👍");
    await react("✅");
    await refuse(1);
    await expect(button(reader, "👍 · 1 reaction")).toHaveCount(0);
    await reader.unroute(history);
    await acts[2]?.continue();
    await expect(button(reader, "✅ · 1 reaction")).toBeVisible();
    await expect(button(reader, "👍 · 1 reaction")).toHaveCount(0);
    await expect(rows).toHaveCount(2);
    await reader.close();
  });

  for (const shared of [true, false])
    test(`a reply being sent stays, with its photo open, whatever else arrives, ${shared ? "on a shared device" : "in normal mode"}`, async ({
      page,
      browser,
    }) => {
      await start(page, "staff-principal");
      const source = shared ? "Fold the gym mats" : "Count the art aprons";
      const link = await postToOwnChannel(page, source + " crew", source, "Please check today.");
      const writer = await browser.newPage();
      // Time for every step before the app gives up on the held send, on a slow test machine too.
      await writer.addInitScript(() => {
        const limit = AbortSignal.timeout.bind(AbortSignal);
        AbortSignal.timeout = (ms) => limit(ms * 5);
      });
      // When the network returns, the outbox may ask again under the same key, which the school answers once.
      const sends = new Set<string>();
      writer.on("request", (r) => {
        if (r.url().endsWith("/rpc/staffHub/send"))
          sends.add(r.headers()["idempotency-key"] ?? `without a key ${sends.size}`);
      });
      await start(writer, "staff-math");
      await go(writer, link);
      if (shared) await shareDevice(writer);
      const history = "**/rpc/staffHub/history";
      const colleague = async (text: string) => {
        await box(page, "Reply to " + source).fill(text);
        await button(page, "Send").click();
        await expect(page.getByRole("article").filter({ hasText: text })).toBeVisible();
      };
      const hold = () => {
        let release = () => {};
        const held = new Promise<void>((done) => (release = done));
        return { held, release };
      };

      const body = "Here is what I found.";
      // The open photo hides the page behind it from the accessibility tree, so look by content.
      const rows = writer.locator("article").filter({ hasText: body });
      const waiting = writer.locator('[data-message^="pending:"]').filter({ hasText: body });
      const photo = writer.getByRole("dialog").getByRole("img", { name: "The cupboard" });
      const stays = async () => {
        await expect(photo).toBeVisible();
        await expect(waiting).toHaveCount(1);
        await expect(rows).toHaveCount(1);
        // Always the newest, under anything that arrived meanwhile.
        await expect(writer.locator("article").last()).toContainText(body);
      };
      const arrived = (text: string) =>
        expect(writer.locator("article").filter({ hasText: text })).toHaveCount(1);
      await writer.locator('input[capture="environment"]').setInputFiles({
        name: "cupboard.png",
        mimeType: "image/png",
        buffer: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
          "base64",
        ),
      });
      await box(writer, "Caption or transcript for cupboard.png").fill("The cupboard");
      await box(writer, "Reply to " + source).fill(body);

      // The conversation is already loading, from before the reply, when the send starts.
      const early = hold();
      const asked = writer.waitForRequest(history);
      await writer.route(history, async (route) => {
        const response = await route.fetch();
        await early.held;
        await route.fulfill({ response });
      });
      await colleague("Asked before the send");
      await asked;
      const receipt = hold();
      await writer.route("**/rpc/staffHub/send", async (route) => {
        await receipt.held;
        await route.continue();
      });
      await button(writer, "Send").click();
      await rows.getByRole("button", { name: "Preview cupboard.png" }).click();
      await stays();
      early.release();
      await arrived("Asked before the send");
      await writer.unroute(history);
      await stays();

      await colleague("Arrived during the send");
      await arrived("Arrived during the send");
      await stays();

      // Coming back to the tab, then to the network, asks for the conversation again.
      const reloads = async (minutes: number, act: () => Promise<void>) => {
        await writer.clock.setFixedTime(Date.now() + minutes * 60_000);
        const loaded = writer.waitForResponse(history);
        await act();
        await loaded;
        await stays();
      };
      await reloads(2, () =>
        writer.evaluate(() => void window.dispatchEvent(new Event("visibilitychange"))),
      );
      await reloads(4, async () => {
        await writer.context().setOffline(true);
        await writer.context().setOffline(false);
      });
      await expect(rows).toContainText("Sending…");

      // The receipt arrives but the conversation can't reload: the reply stays, now sent.
      await writer.route(history, (route) => route.fulfill({ status: 500 }));
      receipt.release();
      const retry = writer.locator("button", { hasText: "Try again" });
      // Also in a busy school, where a new channel makes every open conversation load again (issue 998).
      const busy = await browser.newPage();
      await start(busy, "staff-principal");
      let channels = 0;
      await expect(async () => {
        if (await retry.count()) return;
        channels += 1;
        const name = `${source} ${channels}`;
        await postToOwnChannel(busy, name, name, "Please check today.");
        expect(await retry.count()).toBe(1);
      }).toPass({ intervals: [0], timeout: 20_000 });
      await busy.close();
      await expect(retry).toHaveCount(1);
      await stays();
      await expect(rows).not.toContainText("Sending…");
      await writer.unroute(history);

      // The next message brings the school's copy, which takes over the same row.
      await colleague("Arrived after the receipt");
      await arrived("Arrived after the receipt");
      await expect(waiting).toHaveCount(0);
      await expect(retry).toHaveCount(0);
      await expect(rows).toHaveCount(1);
      await expect(photo).toBeVisible();
      await writer.keyboard.press("Escape");
      await expect(rows.getByRole("button", { name: "Preview cupboard.png" })).toBeFocused();
      await expect(box(writer, "Reply to " + source)).toHaveValue("");

      // A failed reload leaves the conversation readable, and Try again completes it.
      await writer.route(history, (route) => route.fulfill({ status: 500 }));
      await colleague("Missed at first");
      await expect(retry).toBeVisible();
      await expect(rows).toBeVisible();
      await writer.unroute(history);
      await retry.click();
      await arrived("Missed at first");
      await expect(retry).toHaveCount(0);
      expect(sends.size).toBe(1);
      await writer.reload();
      await expect(rows).toHaveCount(1);
      await expect(page.getByRole("article").filter({ hasText: body })).toHaveCount(1);
      await writer.close();
    });

  test("a teacher checks the Grade 6 audience, mentions and shares a picture, and a colleague replies live", async ({
    page,
    browser,
  }) => {
    await start(page, "staff-math");
    const colleague = await browser.newPage();
    await start(colleague, "staff-science");
    await go(colleague, "/staff-hub");
    await go(page, "/staff-hub");
    const subject = "Lunch gate coverage on Thursday?";
    const dialog = await compose(page, /Grade 6 team/, "grade 6");
    await dialog.locator("summary").filter({ hasText: "6 people" }).click();
    await expect(dialog.getByText("Imran Siddiqui", { exact: true })).toBeVisible();
    const entry = box(page, "Message");
    await entry.fill(subject + "\nPlease take lunch duty. @Imr");
    await expect(dialog.getByRole("button", { name: /Imran/ })).toBeVisible();
    await entry.press("Enter");
    await expect(
      dialog.getByRole("button", { name: "Remove mention of Imran Siddiqui" }),
    ).toBeVisible();
    await expect(box(page, "Topic title (optional)")).toHaveAttribute("placeholder", subject);
    const photo = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d");
      context?.fillText("Courtyard · Thursday lunch duty", 12, 30);
      return canvas.toDataURL("image/png").slice("data:image/png;base64,".length);
    });
    await dialog.locator("input[type=file][multiple]").setInputFiles({
      name: "duty.png",
      mimeType: "image/png",
      buffer: Buffer.from(photo, "base64"),
    });
    await box(page, "Caption or transcript for duty.png").fill("Lunch gate rota");
    await button(page, "Send").click();
    await expect(page.getByRole("heading", { name: subject })).toBeVisible();
    const link = new URL(page.url()).search;
    const reply = box(page, "Reply to " + subject);
    await reply.fill("Keep this until I check Friday.");
    await colleague.getByRole("button", { name: /^Alerts: / }).click();
    const alert = colleague
      .getByRole("listitem")
      .filter({ hasText: subject })
      .filter({ has: button(colleague, "Mark read") });
    await expect(alert).toHaveCount(1);
    await alert.getByRole("button", { name: /Grade 6 team · Lunch gate/ }).click();
    const image = button(colleague, "Preview duty.png");
    await image.click();
    await expect(
      colleague.getByRole("dialog").getByRole("img", { name: "Lunch gate rota" }),
    ).toHaveJSProperty("complete", true);
    await colleague.keyboard.press("Escape");
    await button(colleague, "React").click();
    await button(colleague, "React with 👍").click();
    await expect(button(page, "👍 · 1 reaction")).toBeVisible();
    const quote = "Please take lunch duty.";
    await colleague
      .locator("article p")
      .filter({ hasText: quote })
      .evaluate((p, passage) => {
        const node = p.firstChild;
        if (!node) throw new Error("Missing message");
        const offset = node.textContent?.indexOf(passage) ?? -1;
        const range = document.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + passage.length);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }, quote);
    await button(colleague, "Quote").click();
    await expect(colleague.getByText(quote, { exact: true })).toBeVisible();
    await box(colleague, "Reply to " + subject).fill("I can take Thursday.");
    await button(colleague, "Send").click();
    await expect(
      page.locator("article").getByText("I can take Thursday.", { exact: true }),
    ).toBeVisible();
    await button(page, "Jump to quote").click();
    await expect(page.locator("[data-seq][aria-current]")).toContainText("Please take lunch duty.");
    await expect(reply).toHaveValue("Keep this until I check Friday.");
    await button(page, "Back").first().click();
    await expect(page.locator("[data-seq][aria-current]")).toContainText("I can take Thursday.");
    await expect(reply).toHaveValue("Keep this until I check Friday.");
    await colleague.close();

    // School-wide administration is not a way into a private Grade 6 channel.
    await viewAs(page, principal);
    await go(page, "/staff-hub" + link);
    await expect(
      page.getByRole("alert").filter({ hasText: "conversation is unavailable" }),
    ).toBeVisible();
    await page.getByRole("searchbox", { name: "Search messages" }).fill(subject);
    await expect(page.getByRole("heading", { name: /Results for/ })).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: subject })).toHaveCount(0);
    await viewAs(page, parent);
    await go(page, "/staff-hub" + link);
    await expect(page.getByText("Staff Hub is for current staff.", { exact: false })).toBeVisible();
    await expect(button(page, "New message")).toHaveCount(0);
  });

  test("the principal posts a named lunch poll, votes from activity and resolves then reopens it", async ({
    page,
  }) => {
    await start(page, "staff-principal");
    await go(page, "/staff-hub");
    await compose(page, /All staff/, "All staff");
    const subject = "Choose a lunch meeting place";
    await box(page, "Topic title (optional)").fill(subject);
    await button(page, "Create a poll").click();
    const privacy = page.getByRole("checkbox", { name: "Anonymous results" });
    await expect(privacy).toBeChecked();
    await privacy.click();
    await expect(privacy).not.toBeChecked();
    await box(page, "Question").fill("Where should we meet?");
    await box(page, "Option 1").fill("South courtyard");
    await box(page, "Option 2").fill("Dining hall");
    await button(page, "Add poll").click();
    await button(page, "Send").click();
    await expect(page.getByRole("heading", { name: subject })).toBeVisible();
    const row = page.getByRole("article").filter({ hasText: "Where should we meet?" });
    await row.getByRole("button", { name: /Dining hall/ }).click();
    await row.getByRole("button", { name: "Vote", exact: true }).click();
    await expect(row.getByText(/Vote recorded/)).toBeVisible();
    await row.getByRole("button", { name: /South courtyard/ }).click();
    await row.getByRole("button", { name: "Change vote" }).click();
    await expect(row.getByRole("button", { name: /South courtyard.*1 vote$/ })).toBeVisible();
    await button(page, "Resolve for everyone in All staff").click();
    await button(page, "What was decided?").click();
    await box(page, "What was decided?").fill("Meet in the south courtyard.");
    await page.getByText(/^Choose the messages behind it/).click();
    await page.getByRole("checkbox", { name: /Where should we meet/ }).check();
    await page.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
    await page.getByText("Supporting messages (1)", { exact: true }).click();
    await page.getByRole("button", { name: /Message 1 · Where should we meet/ }).click();
    await expect(page.getByText("Where should we meet?", { exact: true }).first()).toBeVisible();
    await expect(button(page, "Reopen and reply")).toBeVisible();
    await expect(box(page, "Reply to " + subject)).toHaveCount(0);
    await button(page, "React").click();
    await button(page, "React with ✅").click();
    await expect(button(page, "✅ · 1 reaction")).toBeVisible();
    await page
      .getByRole("searchbox", { name: "Search messages" })
      .fill("Meet in the south courtyard");
    await page.getByRole("button", { name: /All staff · Choose a lunch meeting place/ }).click();
    await button(page, "Reopen and reply").click();
    await expect(box(page, "Reply to " + subject)).toBeFocused();
    await button(page, "Resolve for everyone in All staff").click();
    await button(page, "What was decided?").click();
    await box(page, "What was decided?").fill("Meet in the dining hall instead.");
    await page.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      page.getByText("Meet in the dining hall instead.", { exact: true }).first(),
    ).toBeVisible();
    // The note's dialog keeps keyboard focus until it has finished closing.
    await expect(button(page, "Edit what was decided")).toBeFocused();
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByRole("dialog", { name: "Search or jump to" });
    await expect(palette).toBeVisible();
    await palette.getByRole("combobox").fill("What did we decide about " + subject + "?");
    const result = palette.getByRole("option", { name: /Meet in the dining hall instead/ });
    await expect(result).toContainText("south courtyard");
    await expect(result).toContainText("Reopened");
    await expect(result).toContainText("Khadija");
    await palette
      .getByRole("option", { name: /Source.*Where should we meet/ })
      .click({ timeout: 8000 });
    await expect(palette).toBeHidden();
    await expect(page).toHaveURL(/staff-hub\?message=/);
    await expect(page.getByText("Where should we meet?", { exact: true }).first()).toBeVisible();
  });

  test("on an Arabic phone a teacher starts a named topic, finds it again and adds a reply by keyboard", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await start(page, "staff-english", "ar");
    await go(page, "/staff-hub");
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await button(page, "رسالة جديدة").press("Enter");
    await page.getByRole("searchbox", { name: "إلى", exact: true }).fill("grade 6");
    await page
      .getByRole("dialog")
      .getByRole("button", { name: /Grade 6 team/ })
      .press("Enter");
    const subject = "مناوبة الغداء يوم الأربعاء";
    await box(page, "عنوان الموضوع (اختياري)").fill(subject);
    await box(page, "الرسالة").fill("من يستطيع تغطية المناوبة؟");
    await button(page, "إرسال").press("Enter");
    await expect(page.getByRole("heading", { name: subject })).toBeVisible();
    const reply = box(page, "الرد على " + subject);
    const body = page.locator("article").getByText("من يستطيع تغطية المناوبة؟");
    const remove = button(page, "إزالة الاقتباس");
    await swipe(body, 10, 120);
    await swipe(body, 90);
    await expect(remove).toHaveCount(0);
    await swipe(body, -90);
    await expect(remove).toBeVisible();
    await expect(reply).toBeFocused();
    await remove.click();
    await reply.fill("سأغطي يوم الأحد.");
    await reply.press("Enter");
    await expect(page.locator("article").getByText("سأغطي يوم الأحد.")).toBeVisible();
    await button(page, "رجوع").click();
    await page.getByRole("searchbox", { name: "البحث في الرسائل" }).fill("تغطية المناوبة");
    await page.getByRole("button", { name: /Grade 6 team · مناوبة الغداء/ }).click();
    await expect(page.locator("[data-seq][aria-current]")).toContainText(
      "من يستطيع تغطية المناوبة؟",
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
});

test("a guardian pages through older conversations and messages without losing a reply", async ({
  page,
}) => {
  // Arrange enough generated history to cross both page boundaries. Use the
  // same authenticated school endpoints as a teacher, then switch to the parent.
  await start(page, "staff-math");
  const headers = { origin: new URL(page.url()).origin };
  const prefix = "Past assignment " + Date.now();
  const subject = prefix + " journal";
  const body = (number: number) => "Journal entry " + number;
  const open = async (name: string) => {
    const response = await page.request.post("/api/threads", {
      headers,
      data: {
        sectionId: "section-36",
        studentIds: ["student-demo-7"],
        subject: name,
        body: body(0),
      },
    });
    await expect(response).toBeOK();
    const [thread] = ThreadWithPeople.array().parse(await response.json());
    if (!thread) throw new Error("Expected a generated household conversation");
    return thread.id;
  };
  const id = await open(subject);
  for (let n = 1; n <= 100; n++) {
    const response = await page.request.post("/api/threads/" + id + "/messages", {
      headers,
      data: { body: body(n) },
    });
    await expect(response).toBeOK();
  }
  for (let n = 1; n <= 50; n++) await open(prefix + " part " + n);
  await viewAs(page, parent);
  await go(page, "/inbox");
  await page.getByRole("searchbox", { name: "Search messages" }).fill(prefix);
  const results = page.getByRole("link", { name: new RegExp(prefix) });
  const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
  await expect(results).toHaveCount(50);
  await click("Load older conversations");
  await expect(results).toHaveCount(51);
  const conversation = page.getByRole("link", { name: new RegExp(subject) });
  await expect(conversation).toContainText("101 messages");
  await conversation.click();
  const article = page.getByRole("article");
  const entries = article.getByText(/^Journal entry \d+$/);
  await expect(entries).toHaveCount(50);
  const latest = await entries.allTextContents();
  const reply = article.getByRole("textbox", { name: "Reply" });
  await reply.fill("I found the original entry.");
  await click("Older messages");
  await expect(entries).toHaveCount(50);
  const middle = await entries.allTextContents();
  await click("Older messages");
  await expect(entries).toHaveCount(1);
  const all = [...latest, ...middle, ...(await entries.allTextContents())];
  expect(all.toSorted()).toEqual(Array.from({ length: 101 }, (_, i) => body(i)).toSorted());
  await click("Newer messages");
  await expect(entries).toHaveText(middle);
  await click("Older messages");
  await click("Latest messages");
  await expect(entries).toHaveText(latest);
  await expect(reply).toHaveValue("I found the original entry.");
});

test("drill fixes: the principal changes and removes a drill, and renames and removes its kind (issue 542)", async ({
  page,
}) => {
  const run = Date.now();
  const kind = `Bus loading ${run}`;
  const renamed = `Bus boarding ${run}`;
  const driver = `Driver ${run}`;
  await start(page, "staff-principal");
  await go(page, "/drills");
  await page.getByRole("combobox", { name: "Kind" }).click();
  await page.getByRole("option", { name: "Another kind…" }).click();
  await page.getByLabel("Name of the new kind").fill(kind);
  await page.getByLabel("Start time").fill("08:00");
  await page.getByLabel("Run by").fill(driver);
  await page.getByLabel("Minutes it took").fill("7");
  await page.getByRole("button", { name: "Record", exact: true }).click();
  await expect(toast(page, `${kind} recorded`)).toBeVisible();
  const log = page.getByRole("region", { name: "All drills and training" });
  const entry = log.getByRole("listitem").filter({ hasText: driver });
  await expect(entry).toContainText("7 minutes");

  // Change: the same form, filled in; the log shows the new minutes.
  await entry.getByRole("button", { name: "Change", exact: true }).click();
  const change = page
    .locator("form")
    .filter({ has: page.getByRole("button", { name: "Save changes" }) });
  await change.getByLabel("Minutes it took").fill("9");
  await change.getByRole("button", { name: "Save changes" }).click();
  await expect(toast(page, "Changes saved")).toBeVisible();
  await expect(entry).toContainText("9 minutes");

  // Renaming the kind renames its past drills.
  const kinds = page.getByRole("region", { name: "Kinds of drill and training" });
  await kinds.getByRole("button", { name: `Rename ${kind}` }).click();
  await kinds.getByLabel(`New name for ${kind}`).fill(renamed);
  await kinds.getByRole("button", { name: "Save name" }).click();
  await expect(toast(page, `Renamed to ${renamed}`)).toBeVisible();
  await expect(kinds.getByRole("heading", { name: "Kinds of drill and training" })).toBeFocused();
  await expect(kinds.getByRole("button", { name: `Rename ${renamed}` })).toBeVisible();
  await expect(entry).toContainText(renamed);

  // Following the renamed result should focus this drill in the log.
  await go(page, "/");
  await openResult(page, "type:note " + renamed, new RegExp(renamed));
  await expect(entry.getByText(renamed, { exact: true })).toBeFocused();

  // Removing the kind takes it off the list; the drill keeps it.
  await kinds.getByRole("button", { name: `Remove ${renamed}` }).click();
  await expect(toast(page, `${renamed} removed from the list`)).toBeVisible();
  // Keyboard focus stays in the section, not back at the top of the page.
  await expect(kinds.getByRole("heading", { name: "Kinds of drill and training" })).toBeFocused();
  await expect(kinds.getByText(renamed)).toHaveCount(0);
  await expect(entry).toContainText(renamed);

  // Removing the drill, after confirming, takes it out of the log.
  await entry.getByRole("button", { name: "Remove", exact: true }).click();
  await entry.getByRole("button", { name: "Remove drill" }).click();
  await expect(toast(page, "Drill removed")).toBeVisible();
  await expect(entry).toHaveCount(0);
  await expect(log.getByRole("heading", { name: "All drills and training" })).toBeFocused();
});

test("exports: the principal downloads the class rosters and all school data, office can't (issue 595)", async ({
  page,
}) => {
  await start(page, "staff-principal");
  await go(page, "/exports");

  // Class rosters: the files download, and what they hold is listed.
  const rosters = page.getByRole("region", { name: "Class rosters (OneRoster)" });
  let downloading = page.waitForEvent("download");
  await rosters.getByRole("button", { name: "Download the files (.zip)" }).click();
  expect((await downloading).suggestedFilename()).toMatch(/^oneroster-\d{4}-\d{2}-\d{2}\.zip$/);
  const listed = rosters.getByRole("list", { name: "In the download" });
  const users = listed.getByRole("listitem").filter({ hasText: "users.csv" });
  await expect(users).toBeVisible();
  const rowsOf = async () => Number(/(\d+) rows?/.exec(await users.innerText())?.[1]);
  const withoutParents = await rowsOf();
  expect(withoutParents).toBeGreaterThan(0);

  // Parents are off unless a tool needs them; ticking the box adds them to the files.
  await rosters.getByRole("checkbox", { name: /^Parents/ }).check();
  downloading = page.waitForEvent("download");
  await rosters.getByRole("button", { name: "Download the files (.zip)" }).click();
  await downloading;
  await expect.poll(rowsOf).toBeGreaterThan(withoutParents);

  // All school data: private messages go in only with a written reason.
  const full = page.getByRole("region", { name: "All school data" });
  await full.getByRole("checkbox", { name: "Include private messages" }).check();
  await full.getByRole("button", { name: "Download all school data" }).click();
  await expect(full.getByText("Write a reason of at least 3 characters.")).toBeVisible();
  await expect(full.getByLabel("Why do you need the messages?")).toBeFocused();
  await full.getByLabel("Why do you need the messages?").fill("A records request from a lawyer");
  downloading = page.waitForEvent("download");
  await full.getByRole("button", { name: "Download all school data" }).click();
  const all = await downloading;
  expect(all.suggestedFilename()).toMatch(/^school-data-\d{4}-\d{2}-\d{2}\.zip$/);
  expect((await readFile(await all.path())).subarray(0, 2).toString()).toBe("PK");

  // Office: data leaves the school only through the principal.
  await viewAs(page, office);
  await go(page, "/exports");
  await expect(
    page.getByText("Only the principal can export data, because it leaves the school."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /^Download/ })).toHaveCount(0);
});

test("webhooks: the principal adds an address, keeps its secret, pauses, resumes and deletes it; office can't (issue 595)", async ({
  page,
}) => {
  const address = "https://hooks.example.com/journey-595";
  await start(page, "staff-principal");
  await go(page, "/webhooks");
  const add = page.getByRole("region", { name: "Add an address" });
  const where = page.getByRole("region", { name: "Where events go" });

  // An address on the school's own network is refused unless the box says it's meant.
  await add.getByLabel("Address (URL)").fill("http://192.168.1.10/hook");
  await add.getByRole("checkbox", { name: /^Student enrolled/ }).check();
  await add.getByRole("button", { name: "Add address" }).click();
  await expect(add.getByText(/^That address is on the school's own network\./)).toBeVisible();

  // A public address is added; its signing secret shows once.
  await add.getByLabel("Address (URL)").fill(address);
  await add.getByRole("button", { name: "Add address" }).click();
  await expect(page.getByText("Copy the signing secret now")).toBeVisible();
  await page.getByRole("button", { name: "I've copied it" }).click();
  await expect(page.getByText("Copy the signing secret now")).toHaveCount(0);
  const card = where.getByRole("article").filter({ hasText: "hooks.example.com" });
  await expect(card.getByText("Active")).toBeVisible();
  await expect(card.getByText(/Student enrolled.* · secret ends …\S{4}$/)).toBeVisible();

  // Pausing stops events and the test button; resuming brings both back.
  await card.getByRole("button", { name: "Pause" }).click();
  await expect(card.getByText("Paused")).toBeVisible();
  await expect(card.getByRole("button", { name: "Send a test event" })).toBeDisabled();
  await card.getByRole("button", { name: "Resume" }).click();
  await expect(card.getByText("Active")).toBeVisible();
  await expect(card.getByRole("button", { name: "Send a test event" })).toBeEnabled();

  // Deleting asks first; "Keep it" changes nothing.
  await card.getByRole("button", { name: "Delete" }).click();
  await card.getByRole("button", { name: "Keep it" }).click();
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: "Delete" }).click();
  await card.getByRole("button", { name: "Yes, delete it" }).click();
  await expect(where.getByRole("article").filter({ hasText: "hooks.example.com" })).toHaveCount(0);

  // Office: only the principal manages webhooks.
  await viewAs(page, office);
  await go(page, "/webhooks");
  await expect(page.getByText("Only the principal can manage webhooks.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Add address" })).toHaveCount(0);
});

test("syllabus and discussions: the teacher writes both, the student reads and replies, the parent reads the syllabus (issue 595)", async ({
  page,
}) => {
  const syllabus = "Journey: we cover fractions, then ratios.";
  const topic = "Journey: where do you use fractions?";
  const answer = "Journey: when I split a pizza with my brothers.";
  await start(page, "staff-math");

  // Teacher: writes the syllabus.
  await openClass(page, "Syllabus");
  await page.getByRole("button", { name: "Edit syllabus" }).click();
  const editor = page.getByRole("textbox", { name: "Syllabus" });
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type(syllabus);
  await page.getByRole("button", { name: "Save syllabus" }).click();
  await expect(page.getByRole("button", { name: "Edit syllabus" })).toBeVisible();
  await expect(page.getByRole("main").getByText(syllabus)).toBeVisible();

  // Teacher: starts a discussion for the class.
  await page.getByRole("link", { name: "Discussions", exact: true }).click();
  await settled(page);
  await page.getByRole("button", { name: "New discussion" }).click();
  await page.getByLabel("Title").fill(topic);
  await page.getByRole("textbox", { name: "Prompt" }).click();
  await page.keyboard.type("Give one example from home.");
  await page.getByRole("button", { name: "Post discussion" }).click();
  const listed = page.getByRole("main").getByRole("link", { name: new RegExp(topic) });
  await expect(listed).toContainText("0 replies");

  // Student: reads the syllabus, then answers the discussion.
  await viewAs(page, student);
  await go(page, "/units");
  await page.getByRole("main").getByRole("link", { name: course, exact: true }).click();
  await expect(page.getByRole("region", { name: "Syllabus" }).getByText(syllabus)).toBeVisible();
  await go(page, "/discussions");
  await page.getByRole("main").getByRole("link", { name: course, exact: true }).click();
  await page
    .getByRole("main")
    .getByRole("link", { name: new RegExp(topic) })
    .click();
  await page.getByRole("textbox", { name: "Your reply" }).click();
  await page.keyboard.type(answer);
  await page.getByRole("button", { name: "Post reply" }).click();
  await expect(page.getByRole("main").getByText(answer)).toBeVisible();
  await expect(page.getByRole("heading", { name: "1 reply" })).toBeVisible();

  // Parent: reads the same syllabus for their child.
  await viewAs(page, parent);
  await go(page, "/units?student=student-demo-7");
  await page.getByRole("main").getByRole("link", { name: course, exact: true }).click();
  await expect(page.getByRole("region", { name: "Syllabus" }).getByText(syllabus)).toBeVisible();

  // Teacher: sees the reply counted.
  await viewAs(page, teacher);
  await openClass(page, "Discussions");
  const counted = page.getByRole("main").getByRole("link", { name: new RegExp(topic) });
  await expect(counted).toContainText("1 reply");
  // The teacher is told in words that a student wrote the reply.
  await counted.click();
  await expect(page.getByRole("main").getByText(/·\s+Student/)).toBeVisible();

  // Teacher: answers the student's reply.
  const thanks = "Journey: a good example, thank you.";
  await page
    .getByRole("main")
    .getByRole("button", { name: /^Reply to / })
    .click();
  await page.getByRole("textbox", { name: /^Reply to / }).click();
  await page.keyboard.type(thanks);
  await page.getByRole("button", { name: "Post reply" }).first().click();
  await expect(page.getByRole("main").getByText(thanks)).toBeVisible();
  const discussion = new URL(page.url());

  // Office: reads the whole conversation, with nowhere to post (issue 875).
  await viewAs(page, office);
  const sectionId = discussion.pathname.split("/")[2];
  const open = discussion.searchParams.get("open");
  // On the class tab, and on the students' page if they open its address.
  for (const path of [
    discussion.pathname + discussion.search,
    `/discussions?class=${sectionId}&open=${open}`,
  ]) {
    await go(page, path);
    await expect(page.getByRole("main").getByText(answer)).toBeVisible();
    await expect(page.getByRole("main").getByText(thanks)).toBeVisible();
    await expect(page.getByRole("textbox", { name: /repl/i })).toHaveCount(0);
    await expect(page.getByRole("main").getByRole("button", { name: /repl/i })).toHaveCount(0);
  }
});

test("projects: a teacher adds one, comments and moves it; the principal sees the change; a parent can't open them (issue 595)", async ({
  page,
}) => {
  const title = "Journey: science fair tables";
  const note = "Journey: the hall is free on Friday.";
  await start(page, "staff-math");
  await go(page, "/projects");

  // Teacher: adds a project with no next step, so it starts as an idea, and comments on it.
  await page.getByRole("button", { name: "New project" }).click();
  const form = page.getByRole("dialog", { name: "New project" });
  await form.getByLabel("Title").fill(title);
  await form.getByRole("button", { name: "Add project" }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByText(/^Idea · Owner: /)).toBeVisible();
  await sheet.getByRole("textbox", { name: "Add a comment" }).fill(note);
  await sheet.getByRole("button", { name: "Post comment" }).click();
  await expect(sheet.getByText(note)).toBeVisible();
  await expect(sheet.getByRole("textbox", { name: "Add a comment" })).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);

  // Teacher: moves it to Doing from the card's menu, which asks for the next step.
  await page.getByRole("group", { name: "View" }).getByText("List", { exact: true }).click();
  await page.getByRole("button", { name: `Move ${title} to another stage` }).click();
  await page.getByRole("menuitem", { name: "Doing" }).click();
  await page.getByLabel("What's the next step?").fill("Book the hall");
  await page.getByRole("button", { name: "Move to Doing" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // The card itself, not the line about it under Recent changes.
  const card = page
    .getByRole("main")
    .getByRole("listitem")
    .filter({ has: page.getByRole("button", { name: title, exact: true }) });
  await expect(card).toContainText("Book the hall");

  // Principal: sees the move under Recent changes.
  await viewAs(page, principal);
  await go(page, "/projects");
  await expect(
    page
      .getByRole("region", { name: "Recent changes" })
      .getByText(new RegExp(`moved ${title} from Idea to Doing`)),
  ).toBeVisible();

  // Parent: projects are for staff only.
  await viewAs(page, parent);
  await go(page, "/projects");
  await expect(page.getByText("Projects are for school staff.")).toBeVisible();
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
    await expect(page.getByRole("region", { name: /^(Needs you|Coming up)/ })).toHaveCount(0);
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
for (const [language, viewer, title] of [
  ["en", "staff-office", "Keyboard shortcuts"],
  ["ar", "staff-billing", "اختصارات لوحة المفاتيح"],
] as const) {
  test(`palette shortcuts: help, home and disabling single keys (${language})`, async ({
    page,
  }) => {
    await start(page, viewer, language);
    const sheet = page.getByRole("dialog", { name: title });
    const home = async () => {
      if (language === "en") {
        await page.keyboard.press("g");
        await page.keyboard.press("h");
      } else {
        await page.evaluate(() => {
          for (const [key, code] of [
            ["ل", "KeyG"],
            ["ا", "KeyH"],
          ] as const)
            document.body.dispatchEvent(
              new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true }),
            );
        });
      }
    };
    const help = () =>
      language === "en"
        ? page.keyboard.press("?")
        : page.dispatchEvent("body", "keydown", { key: "؟", code: "Slash", shiftKey: true });
    await go(page, "/calendar");
    await home();
    await expect(page).toHaveURL(/\/$/);
    await go(page, "/calendar");
    await help();
    const toggle = sheet.getByRole("checkbox");
    await expect(toggle).toBeChecked();
    await toggle.focus();
    await page.keyboard.press("Space");
    await expect(toggle).not.toBeChecked();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await help();
    await home();
    await page.keyboard.press("ControlOrMeta+k");
    await expect(page.getByRole("dialog").getByRole("combobox")).toBeFocused();
    await expect(sheet).toBeHidden();
    await expect(page).toHaveURL(/\/calendar$/);
  });
}

for (const [viewer, action, path] of [
  ["staff-principal", "Give someone a role", "/permissions"],
  ["staff-office", "Arrange cover", "/cover"],
  ["guardian-demo-1", "New message", "/inbox?compose=true"],
  ["staff-assistant", "Take attendance", "/classes/section-36/attendance"],
  ["staff-math", "Open a gradebook", "/classes/section-36/grades"],
] as const) {
  test(`palette commands: ${viewer} chooses ${action}`, async ({ page }) => {
    await start(page, viewer);
    await page.keyboard.press("ControlOrMeta+k");
    const dialog = page.getByRole("dialog");
    if (viewer === "staff-assistant") {
      await expect(dialog.getByRole("option", { name: "Open a gradebook" })).toHaveCount(0);
    }
    await dialog.getByRole("option", { name: action, exact: true }).click();
    if (path.startsWith("/classes/")) {
      if (viewer === "staff-assistant") await expect(dialog.getByRole("option")).toHaveCount(1);
      await dialog.getByRole("option", { name: /Math 7/ }).click();
    }
    await expect(page).toHaveURL(path);
    await settled(page);
    if (viewer === "guardian-demo-1")
      await expect(page.getByRole("form", { name: action })).toBeVisible();
  });
}

test("palette commands: Arabic keywords match with harakat and either alef", async ({ page }) => {
  await start(page, "guardian-demo-1", "ar");
  await page.keyboard.press("ControlOrMeta+k");
  const dialog = page.getByRole("dialog");
  for (const query of ["إرسال", "ارسال", "إِرْسَال"]) {
    await dialog.getByRole("combobox").fill(query);
    await expect(dialog.getByRole("option", { name: "رسالة جديدة" })).toBeVisible();
  }
});

test("palette commands: step through students while grading", async ({ page }) => {
  await start(page, "staff-math");
  // On paper, so the whole class is there to step through.
  await openClass(page, "Assignments");
  const onPaper = { type: "Homework", handIn: "On paper in class" };
  await newAssignment(page, "Journey: step through students", onPaper);
  await expect(page.getByText(/^1 \/ \d+$/)).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("option", { name: /Save and next/ })).toBeVisible();
  await dialog.getByRole("option", { name: /Next student/ }).click();
  await expect(page.getByText(/^2 \/ \d+$/)).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await dialog.getByRole("option", { name: /Previous student/ }).click();
  await expect(page.getByText(/^1 \/ \d+$/)).toBeVisible();
  const score = page.getByRole("spinbutton", { name: "Score" });
  await score.fill("7");
  await page.keyboard.press("ControlOrMeta+k");
  await dialog.getByRole("option", { name: /Save and next/ }).click();
  await expect(page.getByText(/^2 \/ \d+$/)).toBeVisible();
  // Opened again, it starts on the first who still waits.
  await page.reload();
  await expect(page.getByText(/^2 \/ \d+$/)).toBeVisible();
  await page.getByRole("button", { name: "Previous student" }).click();
  await expect(score).toHaveValue("7");
});

test("palette commands: add an event from Calendar", async ({ page }) => {
  await start(page, "staff-math");
  await go(page, "/calendar");
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("option", { name: "Add event" }).click();
  await expect(page.getByRole("dialog", { name: "Add event" })).toBeVisible();
});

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
    const opener = page.getByRole("button", { name: palette });
    // The shortcut hint is hidden from the highlighted option's accessible name.
    const highlighted = () =>
      input.evaluate((el) => {
        const option = document.getElementById(el.getAttribute("aria-activedescendant") ?? "");
        const copy = option?.cloneNode(true);
        if (!(copy instanceof HTMLElement)) return undefined;
        for (const hidden of copy.querySelectorAll("[aria-hidden='true']")) hidden.remove();
        return copy.textContent;
      });

    await opener.focus();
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
    await expect(opener).toBeFocused();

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
    const count = language === "en" ? "1 result" : "نتيجة واحدة";
    await expect(page.getByRole("status").filter({ hasText: count })).toHaveAttribute(
      "aria-live",
      "polite",
    );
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

test("curriculum standards: the principal imports, updates and turns off sets, and a teacher is refused (issue 606)", async ({
  page,
}) => {
  const main = page.getByRole("main");
  const choose = (name: string, text: string) =>
    page
      .locator('input[type="file"]')
      .setInputFiles({ name, mimeType: "application/octet-stream", buffer: Buffer.from(text) });
  /** The number beside a kind of change in the preview. */
  const change = (kind: string) =>
    main
      .locator("dl > div")
      .filter({ has: page.getByText(kind, { exact: true }) })
      .locator("dd")
      .first();
  const card = (title: string) => main.getByRole("article", { name: title });
  const casePackage = (items: [id: string, text: string][], title: string, licence?: string) =>
    JSON.stringify({
      CFDocument: {
        identifier: "e2e-science",
        title,
        ...(licence && { licenseURI: { identifier: "licence", title: licence } }),
      },
      CFItems: items.map(([identifier, fullStatement]) => ({
        identifier,
        fullStatement,
        humanCodingScheme: `SC.${identifier}`,
        educationLevel: ["5"],
      })),
      CFAssociations: items.slice(1).map(([identifier]) => ({
        associationType: "isChildOf",
        originNodeURI: { identifier },
        destinationNodeURI: { identifier: items[0]?.[0] },
      })),
    });

  await start(page, "staff-principal");
  await page.getByRole("link", { name: "Curriculum standards" }).click();
  await settled(page);
  await expect(card("Mathematics (B.E.S.T.), sample")).toContainText("© Florida State University");

  // A link into the school's own network is refused, in words, and nothing is saved.
  await page.getByRole("button", { name: "Import standards" }).click();
  await expect(main.getByRole("heading", { name: "Import a new set" })).toBeFocused();
  await page.getByLabel("CASE link").fill("http://169.254.169.254/latest/meta-data/");
  await page.getByRole("button", { name: "Check this link" }).click();
  await expect(main.getByText("That link points to a private network.")).toBeVisible();

  // A file over the standards limit is refused before it is sent, and says what to do instead.
  await choose("everything.json", "x".repeat(15 * 1024 * 1024 + 1));
  await expect(
    main.getByText("This file is over 15 MB. For a spreadsheet, split it into smaller sets."),
  ).toBeVisible();

  // A CASE file: preview, save.
  await choose(
    "science.json",
    casePackage(
      [
        ["1", "Life science"],
        ["2", "Name the parts of a plant."],
        ["3", "Describe a food chain."],
      ],
      "Science draft",
      "Free to copy",
    ),
  );
  await expect(main.getByRole("heading", { name: "Check before you save" })).toBeFocused();
  await expect(change("Added")).toHaveText("3");
  await main.getByText("Added (3)").click();
  await expect(main.getByText("Name the parts of a plant.")).toBeVisible();
  // Each new standard says where it goes.
  await expect(main.getByText(/^Parent: .*SC\.1/)).toHaveCount(2);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(toast(page, "Science draft is saved")).toBeVisible();
  await expect(card("Science draft")).toContainText("3 standards");
  await expect(page.getByRole("button", { name: "Import standards" })).toBeFocused();

  // A newer file for the set: a new name, no licence, one standard reworded, one new, one gone.
  await card("Science draft").getByRole("button", { name: "Update" }).click();
  await choose(
    "science.json",
    casePackage(
      [
        ["1", "Life science"],
        ["2", "Label the parts of a plant."],
        ["4", "Explain photosynthesis."],
      ],
      "Science journey",
    ),
  );
  await expect(main.getByText("This updates Science draft.")).toBeVisible();
  await expect(
    main.getByText(/^Name: .*Science journey.* \(before: .*Science draft.*\)$/),
  ).toBeVisible();
  await expect(
    main.getByText(/^Licence or copyright notice: none \(before: .*Free to copy.*\)$/),
  ).toBeVisible();
  await expect(change("Added")).toHaveText("1");
  await expect(change("Reworded or changed")).toHaveText("1");
  await expect(change("Retired")).toHaveText("1");
  await main.getByText("Reworded or changed (1)").click();
  await expect(main.getByText("Before: Name the parts of a plant.")).toBeVisible();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(card("Science journey")).toContainText("1 retired");

  // The answer to a save is lost: the set is in the list, and saving it again is refused.
  const fiqh = "id,code,text,subject,grade,parent_code\n,F,Purity,Fiqh,5,\n";
  const back = page.getByRole("button", { name: "Back", exact: true });
  await page.getByRole("button", { name: "Import standards" }).click();
  await choose("Fiqh journey.csv", fiqh);
  await page.getByRole("button", { name: "Check this file" }).click();
  await page.route("**/rpc/standards/import", async (route) => {
    await route.fetch();
    await route.abort();
  });
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(main.getByRole("alert")).toBeVisible();
  await page.unroute("**/rpc/standards/import");
  await back.click();
  await back.click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(card("Fiqh journey")).toBeVisible();
  await page.getByRole("button", { name: "Import standards" }).click();
  await choose("Fiqh journey.csv", fiqh);
  await page.getByRole("button", { name: "Check this file" }).click();
  await expect(main.getByText(/already has a set called .*Fiqh journey/)).toBeVisible();
  await back.click();
  await page.getByRole("button", { name: "Cancel" }).click();

  // The school's own spreadsheet: a wrong row is named, then the fixed file saves.
  await page.getByRole("button", { name: "Import standards" }).click();
  const head = "id,code,text,subject,grade,parent_code";
  await choose("Quran journey.csv", `${head}\n,Q,Reading,Quran,5,\n,Q.1,Recite,Quran,5,Z\n`);
  await expect(page.getByLabel("Name of the set")).toHaveValue("Quran journey");
  await page.getByRole("button", { name: "Check this file" }).click();
  await expect(main.getByText(/Row 3:.*its parent .*Z.* isn't in the file\./)).toBeVisible();
  // Keyboard users stay on the button they pressed.
  await expect(page.getByRole("button", { name: "Check this file" })).toBeFocused();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await choose("Quran journey.csv", `${head}\n,Q,Reading,Quran,5,\n,Q.1,Recite,Quran,5,Q\n`);
  await page.getByRole("button", { name: "Check this file" }).click();
  await expect(change("Added")).toHaveText("2");
  await page.getByRole("button", { name: "Save", exact: true }).click();

  // The download has the IDs filled in, and updating from it matches every row.
  await expect(main.getByText("Keep the spreadsheet with its IDs")).toBeVisible();
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    card("Quran journey").getByRole("button", { name: "Download spreadsheet" }).click(),
  ]);
  const filled = await readFile(await file.path(), "utf8");
  await card("Quran journey").getByRole("button", { name: "Update" }).click();
  await choose("Quran journey.csv", filled);
  await page.getByRole("button", { name: "Check this file" }).click();
  await expect(main.getByText("Nothing to save.")).toBeVisible();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await choose(
    "Quran journey.csv",
    // Q.1 is reworded, moves to grade 4 and leaves its parent, Q.
    filled.replace(/"Recite","Quran","5","Q"/, '"Recite from memory","Quran","4",""'),
  );
  await page.getByRole("button", { name: "Check this file" }).click();
  await expect(change("Reworded or changed")).toHaveText("1");
  await expect(change("Added")).toHaveText("0");
  await main.getByText("Reworded or changed (1)").click();
  await expect(main.getByText(/^Grades: .*Grade 4.* \(before: .*Grade 5.*\)$/)).toBeVisible();
  await expect(main.getByText(/^Parent: none \(before: .*Q.*\)$/)).toBeVisible();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(toast(page, "Quran journey is saved")).toBeVisible();

  // Off, and still off after a reload.
  const quran = card("Quran journey");
  await quran.getByRole("button", { name: "Turn off" }).click();
  await expect(quran.getByRole("button", { name: "Turn on" })).toBeVisible();
  await page.reload();
  await settled(page);
  await expect(quran.getByText("Off", { exact: true })).toBeVisible();

  // A teacher has no menu entry, and the page turns them away.
  await viewAs(page, teacher);
  await expect(page.getByRole("link", { name: "Curriculum standards" })).toHaveCount(0);
  await go(page, "/standards");
  await expect(
    main.getByText("Only staff who manage curriculum standards can open this page."),
  ).toBeVisible();
  await expect(main.getByText("Science journey")).toHaveCount(0);
});
