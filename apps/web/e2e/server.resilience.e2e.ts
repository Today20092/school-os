import { expect, test, type Page, type Request } from "@playwright/test";

// The production-hardening mechanisms (issues 219–223) on the real stack (the `server` project in playwright.config.ts):
// the offline queue, drafts, session expiry, error states and double-submit safety. The browser's calls
// go over the network here, so Playwright can cut the connection or answer in the server's place.
// Runs after server.e2e.ts and changes other records than it does.
const TEACHER = "staff-math"; // Sara Mansour, teaches Math 7
const OTHER_TEACHER = "staff-homeroom-2";
const SECTION = "section-36"; // Math 7
const NOT_SENT = "Not sent yet — saved on this device";

/** Signs in through the development picker, as View as does; the cookie lands in the page's context. */
async function signIn(page: Page, personId: string) {
  const origin = new URL(test.info().project.use.baseURL ?? "").origin;
  const res = await page.request.post("/auth/dev/sign-in", {
    data: { personId },
    headers: { origin },
  });
  expect(res.status(), await res.text()).toBe(200);
}

/** The calls this page makes from now on to one procedure, such as "messaging/send". */
function rpcCalls(page: Page, procedure: string) {
  const calls: Request[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === `/rpc/${procedure}`) calls.push(r);
  });
  return calls;
}

test("Staff Hub cancels offline replies and retries a lost receipt without duplicating the message", async ({
  page,
  context,
}) => {
  await signIn(page, TEACHER);
  await page.goto("/staff-hub?topic=demo-cover");
  const reply = page.getByRole("textbox", { name: "Reply to Lunch duty" });
  const send = page.getByRole("button", { name: "Send", exact: true });
  const outbox = page.getByRole("button", { name: "Outbox (1)", exact: true });
  const modal = page.getByRole("dialog", { name: "Pending and scheduled" });
  const article = page.locator("article");
  const posts = rpcCalls(page, "staffHub/send");
  await reply.fill("Cancel this before reconnecting.");
  await context.setOffline(true);
  await send.click();
  await expect(reply).toHaveValue("");
  await outbox.click();
  await expect(modal).toContainText("Cancel this before reconnecting.");
  await modal.getByRole("button", { name: "Cancel retry" }).click();
  await expect(modal).not.toContainText("Cancel this before reconnecting.");
  await page.keyboard.press("Escape");
  await context.setOffline(false);
  await expect(outbox).toHaveCount(0);
  await expect(article.filter({ hasText: "Cancel this before reconnecting." })).toHaveCount(0);

  const accepted = "Only one teacher is needed at the west gate.";
  const before = posts.length;
  let acceptedStatus = 0;
  await page.route(
    "**/rpc/staffHub/send",
    async (route) => {
      const response = await route.fetch();
      acceptedStatus = response.status();
      await route.abort("connectionreset");
    },
    { times: 1 },
  );
  await reply.fill(accepted);
  await send.click();
  await expect(reply).toHaveValue("");
  await expect(outbox).toBeVisible();
  expect(acceptedStatus).toBe(200);
  await outbox.click();
  await expect(modal).toContainText(accepted);
  await modal.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(outbox).toHaveCount(0, { timeout: 20_000 });
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(article.filter({ hasText: accepted })).toHaveCount(1);
  await expect(article.filter({ hasText: "Cancel this before reconnecting." })).toHaveCount(0);
  const attempts = posts.slice(before);
  expect(attempts).toHaveLength(2);
  const keys = attempts.map((r) => r.headers()["idempotency-key"]);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
});

