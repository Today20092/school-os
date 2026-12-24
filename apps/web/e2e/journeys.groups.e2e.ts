import { randomInt } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";
import { open, test, toast } from "./people.ts";

// Groups that aren't classes (issue 595). Each test makes groups under a name of its own and deletes them.
// Only the first one changes the school's kinds: they save as one list, so two tests would undo each other.
// "Groups can take attendance" is only ever turned on. The fake school's today is Wednesday, Dec 9.
test.describe.configure({ timeout: 90_000 });

/** A name no other test or run uses. */
const own = (name: string) => `Journey ${randomInt(100_000, 1_000_000)}: ${name}`;

/** A group's row on Groups: a link named for the group, its next meeting and who is in it. */
const row = (page: Page, group: string) =>
  page
    .getByRole("main")
    .getByRole("link")
    .filter({ has: page.getByText(group, { exact: true }) });

/** Opens Groups afresh and waits for its own heading. */
async function openGroups(page: Page) {
  await open(page, "/groups");
  await expect(page.getByRole("heading", { name: "Groups", exact: true, level: 1 })).toBeVisible();
}

/** Goes from Groups to the group's own page. */
async function openGroup(page: Page, group: string) {
  await openGroups(page);
  await row(page, group).click();
  await expect(page.getByRole("heading", { name: group, exact: true, level: 1 })).toBeVisible();
}

const main = (page: Page) => page.getByRole("main");

/** What a group's page says to this person: how many students they see, and who. */
async function expectStudents(page: Page, group: string, heading: string, names: string[]) {
  await openGroup(page, group);
  const students = main(page).getByRole("region", { name: heading });
  await expect(students.getByRole("listitem")).toHaveCount(names.length);
  for (const name of names) await expect(students.getByText(name, { exact: true })).toBeVisible();
}

/** Ticks the other people who run a group, in the pop-up that makes or changes it. */
const staffPicker = (form: Locator) => form.getByRole("group", { name: "Staff who run it" });
async function addStaff(form: Locator, name: string) {
  await form.getByText("Others who also run it").click();
  const find = staffPicker(form).getByRole("searchbox", { name: "Find: Staff who run it" });
  await find.fill(name.toUpperCase());
  await staffPicker(form)
    .getByRole("checkbox", { name: new RegExp(`^${name}`) })
    .check();
  await find.fill("");
}

async function newGroup(page: Page) {
  await page.getByRole("button", { name: "New group", exact: true }).click();
  return page.getByRole("dialog", { name: "New group", exact: true });
}

/** Step one of two: the pop-up closes on the new group's page. */
async function make(page: Page, form: Locator, group: string) {
  await form.getByRole("button", { name: "Make the group" }).click();
  await expect(form).toHaveCount(0);
  await expect(page.getByRole("heading", { name: group, exact: true, level: 1 })).toBeVisible();
  await expect(page.getByText(`${group} is made. Now choose who is in it.`)).toBeVisible();
}

/** "Who is in it?" for the group whose page this is: ticks or unticks these students. */
async function whoIsIn(page: Page, group: string) {
  await page.getByRole("button", { name: /^(Add students|Change students)$/ }).click();
  return page.getByRole("dialog", { name: `Who is in ${group}?`, exact: true });
}
async function tick(dialog: Locator, name: string, on = true) {
  const find = dialog.getByRole("searchbox", { name: "Find a student" });
  await find.fill(name.toUpperCase());
  await dialog.getByRole("checkbox", { name: new RegExp(`^${name}`) }).setChecked(on);
  await find.fill("");
}
const saveStudents = (dialog: Locator, count: number) =>
  dialog
    .getByRole("button", { name: `Save ${count} ${count === 1 ? "student" : "students"}` })
    .click();
/** Step two: chooses the students and saves. */
async function addStudents(page: Page, group: string, names: string[], total = names.length) {
  const dialog = await whoIsIn(page, group);
  for (const name of names) await tick(dialog, name);
  await saveStudents(dialog, total);
  await expect(dialog).toHaveCount(0);
}

async function editGroup(page: Page, group: string) {
  await openGroup(page, group);
  await page.getByRole("button", { name: "Change the group", exact: true }).click();
  return page.getByRole("dialog", { name: `Change ${group}`, exact: true });
}

async function saveGroup(page: Page, form: Locator, group: string) {
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect(toast(page, `${group} saved`)).toBeVisible();
  await expect(form).toHaveCount(0);
}

async function deleteGroup(page: Page, group: string) {
  const form = await editGroup(page, group);
  await form.getByRole("button", { name: "Delete group" }).click();
  await expect(page).toHaveURL(/\/groups$/);
  await expect(page.getByText(`${group} is deleted.`)).toBeVisible();
  await expect(row(page, group)).toHaveCount(0);
}

/** Lets groups take attendance, if no other test has yet. The box is ticked once the save comes back. */
async function allowAttendance(page: Page, name = "Groups can take attendance") {
  await open(page, "/groups/settings");
  const allow = page.getByRole("checkbox", { name });
  if (!(await allow.isChecked())) await allow.click();
  await expect(allow).toBeChecked();
}

/** Searches for a group by the number in its name, and says whether this person is offered it. */
async function expectInSearch(page: Page, group: string, found: boolean) {
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "Search or jump to", exact: true });
  await palette.getByRole("combobox").fill(/\d+/.exec(group)?.[0] ?? group);
  if (found) await expect(palette.getByRole("option", { name: group })).toBeVisible();
  else await expect(palette.getByRole("status")).toHaveText("No results");
  await page.keyboard.press("Escape");
  await expect(palette).toBeHidden();
}

/** The group is nowhere for this person: not on Groups, and not in search. */
async function expectNoGroup(page: Page, group: string) {
  await openGroups(page);
  await expect(row(page, group)).toHaveCount(0);
  await expectInSearch(page, group, false);
}

