import { readFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import {
  choose,
  CLASS_LIST,
  CLASSES,
  csv,
  GRADES,
  importAll,
  STAFF,
  STUDENTS,
} from "./import-files.ts";
import { open, test, toast } from "./people.ts";

// A new school moves in, works for a day and takes its grades out again (issue 873). It is a school of
// its own on another host name (apps/server/src/admin/seed-new-school.ts), with only a Principal in it. Its
// today is Wednesday, Dec 9, in Quarter 2; Quarter 1 ended on Oct 23.
test.use({ baseURL: process.env["E2E_NEW_SCHOOL_ORIGIN"], actionTimeout: 20_000 });
test.describe.configure({ timeout: 240_000 });

const COURSE = "Arabic 5";
const EARLIER = "إملاء, الدرس ١"; // with a comma, which a CSV must quote
const NEW_WORK = "Reading aloud";

const students = csv(
  STUDENTS,
  "S-1,مريم,الحسن,5,Huda,Alhassan,huda@example.com,813-555-0101",
  "S-2,Yusuf,O'Neil-Karim,5,Rana,Karim,rana@example.com,813-555-0102",
  "S-3,Bilal,Karim,2,Rana,Karim,rana@example.com,813-555-0102",
);
const staff = csv(STAFF, "T-1,Salma,Nasser,salma@example.com,Arabic teacher");
const classes = csv(
  CLASSES,
  `C-1,${COURSE},Arabic,5,Room 4,Mon Tue Wed Thu Fri,10:00,10:50,salma@example.com`,
);
const classList = csv(CLASS_LIST, "C-1,S-1", "C-1,S-2");
const grades = csv(
  GRADES,
  `C-1,S-1,A-1,"${EARLIER}",Homework,20,2026-09-16,19,`,
  `C-1,S-2,A-1,"${EARLIER}",Homework,20,2026-09-16,12.5,`,
);

const kind = (page: Page, name: string) =>
  page.getByRole("group", { name: "What to import" }).getByRole("button", { name }).click();

/** The numbers in the check's table, row by row: added, updated, left as is. */
const planned = async (page: Page) =>
  (await page.getByRole("table").getByRole("row").allInnerTexts())
    .slice(1)
    .map((row) => row.trim().split(/\s*\t\s*/));

test("a school with only a Principal moves in from files, teaches a day and takes its grades out", async ({
  as,
  request,
}) => {
  // The host gave the Principal an account; nobody else is here.
  const people: { id: string }[] = await (await request.get("/api/dev/viewers")).json();
  expect(people).toHaveLength(1);
  const principal = await as(people[0]?.id ?? "no principal");
  await open(principal, "/");
  await principal.getByRole("link", { name: "Import", exact: true }).click();

  // Everyone and every class, in the order the screen asks for.
  await importAll(principal, "Students and families", students, 3);
  await importAll(principal, "Staff", staff);
  await open(principal, "/permissions");
  await principal.getByRole("button", { name: "Make Salma Nasser a teacher" }).click();
  await expect(principal.getByText("Salma Nasser is now a teacher.")).toBeVisible();
  await open(principal, "/import");
  await importAll(principal, "Classes", classes);
  await importAll(principal, "Class lists", classList);

  // View as lists only the Principal, so the test asks the server for the others' IDs.
  const [section]: { id: string; teacherIds: string[] }[] = await (
    await principal.request.get("/api/me/sections")
  ).json();
  const teacher = await as(section?.teacherIds[0] ?? "no teacher");
  const [group]: {
    students: { student: { id: string; givenName: string }; guardians: { id: string }[] }[];
  }[] = await (await teacher.request.get("/api/me/recipients")).json();
  const child = (givenName: string) => {
    const found = group?.students.find((s) => s.student.givenName === givenName);
    return { id: found?.student.id ?? "none", parentId: found?.guardians[0]?.id ?? "none" };
  };
  const maryam = child("مريم");
  const yusuf = child("Yusuf");

  // The teacher finds the class from Home and takes today's attendance: Maryam is away.
  await open(teacher, "/classes");
  const hers = teacher.getByRole("main");
  await hers.getByRole("link", { name: /^Take attendance/ }).click();
  await teacher
    .getByRole("group", { name: /^مريم/ })
    .getByRole("button", { name: "Absent" })
    .click();
  await teacher.getByRole("button", { name: "Save: 1 not present" }).click();
  await expect(toast(teacher, "Attendance saved")).toBeVisible();

  // An assignment, and a grade for each child.
  await open(teacher, `/classes/${section?.id}/assignments`);
  await teacher.getByRole("button", { name: "New assignment" }).click();
  const form = teacher.getByRole("dialog", { name: "New assignment" });
  await form.getByLabel("Title").fill(NEW_WORK);
  await form.getByLabel("Due", { exact: true }).fill("2026-12-08T15:00");
  await form.getByLabel("Points").fill("10");
  await form.getByRole("button", { name: "Save assignment" }).click();
  await expect(toast(teacher, "Assignment saved")).toBeVisible();
  await open(teacher, `/classes/${section?.id}/grades`);
  const row = (name: string) => teacher.getByRole("row").filter({ hasText: name });
  for (const [name, score, percent] of [
    ["مريم", "9", "90%"],
    ["Yusuf", "7", "70%"],
  ] satisfies [string, string, string][]) {
    const box = row(name).getByRole("textbox", { name: new RegExp(`${NEW_WORK}$`) });
    await box.fill(score);
    await box.press("Enter");
    // The average comes from the server, so the score is saved.
    await expect(row(name)).toContainText(percent);
  }
  // Families see the scores once they are posted.
  await open(teacher, `/classes/${section?.id}/assignments`);
  await hers.getByRole("link", { name: NEW_WORK }).first().click();
  await teacher.getByRole("button", { name: "Post scores" }).click();
  await expect(teacher.getByText(/^Scores are posted\./)).toBeVisible();

  // Maryam's parent sees the absence and the grade.
  const huda = await as(maryam.parentId);
  const herHome = huda.getByRole("main");
  await open(huda, "/");
  await expect(herHome.getByText(/مريم.* was marked absent today$/)).toBeVisible();
  await open(huda, `/grades?student=${maryam.id}`);
  await herHome.getByRole("link", { name: "Open class page" }).click();
  await expect(herHome.getByRole("listitem").filter({ hasText: NEW_WORK })).toContainText("9 / 10");

  // Yusuf's parent sees his own grade, and nothing of Maryam's, even at her address.
  const rana = await as(yusuf.parentId);
  const theirHome = rana.getByRole("main");
  await open(rana, "/");
  await expect(theirHome.getByText(/was marked absent today$/)).toHaveCount(0);
  await open(rana, `/grades?student=${yusuf.id}`);
  await theirHome.getByRole("link", { name: "Open class page" }).click();
  await expect(theirHome.getByRole("listitem").filter({ hasText: NEW_WORK })).toContainText(
    "7 / 10",
  );
  await open(rana, `/grades?student=${maryam.id}`);
  await expect(rana.getByText("مريم")).toHaveCount(0);
  for (const path of ["grades", "attendance"])
    expect((await rana.request.get(`/api/students/${maryam.id}/${path}`)).status(), path).toBe(403);

  // The Principal brings in last quarter's grades.
  await open(principal, "/import");
  await importAll(principal, "Grades", grades);

  // Every file again: the check finds everything here already, and there is nothing to import.
  await kind(principal, "Students and families");
  await choose(principal, "students.csv", students);
  await principal.getByRole("button", { name: "Check what will happen" }).click();
  await expect(principal.getByRole("table")).toBeVisible();
  expect(await planned(principal)).toEqual([
    ["Students", "0", "0", "3"],
    ["Parents", "0", "0", "2"],
    ["Families", "0", "0", "0"],
    ["Parent links", "0", "0", "0"],
  ]);
  await expect(principal.getByRole("button", { name: "Import", exact: true })).toBeDisabled();
  await expect(
    principal.getByRole("status").filter({ hasText: "Nothing to import: this file changes" }),
  ).toBeVisible();
  for (const [name, file, ...plan] of [
    ["Staff", staff, ["Staff", "0", "0", "1"]],
    ["Classes", classes, ["Classes", "0", "0", "1"]],
    ["Class lists", classList, ["Class places", "0", "0", "2"]],
    ["Grades", grades, ["Assignments", "0", "0", "1"], ["Grades", "0", "0", "2"]],
  ] satisfies [string, string, ...string[][]][]) {
    await kind(principal, name);
    await choose(principal, "again.csv", file);
    await expect(principal.getByRole("table")).toBeVisible();
    expect(await planned(principal)).toEqual(plan);
    await expect(principal.getByRole("button", { name: "Import", exact: true })).toBeDisabled();
  }

  // The teacher downloads each quarter: the names, scores and quarter are the ones that went in.
  await open(teacher, `/classes/${section?.id}/grades`);
  const download = async () => {
    const downloading = teacher.waitForEvent("download");
    await teacher.getByRole("button", { name: "Download grades (CSV)" }).click();
    const file = await downloading;
    const lines = (await readFile(await file.path(), "utf8")).split("\r\n").filter(Boolean);
    return { name: file.suggestedFilename(), header: lines[0], rows: lines.slice(1).sort() };
  };
  const sheet = (work: string, maryams: string, yusufs: string) => ({
    header: `\uFEFF"student_id","family_name","given_name","${work}","percent","letter"`,
    rows: [
      `"${maryam.id}","الحسن","مريم",${maryams}`,
      `"${yusuf.id}","O'Neil-Karim","Yusuf",${yusufs}`,
    ].sort(),
  });
  expect(await download()).toEqual({
    name: `grades-${COURSE}-Quarter 2.csv`,
    ...sheet(`${NEW_WORK} (10)`, `"9","90","A"`, `"7","70","C"`),
  });
  const quarter = teacher.getByRole("combobox", { name: "Grading period" });
  await quarter.click();
  await teacher.getByRole("option", { name: "Quarter 1" }).click();
  await expect(teacher.getByRole("columnheader").filter({ hasText: EARLIER })).toBeVisible();
  expect(await download()).toEqual({
    name: `grades-${COURSE}-Quarter 1.csv`,
    ...sheet(`${EARLIER} (20)`, `"19","95","A"`, `"12.5","62.5","D"`),
  });
});
