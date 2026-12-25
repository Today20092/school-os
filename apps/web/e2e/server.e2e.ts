import { expect, test, type Browser, type Page } from "@playwright/test";

// The real stack (the `server` project in playwright.config.ts): the production build, apps/server and PostgreSQL seeded
// with the fake school. Each change is checked after a full reload, so it came back from the database.
const TEACHER = "staff-math"; // Sara Mansour, teaches Math 7
const STUDENT = "student-demo-7"; // Abdur-Rahman, in Math 7
const OTHER_STUDENT = "student-demo-k5"; // not in Math 7
const SECTION = "section-36"; // Math 7
const ASSIGNMENT = `${SECTION}-item-1`;
const STUDENT_NAME = "Abdur-Rahman Haddad-Al-Rashidi";

// A signed-out page asks the server who is signed in and gets 401; the browser logs that response.
const SIGNED_OUT_401 = /Failed to load resource: the server responded with a status of 401/;

const origin = () => new URL(test.info().project.use.baseURL ?? "").origin;

/** Collects console errors and uncaught page errors; the test fails if any is left unexpected. */
function watch(page: Page, allowed: RegExp[] = []) {
  const problems: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" && !allowed.some((a) => a.test(message.text())))
      problems.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
  return problems;
}

/** Signs in through the development picker, as View as does; the cookie lands in the page's context. */
async function signIn(page: Page, personId: string) {
  const res = await page.request.post("/auth/dev/sign-in", {
    data: { personId },
    headers: { origin: origin() },
  });
  expect(res.status(), await res.text()).toBe(200);
}

/** A fresh browser context signed in as someone, with its problems watched. */
async function personPage(browser: Browser, personId: string) {
  const page = await browser.newPage();
  const problems = watch(page);
  await signIn(page, personId);
  return { page, problems };
}

let problems: string[] = [];
let allowed: RegExp[] = [];
test.beforeEach(({ page }) => {
  allowed = [];
  problems = watch(page, allowed);
});
test.afterEach(() => {
  expect(problems).toEqual([]);
});

test("dev sign-in sets a session that survives a full reload", async ({ page, context }) => {
  await signIn(page, TEACHER);
  await page.goto("/");
  const account = page
    .locator('[data-slot="sidebar-footer"]')
    .getByRole("button", { name: /Sara Mansour/ });
  await expect(account).toBeVisible();
  await page.reload();
  await expect(account).toBeVisible();
  expect((await context.cookies()).some((c) => c.httpOnly && c.value)).toBe(true);
});

test("attendance is saved and comes back after a reload", async ({ page }) => {
  await signIn(page, TEACHER);
  await page.goto(`/classes/${SECTION}/attendance`);
  await expect(page.getByRole("heading", { name: "Today's attendance" })).toBeVisible();
  const row = page.getByRole("group", { name: STUDENT_NAME });
  // Whatever an earlier save left, pick a mark that changes it.
  const absent = row.getByRole("button", { name: "Absent" });
  const mark = (await absent.getAttribute("aria-pressed")) === "true" ? "Late" : "Absent";
  await row.getByRole("button", { name: mark }).click();
  await page.getByRole("button", { name: /^Save/ }).click();
  await expect(
    page.getByRole("region", { name: "Notifications" }).getByText("Attendance saved"),
  ).toBeVisible();

  await page.reload();
  await expect(page.getByText(/Already taken today/)).toBeVisible();
  await expect(
    page.getByRole("group", { name: STUDENT_NAME }).getByRole("button", { name: mark }),
  ).toHaveAttribute("aria-pressed", "true");
});

test("a grade is saved and comes back after a reload", async ({ page }) => {
  await signIn(page, TEACHER);
  const open = async () => {
    await page.goto(`/classes/${SECTION}/assignments/${ASSIGNMENT}`);
    await page.getByRole("button", { name: "Haddad-Al-Rashidi, Abdur-Rahman" }).click();
    return page.getByRole("form", { name: STUDENT_NAME }).getByLabel("Score");
  };
  const score = await open();
  const value = (await score.inputValue()) === "7" ? "8" : "7";
  await score.fill(value);
  const saved = page.waitForResponse((r) => r.url().includes("/rpc/assignments/grade"));
  await page.getByRole("button", { name: "Save and next" }).click();
  expect((await saved).ok()).toBe(true);

  await page.reload();
  await expect(await open()).toHaveValue(value);
});