test("a delayed send receipt clears only the submitted draft after a topic switch", async ({
  page,
}) => {
  await signIn(page, TEACHER);
  await page.goto("/staff-hub?topic=demo-cover");
  const reply = page.getByRole("textbox", { name: "Reply to Lunch duty" });
  const send = page.getByRole("button", { name: "Send", exact: true });
  // The side list unfolds one channel, so switching goes through the channel; the page never reloads.
  const places = page.getByRole("navigation", { name: "Staff Hub places" });
  const switchTo = async (channel: string, title: string) => {
    await places.getByRole("button", { name: new RegExp(`^${channel}`) }).click();
    await places
      .getByRole("list", { name: `Open in ${channel}` })
      .getByRole("button", { name: new RegExp(`^${title}`) })
      .click();
  };
  const holdReceipt = async (body: string) => {
    let deliver = () => {};
    const gate = new Promise<void>((resolve) => {
      deliver = resolve;
    });
    await page.route(
      "**/rpc/staffHub/send",
      async (route) => {
        const response = await route.fetch();
        await gate;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    await reply.fill(body);
    await send.click();
    await switchTo("All staff", "Library returns");
    await expect(page.getByRole("heading", { name: "Library returns" })).toBeVisible();
    return async () => {
      const received = page.waitForResponse((r) => r.url().endsWith("/staffHub/send") && r.ok());
      deliver();
      await received;
      await expect(page.getByRole("button", { name: "Outbox (1)" })).toHaveCount(0);
    };
  };
  const first = "Confirm the east entrance.";
  const release = await holdReceipt(first);
  await release();
  await switchTo("Grade 6 team", "Lunch duty");
  await expect(page.locator("article").filter({ hasText: first })).toHaveCount(1);
  await expect(reply).toHaveValue("");
  const late = await holdReceipt("I can cover the west entrance.");
  await switchTo("Grade 6 team", "Lunch duty");
  const next = "New draft while waiting on the previous one.";
  await reply.fill(next);
  await late();
  await expect(reply).toHaveValue(next);
  await page.reload();
  await expect(reply).toHaveValue(next);
  await send.click();
  await expect(page.locator("article").filter({ hasText: next })).toHaveCount(1);
  await expect(reply).toHaveValue("");
});

test("Staff Hub asks before overwriting another tab's draft and forgets it at sign-out", async ({
  page,
  context,
}) => {
  await signIn(page, TEACHER);
  const url = "/staff-hub?topic=demo-cover";
  const tab = await context.newPage();
  await Promise.all([page.goto(url), tab.goto(url)]);
  const reply = (screen: Page) => screen.getByRole("textbox", { name: "Reply to Lunch duty" });
  await expect(reply(tab)).toBeVisible();
  await reply(page).fill("Watch the north gate.");
  await expect(tab.getByText("Another tab changed this draft.")).toBeVisible();
  await reply(tab).fill("Watch the east gate.");
  await expect(tab.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  await tab.getByRole("button", { name: "Use the other version" }).click();
  await expect(reply(tab)).toHaveValue("Watch the north gate.");
  await reply(tab).fill("Watch the garden.");
  await page.getByRole("button", { name: "Keep this version" }).click();
  await tab.close();
  await page.reload();
  await expect(reply(page)).toHaveValue("Watch the north gate.");
  await page
    .getByRole("button", { name: /Sara Mansour/ })
    .filter({ hasNot: page.locator("bdi") })
    .first()
    .click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(
    "Watch the north gate.",
  );
  await signIn(page, TEACHER);
  await page.goto(url);
  await expect(reply(page)).toHaveValue("");
});

test("a change made offline waits on the device and is sent once when the connection returns", async ({
  page,
  context,
}) => {
  await signIn(page, TEACHER);
  await page.goto(`/classes/${SECTION}/attendance`);
  const save = page.getByRole("button", { name: /^Save:/ });
  await expect(save).toBeVisible();
  const takes = rpcCalls(page, "attendance/take");
  // The last student, so server.e2e.ts's mark on the first stays as it was.
  const excused = page.getByRole("button", { name: "Excused" }).last();
  await excused.click();
  await expect(excused).toHaveAttribute("aria-pressed", "true");

  await context.setOffline(true);
  await save.click();
  await expect(page.getByText(NOT_SENT)).toBeVisible();
  await expect(page.getByText(/^1 change will be sent/)).toBeVisible();
  // The screen keeps showing the change while it waits.
  await expect(excused).toHaveAttribute("aria-pressed", "true");

  await context.setOffline(false);
  await expect(page.getByText(NOT_SENT)).toBeHidden();
  const answers = await Promise.all(takes.map((r) => r.response()));
  expect(answers.filter((a) => a?.ok())).toHaveLength(1);
  // Every attempt, offline or not, carried the same key, so the server could never save it twice.
  const keys = new Set(takes.map((r) => r.headers()["idempotency-key"]));
  expect([...keys]).toEqual([expect.stringMatching(/^[\da-f-]{36}$/)]);

  // The server has it: a fresh load shows the saved mark.
  await page.reload();
  await expect(page.getByRole("button", { name: "Excused" }).last()).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("a draft survives a reload and never shows to the next person on the device", async ({
  page,
}) => {
  const subject = `Draft ${Date.now()}`;
  const field = page.getByLabel("Subject");
  const compose = async (personId: string) => {
    await signIn(page, personId);
    await page.goto("/inbox?compose=true");
    await expect(field).toBeVisible();
  };

  await compose(TEACHER);
  await field.fill(subject);
  await page.reload();
  await expect(field).toHaveValue(subject);

  // Someone else signs in on the same device: their form is empty.
  await compose(OTHER_TEACHER);
  await expect(field).toHaveValue("");
  // The draft is still the first teacher's.
  await compose(TEACHER);
  await expect(field).toHaveValue(subject);

  // Signing out wipes it from the device.
  await page
    .locator('[data-slot="sidebar-footer"]')
    .getByRole("button", { name: /Sara Mansour/ })
    .click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  const left = await page.evaluate(() =>
    Object.keys(localStorage).filter((k) => k.startsWith("school-os:draft:")),
  );
  expect(left).toEqual([]);
  await compose(TEACHER);
  await expect(field).toHaveValue("");
});

test("an ended session shows the sign-in screen without a storm of retries", async ({
  page,
  context,
}) => {
  await signIn(page, TEACHER);
  await page.goto("/");
  const messages = page.getByRole("link", { name: /^Messages/ }).first();
  await expect(messages).toBeVisible();
  const refused: string[] = [];
  page.on("response", (r) => {
    // The URL names the procedure and the body its input, so one key is one query.
    if (r.status() === 401) refused.push(`${r.url()} ${r.request().postData() ?? ""}`);
  });

  // The session ends: from now on the server answers 401.
  await context.clearCookies();
  // Opening Messages asks the server; a background refetch can get the 401 first and swap the
  // page for the sign-in screen, taking the link away, so a missed click is fine.
  await messages.click({ timeout: 5_000 }).catch(() => undefined);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();

  expect(refused.length).toBeGreaterThan(0);
  // Queries already on their way may still come back 401 once; after that, nothing more is sent.
  await page.waitForTimeout(2_000);
  const settled = refused.length;
  await page.waitForTimeout(3_000);
  expect(refused).toHaveLength(settled);
  // Signing out resets every query on screen, so each may be refused twice (its call and the
  // refetch that shows the sign-in screen), but never retried beyond that.
  expect(refused.filter((key) => refused.filter((k) => k === key).length > 2)).toEqual([]);
});

async function interrupt(page: Page, procedure: string) {
  let failing = true;
  await page.route("**/rpc/" + procedure, (route) =>
    failing
      ? route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({
            json: {
              defined: false,
              code: "INTERNAL_SERVER_ERROR",
              status: 500,
              message: "Internal server error",
            },
          }),
        })
      : route.fallback(),
  );
  return () => {
    failing = false;
  };
}

test("Staff Hub reloads the attachment list and draft destinations without losing an unsent reply", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const files = await interrupt(page, "staffHub/activity");
  const destinations = await interrupt(page, "staffHub/destinations");
  await signIn(page, TEACHER);
  await page.goto("/staff-hub?topic=demo-cover");
  const editor = page.getByRole("textbox", { name: "Reply to Lunch duty" });
  const note = "I am still preparing the list.";
  await editor.fill(note);
  const modal = page.getByRole("dialog");
  const retry = modal.getByRole("button", { name: "Try again" });
  const problem = modal.getByText("The school system had a problem. Try again in a moment.");
  await page.getByRole("button", { name: /Conversation details$/ }).click();
  await expect(problem).toBeVisible({ timeout: 25_000 });
  files();
  await retry.click();
  await expect(problem).toBeHidden();
  await expect(modal.getByText("Nothing to show yet")).toBeVisible();
  await modal.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "More options", exact: true }).click();
  await page.getByRole("menuitem", { name: "Drafts", exact: true }).click();
  await expect(problem).toBeVisible({ timeout: 25_000 });
  destinations();
  await retry.click();
  await expect(modal.getByRole("button", { name: /^Grade 6 team · Lunch duty/ })).toBeVisible();
  await modal.getByRole("button", { name: "Close", exact: true }).click();
  await expect(editor).toHaveValue(note);
});

