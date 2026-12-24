import { randomInt } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";
import { open, test, toast } from "./people.ts";

// Groups that aren't classes (issue 595). Each test makes groups under a name of its own and deletes them.
// Only the first one changes the school's kinds: they save as one list, so two tests would undo each other.
// "Groups can take attendance" is only ever turned on. The fake school's today is Wednesday, Dec 9.
test.describe.configure({ timeout: 90_000 });

/** A name no other test or run uses. */
const own = (name: string) => `Journey ${randomInt(100_000, 1_000_000)}: ${name}`;

const card = (page: Page, group: string) =>
  page
    .getByRole("main")
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name: group, exact: true }) });

/** Opens Groups afresh and waits for its own heading. */
async function openGroups(page: Page) {
  await open(page, "/groups");
  await expect(page.getByRole("heading", { name: "Groups", exact: true, level: 1 })).toBeVisible();
}

/** What a group's card says to this person: how many students they see, and who. */
async function expectStudents(page: Page, group: string, count: string, names: string) {
  await expect(card(page, group).getByRole("term").filter({ hasText: count })).toBeVisible();
  await expect(card(page, group).getByText(names, { exact: true })).toBeVisible();
}

const picker = (form: Locator, list: "Students" | "Staff who run it") =>
  form.getByRole("group", { name: new RegExp(`^${list} \\(`) });
const person = (form: Locator, list: "Students" | "Staff who run it", name: string) =>
  picker(form, list).getByRole("checkbox", { name: new RegExp(`^${name}`) });

/** Finds someone by typing their name, and ticks them. */
async function add(form: Locator, list: "Students" | "Staff who run it", ...names: string[]) {
  const find = picker(form, list).getByRole("searchbox", { name: `Find: ${list}` });
  for (const name of names) {
    await find.fill(name.toUpperCase());
    await person(form, list, name).check();
  }
  await find.fill("");
}

async function newGroup(page: Page) {
  await page.getByRole("button", { name: "New group", exact: true }).click();
  return page.getByRole("dialog", { name: "New group", exact: true });
}

async function editGroup(page: Page, group: string) {
  await page.getByRole("button", { name: `Edit ${group}`, exact: true }).click();
  return page.getByRole("dialog", { name: `Edit ${group}`, exact: true });
}

async function saveGroup(page: Page, form: Locator, group: string) {
  await form.getByRole("button", { name: "Save group" }).click();
  await expect(toast(page, `${group} saved`)).toBeVisible();
  await expect(form).toHaveCount(0);
}

async function deleteGroup(page: Page, group: string) {
  const form = await editGroup(page, group);
  await form.getByRole("button", { name: "Delete group" }).click();
  await expect(toast(page, `${group} deleted`)).toBeVisible();
  await expect(card(page, group)).toHaveCount(0);
}

/** Lets groups take attendance, if no other test has yet. The box is ticked once the save comes back. */
async function allowAttendance(page: Page, name = "Groups can take attendance") {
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
  await expect(card(page, group)).toHaveCount(0);
  await expectInSearch(page, group, false);
}