test("a private kind's group shows each person only the students they may see, until the principal opens the kind", async ({
  as,
}) => {
  const kind = own("speech help");
  const renamed = `${kind} 2`;
  const group = own("speech circle");
  const both = ["Mariam Suleiman", "Zainab Osman"];
  const onlyStaff = "Only its staff, and each student's own teachers and family, see who is in it.";
  const principal = await as("staff-principal");
  const kinds = principal.getByRole("region", { name: "Group kinds" });
  const problem = kinds.getByRole("alert");
  const saveKinds = async () => {
    await kinds.getByRole("button", { name: "Save kinds" }).click();
    await expect(toast(principal, "Group kinds saved").first()).toBeVisible();
  };

  // The principal adds a kind. A blank name and one already taken are refused, and she corrects it.
  await open(principal, "/");
  await principal.getByRole("link", { name: "Groups", exact: true }).click();
  await principal.getByRole("link", { name: "Kinds and attendance" }).click();
  await kinds.getByRole("button", { name: "Add a kind" }).click();
  const name = kinds.getByRole("textbox").last();
  await kinds.getByRole("button", { name: "Save kinds" }).click();
  await expect(kinds.getByText("Give each kind a name.")).toBeVisible();
  await name.fill("support");
  await kinds.getByRole("button", { name: "Save kinds" }).click();
  await expect(kinds.getByText("Two kinds have the same name. Give each its own.")).toBeVisible();
  await name.fill(kind);
  await expect(problem).toHaveCount(0);
  // Private unless she says otherwise.
  await expect(kinds.getByRole("checkbox", { name: `${kind} is private` })).toBeChecked();
  await saveKinds();

  await openGroups(principal);
  // She makes a group of that kind, run by Hana, for a 2nd and a 3rd grader. It needs a name first.
  const form = await newGroup(principal);
  await form.getByRole("button", { name: "Make the group" }).click();
  await expect(form.getByText("Give the group a name.")).toBeVisible();
  await expect(form.getByLabel("Name", { exact: true })).toBeFocused();
  await form.getByLabel("Name", { exact: true }).fill(group);
  await form.getByRole("radio", { name: new RegExp(`^${kind}`) }).check();
  await expect(form.getByText(/^Private: only its staff/)).toBeVisible();
  await form.getByLabel("Owner").selectOption({ label: "Hana Saleh" });
  await make(principal, form, group);
  await addStudents(principal, group, ["Mariam Suleiman", "Zainab Osman"]);
  await expectStudents(principal, group, "2 students", both);
  await expect(main(principal).getByText(onlyStaff)).toBeVisible();

  // Hana runs it and sees everyone in it; she can't change it.
  const runner = await as("staff-homeroom-0");
  await open(runner, "/");
  await runner.getByRole("link", { name: "Groups", exact: true }).click();
  await expectStudents(runner, group, "2 students", both);
  await expect(main(runner)).toContainText("Run by Hana Saleh");
  await expect(runner.getByRole("button", { name: /^(Change the group|New group)/ })).toHaveCount(
    0,
  );
  await openGroups(runner);
  await expect(runner.getByRole("link", { name: "Kinds and attendance" })).toHaveCount(0);
  await expectInSearch(runner, group, true);
  // Asma teaches Zainab, so sees her alone. The office sees every student already.
  const teacher = await as("staff-homeroom-3");
  await expectStudents(teacher, group, "Your students in it", ["Zainab Osman"]);
  await expect(main(teacher)).not.toContainText("Mariam");
  const office = await as("staff-office");
  await expectStudents(office, group, "2 students", both);
  await expect(office.getByRole("button", { name: /^(Change the group|New group)/ })).toHaveCount(
    0,
  );
  // Each family, and each student, sees their own name and nobody else's.
  const parent = await as("guardian-17"); // Leila Suleiman
  const student = await as("student-38"); // Zainab Osman
  const expectFamilies = async () => {
    await expectStudents(parent, group, "Your children in it", ["Mariam Suleiman"]);
    await expect(main(parent)).not.toContainText("Zainab");
    await expectStudents(student, group, "You are in it", ["Zainab Osman"]);
    await expect(main(student)).not.toContainText("Mariam");
    await expect(main(student)).not.toContainText(/\d students?/);
  };
  await expectFamilies();
  // A teacher of neither, the bookkeeper, and a family with nobody in it don't learn that it exists.
  const stranger = await as("staff-homeroom-5"); // Rania Hamdan
  await expectNoGroup(stranger, group);
  await expectNoGroup(await as("staff-billing"), group);
  await expectNoGroup(await as("guardian-19"), group);

  // The principal renames the kind and opens it. She is warned first, and it can't be removed while used.
  await open(principal, "/groups/settings");
  await expect(kinds.getByRole("button", { name: `Remove ${kind}`, exact: true })).toBeDisabled();
  await kinds.getByRole("textbox").last().fill(renamed);
  await kinds.getByRole("checkbox", { name: `${renamed} is private` }).uncheck();
  await expect(kinds.getByText(/^Once this kind is open, every teacher/)).toBeVisible();
  await saveKinds();
  await openGroup(principal, group);
  await expect(main(principal)).toContainText(renamed);
  await expect(main(principal).getByText(onlyStaff)).toHaveCount(0);

  // Now any teacher sees the whole group. Families still see only their own child.
  await expectStudents(stranger, group, "2 students", both);
  await expect(main(stranger)).toContainText(renamed);
  await expectFamilies();

  // The group goes, for everyone; then nothing uses the kind, and it can go too.
  await deleteGroup(principal, group);
  await open(principal, "/groups/settings");
  await kinds.getByRole("button", { name: `Remove ${renamed}`, exact: true }).click();
  await saveKinds();
  await openGroups(principal);
  const again = await newGroup(principal);
  await expect(again.getByRole("radio", { name: /^Activity/ })).toBeVisible();
  await expect(again.getByRole("radio", { name: new RegExp(kind) })).toHaveCount(0);
  await again.getByRole("button", { name: "Close" }).click();
  for (const page of [runner, parent, student]) {
    await openGroups(page);
    await expect(row(page, group)).toHaveCount(0);
  }
});