test("a server error shows a message in the reader's language, and Try again recovers", async ({
  page,
}) => {
  const restore = await interrupt(page, "messaging/inbox");
  await signIn(page, TEACHER);
  await page.goto("/inbox");
  const problem = page.getByText("The school system had a problem. Try again in a moment.");
  // After the query's own retries give up.
  await expect(problem).toBeVisible({ timeout: 30_000 });

  restore();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("main").getByRole("listitem").first()).toBeVisible();
  await expect(problem).toBeHidden();
});

test("Try again loads the app after its first request failed, also when it fails twice (issue 864)", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const restore = await interrupt(page, "core/me");
  const calls = rpcCalls(page, "core/me");
  await signIn(page, TEACHER);
  await page.goto("/classes");
  const failed = page.getByRole("heading", { name: "school-os didn't load" });
  const retry = page.getByRole("button", { name: "Try again" });
  // After the query's own retries give up.
  await expect(failed).toBeVisible({ timeout: 25_000 });
  const first = calls.length;

  await retry.click();
  await expect(failed).toBeHidden();
  await expect(failed).toBeVisible({ timeout: 25_000 });
  // It asked the server as often as the first time, then waits for the person.
  await page.waitForTimeout(2_000);
  expect(calls).toHaveLength(2 * first);

  restore();
  await retry.click();
  await expect(page.getByRole("main").getByRole("link", { name: "Math 7" }).first()).toBeVisible();
  await expect(failed).toBeHidden();
});