test("a private kind's group shows each person only the students they may see, until the principal opens the kind", async ({
  as,
}) => {
  const kind = own("speech help");
  const renamed = `${kind} 2`;
  const group = own("speech circle");
  const both = "Mariam Suleiman and Zainab Osman";
  const onlyStaff = "Only its staff, and each student's own teachers and family, see who is in it.";
  const principal = await as("staff-principal");
  const kinds = principal.getByRole("dialog", { name: "Group kinds" });
  const problem = kinds.getByRole("alert");
  const saveKinds = async () => {
    await kinds.getByRole("button", { name: "Save kinds" }).click();
    await expect(toast(principal, "Group kinds saved").first()).toBeVisible();
    await expect(kinds).toHaveCount(0);
  };

  // The principal adds a kind. A blank name and one already taken are refused, and she corrects it.
  await open(principal, "/");
  await principal.getByRole("link", { name: "Groups", exact: true }).click();
  await principal.getByRole("button", { name: "Group kinds" }).click();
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

  // She makes a group of that kind, run by Hana, for a 2nd and a 3rd grader. It needs a name first.
  const form = await newGroup(principal);
  await form.getByRole("button", { name: "Save group" }).click();
  await expect(form.getByText("Give the group a name.")).toBeVisible();
  await expect(form.getByLabel("Name", { exact: true })).toBeFocused();
  await form.getByLabel("Name", { exact: true }).fill(group);
  await form.getByRole("radio", { name: new RegExp(`^${kind}`) }).check();
  await form.getByLabel("Owner").selectOption({ label: "Hana Saleh" });
  await add(form, "Students", "Mariam Suleiman", "Zainab Osman");
  await saveGroup(principal, form, group);
  await expectStudents(principal, group, "2 students", both);
  await expect(card(principal, group).getByText(onlyStaff)).toBeVisible();

  // Hana runs it and sees everyone in it; she can't change it.
  const runner = await as("staff-homeroom-0");
  await open(runner, "/");
  await runner.getByRole("link", { name: "Groups", exact: true }).click();
  await expectStudents(runner, group, "2 students", both);
  await expect(card(runner, group)).toContainText("Hana Saleh");
  await expect(runner.getByRole("button", { name: /^(Edit|New group|Group kinds)/ })).toHaveCount(
    0,
  );
  await expectInSearch(runner, group, true);
  // Asma teaches Zainab, so sees her alone. The office sees every student already.
  const teacher = await as("staff-homeroom-3");
  await openGroups(teacher);
  await expectStudents(teacher, group, "1 student", "Zainab Osman");
  await expect(card(teacher, group)).not.toContainText("Mariam");
  const office = await as("staff-office");
  await openGroups(office);
  await expectStudents(office, group, "2 students", both);
  await expect(office.getByRole("button", { name: /^(Edit|New group|Group kinds)/ })).toHaveCount(
    0,
  );
  // Each family, and each student, sees their own name and nobody else's.
  const parent = await as("guardian-17"); // Leila Suleiman
  const student = await as("student-38"); // Zainab Osman
  const expectFamilies = async () => {
    await openGroups(parent);
    await expectStudents(parent, group, "1 student", "Mariam Suleiman");
    await expect(card(parent, group)).not.toContainText("Zainab");
    await openGroups(student);
    await expectStudents(student, group, "1 student", "Zainab Osman");
    await expect(card(student, group)).not.toContainText("Mariam");
  };
  await expectFamilies();
  // A teacher of neither, the bookkeeper, and a family with nobody in it don't learn that it exists.
  const stranger = await as("staff-homeroom-5"); // Rania Hamdan
  await expectNoGroup(stranger, group);
  await expectNoGroup(await as("staff-billing"), group);
  await expectNoGroup(await as("guardian-19"), group);

  // The principal renames the kind and opens it. She is warned first, and it can't be removed while used.
  await principal.getByRole("button", { name: "Group kinds" }).click();
  await expect(kinds.getByRole("button", { name: `Remove ${kind}`, exact: true })).toBeDisabled();
  await kinds.getByRole("textbox").last().fill(renamed);
  await kinds.getByRole("checkbox", { name: `${renamed} is private` }).uncheck();
  await expect(kinds.getByText(/^Once this kind is open, every teacher/)).toBeVisible();
  await saveKinds();
  await expect(card(principal, group).getByText(renamed, { exact: true })).toBeVisible();
  await expect(card(principal, group).getByText(onlyStaff)).toHaveCount(0);

  // Now any teacher sees the whole group. Families still see only their own child.
  await openGroups(stranger);
  await expectStudents(stranger, group, "2 students", both);
  await expect(card(stranger, group).getByText(renamed, { exact: true })).toBeVisible();
  await expectFamilies();

  // The group goes, for everyone; then nothing uses the kind, and it can go too.
  await deleteGroup(principal, group);
  await principal.getByRole("button", { name: "Group kinds" }).click();
  await kinds.getByRole("button", { name: `Remove ${renamed}`, exact: true }).click();
  await saveKinds();
  const again = await newGroup(principal);
  await expect(again.getByRole("radio", { name: /^Activity/ })).toBeVisible();
  await expect(again.getByRole("radio", { name: new RegExp(kind) })).toHaveCount(0);
  await again.getByRole("button", { name: "Cancel" }).click();
  for (const page of [runner, parent, student]) {
    await openGroups(page);
    await expect(card(page, group)).toHaveCount(0);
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

  // The principal sets it up. A meeting time with no day, and one that ends before it starts, are refused.
  await openGroups(principal);
  const form = await newGroup(principal);
  await form.getByLabel("Name", { exact: true }).fill(club);
  await form.getByRole("radio", { name: "Activity", exact: true }).check();
  await form.getByLabel("Owner").selectOption({ label: "James Whitaker" });
  await add(form, "Students", "Ismail Sharif", "Huda Hamdan");
  await expect(picker(form, "Students")).toContainText("2 chosen");
  await form.getByRole("checkbox", { name: "Meets at set times" }).check();
  await form.getByLabel("Starts", { exact: true }).fill("15:15");
  await form.getByLabel("Ends", { exact: true }).fill("14:00");
  await form.getByLabel("Room (optional)").fill("Room 12");
  await form.getByRole("button", { name: "Save group" }).click();
  await expect(form.getByText("Choose at least one day.")).toBeVisible();
  await form.getByRole("checkbox", { name: "Thu", exact: true }).check();
  await form.getByRole("button", { name: "Save group" }).click();
  await expect(form.getByText("It must end after it starts.")).toBeVisible();
  await form.getByLabel("Ends", { exact: true }).fill("16:00");
  await saveGroup(principal, form, club);
  await expect(card(principal, club)).toContainText(/Thu · 3:15.PM–4:00.PM · Room 12/);

  // It is on the calendar of who runs it, who is in it and their families, and of nobody else.
  await expectMeeting(james, club, true);
  await expectMeeting(huda, club, true);
  await expectMeeting(sharif, club, true);
  await expectMeeting(elif, club, false);
  await expectMeeting(malik, club, false);
  await openGroups(sharif);
  await expectStudents(sharif, club, "1 student", "Ismail Sharif");
  await expect(card(sharif, club)).not.toContainText("Huda");
  const brother = await as("student-43"); // Ali Sharif
  await openGroups(brother);
  await expect(card(brother, club)).toHaveCount(0);

  // Musa takes Huda's place, Elif takes over from James, and the club gets a new name.
  const edit = await editGroup(principal, club);
  await edit.getByLabel("Name", { exact: true }).fill(renamed);
  await edit.getByLabel("Owner").selectOption({ label: "Elif Yilmaz" });
  await person(edit, "Students", "Huda Hamdan").uncheck();
  await add(edit, "Students", "Musa Malik");
  await saveGroup(principal, edit, renamed);
  await expect(card(principal, club)).toHaveCount(0);

  await openGroups(malik);
  await expectStudents(malik, renamed, "1 student", "Musa Malik");
  await openGroups(sharif);
  await expectStudents(sharif, renamed, "1 student", "Ismail Sharif");
  await expect(card(sharif, renamed)).toContainText("Elif Yilmaz");
  await openGroups(huda);
  await expect(card(huda, renamed)).toHaveCount(0);
  await expectMeeting(malik, renamed, true);
  await expectMeeting(elif, renamed, true);
  await expectMeeting(huda, renamed, false);
  await expectMeeting(james, renamed, false);

  // Deleted, it leaves their calendars too.
  await deleteGroup(principal, renamed);
  await expectMeeting(malik, renamed, false);
  await expectMeeting(elif, renamed, false);
  await openGroups(sharif);
  await expect(card(sharif, renamed)).toHaveCount(0);
});

test("a group's owner turns its attendance on and both who run it take the register, which nobody else opens", async ({
  as,
}) => {
  const group = own("robotics");
  const register = (page: Page) =>
    page.getByRole("link", { name: `Take attendance: ${group}`, exact: true });
  const takes = (page: Page) =>
    page.getByRole("checkbox", { name: `Take attendance in ${group}`, exact: true });
  const row = (page: Page, name: string) =>
    page.getByRole("main").getByRole("listitem").filter({ hasText: name });
  const mark = (page: Page, name: string, status: string) =>
    row(page, name).getByRole("button", { name: `${status}, ${name}`, exact: true });
  const title = (page: Page) => page.getByRole("heading", { name: `Attendance: ${group}` });
  const principal = await as("staff-principal");
  const owner = await as("staff-quran", { refused: 404 }); // Sheikh Idris Diallo
  const helper = await as("staff-homeroom-4"); // Daniel Toure, Sofia's father

  await openGroups(principal);
  await allowAttendance(principal);
  const form = await newGroup(principal);
  await form.getByLabel("Name", { exact: true }).fill(group);
  await form.getByRole("radio", { name: "Activity", exact: true }).check();
  await form.getByLabel("Owner").selectOption({ label: "Sheikh Idris Diallo" });
  await add(form, "Staff who run it", "Daniel Toure");
  await add(form, "Students", "Fatima Bakr", "Sara Bakr", "Sofia Zaman");
  await saveGroup(principal, form, group);

  // Off until its owner turns it on. The helper can't, and has no register to take yet.
  await openGroups(helper);
  await expect(card(helper, group)).toContainText("No set times");
  await expect(takes(helper)).toHaveCount(0);
  await expect(register(helper)).toHaveCount(0);
  await openGroups(owner);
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
  await openGroups(helper);
  await register(helper).click();
  await expect(title(helper)).toBeVisible();
  await expect(helper.getByText(/^Already taken today\./)).toBeVisible();
  await expect(mark(helper, "Sara Bakr", "Late")).toHaveAttribute("aria-pressed", "true");
  await expect(row(helper, "Sofia Zaman")).toContainText(
    "Your child. Someone else who runs this group marks this child.",
  );
  await expect(row(helper, "Sofia Zaman").getByRole("button")).toHaveCount(0);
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
    await openGroups(page);
    await expect(card(page, group)).toBeVisible();
    await expect(register(page)).toHaveCount(0);
    await open(page, path);
    await expect(page.getByText("You don't have permission to do that.")).toBeVisible();
    await expect(page.getByRole("main")).not.toContainText("Bakr");
  }

  // On a day it doesn't meet there is nothing to take.
  await openGroups(principal);
  let edit = await editGroup(principal, group);
  await edit.getByRole("checkbox", { name: "Meets at set times" }).check();
  await edit.getByRole("checkbox", { name: "Fri", exact: true }).check();
  await saveGroup(principal, edit, group);
  await open(owner, path);
  await expect(
    owner.getByText("This group doesn't meet today, so there is no register to take."),
  ).toBeVisible();
  await expect(owner.getByRole("button", { name: /^Save/ })).toHaveCount(0);

  // The helper leaves, and can't open it any more. Turned off, it is gone for the owner as well.
  edit = await editGroup(principal, group);
  await person(edit, "Staff who run it", "Daniel Toure").uncheck();
  await saveGroup(principal, edit, group);
  await open(helper, path);
  await expect(helper.getByText("You don't have permission to do that.")).toBeVisible();
  await openGroups(owner);
  await takes(owner).click();
  await expect(register(owner)).toHaveCount(0);
  await open(owner, path);
  await expect(owner.getByText("We couldn't find that. It may have been deleted.")).toBeVisible();

  await deleteGroup(principal, group);
});

