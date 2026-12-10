import { readFileSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";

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
function flow(name: string, viewer: string, walk: (page: Page, act: Act) => Promise<void>) {
  walked.add(name);
  test(name, async ({ page }, info) => {
    const budget = budgets.get(name);
    expect(budget, `no row for \`${name}\` in docs/usability.md`).toBeDefined();
    if (!budget) return;
    await page.addInitScript((id) => {
      localStorage.setItem("view-as", id);
      localStorage.setItem("language", "en");
    }, viewer);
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

flow("attendance", "staff-math", async (page, act) => {
  await act.click(page.getByRole("link", { name: "Take attendance" }).first());
  await act.click(page.getByRole("button", { name: "Absent" }).first());
  await act.click(page.getByRole("button", { name: "Save: 1 not present" }));
  await expect(page.getByText("Attendance saved")).toBeVisible();
});

flow("parent-week", "guardian-demo-1", async (page, act) => {
  await act.click(
    page
      .getByRole("group", { name: "Choose a child" })
      .getByRole("button", { name: /Abdur-Rahman/ }),
  );
  const week = page.getByRole("region", { name: "Abdur-Rahman's work due soon" });
  await expect(week.getByRole("link").first()).toBeVisible();
});

flow("student-todo", "student-demo-7", async (page, act) => {
  const next = page.getByRole("region", { name: "To do" }).getByRole("link").first();
  const title = (await next.textContent())?.split(/Quiz|Homework|Classwork|Test/)[0]?.trim() ?? "";
  await act.click(next);
  await expect(page).toHaveURL(/\/work\//);
  await expect(page.getByRole("heading", { name: title }).first()).toBeVisible();
});

flow("message-reply", "staff-math", async (page, act) => {
  await act.click(page.getByRole("region", { name: "New messages" }).getByRole("link").first());
  const text = "Yes, he can retake it on Monday.";
  await act.fill(page.getByRole("textbox", { name: "Reply" }), text);
  await act.click(page.getByRole("button", { name: "Send" }));
  await expect(page.getByRole("article").getByText(text)).toBeVisible();
});

flow("grading", "staff-math", async (page, act) => {
  await act.click(
    page.getByRole("region", { name: "Today's classes" }).getByRole("link", { name: "Math 6" }),
  );
  await act.click(page.getByRole("link", { name: "Assignments" }));
  await act.click(page.getByRole("link", { name: "Linear equations" }).first());
  const progress = page.getByText(/\d+ of \d+ graded/);
  await expect(progress).toBeVisible();
  const total = Number(/of (\d+)/.exec((await progress.textContent()) ?? "")?.[1]);
  expect(total, "the quiz has students to grade").toBe(4);
  for (let i = 0; i < total; i++) {
    await act.fill(page.getByRole("spinbutton", { name: "Score" }), String(14 + i));
    await act.click(page.getByRole("button", { name: "Save and next" }));
    await expect(progress).toContainText(`${i + 1} of ${total} graded`);
  }
  await expect(page).toHaveURL(/\/assignments\/[^/]+$/);
});

// A budget row with no flow would otherwise pass silently.
test("every budget in docs/usability.md has a flow", () => {
  expect([...budgets.keys()].filter((name) => !walked.has(name))).toEqual([]);
});
