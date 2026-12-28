import { expect, type Locator, type Page } from "@playwright/test";
import {
  choose,
  CLASS_LIST,
  csv,
  family,
  finished,
  importAll,
  importClassWithTeacher,
  STUDENTS,
} from "./import-files.ts";
import { open, test, toast } from "./people.ts";

// A parent says why a child is away today (issue 769), with a class and a family of the test's own.
test.describe.configure({ timeout: 240_000 });

const bottomOf = async (shown: Locator) => {
  const box = await shown.boundingBox();
  return box ? box.y + box.height : Infinity;
};
const wider = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("each parent says why, the teacher corrects the mark, and the office sees every reason @staffing", async ({
  as,
}) => {
  const f = family();
  const office = await as("staff-office");
  const art = await importClassWithTeacher(office, await as("staff-principal"));
  // Sami's parents: Asma and James share a home. The office stopped messages with Karim, who is
  // treated as living apart.
  const child = (parent: string) =>
    csv(
      STUDENTS,
      `${f.id(1)},Sami,${f.name},5,${parent},${f.name},${f.email(parent.toLowerCase())},`,
    );
  await open(office, "/import");
  await importAll(office, "Students and families", child("Asma"), 1);
  await importAll(office, "Class lists", csv(CLASS_LIST, `${art.fileId},${f.id(1)}`));
  for (const parent of ["James", "Karim"]) {
    await open(office, "/import");
    await office
      .getByRole("group", { name: "What to import" })
      .getByRole("button", { name: "Students and families" })
      .click();
    await choose(office, "journey.csv", child(parent));
    await office.getByRole("button", { name: "Check what will happen" }).click();
    await office.getByRole("button", { name: /^Import \d+ changes?$/ }).click();
    await finished(office);
  }
  const teacher = await as(art.teacherId);
  // View as lists only the seeded people, so the test asks the server for the parents' IDs.
  const classes: {
    students: { student: { id: string }; guardians: { id: string; givenName: string }[] }[];
  }[] = await (await teacher.request.get("/api/me/recipients")).json();
  const [sami] = classes.flatMap((c) => c.students);
  const samiId = sami?.student.id ?? "no Sami";
  const idOf = (name: string) =>
    sami?.guardians.find((p) => p.givenName === name)?.id ?? `no ${name}`;
  await open(office, `/students/${samiId}`);
  await office.getByRole("button", { name: `Stop messages about Sami: Karim ${f.name}` }).click();
  const stop = office.getByRole("dialog");
  await stop.getByRole("textbox", { name: /^Reason/ }).fill("Made-up order on file");
  await stop.getByRole("button", { name: "Stop messages about Sami" }).click();
  await expect(stop).toBeHidden();

  const HOME = `/?student=${samiId}`;
  const absence = (page: Page) =>
    page
      .getByRole("main")
      .getByRole("listitem")
      .filter({ hasText: /Sami was marked (absent|late) today/ });
  const mark = async (name: "Absent" | "Late" | "Present") => {
    await open(teacher, `/classes/${art.sectionId}/attendance`);
    const row = teacher.getByRole("group", { name: /^Sami / });
    // Pressing the chosen mark again means present.
    if (name === "Present") await row.getByRole("button", { pressed: true }).click();
    else await row.getByRole("button", { name }).click();
    await teacher.getByRole("button", { name: /^Save: / }).click();
    await expect(toast(teacher, "Attendance saved")).toBeVisible();
  };
  await mark("Absent");

  // Asma, on a phone. She reads where it goes before she sends anything.
  const asma = await as(idOf("Asma"), { phone: true, refused: 500 });
  await asma.setViewportSize({ width: 360, height: 740 });
  await open(asma, HOME);
  const form = asma.getByRole("form", { name: "Why Sami is away" });
  await expect(form.getByText(/^This goes to the school office/)).toBeVisible();
  await expect(form.getByText(/without medical details/)).toBeVisible();
  expect(await wider(asma)).toBe(0);

  // The answer never comes: what she wrote stays, and nothing says it was sent.
  const box = form.getByRole("textbox", { name: "Or write another reason" });
  await box.fill("Dentist at 9, back by noon");
  await asma.route("**/rpc/attendance/giveReason", (route) => route.fulfill({ status: 500 }));
  await form.getByRole("button", { name: "Send", exact: true }).tap();
  await expect(form.getByText(/^We couldn't confirm that the office has it/)).toBeVisible();
  await expect(box).toHaveValue("Dentist at 9, back by noon");
  await expect(asma.getByText("Sent to the office:")).toHaveCount(0);
  await asma.unroute("**/rpc/attendance/giveReason");
  await form.getByRole("button", { name: "Send", exact: true }).tap();
  await expect(absence(asma).getByRole("status")).toContainText(
    "Sent to the office: Dentist at 9, back by noon",
  );
  const change = absence(asma).getByRole("button", { name: "Change: Sami" });
  await expect(change).toBeFocused();
  // A mistake is fixed the same day, here with a ready-made reason.
  await change.tap();
  await expect(box).toHaveValue("Dentist at 9, back by noon");
  await form.getByRole("button", { name: "Appointment", exact: true }).tap();
  await expect(absence(asma).getByRole("status")).toContainText("Sent to the office: Appointment");

  // James lives with her, so he sees what she said, and adds his own by keyboard without replacing it.
  const james = await as(idOf("James"));
  await open(james, HOME);
  await expect(absence(james)).toContainText(`Asma ${f.name} told the office: Appointment`);
  const add = absence(james).getByRole("button", { name: "Add your own reason: Sami" });
  await add.focus();
  await james.keyboard.press("Enter");
  await james.getByRole("textbox", { name: "Or write another reason" }).focus();
  await james.keyboard.type("Back after lunch");
  await james.keyboard.press("Enter");
  await expect(absence(james).getByRole("status")).toContainText(
    "Sent to the office: Back after lunch",
  );

  // Karim stays apart: he is asked as if nobody had answered, in Arabic on a phone.
  const karim = await as(idOf("Karim"), { phone: true, language: "ar" });
  await karim.setViewportSize({ width: 360, height: 740 });
  await open(karim, HOME);
  const his = karim
    .getByRole("main")
    .getByRole("listitem")
    .filter({ has: karim.getByRole("form") });
  await expect(his).toBeVisible();
  await expect(karim.getByRole("main")).not.toContainText(
    /Asma|James|Back after lunch|Appointment/,
  );
  await karim.getByRole("button", { name: "سفر عائلي" }).tap();
  await expect(karim.getByRole("status").filter({ hasText: "أُرسل إلى المكتب" })).toContainText(
    "سفر عائلي",
  );
  expect(await wider(karim)).toBe(0);
  await open(asma, HOME);
  await expect(absence(asma)).toContainText(`James ${f.name} told the office: Back after lunch`);
  await expect(asma.getByRole("main")).not.toContainText(/Karim|Family travel/);

  // The office sees all three, each with who said it, and writes its own beside them.
  await open(office, "/");
  const absences = office.getByRole("region", { name: "Today's absences" });
  const row = absences.getByRole("listitem").filter({ hasText: `Sami ${f.name}` });
  await expect(row).toContainText("Reason given");
  await expect(row).toContainText(/From Asma .+: Appointment/);
  await expect(row).toContainText(/From James .+: Back after lunch/);
  await expect(row).toContainText(/From Karim .+: Family travel/);

  await expect(row.getByRole("link", { name: /^Message Sami .+'s family$/ })).toBeVisible();

  // The teacher corrects the mark to late, then present, then absent again: the reasons stay.
  await mark("Late");
  await open(office, "/");
  await expect(absences.getByRole("heading", { name: "More reasons from parents" })).toBeVisible();
  await expect(row).toContainText(/Late/);
  await expect(row).toContainText(/From Asma .+: Appointment/);
  await mark("Present");
  await open(asma, HOME);
  await expect(absence(asma)).toHaveCount(0);
  await mark("Absent");
  await open(asma, HOME);
  await expect(absence(asma).getByRole("status")).toContainText("Sent to the office: Appointment");
  await expect(teacher.getByText(/Appointment|Back after lunch|Family travel/)).toHaveCount(0);

  await open(office, "/");
  await row.getByRole("button", { name: `Correct: Sami ${f.name}` }).click();
  await row.getByLabel(`Reason Sami ${f.name} is away`).fill("Medical appointment, confirmed");
  await row.getByRole("button", { name: "Save" }).click();
  await expect(toast(office, "Reason saved")).toBeVisible();
  await expect(row).toContainText("Office: Medical appointment, confirmed");
  await expect(row).toContainText(/From Asma .+: Appointment/);
  // Parents keep their own words, and never see the office's.
  await open(karim, HOME);
  await expect(karim.getByRole("main")).toContainText("سفر عائلي");
  await expect(karim.getByRole("main")).not.toContainText("confirmed");
});

// Issue 768: a parent's Home is about all their children, and what can't wait comes first.
test("two children away on one day each get their own reason, above everything else @staffing", async ({
  as,
}) => {
  const f = family();
  const office = await as("staff-office");
  const art = await importClassWithTeacher(office, await as("staff-principal"));
  const child = (n: number, name: string) =>
    `${f.id(n)},${name},${f.name},5,Asma,${f.name},${f.email("asma")},`;
  await open(office, "/import");
  await importAll(
    office,
    "Students and families",
    csv(STUDENTS, child(1, "Huda"), child(2, "Omar"), child(3, "Sami")),
    3,
  );
  await importAll(
    office,
    "Class lists",
    csv(CLASS_LIST, ...[1, 2, 3].map((n) => `${art.fileId},${f.id(n)}`)),
  );
  const teacher = await as(art.teacherId);
  const classes: { students: { guardians: { id: string }[] }[] }[] = await (
    await teacher.request.get("/api/me/recipients")
  ).json();
  const asma = await as(classes[0]?.students[0]?.guardians[0]?.id ?? "no Asma", { phone: true });
  await asma.setViewportSize({ width: 360, height: 740 });
  const home = asma.getByRole("main");
  const needs = home.getByRole("region", { name: "Needs you" });

  await open(asma, "/");
  await expect(needs).toContainText("Nothing is waiting for you.");
  await expect(home.getByRole("form")).toHaveCount(0);

  await open(teacher, `/classes/${art.sectionId}/attendance`);
  for (const name of [/^Huda /, /^Omar /])
    await teacher.getByRole("group", { name }).getByRole("button", { name: "Absent" }).click();
  await teacher.getByRole("button", { name: "Save: 2 not present" }).click();
  await expect(toast(teacher, "Attendance saved")).toBeVisible();

  await open(asma, "/");
  const row = (name: string) =>
    needs.getByRole("listitem").filter({ hasText: `${name} was marked absent today` });
  await expect(needs.getByRole("listitem").first()).toContainText("was marked absent today");
  await expect(needs.getByRole("form")).toHaveCount(2);
  await expect(home).not.toContainText("Sami was marked");
  // One press tells the office about Huda. Omar is still asked for, where he was, and comes first
  // the next time she looks.
  await row("Huda").getByRole("button", { name: "Sick", exact: true }).tap();
  await expect(row("Huda").getByRole("status")).toContainText("Sent to the office: Sick");
  await expect(row("Huda").getByRole("button", { name: "Change: Huda" })).toBeFocused();
  await expect(row("Huda").getByRole("form")).toHaveCount(0);
  await expect(needs.getByRole("listitem").first()).toContainText("Huda");
  await open(asma, "/");
  await expect(needs.getByRole("listitem").first()).toContainText("Omar");
  await row("Omar").getByRole("button", { name: "Family travel" }).tap();
  await expect(row("Omar").getByRole("status")).toContainText("Sent to the office: Family travel");
  // A wrong press is corrected the same way.
  await row("Huda").getByRole("button", { name: "Change: Huda" }).tap();
  await row("Huda").getByRole("button", { name: "Appointment", exact: true }).tap();
  await expect(row("Huda").getByRole("status")).toContainText("Sent to the office: Appointment");
  expect(await wider(asma)).toBe(0);

  await open(office, "/");
  const absences = office.getByRole("region", { name: "Today's absences" });
  for (const [name, reason] of [
    ["Huda", /From Asma .+: Appointment/],
    ["Omar", /From Asma .+: Family travel/],
  ] as const)
    await expect(
      absences.getByRole("listitem").filter({ hasText: `${name} ${f.name}` }),
    ).toContainText(reason);
});

test("the principal changes the ready-made reasons, and long ones fit a phone in Arabic", async ({
  as,
}) => {
  const principal = await as("staff-principal");
  const reasons = principal.getByRole("textbox", { name: /^Ready-made reasons/ });
  const save = principal.getByRole("button", { name: "Save reasons" });
  await open(principal, "/school-settings");
  await expect(reasons).toHaveValue("Sick\nAppointment\nFamily travel");
  await reasons.fill("Sick\nsick");
  await save.click();
  await expect(principal.getByText(/^Use up to 8 different reasons/)).toBeVisible();
  const long = "موعد مع الطبيب خارج المدينة طوال اليوم";
  await reasons.fill(`Sick\nAppointment\nFamily travel\n${long}`);
  await save.click();
  await expect(toast(principal, "Saved")).toBeVisible();

  // Nadia's Maryam is absent in the fake school.
  const nadia = await as("guardian-demo-1", { phone: true, language: "ar" });
  await nadia.setViewportSize({ width: 360, height: 740 });
  await open(nadia, "/?student=student-demo-k5");
  const main = nadia.getByRole("main");
  const choice = main.getByRole("button", { name: long });
  await expect(choice).toBeVisible();
  const size = await choice.boundingBox();
  expect(size?.height).toBeGreaterThanOrEqual(44);
  expect(await wider(nadia)).toBe(0);

  // In English, a send that fails says so above the bottom menu, or she would think the office has it.
  const english = await as("guardian-demo-1", { phone: true, refused: 500 });
  await english.setViewportSize({ width: 360, height: 740 });
  await open(english, "/?student=student-demo-k5");
  const menu = await english.locator("[data-phone-bar]").boundingBox();
  await english.route("**/rpc/attendance/giveReason", (route) => route.fulfill({ status: 500 }));
  await english.getByRole("button", { name: "Sick", exact: true }).tap();
  const error = english.getByText(/^We couldn't confirm that the office has it/);
  await expect.poll(() => bottomOf(error)).toBeLessThanOrEqual(menu?.y ?? 0);

  await reasons.fill("Sick\nAppointment\nFamily travel");
  await save.click();
  await expect(toast(principal, "Saved").first()).toBeVisible();
});

test("a teacher whose own child is absent gives the reason from their Home @staffing", async ({
  as,
}) => {
  // Daniel teaches 4th grade; Layla is his. Her class's register is the principal's to fill in here.
  const principal = await as("staff-principal");
  const sections = await principal.request.get("/api/me/sections?studentId=student-1");
  const [section]: { id: string }[] = await sections.json();
  const mark = async (status: "absent" | "present") => {
    const saved = await principal.request.put(`/api/sections/${section?.id}/attendance/today`, {
      headers: { origin: new URL(principal.url()).origin },
      data: { date: "2026-12-09", entries: [{ studentId: "student-1", status }] },
    });
    expect(saved.status(), await saved.text()).toBe(200);
  };
  await open(principal, "/");
  await mark("absent");

  const daniel = await as("staff-homeroom-4", { phone: true });
  await open(daniel, "/");
  // Another journey can mark his other child, so look only at Layla's row.
  const layla = daniel
    .getByRole("region", { name: "Your family today" })
    .getByRole("listitem")
    .filter({ hasText: "Layla was marked absent today" });
  await expect(layla).toBeVisible();
  await layla.getByRole("button", { name: "Give a reason: Layla" }).tap();
  // The form scrolls up by itself: who reads it, and the first choice, end above the bottom menu.
  const menu = await daniel.locator("[data-phone-bar]").boundingBox();
  await expect
    .poll(() => bottomOf(layla.getByRole("button", { name: "Sick", exact: true })))
    .toBeLessThanOrEqual(menu?.y ?? 0);
  await expect(layla.getByText(/^This goes to the school office/)).toBeInViewport({ ratio: 1 });
  await expect(layla.getByRole("button", { name: "Close: Layla" })).toBeFocused();
  await layla.getByRole("button", { name: "Family travel" }).tap();
  await expect(layla.getByRole("status")).toContainText("Sent to the office: Family travel");

  const office = await as("staff-office");
  await open(office, "/");
  await expect(
    office
      .getByRole("listitem")
      .filter({ hasText: /Layla Zaman/ })
      .first(),
  ).toContainText(/From Daniel Toure.+: Family travel/);

  // Back at school: his Home is only about his work again.
  await mark("present");
  await open(daniel, "/");
  await expect(layla).toHaveCount(0);
});

test("the office's reason from a page opened earlier leaves the teacher's correction, and a changed mark is shown first @staffing", async ({
  as,
}) => {
  const f = family();
  const office = await as("staff-office", { refused: 400 });
  const art = await importClassWithTeacher(office, await as("staff-principal"));
  const child = csv(STUDENTS, `${f.id(1)},Huda,${f.name},5,Salma,${f.name},${f.email("salma")},`);
  await open(office, "/import");
  await importAll(office, "Students and families", child, 1);
  await importAll(office, "Class lists", csv(CLASS_LIST, `${art.fileId},${f.id(1)}`));

  const register = `/classes/${art.sectionId}/attendance`;
  const teacher = await as(art.teacherId);
  const huda = (page: Page) => page.getByRole("group", { name: /^Huda / });
  /** Presses a mark; pressing the chosen one again means present. */
  const mark = async (name: "Absent" | "Late") => {
    await open(teacher, register);
    await huda(teacher).getByRole("button", { name }).click();
    await teacher.getByRole("button", { name: /^Save: / }).click();
    await expect(toast(teacher, "Attendance saved")).toBeVisible();
  };
  await mark("Absent");

  // The office's Home shows her absent. Before the office writes why, she arrives late.
  await open(office, "/");
  const row = office
    .getByRole("region", { name: "Today's absences" })
    .getByRole("listitem")
    .filter({ hasText: `Huda ${f.name}` });
  await expect(row).toContainText("Absent");
  await mark("Late");
  await row.getByLabel(`Reason Huda ${f.name} is away`).fill("Dentist, by phone");
  await row.getByRole("button", { name: "Save" }).click();
  await expect(toast(office, "Reason saved")).toBeVisible();
  await expect(
    toast(office, `Huda ${f.name}'s mark changed after you opened this page. It is now Late.`),
  ).toBeVisible();
  await expect(row).toHaveCount(0);

  // The correction stands, and the next one still reaches the whole day: nobody is listed as away.
  await open(teacher, register);
  await expect(huda(teacher).getByRole("button", { name: "Late" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(teacher.getByText(/^The office set/)).toHaveCount(0);
  await open(office, register);
  await mark("Late");
  await expect(teacher.getByRole("group", { name: /^Huda .+ Present$/ })).toBeVisible();

  // The office's register still shows Late. Its own mark waits until it has seen the newer one.
  await huda(office).getByRole("button", { name: "Excused" }).click();
  await office.getByRole("button", { name: "Save: 1 not present" }).click();
  await expect(
    toast(office, /^Someone else changed a mark, so yours isn't saved yet/),
  ).toBeVisible();
  await expect(office.getByText("Already saved as Present.")).toBeVisible();
  await open(teacher, register);
  await expect(teacher.getByRole("group", { name: /^Huda .+ Present$/ })).toBeVisible();
  await office.getByRole("button", { name: "Save: 1 not present" }).click();
  await expect(toast(office, "Attendance saved")).toBeVisible();
  await open(teacher, register);
  await expect(teacher.getByRole("group", { name: /^Huda .+ Excused$/ })).toBeVisible();
});

test("the office's marks saved offline: a teacher's newer one stays, the rest arrive, and the office is told @staffing", async ({
  as,
}) => {
  const f = family();
  const office = await as("staff-office");
  const art = await importClassWithTeacher(office, await as("staff-principal"));
  const row = (n: number, name: string) =>
    `${f.id(n)},${name},${f.name},5,Salma,${f.name},${f.email("salma")},`;
  await open(office, "/import");
  await importAll(
    office,
    "Students and families",
    csv(STUDENTS, row(1, "Huda"), row(2, "Omar")),
    2,
  );
  await importAll(
    office,
    "Class lists",
    csv(CLASS_LIST, `${art.fileId},${f.id(1)}`, `${art.fileId},${f.id(2)}`),
  );
  const register = `/classes/${art.sectionId}/attendance`;
  const teacher = await as(art.teacherId);
  const student = (page: Page, name: string) =>
    page.getByRole("group", { name: new RegExp(`^${name} `) });
  await open(teacher, register);
  await teacher.getByRole("button", { name: "Save: everyone present" }).click();
  await expect(toast(teacher, "Attendance saved")).toBeVisible();

  await open(office, register);
  await expect(student(office, "Huda")).toBeVisible();
  await office.context().setOffline(true);
  await student(office, "Huda").getByRole("button", { name: "Absent" }).click();
  await student(office, "Omar").getByRole("button", { name: "Excused" }).click();
  await office.getByRole("button", { name: "Save: 2 not present" }).click();
  await expect(toast(office, /^Saved on this device/)).toBeVisible();

  await open(teacher, register);
  await student(teacher, "Huda").getByRole("button", { name: "Late" }).click();
  await teacher.getByRole("button", { name: /^Save: / }).click();
  await expect(toast(teacher, "Attendance saved")).toBeVisible();

  await office.context().setOffline(false);
  const notice = office
    .getByRole("alert")
    .filter({ hasText: "Some marks are not the ones you chose" });
  await expect(notice).toContainText(/Attendance: .+ · .*December 9/);
  await expect(notice).toContainText(`Huda ${f.name}: you chose Absent`);
  await expect(notice).not.toContainText("Omar");
  await expect(notice.getByRole("button", { name: "Try again" })).toHaveCount(0);
  await expect(student(office, "Huda").getByRole("button", { name: "Late" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await open(teacher, register);
  await expect(teacher.getByRole("group", { name: /^Huda .+ Late$/ })).toBeVisible();
  await expect(teacher.getByRole("group", { name: /^Omar .+ Excused$/ })).toBeVisible();

  // From another page the notice leads to the register; marked again there, it goes.
  await open(office, "/");
  await notice.getByRole("link", { name: "Open the register" }).click();
  await student(office, "Huda").getByRole("button", { name: "Absent" }).click();
  await office.getByRole("button", { name: "Save: 2 not present" }).click();
  await expect(toast(office, "Attendance saved")).toBeVisible();
  await expect(notice).toHaveCount(0);
  await open(teacher, register);
  await expect(teacher.getByRole("group", { name: /^Huda .+ Absent$/ })).toBeVisible();
});