test("a club's meetings reach its families, and follow a new name, new students and a new teacher", async ({
  as,
}) => {
  const club = own("chess club");
  const renamed = own("chess and go club");
  const principal = await as("staff-principal");
  const james = await as("staff-social"); // James Whitaker
  const elif = await as("staff-english"); // Elif Yilmaz
  const sharif = await as("guardian-49"); // Nadia Sharif: Ismail is in the club, his brother Ali isn't
  const huda = await as("student-37"); // Huda Hamdan
  const malik = await as("guardian-56"); // Khadija Malik, Musa's mother
  /** Whether the club meets on this person's calendar tomorrow, Thursday. */
  const expectMeeting = async (page: Page, group: string, meets: boolean) => {
    await open(page, "/calendar?date=2026-12-10");
    await page.getByRole("button", { name: "Agenda", exact: true }).click();
    // Something else is on the agenda, so an empty search isn't a page still loading.
    await expect(page.getByRole("heading", { name: /December 10/ })).toBeVisible();
    const meeting = page.getByRole("main").getByRole("button", { name: `${group} (Room 12)` });
    if (meets) await expect(meeting.first()).toContainText("3:15");
    else await expect(meeting).toHaveCount(0);
  };

  // The principal sets it up. A meeting that ends before it starts is refused.
  await openGroups(principal);
  const form = await newGroup(principal);
  await form.getByLabel("Name", { exact: true }).fill(club);
  await form.getByRole("radio", { name: "Activity", exact: true }).check();
  await form.getByLabel("Owner").selectOption({ label: "James Whitaker" });
  // Times and place show once a day is chosen.
  await expect(form.getByLabel("Starts", { exact: true })).toHaveCount(0);
  await form.getByRole("checkbox", { name: "Thu", exact: true }).check();
  await form.getByLabel("Starts", { exact: true }).fill("15:15");
  await form.getByLabel("Ends", { exact: true }).fill("14:00");
  await form.getByLabel("Room (optional)").fill("Room 12");
  await form.getByRole("button", { name: "Make the group" }).click();
  await expect(form.getByText("It must end after it starts.")).toBeVisible();
  await form.getByLabel("Ends", { exact: true }).fill("16:00");
  await make(principal, form, club);
  await addStudents(principal, club, ["Ismail Sharif", "Huda Hamdan"]);
  await openGroups(principal);
  await expect(row(principal, club)).toContainText(/Tomorrow, 3:15.PM to 4:00.PM · Room 12/);

  // It is on the calendar of who runs it, who is in it and their families, and of nobody else.
  await expectMeeting(james, club, true);
  await expectMeeting(huda, club, true);
  await expectMeeting(sharif, club, true);
  await expectMeeting(elif, club, false);
  await expectMeeting(malik, club, false);
  await expectStudents(sharif, club, "Your children in it", ["Ismail Sharif"]);
  await expect(main(sharif)).not.toContainText("Huda");
  await expect(main(sharif)).toContainText("Every week: Thursday");
  // The meeting on their calendar opens the group.
  await open(sharif, "/calendar?date=2026-12-10");
  await sharif.getByRole("button", { name: "Agenda", exact: true }).click();
  await sharif
    .getByRole("button", { name: `${club} (Room 12)` })
    .first()
    .click();
  await sharif.getByRole("link", { name: "Open group" }).click();
  await expect(sharif.getByRole("heading", { name: club, level: 1 })).toBeVisible();
  const brother = await as("student-43"); // Ali Sharif
  await openGroups(brother);
  await expect(row(brother, club)).toHaveCount(0);

  // Musa takes Huda's place, Elif takes over from James, and the club gets a new name.
  const edit = await editGroup(principal, club);
  await edit.getByLabel("Name", { exact: true }).fill(renamed);
  await edit.getByLabel("Owner").selectOption({ label: "Elif Yilmaz" });
  await saveGroup(principal, edit, renamed);
  await openGroup(principal, renamed);
  const students = await whoIsIn(principal, renamed);
  await tick(students, "Huda Hamdan", false);
  await tick(students, "Musa Malik");
  await saveStudents(students, 2);
  await expect(students).toHaveCount(0);
  await openGroups(principal);
  await expect(row(principal, club)).toHaveCount(0);

  await expectStudents(malik, renamed, "Your children in it", ["Musa Malik"]);
  await expectStudents(sharif, renamed, "Your children in it", ["Ismail Sharif"]);
  await expect(main(sharif)).toContainText("Elif Yilmaz");
  await openGroups(huda);
  await expect(row(huda, renamed)).toHaveCount(0);
  await expectMeeting(malik, renamed, true);
  await expectMeeting(elif, renamed, true);
  await expectMeeting(huda, renamed, false);
  await expectMeeting(james, renamed, false);

  // Deleted, it leaves their calendars too.
  await deleteGroup(principal, renamed);
  await expectMeeting(malik, renamed, false);
  await expectMeeting(elif, renamed, false);
  await openGroups(sharif);
  await expect(row(sharif, renamed)).toHaveCount(0);
});

test("a group's owner turns its attendance on and both who run it take the register, which nobody else opens", async ({
  as,
}) => {
  const group = own("robotics");
  const register = (page: Page) =>
    page.getByRole("link", { name: `Take attendance: ${group}`, exact: true });
  const takes = (page: Page) =>
    page.getByRole("checkbox", { name: "Take attendance in this group", exact: true });
  const mem = (page: Page, name: string) =>
    page.getByRole("main").getByRole("listitem").filter({ hasText: name });
  const mark = (page: Page, name: string, status: string) =>
    mem(page, name).getByRole("button", { name: `${status}, ${name}`, exact: true });
  const title = (page: Page) => page.getByRole("heading", { name: `Attendance: ${group}` });
  const principal = await as("staff-principal");
  const owner = await as("staff-quran", { refused: 404 }); // Sheikh Idris Diallo
  const helper = await as("staff-homeroom-4"); // Daniel Toure, Sofia's father

  await allowAttendance(principal);
  await openGroups(principal);
  const form = await newGroup(principal);
  await form.getByLabel("Name", { exact: true }).fill(group);
  await form.getByRole("radio", { name: "Activity", exact: true }).check();
  await form.getByLabel("Owner").selectOption({ label: "Sheikh Idris Diallo" });
  await addStaff(form, "Daniel Toure");
  await make(principal, form, group);
  await addStudents(principal, group, ["Fatima Bakr", "Sara Bakr", "Sofia Zaman"]);

  // Off until its owner turns it on. The helper can't, and has no register to take yet.
  await openGroup(helper, group);
  await expect(main(helper)).toContainText("No set times");
  await expect(takes(helper)).toHaveCount(0);
  await expect(register(helper)).toHaveCount(0);
  await openGroup(owner, group);
  await expect(register(owner)).toHaveCount(0);
  await takes(owner).click();
  await register(owner).click();

  // The owner marks one absent and one late.
  await expect(title(owner)).toBeVisible();
  await mark(owner, "Fatima Bakr", "Absent").click();
  await mark(owner, "Sara Bakr", "Late").click();
  await owner.getByRole("button", { name: "Save: 2 not present" }).click();
  await expect(toast(owner, "Attendance saved")).toBeVisible();

  // Fatima's mother gets no notice: this isn't the daily register.
  const mother = await as("guardian-24"); // Samira Bakr
  await open(mother, "/?student=student-22");
  await expect(
    mother
      .getByRole("main")
      .getByText(/Fatima/)
      .first(),
  ).toBeVisible();
  await expect(mother.getByText("Fatima was marked absent today")).toHaveCount(0);

  // The helper sees those marks and corrects one. He can't mark his own daughter.
  await openGroup(helper, group);
  await main(helper)
    .getByRole("link", { name: `Change attendance: ${group}` })
    .click();
  await expect(title(helper)).toBeVisible();
  await expect(helper.getByText(/^Already taken today\./)).toBeVisible();
  await expect(mark(helper, "Sara Bakr", "Late")).toHaveAttribute("aria-pressed", "true");
  await expect(mem(helper, "Sofia Zaman")).toContainText(
    "Your child. Someone else who runs this group marks this child.",
  );
  await expect(mem(helper, "Sofia Zaman").getByRole("button")).toHaveCount(0);
  // Pressing the chosen mark again makes her present.
  await mark(helper, "Fatima Bakr", "Absent").click();
  await helper.getByRole("button", { name: "Save: 1 not present" }).click();
  await expect(toast(helper, "Attendance saved")).toBeVisible();
  const path = new URL(owner.url()).pathname;
  await open(owner, path);
  await expect(owner.getByRole("group", { name: "Fatima Bakr Present" })).toBeVisible();
  await expect(mark(owner, "Fatima Bakr", "Absent")).toHaveAttribute("aria-pressed", "false");
  await expect(mark(owner, "Sara Bakr", "Late")).toHaveAttribute("aria-pressed", "true");

  // Whoever doesn't run it is refused, the principal too, and its families have no way to it.
  for (const page of [principal, await as("staff-homeroom-3"), mother]) {
    await openGroup(page, group);
    await expect(register(page)).toHaveCount(0);
    await open(page, path);
    await expect(page.getByText("You don't have permission to do that.")).toBeVisible();
    await expect(page.getByRole("main")).not.toContainText("Bakr");
  }

  // On a day it doesn't meet there is nothing to take.
  let edit = await editGroup(principal, group);
  await edit.getByRole("checkbox", { name: "Fri", exact: true }).check();
  await saveGroup(principal, edit, group);
  await open(owner, path);
  await expect(
    owner.getByText("This group doesn't meet today, so there is no register to take."),
  ).toBeVisible();
  await expect(owner.getByRole("button", { name: /^Save/ })).toHaveCount(0);

  // The helper leaves, and can't open it any more. Turned off, it is gone for the owner as well.
  edit = await editGroup(principal, group);
  await edit.getByText("Others who also run it").click();
  await staffPicker(edit)
    .getByRole("checkbox", { name: /^Daniel Toure/ })
    .uncheck();
  await saveGroup(principal, edit, group);
  await open(helper, path);
  await expect(helper.getByText("You don't have permission to do that.")).toBeVisible();
  await openGroup(owner, group);
  await takes(owner).click();
  await expect(register(owner)).toHaveCount(0);
  await open(owner, path);
  await expect(owner.getByText("We couldn't find that. It may have been deleted.")).toBeVisible();

  await deleteGroup(principal, group);
});