// Issue 815. Sofia's sister Layla is in no other journey, and the group is this test's own.
test("the office marks a child in a group only their own parent runs", async ({ as }) => {
  const group = own("coding club");
  const row = (page: Page, name: string) =>
    page.getByRole("main").getByRole("listitem").filter({ hasText: name });
  const principal = await as("staff-principal");
  await openGroups(principal);
  await allowAttendance(principal);
  const form = await newGroup(principal);
  await form.getByLabel("Name", { exact: true }).fill(group);
  await form.getByRole("radio", { name: "Activity", exact: true }).check();
  await form.getByLabel("Owner").selectOption({ label: "Daniel Toure" });
  await add(form, "Students", "Layla Zaman", "Sara Bakr");
  await saveGroup(principal, form, group);

  // Her father, who runs it, turns attendance on and saves everyone else.
  const father = await as("staff-homeroom-4"); // Daniel Toure
  await openGroups(father);
  await father.getByRole("checkbox", { name: `Take attendance in ${group}` }).click();
  await father.getByRole("link", { name: `Take attendance: ${group}` }).click();
  await expect(row(father, "Layla Zaman")).toContainText(
    "Your child. The office marks this child.",
  );
  await expect(row(father, "Layla Zaman").getByRole("button")).toHaveCount(0);
  await row(father, "Sara Bakr").getByRole("button", { name: "Absent" }).click();
  await father.getByRole("button", { name: "Save: 1 not present" }).click();
  await expect(toast(father, "Attendance saved")).toBeVisible();
  const register = new URL(father.url()).pathname;

  // The office finds Layla on Home and marks her. Nobody else in the group is listed.
  const office = await as("staff-office");
  await open(office, "/");
  const waiting = row(office, "Layla Zaman").filter({ hasText: group });
  await waiting.getByRole("link", { name: `Layla Zaman · ${group}` }).click();
  await expect(office.getByRole("heading", { name: `Attendance: ${group}` })).toBeVisible();
  await expect(office.getByText("Other students aren't listed.")).toBeVisible();
  await expect(row(office, "Sara Bakr")).toHaveCount(0);
  await row(office, "Layla Zaman").getByRole("button", { name: "Absent" }).click();
  await office.getByRole("button", { name: "Save: 1 not present" }).click();
  await expect(toast(office, "Attendance saved")).toBeVisible();
  await open(office, "/");
  await expect(office.getByRole("heading", { name: "Today's absences" })).toBeVisible();
  await expect(waiting).toHaveCount(0);

  // On an Arabic phone, the office corrects it from Groups.
  const phone = await as("staff-office", { phone: true, language: "ar" });
  await open(phone, "/groups");
  await phone.getByRole("link", { name: `أخذ الحضور: ${group}` }).tap();
  await expect(phone.getByText("ولا يظهر هنا الطلاب الآخرون.")).toBeVisible();
  await phone
    .getByRole("main")
    .getByRole("button", { name: /^متأخر، / })
    .tap();
  await phone.getByRole("button", { name: "حفظ: طالب واحد غير حاضر" }).tap();
  await expect(toast(phone, "تم حفظ الحضور")).toBeVisible();

  // Her father sees the result, and still can't change it.
  await open(father, register);
  await expect(row(father, "Layla Zaman")).toContainText("Late");
  await expect(row(father, "Layla Zaman")).toContainText("The office marks this child.");
  await expect(row(father, "Layla Zaman").getByRole("button")).toHaveCount(0);

  // Someone else runs it too: the office is turned away, and that person marks her.
  await openGroups(principal);
  const edit = await editGroup(principal, group);
  await add(edit, "Staff who run it", "Hana Saleh");
  await saveGroup(principal, edit, group);
  await open(office, register);
  await expect(office.getByText("You don't have permission to do that.")).toBeVisible();
  await expect(office.getByRole("main")).not.toContainText("Layla");
  const hana = await as("staff-homeroom-0");
  await open(hana, register);
  const late = row(hana, "Layla Zaman").getByRole("button", { name: "Late" });
  await expect(late).toHaveAttribute("aria-pressed", "true");
  await open(father, register);
  await expect(row(father, "Layla Zaman")).toContainText("Someone else who runs this group");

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

  await toGroups(principal);
  await allowAttendance(principal, "يمكن للمجموعات أخذ الحضور");
  await principal.getByRole("button", { name: "مجموعة جديدة" }).tap();
  const form = principal.getByRole("dialog", { name: "مجموعة جديدة" });
  await form.getByLabel("الاسم", { exact: true }).fill(team);
  await form.getByRole("radio", { name: "نشاط", exact: true }).check();
  await form.getByLabel("المسؤول").selectOption({ label: "Imran Siddiqui" });
  await form.getByRole("searchbox", { name: "بحث: الطلاب" }).fill("رقية صديقي");
  await form.getByRole("checkbox", { name: /^رقية صديقي/ }).check();
  await form.getByRole("button", { name: "حفظ المجموعة" }).tap();
  await expect(form).toHaveCount(0);
  await expect(card(principal, team)).toContainText("طالب واحد");
  await expect(card(principal, team)).toContainText("رقية صديقي");

  await toGroups(coach);
  await coach.getByRole("checkbox", { name: `أخذ الحضور في ${team}` }).tap();
  await coach.getByRole("link", { name: `أخذ الحضور: ${team}` }).tap();
  await expect(coach.getByRole("heading", { name: `الحضور: ${team}` })).toBeVisible();
  const late = coach.getByRole("main").getByRole("button", { name: /^متأخر، / });
  await late.tap();
  await coach.getByRole("button", { name: "حفظ: طالب واحد غير حاضر" }).tap();
  await expect(toast(coach, "تم حفظ الحضور")).toBeVisible();
  await open(coach, new URL(coach.url()).pathname);
  await expect(late).toHaveAttribute("aria-pressed", "true");

  await principal.getByRole("button", { name: `تعديل ${team}` }).tap();
  await principal.getByRole("button", { name: "حذف المجموعة" }).tap();
  await expect(card(principal, team)).toHaveCount(0);
});

