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
    .locator('[data-sidebar="footer"], [data-slot="sidebar-footer"]')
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

test("a server error shows a message in the reader's language, and Try again recovers", async ({
  page,
}) => {
  let failing = true;
  await page.route("**/rpc/messaging/threads", (route) =>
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
  await signIn(page, TEACHER);
  await page.goto("/inbox");
  const problem = page.getByText("The school system had a problem. Try again in a moment.");
  // After the query's own retries give up.
  await expect(problem).toBeVisible({ timeout: 30_000 });

  failing = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("main").getByRole("listitem").first()).toBeVisible();
  await expect(problem).toBeHidden();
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