// Issue 815. Sofia's sister Layla is in no other journey, and the group is this test's own.
// Issue 998: the row that writes to families came late and pushed the switch away under a finger.
test("a group's attendance switch stays put while the page is still loading", async ({ as }) => {
  const group = own("chess");
  const principal = await as("staff-principal");
  const owner = await as("staff-quran"); // Sheikh Idris Diallo
  await allowAttendance(principal);
  await openGroups(principal);
  const form = await newGroup(principal);
  await form.getByLabel("Name", { exact: true }).fill(group);
  await form.getByRole("radio", { name: "Activity", exact: true }).check();
  await form.getByLabel("Owner").selectOption({ label: "Sheikh Idris Diallo" });
  await make(principal, form, group);
  await addStudents(principal, group, ["Fatima Bakr"]);

  let answer = () => {};
  const families = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await owner.route("**/rpc/messaging/groupRecipients", async (route) => {
    await families;
    await route.continue();
  });
  await openGroup(owner, group);
  const takes = owner.getByRole("checkbox", { name: "Take attendance in this group", exact: true });
  await takes.hover();
  await owner.mouse.down();
  answer();
  await expect(owner.getByRole("link", { name: "Message the families" })).toBeVisible();
  await owner.mouse.up();
  await expect(takes).toBeChecked();
  await expect(
    owner.getByRole("link", { name: `Take attendance: ${group}`, exact: true }),
  ).toBeVisible();
  await deleteGroup(principal, group);
});

test("the office marks a child in a group only their own parent runs", async ({ as }) => {
  const group = own("coding club");
  const mem = (page: Page, name: string) =>
    page.getByRole("main").getByRole("listitem").filter({ hasText: name });
  const principal = await as("staff-principal");
  await allowAttendance(principal);
  await openGroups(principal);
  const form = await newGroup(principal);
  await form.getByLabel("Name", { exact: true }).fill(group);
  await form.getByRole("radio", { name: "Activity", exact: true }).check();
  await form.getByLabel("Owner").selectOption({ label: "Daniel Toure" });
  await make(principal, form, group);
  await addStudents(principal, group, ["Layla Zaman", "Sara Bakr"]);

  // Her father, who runs it, turns attendance on and saves everyone else.
  const father = await as("staff-homeroom-4"); // Daniel Toure
  await openGroup(father, group);
  await father.getByRole("checkbox", { name: "Take attendance in this group" }).click();
  await father.getByRole("link", { name: `Take attendance: ${group}` }).click();
  await expect(mem(father, "Layla Zaman")).toContainText(
    "Your child. The office marks this child.",
  );
  await expect(mem(father, "Layla Zaman").getByRole("button")).toHaveCount(0);
  await mem(father, "Sara Bakr").getByRole("button", { name: "Absent" }).click();
  await father.getByRole("button", { name: "Save: 1 not present" }).click();
  await expect(toast(father, "Attendance saved")).toBeVisible();
  const register = new URL(father.url()).pathname;

  // The office finds Layla on Home and marks her. Nobody else in the group is listed.
  const office = await as("staff-office");
  await open(office, "/");
  const waiting = mem(office, "Layla Zaman").filter({ hasText: group });
  await waiting.getByRole("link", { name: `Layla Zaman · ${group}` }).click();
  await expect(office.getByRole("heading", { name: `Attendance: ${group}` })).toBeVisible();
  await expect(office.getByText("Other students aren't listed.")).toBeVisible();
  await expect(mem(office, "Sara Bakr")).toHaveCount(0);
  await mem(office, "Layla Zaman").getByRole("button", { name: "Absent" }).click();
  await office.getByRole("button", { name: "Save: 1 not present" }).click();
  await expect(toast(office, "Attendance saved")).toBeVisible();
  await open(office, "/");
  await expect(office.getByRole("heading", { name: "Today's absences" })).toBeVisible();
  await expect(waiting).toHaveCount(0);

  // On an Arabic phone, the office corrects it from Groups.
  const phone = await as("staff-office", { phone: true, language: "ar" });
  await open(phone, "/groups");
  await row(phone, group).tap();
  await phone.getByRole("link", { name: `تغيير الحضور: ${group}` }).tap();
  await expect(phone.getByText("ولا يظهر هنا الطلاب الآخرون.")).toBeVisible();
  await phone
    .getByRole("main")
    .getByRole("button", { name: /^متأخر، / })
    .tap();
  await phone.getByRole("button", { name: "حفظ: طالب واحد غير حاضر" }).tap();
  await expect(toast(phone, "تم حفظ الحضور")).toBeVisible();

  // Her father sees the result, and still can't change it.
  await open(father, register);
  await expect(mem(father, "Layla Zaman")).toContainText("Late");
  await expect(mem(father, "Layla Zaman")).toContainText("The office marks this child.");
  await expect(mem(father, "Layla Zaman").getByRole("button")).toHaveCount(0);

  // Someone else runs it too: the office is turned away, and that person marks her.
  const edit = await editGroup(principal, group);
  await addStaff(edit, "Hana Saleh");
  await saveGroup(principal, edit, group);
  await open(office, register);
  await expect(office.getByText("You don't have permission to do that.")).toBeVisible();
  await expect(office.getByRole("main")).not.toContainText("Layla");
  const hana = await as("staff-homeroom-0");
  await open(hana, register);
  const late = mem(hana, "Layla Zaman").getByRole("button", { name: "Late" });
  await expect(late).toHaveAttribute("aria-pressed", "true");
  await open(father, register);
  await expect(mem(father, "Layla Zaman")).toContainText("Someone else who runs this group");

  await deleteGroup(principal, group);
});

