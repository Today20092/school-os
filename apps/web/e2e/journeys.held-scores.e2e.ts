import { expect, type Page } from "@playwright/test";
import {
  CLASS_LIST,
  csv,
  family,
  GRADES,
  importAll,
  importClassWithTeacher,
  STUDENTS,
} from "./import-files.ts";
import { holdScores, open, postScores, test, toast } from "./people.ts";

// New work starts with its scores held, and the gradebook says so where they are typed (issue 918).
// The class, its teacher, student and parent are this test's own. The fake school's today is Dec 9:
// Quarter 1 ended on Oct 23.
test.describe.configure({ timeout: 180_000 });

test("a teacher grades in the gradebook, sees that families can't, and posts from there @staffing", async ({
  as,
}) => {
  const f = family();
  const office = await as("staff-office");
  const principal = await as("staff-principal");
  const { fileId, sectionId, teacherId } = await importClassWithTeacher(office, principal);
  await importAll(
    office,
    "Students and families",
    csv(STUDENTS, `${f.id(1)},Layth,${f.name},5,Rima,${f.name},${f.email("rima")},${f.phone}`),
    1,
  );
  await importAll(office, "Class lists", csv(CLASS_LIST, `${fileId},${f.id(1)}`));
  // Work from the closed quarter; imported scores are posted.
  await open(principal, "/import");
  await importAll(
    principal,
    "Grades",
    csv(GRADES, `${fileId},${f.id(1)},${f.id("A1")},Sketch,Homework,10,2026-10-06,10,`),
  );
  const teacher = await as(teacherId, { refused: 500 });
  const recipients: {
    section: { id: string };
    students: { student: { id: string }; guardians: { id: string }[] }[];
  }[] = await (await teacher.request.get("/api/me/recipients")).json();
  const layth = recipients.find((c) => c.section.id === sectionId)?.students[0];
  const parent = await as(layth?.guardians[0]?.id ?? "no parent");

  const gradebook = `/classes/${sectionId}/grades`;
  const column = (page: Page, work: string) =>
    page.getByRole("columnheader").filter({ hasText: work });
  const post = (page: Page, work: string) =>
    column(page, work).getByRole("link", { name: "Post scores" });
  const parentOpensClass = async () => {
    await open(parent, `/classes?student=${layth?.student.id}`);
    await parent.getByRole("main").getByRole("listitem").getByRole("link").click();
    await expect(
      parent.getByText("Not graded yet").or(parent.getByText("90%")).first(),
    ).toBeVisible();
  };
  const work = parent.getByRole("main").getByRole("listitem").filter({ hasText: "Mosaic" });

  // A new assignment, already due, so it is in the gradebook.
  await open(teacher, `/classes/${sectionId}/assignments`);
  await teacher.getByRole("button", { name: "New assignment" }).click();
  const form = teacher.getByRole("dialog", { name: "New assignment" });
  await form.getByLabel("Title").fill("Mosaic");
  await form.getByLabel("Due", { exact: true }).fill("2026-12-08T15:00");
  await form.getByLabel("Points").fill("10");
  await form.getByRole("button", { name: "Save assignment" }).click();
  await expect(toast(teacher, "Assignment saved")).toBeVisible();

  // The column says it before a score is typed and after, in what a screen reader reads for it.
  await open(teacher, gradebook);
  const held = teacher.getByRole("columnheader", { name: /Mosaic.*Held from families/ });
  await expect(held).toBeVisible();
  const score = teacher.getByRole("textbox", { name: `Layth ${f.name}, Mosaic` });
  await score.fill("9");
  await score.press("Enter");
  await expect(teacher.getByRole("row").filter({ hasText: f.name })).toContainText("90%");
  await expect(held).toBeVisible();

  await parentOpensClass();
  await expect(work.filter({ hasText: "9 / 10" })).toHaveCount(0);

  // The office reads the same marker, without a way to an action it can't take.
  await open(office, gradebook);
  await expect(column(office, "Mosaic")).toContainText("Held from families");
  await expect(post(office, "Mosaic")).toHaveCount(0);

  // On a phone, in Arabic, the marker fits and the page doesn't scroll sideways.
  const phone = await as(teacherId, { phone: true, language: "ar" });
  await open(phone, gradebook);
  await expect(column(phone, "Mosaic")).toContainText("محجوبة عن العائلات");
  await expect(column(phone, "Mosaic").getByRole("link", { name: "نشر الدرجات" })).toHaveAttribute(
    "href",
    /\/assignments\//,
  );
  expect(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  // From the column to the page that posts, and back to a column with nothing to say.
  await post(teacher, "Mosaic").click();
  await expect(teacher.getByText(/^Scores are held\./)).toBeVisible();
  await postScores(teacher);
  // Back, while the gradebook can't refresh: it says so, and still doesn't call posted scores held.
  const refresh = "**/rpc/gradebook/section*";
  const failed = teacher.getByText("What you see below may be out of date.");
  const retry = teacher.getByRole("button", { name: "Try again" });
  await teacher.route(refresh, (route) => route.fulfill({ status: 500 }));
  await teacher.goBack();
  await expect(retry).toBeVisible();
  await expect(failed).toBeVisible();
  await expect(column(teacher, "Mosaic")).toBeVisible();
  await expect(column(teacher, "Mosaic")).not.toContainText("Held from families");
  await expect(post(teacher, "Mosaic")).toHaveCount(0);
  await teacher.unroute(refresh);
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(column(teacher, "Mosaic")).not.toContainText("Held from families");

  await parentOpensClass();
  await expect(work.filter({ hasText: "9 / 10" })).toBeVisible();

  // Held again, the column says so again, even when it can't refresh.
  await teacher.getByRole("link", { name: "Assignments", exact: true }).click();
  await teacher.getByRole("link", { name: "Mosaic" }).first().click();
  await holdScores(teacher);
  await teacher.route(refresh, (route) => route.fulfill({ status: 500 }));
  await teacher.goBack();
  await teacher.goBack();
  await expect(retry).toBeVisible();
  await expect(held).toBeVisible();
  await expect(post(teacher, "Mosaic")).toBeVisible();
  await teacher.unroute(refresh);
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(held).toBeVisible();

  // In the closed quarter the principal may still hold and post; the teacher reads whom to ask instead.
  const closedQuarter = async (page: Page) => {
    await open(page, gradebook);
    await page.getByRole("combobox", { name: "Grading period" }).click();
    await page.getByRole("option", { name: "Quarter 1" }).click();
    await expect(column(page, "Sketch")).toBeVisible();
  };
  await closedQuarter(principal);
  await expect(column(principal, "Sketch")).not.toContainText("Held from families");
  await open(principal, `/classes/${sectionId}/assignments`);
  await principal.getByRole("link", { name: "Sketch" }).first().click();
  await holdScores(principal);
  await closedQuarter(principal);
  await expect(post(principal, "Sketch")).toBeVisible();
  await closedQuarter(teacher);
  await expect(column(teacher, "Sketch")).toContainText("Held from families");
  await expect(teacher.getByText(/^Quarter 1 is closed, so its grades are locked\./)).toBeVisible();
  await expect(post(teacher, "Sketch")).toHaveCount(0);
});