test("a message is sent and comes back after a reload", async ({ page }) => {
  await signIn(page, TEACHER);
  await page.goto("/inbox?compose=true");
  const compose = page.getByRole("form", { name: "New message" });
  await compose.getByRole("combobox", { name: "Class" }).click();
  await page.getByRole("option", { name: "Math 7" }).click();
  await compose.getByRole("checkbox", { name: /Abdur-Rahman/ }).check();
  const body = `Real-server check ${Date.now()}: please bring the signed form.`;
  await compose.getByLabel("Subject").fill("Signed form");
  await compose.getByLabel("Message").fill(body);
  await compose.getByRole("button", { name: "Send" }).click();
  await expect(
    page.getByRole("region", { name: "Notifications" }).getByText("Sent in 1 conversation"),
  ).toBeVisible();
  await expect(page).toHaveURL(/[?&]c=/);

  await page.reload();
  // Both the thread list's preview and the open conversation show it.
  await expect(page.getByText(body).first()).toBeVisible();
});

test("an uploaded attachment downloads back only for people allowed to see it", async ({
  page,
  browser,
  playwright,
}) => {
  const content = `Fraction answers ${Date.now()}\n1/2 + 1/4 = 3/4\n`;
  await signIn(page, STUDENT);
  await page.goto(`/work/${ASSIGNMENT}`);
  await page.locator("input[type=file]").setInputFiles({
    name: "answers.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(content),
  });
  await expect(page.getByRole("button", { name: "Remove answers.txt" })).toBeVisible();
  await page.getByRole("button", { name: /^Turn in/ }).click();
  await expect(page.getByText("Turned in")).toBeVisible();

  // The teacher finds the file on the grading screen and downloads the same bytes.
  const teacher = await personPage(browser, TEACHER);
  await teacher.page.goto(`/classes/${SECTION}/assignments/${ASSIGNMENT}`);
  await teacher.page.getByRole("button", { name: "Haddad-Al-Rashidi, Abdur-Rahman" }).click();
  const href = await teacher.page
    .getByRole("link", { name: "answers.txt" })
    .last()
    .getAttribute("href");
  expect(href).toMatch(/^\/files\//);
  const download = await teacher.page.request.get(href ?? "");
  expect(download.status()).toBe(200);
  expect(download.headers()["content-disposition"]).toBe("attachment");
  expect(await download.text()).toBe(content);
  expect(teacher.problems).toEqual([]);
  await teacher.page.close();

  // A student outside the class gets the same answer as for a missing file; nobody signed in gets 401.
  const other = await personPage(browser, OTHER_STUDENT);
  expect((await other.page.request.get(href ?? "")).status()).toBe(404);
  await other.page.close();
  const anonymous = await playwright.request.newContext({ baseURL: origin() });
  expect((await anonymous.get(href ?? "")).status()).toBe(401);
  await anonymous.dispose();
});

test("a calendar feed link serves a valid iCalendar file", async ({ page, playwright }) => {
  await signIn(page, TEACHER);
  await page.goto("/calendar");
  await page.getByRole("button", { name: "Get feed link" }).click();
  const link = page.getByRole("textbox", { name: "Feed link" });
  await expect(link).toHaveValue(/\/calendar\/feed\/[^/]+\.ics$/);
  const url = await link.inputValue();

  // A calendar app fetches it without the cookie: the token in the link is the key.
  const app = await playwright.request.newContext();
  const res = await app.get(url);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("text/calendar");
  const ics = (await res.text()).replace(/\r\n[ \t]/g, ""); // unfold long lines
  const lines = ics.split("\r\n");
  expect(lines[0]).toBe("BEGIN:VCALENDAR");
  expect(lines).toContain("VERSION:2.0");
  expect(lines.filter(Boolean).at(-1)).toBe("END:VCALENDAR");
  const events = ics.split("BEGIN:VEVENT").slice(1);
  expect(events.length).toBeGreaterThan(0);
  for (const event of events) {
    expect(event).toMatch(/\r\nUID:.+/);
    expect(event).toMatch(/\r\nDTSTART[;:].+/);
    expect(event).toMatch(/\r\nSUMMARY:.+/);
    expect(event).toContain("END:VEVENT");
  }
  // A made-up token is refused.
  expect((await app.get(url.replace(/[^/]+\.ics$/, "not-a-token.ics"))).status()).toBe(404);
  await app.dispose();
});

test("signing out clears the session and refuses later API calls", async ({ page }) => {
  // After sign-out the app asks who is signed in and is told 401: expected here.
  allowed.push(SIGNED_OUT_401);
  await signIn(page, TEACHER);
  await page.goto("/");
  await page
    .locator('[data-slot="sidebar-footer"]')
    .getByRole("button", { name: /Sara Mansour/ })
    .click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in", level: 1 })).toBeVisible();

  await page.reload();
  await expect(page.getByRole("heading", { name: "Sign in", level: 1 })).toBeVisible();
  const me = await page.request.post("/rpc/core/me", {
    data: { json: {} },
    headers: { origin: origin() },
  });
  expect(me.status()).toBe(401);
  expect((await page.request.get(`/files/anything`)).status()).toBe(401);
});

test("the principal makes a role, gives it for one class, and that person sees only that class (issue 381)", async ({
  page,
  browser,
}) => {
  await signIn(page, "staff-principal");
  await page.goto("/permissions");

  await page.getByRole("button", { name: "New role" }).click();
  const editor = page.getByRole("dialog", { name: "New role" });
  await editor.getByLabel("Role name").fill("Class helper");
  // Changing grades needs the work and the class list, so those tick themselves.
  await editor.getByLabel("Set work and change grades").check();
  await expect(editor.getByLabel("See students' work and grades")).toBeChecked();
  await expect(editor.getByLabel("See class lists and student records")).toBeChecked();
  await expect(editor.getByText("This goes past the usual privacy limits")).toBeVisible();
  await editor.getByLabel("See students' work and grades").uncheck();
  await expect(editor.getByLabel("Set work and change grades")).not.toBeChecked();
  await expect(editor.getByText("This goes past the usual privacy limits")).toHaveCount(0);
  await editor.getByLabel("Take attendance").check();
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editor).toHaveCount(0);

  await page.getByRole("button", { name: "Give a role to Yusuf Nasser" }).click();
  const giving = page.getByRole("dialog", { name: "Give a role to Yusuf Nasser" });
  await giving.getByRole("combobox", { name: "Role" }).click();
  await page.getByRole("option", { name: "Class helper" }).click();
  await giving.getByLabel("Some classes").check();
  await giving.getByRole("button", { name: "Give a role" }).click();
  await expect(giving.getByText("Choose at least one class.")).toBeVisible();
  await giving.getByLabel("Math 7").check();
  await giving.getByRole("button", { name: "Give a role" }).click();
  await expect(giving).toHaveCount(0);

  await page.reload();
  const card = page.getByRole("region", { name: "Yusuf Nasser" });
  await expect(card.getByText("Math 7", { exact: true })).toBeVisible();
  await card.getByText("What Yusuf Nasser can do").click();
  await expect(card.getByText("Class helper: Math 7").first()).toBeVisible();

  const helper = await personPage(browser, "staff-new");
  await helper.page.goto("/classes");
  await expect(helper.page.getByRole("main").getByText("Math 7")).toBeVisible();
  await expect(helper.page.getByRole("main").getByText("Science 7")).toHaveCount(0);
  expect(helper.problems).toEqual([]);
  await helper.page.close();

  // Leaves the school as it was, so this can run again.
  await card.getByRole("button", { name: "Change Class helper for Yusuf Nasser" }).click();
  await page.getByRole("button", { name: "Take this role away" }).click();
  await expect(card.getByText("No role yet: sees nothing")).toBeVisible();
  await page.getByRole("button", { name: "Edit Class helper" }).click();
  await page.getByRole("button", { name: "Delete role" }).click();
  await expect(page.getByRole("button", { name: "Edit Class helper" })).toHaveCount(0);
});