test("on Arabic phones the principal makes a team and its coach takes the register", async ({
  as,
}) => {
  const team = own("فريق الجري");
  const principal = await as("staff-principal", { phone: true, language: "ar" });
  const coach = await as("staff-science", { phone: true, language: "ar" }); // Imran Siddiqui
  const toGroups = async (page: Page) => {
    await open(page, "/");
    await page.getByRole("link", { name: "المزيد", exact: true }).tap();
    await page.getByRole("link", { name: /^المجموعات/ }).tap();
    await expect(page.getByRole("heading", { name: "المجموعات", exact: true })).toBeVisible();
  };

  await allowAttendance(principal, "يمكن للمجموعات أخذ الحضور");
  await toGroups(principal);
  await principal.getByRole("button", { name: "مجموعة جديدة" }).tap();
  const form = principal.getByRole("dialog", { name: "مجموعة جديدة" });
  await form.getByLabel("الاسم", { exact: true }).fill(team);
  await form.getByRole("radio", { name: "نشاط", exact: true }).check();
  await form.getByLabel("المسؤول").selectOption({ label: "Imran Siddiqui" });
  await form.getByRole("button", { name: "إنشاء المجموعة" }).tap();
  await expect(form).toHaveCount(0);
  await principal.getByRole("button", { name: "إضافة طلاب" }).tap();
  // The name is isolated, so a Latin one doesn't reorder the Arabic question.
  const students = principal.getByRole("dialog", { name: `من في \u2068${team}\u2069؟` });
  await students.getByRole("searchbox", { name: "ابحث عن طالب" }).fill("رقية صديقي");
  await students.getByRole("checkbox", { name: /^رقية صديقي/ }).check();
  await students.getByRole("button", { name: "حفظ طالب واحد" }).tap();
  await expect(students).toHaveCount(0);
  await expect(principal.getByRole("main")).toContainText("رقية صديقي");
  await toGroups(principal);
  await expect(row(principal, team)).toContainText("طالب واحد");
  await row(principal, team).tap();

  await toGroups(coach);
  await row(coach, team).tap();
  await coach.getByRole("checkbox", { name: "أخذ الحضور في هذه المجموعة" }).tap();
  await coach.getByRole("link", { name: `أخذ الحضور: ${team}` }).tap();
  await expect(coach.getByRole("heading", { name: `الحضور: ${team}` })).toBeVisible();
  const late = coach.getByRole("main").getByRole("button", { name: /^متأخر، / });
  await late.tap();
  await coach.getByRole("button", { name: "حفظ: طالب واحد غير حاضر" }).tap();
  await expect(toast(coach, "تم حفظ الحضور")).toBeVisible();
  await open(coach, new URL(coach.url()).pathname);
  await expect(late).toHaveAttribute("aria-pressed", "true");

  await principal.getByRole("button", { name: "تعديل المجموعة" }).tap();
  await principal.getByRole("button", { name: "حذف المجموعة" }).tap();
  await expect(principal).toHaveURL(/\/groups$/);
  await expect(row(principal, team)).toHaveCount(0);
});

// @staffing: nobody joins or leaves the staff, but Rania sees every student for a while, so it waits until
// the journeys that look at what she sees are done.
test("the principal lets a teacher make groups, and stops them again @staffing", async ({ as }) => {
  const role = own("group organisers");
  const committee = own("club committee");
  const group = own("garden club");
  const principal = await as("staff-principal");
  const rania = await as("staff-homeroom-5"); // Rania Hamdan
  const newButton = rania.getByRole("button", { name: "New group", exact: true });

  // Before: she reads groups, and the reading group, a private one with none of her students, isn't there.
  await openGroups(rania);
  await expect(row(rania, "Soccer team")).toBeVisible();
  await expect(row(rania, "Reading intervention")).toHaveCount(0);
  await expect(newButton).toHaveCount(0);

  // The role, then a staff group that has it. Making groups means seeing students, so she is told.
  await open(principal, "/permissions");
  await principal.getByRole("button", { name: "New role", exact: true }).click();
  const newRole = principal.getByRole("dialog", { name: "New role" });
  await newRole.getByLabel("Role name").fill(role);
  await newRole.getByRole("checkbox", { name: /^Make and change groups/ }).check();
  await expect(
    newRole.getByRole("checkbox", { name: /^See class lists and student records/ }),
  ).toBeChecked();
  await expect(newRole.getByText("This goes past the usual privacy limits")).toBeVisible();
  await newRole.getByRole("button", { name: "Save anyway" }).click();
  await expect(toast(principal, `Saved ${role}.`)).toBeVisible();
  await principal.getByRole("button", { name: "New group", exact: true }).click();
  const staffGroup = principal.getByRole("dialog", { name: "New group" });
  await staffGroup.getByLabel("Group name").fill(committee);
  await staffGroup.getByRole("checkbox", { name: /^Rania Hamdan/ }).check();
  await staffGroup.getByRole("checkbox", { name: role, exact: true }).check();
  await staffGroup.getByRole("button", { name: "Save", exact: true }).click();
  await expect(toast(principal, `Saved ${committee}.`)).toBeVisible();

  // Rania makes a group, which is hers unless she says otherwise, and sees every group, private too.
  await openGroups(rania);
  await expect(row(rania, "Reading intervention")).toBeVisible();
  const form = await newGroup(rania);
  await form.getByLabel("Name", { exact: true }).fill(group);
  await make(rania, form, group);
  await addStudents(rania, group, ["Tariq Barakat"]);
  await openGroup(rania, group);
  await expect(main(rania)).toContainText("Run by Rania Hamdan");

  // She has a change ready to save when the principal takes the role from her group.
  const edit = await editGroup(rania, group);
  await edit.getByLabel("Name", { exact: true }).fill("Journey: too late");
  await principal.getByRole("button", { name: `Edit ${committee}`, exact: true }).click();
  await principal
    .getByRole("dialog", { name: `Edit ${committee}` })
    .getByRole("button", { name: "Delete group" })
    .click();
  await expect(toast(principal, `Deleted ${committee}.`)).toBeVisible();
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(edit.getByText("You don't have permission to do that.")).toBeVisible();

  // She still runs her group, as it was, and can change none.
  await openGroups(rania);
  await expect(row(rania, group)).toBeVisible();
  await expect(row(rania, "Reading intervention")).toHaveCount(0);
  await expect(rania.getByRole("button", { name: /^New group/ })).toHaveCount(0);

  await principal.getByRole("button", { name: `Edit ${role}`, exact: true }).click();
  await principal
    .getByRole("dialog", { name: `Edit ${role}` })
    .getByRole("button", { name: "Delete role" })
    .click();
  await expect(toast(principal, `Deleted ${role}.`)).toBeVisible();
  await openGroups(principal);
  await deleteGroup(principal, group);
});