// @staffing: nobody joins or leaves the staff, but Rania sees every student for a while, so it waits until
// the journeys that look at what she sees are done.
test("the principal lets a teacher make groups, and stops them again @staffing", async ({ as }) => {
  const role = own("group organisers");
  const committee = own("club committee");
  const group = own("garden club");
  const principal = await as("staff-principal");
  const rania = await as("staff-homeroom-5"); // Rania Hamdan
  const make = rania.getByRole("button", { name: "New group", exact: true });

  // Before: she reads groups, and the reading group, a private one with none of her students, isn't there.
  await openGroups(rania);
  await expect(card(rania, "Soccer team")).toBeVisible();
  await expect(card(rania, "Reading intervention")).toHaveCount(0);
  await expect(make).toHaveCount(0);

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
  await expect(card(rania, "Reading intervention")).toBeVisible();
  const form = await newGroup(rania);
  await form.getByLabel("Name", { exact: true }).fill(group);
  await add(form, "Students", "Tariq Barakat");
  await saveGroup(rania, form, group);
  await expect(card(rania, group)).toContainText("Rania Hamdan");

  // She has a change ready to save when the principal takes the role from her group.
  const edit = await editGroup(rania, group);
  await edit.getByLabel("Name", { exact: true }).fill("Journey: too late");
  await principal.getByRole("button", { name: `Edit ${committee}`, exact: true }).click();
  await principal
    .getByRole("dialog", { name: `Edit ${committee}` })
    .getByRole("button", { name: "Delete group" })
    .click();
  await expect(toast(principal, `Deleted ${committee}.`)).toBeVisible();
  await edit.getByRole("button", { name: "Save group" }).click();
  await expect(edit.getByText(/^That didn't save\./)).toBeVisible();

  // She still runs her group, as it was, and can change none.
  await openGroups(rania);
  await expect(card(rania, group)).toBeVisible();
  await expect(card(rania, "Reading intervention")).toHaveCount(0);
  await expect(rania.getByRole("button", { name: /^(Edit|New group|Group kinds)/ })).toHaveCount(0);

  await principal.getByRole("button", { name: `Edit ${role}`, exact: true }).click();
  await principal
    .getByRole("dialog", { name: `Edit ${role}` })
    .getByRole("button", { name: "Delete role" })
    .click();
  await expect(toast(principal, `Deleted ${role}.`)).toBeVisible();
  await openGroups(principal);
  await deleteGroup(principal, group);
});