test("a role given to all teachers shows why each has it, and goes with the group (issue 382)", async ({
  page,
  browser,
}) => {
  await signIn(page, "staff-principal");
  await page.goto("/permissions");
  await page.getByRole("button", { name: "New group" }).click();
  const dialog = page.getByRole("dialog", { name: "New group" });
  await dialog.getByLabel("Group name").fill("Notice readers");
  await dialog.getByLabel("All teachers").check();
  await dialog.getByRole("checkbox", { name: "Billing" }).check();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);

  await page.reload();
  await page.getByText("What Sara Mansour can do").click();
  await expect(
    page
      .getByRole("group")
      .filter({ hasText: "What Sara Mansour can do" })
      .getByText("Billing: the whole school (from the group Notice readers)"),
  ).toBeVisible();

  // The teacher keeps their own home and messages next to the extra role.
  const teacher = await personPage(browser, TEACHER);
  await teacher.page.goto("/");
  await expect(teacher.page.getByRole("link", { name: "Messages" }).first()).toBeVisible();
  expect(teacher.problems).toEqual([]);
  await teacher.page.close();

  await page.getByRole("button", { name: "Edit Notice readers" }).click();
  await page.getByRole("button", { name: "Delete group" }).click();
  await expect(page.getByText("What Sara Mansour can do")).toHaveCount(0);
});