// Issue 962. The students are in no other journey. Their families keep the message sent here.
test("each person sees a group's next meeting first, opens it, and does what they came for", async ({
  as,
}) => {
  const group = own("science club");
  const students = ["Noor Salem", "Maryam Saleh", "Huda Ibrahimovic"];
  const today = /Today, 3:30.PM to 4:30.PM/;
  const next = /Today, 3:30.PM to 4:30.PM · Room 7/;
  const principal = await as("staff-principal");
  const runner = await as("staff-homeroom-3"); // Asma, who teaches all three
  const parent = await as("guardian-14"); // Maryam Saleh's
  const student = await as("student-15"); // Maryam Saleh
  const other = await as("staff-homeroom-1"); // teaches none of them

  await allowAttendance(principal);
  await openGroups(principal);
  const form = await newGroup(principal);
  await form.getByLabel("Name", { exact: true }).fill(group);
  await form.getByRole("radio", { name: "Activity", exact: true }).check();
  await form.getByLabel("Owner").selectOption("staff-homeroom-3");

  await form.getByRole("checkbox", { name: "Wed", exact: true }).check();
  await form.getByLabel("Starts", { exact: true }).fill("15:30");
  await form.getByLabel("Ends", { exact: true }).fill("16:30");
  await form.getByLabel("Room (optional)").fill("Room 7");
  await make(principal, form, group);
  await addStudents(principal, group, students);
  await openGroups(principal);

  // Whoever manages groups: the next meeting is on the row, and the page offers to write to families.
  await expect(row(principal, group)).toContainText(next);
  await openGroup(principal, group);
  await expect(principal.getByRole("link", { name: "Message the families" })).toBeVisible();

  // Who runs it takes the register from the page, then writes to each family on its own.
  await openGroups(runner);
  await expect(main(runner).getByRole("region", { name: "You run" })).toContainText(group);
  await openGroup(runner, group);
  await expect(main(runner).getByRole("region", { name: "Next meeting" })).toContainText(today);
  await expect(main(runner).getByRole("region", { name: "Next meeting" })).toContainText(
    "Every week: Wednesday",
  );
  await runner.getByRole("checkbox", { name: "Take attendance in this group" }).click();
  await expect(runner.getByRole("link", { name: `Take attendance: ${group}` })).toBeVisible();
  // Outlined as a button, and above the list so a phone needn't scroll past everyone.
  const write = runner.getByRole("link", { name: "Message the families" });
  await expect(write).not.toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)"); // design-system-allow: the computed "no colour"; proves the outline shows
  const list = main(runner).getByRole("region", { name: "3 students" });
  expect((await write.boundingBox())?.y).toBeLessThan((await list.boundingBox())?.y ?? 0);
  await runner.getByRole("link", { name: `Take attendance: ${group}` }).click();
  await main(runner)
    .getByRole("listitem")
    .filter({ hasText: "Noor Salem" })
    .getByRole("button", { name: "Absent" })
    .click();
  await runner.getByRole("button", { name: "Save: 1 not present" }).click();
  await expect(toast(runner, "Attendance saved")).toBeVisible();
  await runner.getByRole("link", { name: "Back to the group" }).click();
  await expect(main(runner).getByText("Attendance taken")).toBeVisible();
  await runner.getByRole("link", { name: "Message the families" }).click();
  await expect(main(runner).getByRole("checkbox", { name: /Maryam Saleh/ })).toBeChecked();
  await runner.getByRole("textbox", { name: "Subject" }).fill(`${group} today`);
  await runner.getByRole("textbox", { name: "Message" }).fill("Please bring a notebook.");
  await runner.getByRole("button", { name: "Send", exact: true }).click();
  await expect(toast(runner, "Sent in 3 conversations")).toBeVisible();

  // The parent and the student: when and where, and their own child or themself alone.
  for (const [page, heading] of [
    [parent, "Your children in it"],
    [student, "You are in it"],
  ] as const) {
    await openGroups(page);
    await expect(row(page, group)).toContainText(next);
    await expectStudents(page, group, heading, ["Maryam Saleh"]);
    await expect(main(page)).not.toContainText("Noor");
    await expect(main(page).getByText(/^\d+ students?$/)).toHaveCount(0);
    await expect(main(page).getByRole("link", { name: /Message|attendance/ })).toHaveCount(0);
  }

  // Another teacher sees an open group, with no main button.
  await openGroup(other, group);
  await expect(main(other).getByRole("region", { name: "Next meeting" })).toContainText(today);
  await expect(main(other).getByRole("link", { name: /Message|attendance/ })).toHaveCount(0);

  // Run by a teacher who teaches none of them, the page says why there is nobody to message.
  const change = await editGroup(principal, group);
  await change.getByLabel("Owner").selectOption("staff-homeroom-1");
  await saveGroup(principal, change, group);
  await openGroup(other, group);
  await expect(
    main(other).getByText("You can't write to every family in this group."),
  ).toBeVisible();
  await expect(other.getByRole("link", { name: "Message the families" })).toHaveCount(0);

  await deleteGroup(principal, group);
  await open(parent, "/groups");
  await expect(row(parent, group)).toHaveCount(0);
});

