import { expect, type Page } from "@playwright/test";
import { open, test, toast } from "./people.ts";

// The office's Home only says everyone is here once every class register is in (issue 764). Runs
// alone: it takes every register of the day and clears the seeded absences (issue 763). The fake
// school's today is Wednesday, Dec 9, with the math teacher's first two classes already taken.
test.describe.configure({ timeout: 120_000 });

const TODAY = "2026-12-09";

/** One server call as the person signed in on `page`, for the registers not worth clicking through. */
async function call(page: Page, procedure: string, input: unknown) {
  const res = await page.request.post(`/rpc/${procedure}`, {
    data: { json: input },
    headers: { origin: new URL(page.url()).origin },
  });
  expect(res.status(), await res.text()).toBe(200);
  const { json } = await res.json();
  return json;
}

test("the office sees what attendance is missing, then that everyone is here", async ({ as }) => {
  const office = await as("staff-office");
  const home = office.getByRole("main");
  const everyone = home.getByText("Everyone is here today.");

  // Before any register is in. The seeded day already has some, so the count is changed on the way.
  await office.route("**/rpc/attendance/absencesToday*", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.json.registers.missing = body.json.registers.expected;
    await route.fulfill({ response, json: body });
  });
  await open(office, "/");
  await expect(home.getByText("Attendance hasn't been taken yet.")).toBeVisible();
  await expect(everyone).toHaveCount(0);
  await office.unroute("**/rpc/attendance/absencesToday*");

  const missing = home.getByText(/^\d+ class registers are still missing\.$/);
  const stillMissing = async () => Number((await missing.textContent())?.match(/\d+/)?.[0]);
  await open(office, "/");
  const before = await stillMissing();

  // A teacher takes one class: the first one not taken yet.
  const teacher = await as("staff-math");
  await open(teacher, "/classes");
  await teacher
    .getByRole("main")
    .getByRole("link", { name: /^Take attendance/ })
    .first()
    .click();
  await teacher.getByRole("button", { name: "Save: everyone present" }).click();
  await expect(toast(teacher, "Attendance saved")).toBeVisible();
  await open(office, "/");
  await expect.poll(stillMissing).toBe(before - 1);
  await expect(everyone).toHaveCount(0);

  // The rest come in.
  const principal = await as("staff-principal");
  await open(principal, "/");
  const sections: { id: string; days: number[] }[] = await call(principal, "core/sections", {});
  for (const { id } of sections.filter((s) => s.days.includes(3))) {
    const register = await call(principal, "attendance/sectionToday", { sectionId: id });
    const entries = register.entries.map((e: { student: { id: string } }) => ({
      studentId: e.student.id,
      status: "present",
    }));
    await call(principal, "attendance/take", { sectionId: id, date: TODAY, entries });
  }
  // The office's own word on today stands over a class's mark, so it clears those itself.
  await open(office, "/");
  await expect(everyone).toHaveCount(0);
  const day: { record: { studentId: string; status: string } }[] = await call(
    office,
    "attendance/register",
    { from: TODAY, to: TODAY },
  );
  for (const { record } of day.filter((r) => ["absent", "excused"].includes(r.record.status)))
    await call(office, "attendance/correct", {
      studentId: record.studentId,
      date: TODAY,
      sectionId: null,
      status: "present",
      was: record.status,
      reason: "Arrived",
    });
  await open(office, "/");
  await expect(everyone).toBeVisible();
  await expect(home.getByText(/still missing|hasn't been taken/)).toHaveCount(0);

  // Without a connection the last answer may be out of date, so Home stops saying it.
  await office.context().setOffline(true);
  await expect(office.getByText("You're offline")).toBeVisible();
  await expect(everyone).toHaveCount(0);
  await expect(home.locator("[data-slot=skeleton]")).toHaveCount(0);
  await office.context().setOffline(false);
  await expect(everyone).toBeVisible();

  // A minute later the answer is old, and asking again fails: an error, not endless loading.
  const later = await as("staff-office", { refused: 500 });
  const laterHome = later.getByRole("main");
  await open(later, "/");
  await expect(laterHome.getByText("Everyone is here today.")).toBeVisible();
  await later.route("**/rpc/attendance/absencesToday*", (route) => route.fulfill({ status: 500 }));
  const nav = later.getByRole("navigation").first();
  await nav.getByRole("link", { name: "Messages" }).click();
  await later.clock.setFixedTime(Date.now() + 60_000);
  await nav.getByRole("link", { name: "Home" }).click();
  await expect(laterHome.getByRole("button", { name: "Try again" })).toBeVisible({
    timeout: 30_000,
  });
  await expect(laterHome.getByText("Everyone is here today.")).toHaveCount(0);
  await expect(laterHome.locator("[data-slot=skeleton]")).toHaveCount(0);
});
