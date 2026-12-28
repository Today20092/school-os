import { readFileSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { signIn } from "./sign-in.ts";

/** The budgets live in docs/usability.md ("Pilot speed bar"), so the doc and the check can't disagree. */
const budgets = new Map(
  readFileSync(new URL("../../../docs/usability.md", import.meta.url), "utf8")
    .split("\n")
    .flatMap((line) => {
      const cells = line.split("|").map((c) => c.trim());
      const name = /^`([a-z-]+)`$/.exec(cells[1] ?? "")?.[1];
      return name ? [[name, { clicks: Number(cells[5]), seconds: Number(cells[6]) }] as const] : [];
    }),
);

/** Every click or typed entry goes through here, so the count is what a person would do. */
function counter() {
  let count = 0;
  return {
    get count() {
      return count;
    },
    click: (target: Locator) => (count++, target.click()),
    fill: (target: Locator, text: string) => (count++, target.fill(text)),
  };
}

type Act = ReturnType<typeof counter>;

const walked = new Set<string>();

/** Opens home as `viewer`, runs the flow, and holds it to its row in the table. */
function flow(
  name: string,
  viewer: string | { desktop: string; phone: string },
  walk: (page: Page, act: Act) => Promise<void>,
) {
  walked.add(name);
  test(name, async ({ page }, info) => {
    const budget = budgets.get(name);
    expect(budget, `no row for \`${name}\` in docs/usability.md`).toBeDefined();
    if (!budget) return;
    await signIn(
      page,
      typeof viewer === "string"
        ? viewer
        : info.project.name === "phone"
          ? viewer.phone
          : viewer.desktop,
    );
    const act = counter();
    const start = Date.now();
    await page.goto("/");
    await walk(page, act);
    const seconds = (Date.now() - start) / 1000;
    info.annotations.push({
      type: "speed",
      description: `${act.count}/${budget.clicks} clicks, ${seconds.toFixed(1)}/${budget.seconds} s`,
    });
    // The measured numbers are this check's report, so they go to the run's output.
    process.stdout.write(
      `${info.project.name} ${name}: ${act.count}/${budget.clicks} clicks, ${seconds.toFixed(1)}/${budget.seconds} s\n`,
    );
    expect(act.count, "interactions over budget").toBeLessThanOrEqual(budget.clicks);
    expect(seconds, "seconds over budget").toBeLessThanOrEqual(budget.seconds);
  });
}

flow("staff-cover", "staff-math", async (page, act) => {
  await act.click(page.getByRole("button", { name: "New staff message" }));
  const message = page.getByRole("dialog", { name: "New staff message" });
  await act.fill(message.getByRole("searchbox", { name: "To", exact: true }), "Grade 6");
  await act.click(message.getByRole("button", { name: /^Grade 6 team/ }));
  await act.click(message.locator("summary").filter({ hasText: "6 people" }));
  await expect(message.getByText("Imran Siddiqui", { exact: true })).toBeVisible();
  await act.fill(
    message.getByRole("textbox", { name: "Message", exact: true }),
    "Who can cover lunch at the west gate?",
  );
  await act.click(message.getByRole("button", { name: "Send", exact: true }));
  await expect(
    page.getByRole("region", { name: "Notifications" }).getByText("Sent", { exact: true }),
  ).toBeVisible();
  await expect(message).toHaveCount(0);
  expect(new URL(page.url()).pathname).toBe("/");
});

// Each size has its own teacher: a class on now has one register to take.
flow("attendance", { desktop: "staff-math", phone: "staff-science" }, async (page, act) => {
  await act.click(page.getByRole("link", { name: /^Take attendance: / }));
  await act.click(page.getByRole("button", { name: "Absent" }).first());
  await act.click(page.getByRole("button", { name: "Save: 1 not present" }));
  await expect(
    page.getByRole("region", { name: "Notifications" }).getByText("Attendance saved"),
  ).toBeVisible();
});

flow("parent-week", "guardian-demo-1", async (page, act) => {
  await act.click(
    page
      .getByRole("group", { name: "Choose a child" })
      .getByRole("button", { name: /Abdur-Rahman/ }),
  );
  const week = page.getByRole("region", { name: "Coming up" });
  await expect(week.getByRole("link", { name: /^Abdur-Rahman · / }).first()).toBeVisible();
  await expect(week.getByRole("link", { name: /^Layla · / })).toHaveCount(0);
});

flow("student-todo", "student-demo-7", async (page, act) => {
  const next = page.getByRole("region", { name: "To do" }).getByRole("link").first();
  const title = (await next.textContent())?.split(/Quiz|Homework|Classwork|Test/)[0]?.trim() ?? "";
  await act.click(next);
  await expect(page).toHaveURL(/\/work\//);
  await expect(page.getByRole("heading", { name: title }).first()).toBeVisible();
});

flow("message-reply", "staff-math", async (page, act) => {
  await act.click(
    page
      .getByRole("region", { name: "Needs you" })
      .getByRole("link", { name: /Parent/ })
      .first(),
  );
  const text = "Yes, he can retake it on Monday.";
  await act.fill(page.getByRole("textbox", { name: "Reply" }), text);
  await act.click(page.getByRole("button", { name: "Send" }));
  // The sent reply shows in the thread, and the box empties for the next one.
  await expect(page.getByRole("textbox", { name: "Reply" })).toHaveValue("");
  // The run's other width replied in the same thread on the server already.
  await expect(page.getByRole("article").getByText(text).last()).toBeVisible();
});

flow("grading", "staff-math", async (page, act) => {
  // Home's grading row opens the oldest piece of work: Math 6's Linear equations quiz.
  // The row is behind "Show all" while more than five things wait, which earlier flows change.
  const row = page.getByRole("link", { name: /pieces of work to grade/ });
  const more = page.getByRole("button", { name: /^Show all/ });
  await expect(row.or(more)).toBeVisible();
  if (await more.isVisible()) await act.click(more);
  await act.click(row);
  const progress = page.getByText(/\d+ of \d+ graded/);
  await expect(progress).toBeVisible();
  const [, graded, total] = (/(\d+) of (\d+)/.exec((await progress.textContent()) ?? "") ?? []).map(
    Number,
  );
  expect(total, "the quiz has students to grade").toBe(4);
  for (let i = 0; i < 4; i++) {
    await act.fill(page.getByRole("spinbutton", { name: "Score" }), String(14 + i));
    await act.click(page.getByRole("button", { name: "Save and next" }));
    // The run's other width may have graded them on the server already; regrading keeps the count.
    await expect(progress).toContainText(`${Math.max(i + 1, graded ?? 0)} of 4 graded`);
  }
  await expect(page).toHaveURL(/\/assignments\/[^/]+$/);
});

// A budget row with no flow would otherwise pass silently.
test("every budget in docs/usability.md has a flow", () => {
  expect([...budgets.keys()].filter((name) => !walked.has(name))).toEqual([]);
});