test("a group's buttons that fail to load say so and can be tried again", async ({ as }) => {
  const runner = await as("staff-math", { refused: 500 }); // Sara, who runs the soccer team
  const principal = await as("staff-principal");
  await allowAttendance(principal);
  await openGroup(principal, "Soccer team");
  const takes = principal.getByRole("checkbox", { name: "Take attendance in this group" });
  if (!(await takes.isChecked())) await takes.click();
  await expect(takes).toBeChecked();

  for (const call of ["attendance/groupToday", "messaging/groupRecipients"]) {
    const route = `**/rpc/${call}`;
    await runner.route(route, (r) => r.fulfill({ status: 500, body: "{}" }));
    await runner.goto("/groups/group-soccer");
    const again = main(runner).getByRole("button", { name: "Try again" });
    await expect(again).toBeVisible();
    // The rest of the page still works.
    await expect(main(runner).getByRole("region", { name: "Next meeting" })).toBeVisible();
    await runner.unroute(route);
    await again.click();
    await expect(again).toHaveCount(0);
  }
  await expect(
    runner
      .getByRole("link", { name: "Take attendance: Soccer team" })
      .or(runner.getByRole("link", { name: "Change attendance: Soccer team" })),
  ).toBeVisible();
});

test("leaving the kinds page with unsaved changes asks first", async ({ as }) => {
  const principal = await as("staff-principal");
  await open(principal, "/groups/settings");
  const kinds = principal.getByRole("region", { name: "Group kinds" });
  await kinds.getByRole("button", { name: "Add a kind" }).click();
  const ask = principal.getByRole("dialog", { name: "Leave without saving?" });
  await main(principal).getByRole("link", { name: "Groups", exact: true }).click();
  await ask.getByRole("button", { name: "Keep editing" }).click();
  await expect(ask).toHaveCount(0);
  await expect(principal).toHaveURL(/\/groups\/settings$/);
  await main(principal).getByRole("link", { name: "Groups", exact: true }).click();
  await ask.getByRole("button", { name: "Leave", exact: true }).click();
  await expect(principal).toHaveURL(/\/groups$/);
});

test("a group's page opens from its announcement and from the teacher's countdown", async ({
  as,
}) => {
  const group = own("early birds");
  const title = own("bring water");
  const principal = await as("staff-principal");
  const teacher = await as("staff-homeroom-1");
  const parent = await as("guardian-14"); // Maryam Saleh's

  // All Wednesday, so it is the meeting on now whenever this runs.
  await openGroups(principal);
  const form = await newGroup(principal);
  await form.getByLabel("Name", { exact: true }).fill(group);
  await form.getByRole("radio", { name: "Activity", exact: true }).check();
  await form.getByLabel("Owner").selectOption("staff-homeroom-1");

  await form.getByRole("checkbox", { name: "Wed", exact: true }).check();
  await form.getByLabel("Starts", { exact: true }).fill("00:00");
  await form.getByLabel("Ends", { exact: true }).fill("23:59");
  await make(principal, form, group);
  await addStudents(principal, group, ["Maryam Saleh"]);

  await open(teacher, "/");
  await teacher.getByRole("region", { name: group }).getByRole("link", { name: group }).click();
  await expect(teacher.getByRole("heading", { name: group, level: 1 })).toBeVisible();

  await open(principal, "/");
  await principal.getByRole("button", { name: "New announcement" }).click();
  const notice = principal.getByRole("dialog", { name: "New announcement" });
  await notice.getByRole("combobox", { name: "Send to" }).click();
  await principal.getByRole("option", { name: `${group} families`, exact: true }).click();
  await notice.getByLabel("Title").fill(title);
  await notice.getByLabel("Message").fill("It will be warm.");
  await notice.getByRole("button", { name: "Post" }).click();
  await expect(toast(principal, "Posted")).toBeVisible();

  await open(parent, "/");
  await parent.getByRole("button", { name: title }).click();
  await parent.getByRole("link", { name: `Open group: ${group}` }).click();
  await expect(parent.getByRole("heading", { name: group, level: 1 })).toBeVisible();

  await open(principal, "/");
  await principal.getByRole("button", { name: title }).click();
  const shown = principal.getByRole("dialog", { name: title });
  await shown.getByRole("button", { name: "Delete", exact: true }).click();
  await shown.getByRole("button", { name: "Delete for everyone" }).click();
  await expect(shown).toHaveCount(0);
  await deleteGroup(principal, group);
});