test("a teaching assistant takes attendance in their class and gets no grades or other classes (issue 383)", async ({
  page,
}) => {
  await signIn(page, "staff-assistant");
  await page.goto("/");
  const main = page.getByRole("main");
  await expect(main.getByRole("link", { name: "Math 7", exact: true })).toBeVisible();
  await expect(main.getByText("Billing stays in your current tool for now")).toHaveCount(0);
  const nav = page.locator('[data-sidebar="sidebar"], [data-slot="sidebar"]').first();
  await expect(nav.getByRole("link", { name: "Classes" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Messages" })).toHaveCount(0);

  // Without grades, the class opens on its people.
  await main.getByRole("link", { name: "Math 7", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/classes/${SECTION}/people`));
  const tabs = main.getByRole("navigation", { name: /Math 7/ });
  await expect(tabs.getByRole("link", { name: "Attendance" })).toBeVisible();
  await expect(tabs.getByRole("link", { name: "Gradebook" })).toHaveCount(0);

  await tabs.getByRole("link", { name: "Attendance" }).click();
  const row = page.getByRole("group", { name: STUDENT_NAME });
  const absent = row.getByRole("button", { name: "Absent" });
  const mark = (await absent.getAttribute("aria-pressed")) === "true" ? "Late" : "Absent";
  await row.getByRole("button", { name: mark }).click();
  await page.getByRole("button", { name: /^Save/ }).click();
  await expect(
    page.getByRole("region", { name: "Notifications" }).getByText("Attendance saved"),
  ).toBeVisible();

  await page.goto(`/classes/${SECTION}/assignments`);
  await expect(main.getByText(/turned in/i).first()).toBeVisible();
  await expect(main.getByRole("button")).toHaveCount(0);
  for (const path of ["grades", "assignments/" + ASSIGNMENT]) {
    await page.goto(`/classes/${SECTION}/${path}`);
    await expect(main.getByText("Your role doesn't include this part of the class.")).toBeVisible();
  }
  // Opening another class asks for its roster, which the server refuses.
  allowed.push(/Failed to load resource: the server responded with a status of 403/);
  await page.goto("/classes/section-37/attendance");
  await expect(main.getByRole("heading", { name: "Class not found" })).toBeVisible();
});

// A notice email links to one conversation (issue 790). Signing in again keeps it.
test("signing in from a conversation link asks to come back to that conversation", async ({
  page,
}) => {
  allowed.push(SIGNED_OUT_401);
  await page.goto("/inbox?c=thread-journey&error=INVALID_TOKEN");
  await page.getByLabel("Email address").fill("nobody@example.test");
  const sent = page.waitForRequest("**/auth/sign-in/magic-link");
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  expect((await sent).postDataJSON()).toMatchObject({ callbackURL: "/inbox?c=thread-journey" });
  await expect(page.getByText("Check your email")).toBeVisible();
});