test("Try again shows the sign-in screen when the session ended meanwhile (issue 864)", async ({
  page,
  context,
}) => {
  test.setTimeout(60_000);
  const restore = await interrupt(page, "core/me");
  await signIn(page, TEACHER);
  await page.goto("/");
  const retry = page.getByRole("button", { name: "Try again" });
  await expect(retry).toBeVisible({ timeout: 25_000 });
  await context.clearCookies();
  restore();
  await retry.click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

test("an unknown address shows the not-found page", async ({ page }) => {
  await signIn(page, TEACHER);
  await page.goto("/no-such-page");
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Back to Home" })).toBeVisible();
});

test("a double-clicked Send sends the message once", async ({ page }) => {
  await signIn(page, TEACHER);
  await page.goto("/inbox");
  await page.getByRole("main").getByRole("listitem").getByRole("link").first().click();
  const reply = page.getByPlaceholder("Write a reply");
  await expect(reply).toBeVisible();
  const sends = rpcCalls(page, "messaging/send");
  const body = `Once only ${Date.now()}`;
  await reply.fill(body);
  await page.getByRole("button", { name: "Send" }).dblclick();
  await expect(reply).toHaveValue("");
  // The open conversation, not the inbox list, which previews the latest message too.
  const conversation = page.getByRole("article");
  await expect(conversation.getByText(body)).toHaveCount(1);
  expect(sends).toHaveLength(1);

  // And the server saved it once.
  await page.reload();
  await expect(conversation.getByText(body)).toHaveCount(1);
});