// Issue 963. Making a group and choosing who is in it, then the coach of an open group changing their
// own team. The students are Asma's, and only this test's own groups name them.
test("the principal makes a group in two steps, and its coach adds and removes a student and undoes it", async ({
  as,
}) => {
  test.slow();
  const team = own("running team");
  const circle = own("reading circle");
  const principal = await as("staff-principal");
  const coach = await as("staff-homeroom-3"); // Asma Qureshi
  const parent = await as("guardian-14"); // Maryam Saleh's
  const other = await as("staff-homeroom-1");
  const change = (page: Page) => page.getByRole("button", { name: /^(Add|Change) students$/ });
  const runners = principal.getByRole("checkbox", {
    name: "Let people who run an open group change its students",
  });

  try {
    await openGroups(principal);
    for (const [name, kind] of [
      [team, "Activity"],
      [circle, "Support"],
    ] as const) {
      await openGroups(principal);
      const form = await newGroup(principal);
      await form.getByLabel("Name", { exact: true }).fill(name);
      await form.getByRole("radio", { name: kind, exact: true }).check();
      await form.getByLabel("Owner").selectOption("staff-homeroom-3");
      await make(principal, form, name);
      await addStudents(principal, name, ["Noor Salem"]);
    }

    // The coach: what is ticked is kept when the pop-up closes, until saved or thrown away.
    await openGroup(coach, team);
    let dialog = await whoIsIn(coach, team);
    await tick(dialog, "Maryam Saleh");
    await coach.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    dialog = await whoIsIn(coach, team);
    await expect(dialog.getByRole("checkbox", { name: /^Maryam Saleh/ })).toBeChecked();
    await dialog.getByRole("button", { name: "Throw away changes" }).click();
    await expect(dialog).toHaveCount(0);

    // Adds one, takes it back, adds again.
    await addStudents(coach, team, ["Maryam Saleh"], 2);
    await expect(coach.getByText(`2 students in ${team}.`)).toBeVisible();
    await coach.getByRole("button", { name: "Undo" }).click();
    await expect(coach.getByText("Undone.", { exact: true })).toBeVisible();
    await expect(main(coach).getByRole("region", { name: "1 student" })).toBeVisible();
    // Her tick from before the Undo never shows: the pop-up waits for the fresh list (issue 998).
    const list = "**/rpc/groups/candidates";
    let answer = () => {};
    const fresh = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const asked = coach.waitForRequest(list);
    await coach.route(list, async (route) => {
      await fresh;
      await route.continue();
    });
    dialog = await whoIsIn(coach, team);
    await asked;
    await expect(dialog.locator('[data-slot="skeleton"]').first()).toBeVisible();
    await expect(dialog.getByRole("checkbox")).toHaveCount(0);
    answer();
    await expect(dialog.getByRole("checkbox", { name: /^Maryam Saleh/ })).not.toBeChecked();
    await coach.unroute(list);
    await tick(dialog, "Maryam Saleh");
    await saveStudents(dialog, 2);
    await expect(dialog).toHaveCount(0);
    await expectStudents(parent, team, "Your children in it", ["Maryam Saleh"]);

    // Removes one, and takes that back too.
    await openGroup(coach, team);
    dialog = await whoIsIn(coach, team);
    await tick(dialog, "Noor Salem", false);
    await saveStudents(dialog, 1);
    await coach.getByRole("button", { name: "Undo" }).click();
    await expect(main(coach).getByRole("region", { name: "2 students" })).toBeVisible();

    // A private group stays with who manages groups; another teacher and a family can't change either.
    await openGroup(coach, circle);
    await expect(change(coach)).toHaveCount(0);
    await openGroup(other, team);
    await expect(change(other)).toHaveCount(0);
    await openGroup(parent, team);
    await expect(change(parent)).toHaveCount(0);

    // The school can turn it off, and the coach's button goes.
    await open(principal, "/groups/settings");
    await runners.click();
    await expect(runners).not.toBeChecked();
    await openGroup(coach, team);
    await expect(change(coach)).toHaveCount(0);

    // A deleted group comes back with its students.
    await deleteGroup(principal, team);
    await principal.getByRole("button", { name: "Undo" }).click();
    await expect(toast(principal, `${team} is back.`)).toBeVisible();
    await expectStudents(principal, team, "2 students", ["Noor Salem", "Maryam Saleh"]);
  } finally {
    await open(principal, "/groups/settings");
    if (!(await runners.isChecked())) await runners.click();
    await expect(runners).toBeChecked();
    for (const name of [team, circle]) {
      await openGroups(principal);
      if (await row(principal, name).count()) await deleteGroup(principal, name);
    }
  }
});

// Issue 964. The group is this test's own, and meets today and tomorrow. Its meeting is on again at
// the end, so Maryam's Home is left as it was.
test("the coach calls off today's meeting, its family and student see that, and it is on after all", async ({
  as,
}) => {
  const group = own("archery");
  const reason = own("rain");
  const principal = await as("staff-principal");
  await openGroups(principal);
  const form = await newGroup(principal);
  await form.getByLabel("Name", { exact: true }).fill(group);
  await form.getByRole("radio", { name: "Activity", exact: true }).check();
  await form.getByLabel("Owner").selectOption("staff-homeroom-3");
  await form.getByRole("checkbox", { name: "Wed", exact: true }).check();
  await form.getByRole("checkbox", { name: "Thu", exact: true }).check();
  await form.getByLabel("Starts", { exact: true }).fill("15:30");
  await form.getByLabel("Ends", { exact: true }).fill("16:30");
  await make(principal, form, group);
  await addStudents(principal, group, ["Maryam Saleh"]);

  // The coach: what is typed stays when the pop-up closes.
  const coach = await as("staff-homeroom-3"); // Asma Qureshi
  await openGroup(coach, group);
  const callOff = coach.getByRole("button", { name: "Call off this meeting" });
  const dialog = coach.getByRole("dialog", { name: `Call off a meeting of ${group}` });
  await callOff.click();
  await expect(
    dialog.getByText(
      "The students, 1 family and anyone else who runs the group get a message now.",
    ),
  ).toBeVisible();
  await dialog.getByLabel("Why? (optional)").fill(reason);
  await coach.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(callOff).toBeFocused();
  await callOff.click();
  await expect(dialog.getByLabel("Why? (optional)")).toHaveValue(reason);
  await dialog.getByRole("button", { name: "Call it off" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(coach.getByText("Called off. Messages are on their way.")).toBeVisible();
  const offList = (page: Page) => page.getByRole("list", { name: "Called-off meetings" });
  await expect(offList(coach)).toContainText("Not meeting today");
  await expect(offList(coach)).toContainText(reason);
  await expect(main(coach).getByRole("region", { name: "Next meeting" })).toContainText("Tomorrow");

  // Her parent: Home says so, the group and the calendar too, with nothing to press.
  const parent = await as("guardian-14", { phone: true });
  await open(parent, "/");
  const news = parent.getByRole("listitem").filter({ hasText: `${group} is off today` });
  await expect(news).toContainText(reason);
  await news.getByRole("link", { name: "Open group" }).tap();
  await expect(offList(parent)).toContainText("Not meeting today");
  await expect(parent.getByRole("button", { name: /Call off|on after all/ })).toHaveCount(0);
  await open(parent, "/calendar?date=2026-12-09");
  await parent.getByRole("button", { name: "Agenda", exact: true }).tap();
  const meeting = parent.getByRole("main").getByRole("button", { name: new RegExp(group) });
  await expect(meeting.first()).toContainText("Called off");

  // The student, on an Arabic phone.
  const student = await as("student-15", { phone: true, language: "ar" }); // Maryam Saleh
  await open(student, "/");
  await expect(student.getByText(`لا لقاء لـ\u2068${group}\u2069 اليوم`)).toBeVisible();

  // The office sees it is off, and can't put it back.
  const office = await as("staff-office");
  await openGroup(office, group);
  await expect(offList(office)).toContainText(reason);
  await expect(office.getByRole("button", { name: /Call off|on after all/ })).toHaveCount(0);

  // Whoever manages groups puts it back, and the news leaves Home.
  await openGroup(principal, group);
  await offList(principal)
    .getByRole("button", { name: /^It is on after all/ })
    .click();
  await expect(principal.getByText(/^It is on after all\. Those who were told/)).toBeVisible();
  await expect(offList(principal)).toHaveCount(0);
  await open(parent, "/");
  await expect(parent.getByRole("heading", { name: "Needs your attention" })).toBeVisible();
  await expect(parent.getByText(`${group} is off today`)).toHaveCount(0);

  await deleteGroup(principal, group);
});
