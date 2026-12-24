import { expect } from "@playwright/test";
import { host } from "./host.ts";
import { open, test } from "./people.ts";

// The office and the principal find a student and open their page (issue 946).
for (const who of ["staff-office", "staff-principal"]) {
  test(`${who} searches in English and Arabic, opens a student and comes back to the search`, async ({
    as,
  }) => {
    const office = await as(who);
    await open(office, "/");
    await office.getByRole("link", { name: "Students", exact: true }).click();
    await expect(office.getByRole("heading", { level: 1, name: "Students" })).toBeVisible();
    const search = office.getByLabel("Find a student");
    const layla = office.getByRole("main").getByRole("link", { name: /Layla Haddad/ });
    const maryam = office.getByRole("main").getByRole("link", { name: /Maryam Haddad/ });

    // A grade chip narrows the list.
    await office.getByRole("button", { name: "Grade 2", exact: true }).click();
    await expect(maryam).toBeVisible();
    await expect(layla).toHaveCount(0);
    await office.getByRole("button", { name: "Everyone", exact: true }).click();

    // A parent's name finds their children; an Arabic name finds the child.
    await search.fill("Nadia Haddad");
    await expect(layla).toBeVisible();
    await expect(maryam).toBeVisible();
    await search.fill("عبد الرحمن");
    const son = office.getByRole("main").getByRole("link", { name: /Abdur-Rahman Haddad/ });
    await expect(son).toBeVisible();
    await expect(layla).toHaveCount(0);

    await son.click();
    await expect(office.getByRole("heading", { level: 1, name: /Abdur-Rahman/ })).toBeVisible();
    await expect(office.getByRole("list", { name: "Parents and guardians" })).toContainText(
      "Nadia",
    );
    await expect(office.getByRole("heading", { name: "Brothers and sisters" })).toBeVisible();
    await expect(office.getByRole("heading", { name: "Classes" })).toBeVisible();

    await office.goBack();
    await expect(search).toHaveValue("عبد الرحمن");
    await expect(son).toBeFocused();

    // A brother or sister's page in between doesn't move the place in the list.
    await son.click();
    await office
      .getByRole("main")
      .getByRole("link", { name: /Maryam Haddad/ })
      .click();
    await expect(office.getByRole("heading", { level: 1, name: /Maryam/ })).toBeVisible();
    await office
      .getByRole("navigation", { name: /breadcrumb/i })
      .getByRole("link", { name: "Students" })
      .click();
    await expect(search).toHaveValue("عبد الرحمن");
    await expect(son).toBeFocused();

    // Writing to the family starts with them chosen.
    await son.click();
    await office.getByRole("link", { name: "Message family" }).click();
    await expect(office.getByRole("heading", { name: "New message" })).toBeVisible();
    await expect(office.getByRole("checkbox", { name: /Abdur-Rahman/ })).toBeChecked();

    // An address naming no student says so.
    const lost = await as(who, { refused: 404 });
    await open(lost, "/students/student-nobody");
    await expect(lost.getByText("Student not found.")).toBeVisible();
  });
}

// A leaving date changes how many families a notice reaches, so it runs after the others.
test("@staffing a student who left is under Left the school, marked Left in search", async ({
  as,
}) => {
  // Ibrahim Hassan: no other journey looks at them. `--on` is the first day gone.
  const leaver = "student-41";
  try {
    host(leaver, "set-leaving-date", "--on", "2026-12-09");
    for (const who of ["staff-office", "staff-principal"]) {
      const page = await as(who);
      const row = page.getByRole("main").getByRole("link", { name: /Ibrahim Hassan/ });
      await open(page, "/students");
      await expect(page.locator("[data-student]").first()).toBeVisible();
      await expect(row).toHaveCount(0);
      await page.getByRole("link", { name: /^Left the school/ }).click();
      await expect(row).toContainText("Last day Dec 8, 2026");
      await row.click();
      await expect(page.getByText("Left. Last day was Dec 8, 2026")).toBeVisible();
      await page.goBack();
      await expect(row).toBeFocused();

      await open(page, "/students");
      await page.getByLabel("Find a student").fill("Ibrahim Hassan");
      await expect(row.getByText("Left", { exact: true })).toBeVisible();
    }

    // The office can still write to the family.
    const office = await as("staff-office");
    const main = office.getByRole("main");
    const message = main.getByText("Message family");
    const heading = (name: string) => main.getByRole("heading", { name, exact: true });
    await open(office, `/students/${leaver}`);
    await expect(message).toBeVisible();
    await expect(heading("Classes until then")).toBeVisible();

    // A disabled account has no leaving date: the same classes, under a heading without one.
    host(leaver, "enable-person");
    host(leaver, "disable-person");
    await open(office, `/students/${leaver}`);
    await expect(message).toBeVisible();
    await expect(heading("Classes")).toBeVisible();
    await expect(heading("Classes until then")).toHaveCount(0);
    await expect(main.getByText("No classes")).toHaveCount(0);
  } finally {
    host(leaver, "enable-person");
  }
});

// A student's last day, as the office and the principal do it (issue 948). Each has their own family.
for (const { who, student, first, parent, family } of [
  {
    who: "staff-office",
    student: "student-45",
    first: "Idris",
    parent: "guardian-52",
    family: "still get",
  },
  {
    who: "staff-principal",
    student: "student-44",
    first: "Ali",
    parent: "guardian-51",
    family: "stops getting",
  },
]) {
  test(`@staffing ${who} sets a student's last day, changes it, clears it and undoes`, async ({
    as,
  }) => {
    test.slow(); // One long task from start to end: about 25 seconds on CI.
    try {
      // The family orders a lunch, for the save to cancel.
      const home = await as(parent);
      await open(home, "/lunch");
      // The box fills once the server has the order.
      const meal = home.locator(`input[name^="lunch-${student}-"]:enabled`).first();
      await meal.click();
      await expect(meal).toBeChecked();
      // And books a conference on December 11 with the maths teacher, for the save to cancel too.
      await open(home, "/conferences");
      const times = home
        .getByRole("region", { name: "Book a time" })
        .getByRole("listitem")
        .filter({
          has: home.getByRole("heading", { name: new RegExp(`^${first} .*with Sara Mansour$`) }),
        });
      // The other family may take the same time at the same moment: then the next one.
      await expect(async () => {
        await times
          .getByRole("button", { name: /^Book .*(Dec 11|December 11)/ })
          .first()
          .click();
        await expect(times.getByText(/^Booked: /)).toBeVisible({ timeout: 3000 });
      }).toPass();

      // A conflict is met on purpose below.
      const page = await as(who, { refused: 409 });
      const main = page.getByRole("main");
      await open(page, `/students/${student}`);
      const heading = page.getByRole("heading", { level: 1 });
      const name = (await heading.innerText()).replace(/ .*/, "");
      const start = main.getByRole("button", { name: `${name} is leaving the school` });
      const dialog = page.getByRole("dialog");
      const date = dialog.getByLabel("Last day at school");
      const save = dialog.getByRole("button", { name: "Save last day" });
      const undo = main.getByRole("button", { name: "Undo", exact: true });

      // By keyboard: into the pop-up, and back to the button that opened it.
      await start.focus();
      await page.keyboard.press("Enter");
      await expect(date).toBeFocused();
      await expect(date).toHaveValue("2026-12-09");
      await page.keyboard.press("Escape");
      await expect(start).toBeFocused();

      await start.click();
      await expect(dialog).toContainText(family);
      await date.fill("2026-12-10");
      await expect(dialog).toContainText(`From Friday, December 11, ${name} is off class lists`);
      await expect(dialog).toContainText("Cancelled: lunch");
      await expect(dialog).toContainText("The teacher and the family are told.");
      // No date, or one out of range, is said by the field, not checked for ever.
      for (const wrong of ["", "1999-01-01"]) {
        await date.fill(wrong);
        await expect(date).toHaveAccessibleDescription("Enter a date from 2000 to 2100.");
        await expect(date).toHaveAttribute("aria-invalid", "true");
        await expect(dialog).not.toContainText("Checking");
        await expect(save).toBeDisabled();
      }
      await date.fill("2026-12-10");
      // A save that fails says so in the pop-up, and nowhere once it is closed.
      await page.route(/setLeaving|\/leaving$/, (route) => route.fulfill({ status: 403 }));
      await save.click();
      await expect(dialog).toContainText("Couldn’t save");
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(page.getByText("Couldn’t save")).toHaveCount(0);
      await page.unroute(/setLeaving|\/leaving$/);
      await start.click();
      await date.fill("2026-12-10");
      await dialog.getByRole("button", { name: "Moved away" }).click();
      await save.click();
      await expect(main.getByText(`${name}’s last day is saved`)).toBeVisible();
      await expect(main.getByText("Last day is Thursday, December 10")).toBeVisible();
      await expect(main.getByText(/^Moved away · Still in class until then/)).toBeVisible();
      await expect(undo).toBeFocused();
      // What was cancelled is listed after the save too.
      await expect(main.getByText(/^Cancelled: lunch/).first()).toBeVisible();
      await expect(main.getByText(/^Cancelled: conference with Sara Mansour/)).toBeVisible();

      // The family's booking is gone, and lunch says why next week has nothing to choose.
      await open(home, "/conferences");
      await expect(times.getByText(/^Booked: /)).toHaveCount(0);
      await open(home, "/lunch");
      await expect(home.getByText("Last day is Thursday, December 10").first()).toBeVisible();

      // Saving without changing anything offers no Undo.
      await open(page, `/students/${student}`);
      await main.getByRole("button", { name: "Change" }).click();
      await save.click();
      await expect(main.getByText(`${name}’s last day is saved`)).toBeVisible();
      await expect(undo).toHaveCount(0);

      await main.getByRole("button", { name: "Change" }).click();
      await expect(date).toHaveValue("2026-12-10");
      await date.fill("2027-01-15");
      await expect(dialog).toContainText("Booked again: lunch");
      await save.click();
      await expect(main.getByText("Last day is Jan 15, 2027")).toBeVisible();

      // A failed "Not leaving" says so, until an Undo works.
      await page.route(/setLeaving|\/leaving$/, (route) => route.fulfill({ status: 403 }));
      await main.getByRole("button", { name: "Not leaving" }).click();
      await expect(main.getByText("Couldn’t save", { exact: false })).toBeVisible();
      await page.unroute(/setLeaving|\/leaving$/);
      await undo.click();
      await expect(main.getByText("Undone")).toBeVisible();
      await expect(main.getByText("Couldn’t save", { exact: false })).toHaveCount(0);

      await main.getByRole("button", { name: "Not leaving" }).click();
      await expect(main.getByText(`${name} is staying`)).toBeVisible();
      await expect(start).toBeVisible();

      // Someone else sets a date while the pop-up is open: it says so, and the person decides.
      await start.click();
      await expect(dialog).toContainText(family);
      host(student, "set-leaving-date", "--on", "2026-12-21");
      await date.fill("2026-12-30");
      await save.click();
      await expect(dialog).toContainText("The last day is now Sunday, December 20 (no reason).");
      await expect(date).toHaveValue("2026-12-30");
      await page.keyboard.press("Escape");
      await expect(main.getByText("Last day is Sunday, December 20")).toBeVisible();
      await main.getByRole("button", { name: "Not leaving" }).click();
      await expect(start).toBeVisible();

      // Today, then a day already past.
      await start.click();
      await save.click();
      await expect(main.getByText("Last day is today")).toBeVisible();
      await main.getByRole("button", { name: "Change" }).click();
      await date.fill("2026-12-08");
      await save.click();
      await expect(main.getByText("Left. Last day was Dec 8, 2026")).toBeVisible();

      // The same effect as any leaving date: off the class's lists and gradebook (issue 947).
      // Their surname is theirs alone in this class.
      const surname = student === "student-45" ? "Hussein" : "Nasser";
      const departed = main.getByRole("region", { name: "Left the school" });
      await open(page, "/classes/section-50/people");
      await expect(departed).toContainText(surname);
      await open(page, "/classes/section-50/grades");
      await expect(main.getByRole("heading", { name: "Left the school" })).toBeVisible();

      // Under Left the school, and the way back from a brother or sister keeps that list.
      await open(page, "/students");
      await main.getByRole("link", { name: /^Left the school/ }).click();
      const row = main.locator(`[data-student="${student}"]`);
      await expect(row).toContainText("Last day Dec 8, 2026");
      await row.click();
      if (student === "student-45") {
        await main.locator('[data-student="student-46"]').click();
        await page
          .getByRole("navigation", { name: /breadcrumb/i })
          .getByRole("link", { name: "Students" })
          .click();
        await expect(row).toBeFocused();
        await row.click();
      }

      await main.getByRole("button", { name: "Came back to school" }).click();
      await expect(
        main.getByText(`${name} is back in the same classes.`, { exact: false }),
      ).toBeVisible();
      await expect(start).toBeVisible();
      await undo.click();
      await expect(main.getByText("Undone")).toBeVisible();
      await expect(main.getByText("Left. Last day was Dec 8, 2026")).toBeVisible();

      await main.getByRole("button", { name: "Came back to school" }).click();
      await expect(start).toBeVisible();
      await open(page, "/classes/section-50/people");
      await expect(main.getByRole("table")).toContainText(surname);
      // The other role's student may be under it: the two run side by side in this class.
      await expect(departed.filter({ hasText: surname })).toHaveCount(0);

      // Locked out with a date still to come: off the lists already.
      await open(page, `/students/${student}`);
      await start.click();
      await date.fill("2026-12-18");
      await save.click();
      await expect(main.getByText("Still in class until then", { exact: false })).toBeVisible();
      host(student, "disable-person");
      await open(page, `/students/${student}`);
      await expect(main.getByText(/^Off class lists and attendance already/)).toBeVisible();
      await expect(main.getByText("Still in class until then", { exact: false })).toHaveCount(0);
      await main.getByRole("button", { name: "Change" }).click();
      await expect(dialog).toContainText(`${name} is already off class lists and attendance.`);
      await expect(dialog).not.toContainText("From Saturday");
      // Their parents stopped hearing through them when the account was locked.
      await expect(dialog).not.toContainText("getting school news and alerts");
    } finally {
      host(student, "enable-person");
    }
  });
}

test("the office reaches Students under More on a phone, in Arabic", async ({ as }) => {
  const office = await as("staff-office", { phone: true, language: "ar" });
  await open(office, "/more");
  await office
    .getByRole("main")
    .getByRole("link", { name: /^الطلاب/ })
    .click();
  await expect(office.getByRole("heading", { level: 1, name: "الطلاب" })).toBeVisible();
  // The button fits any student: a noun, not "he will leave".
  await open(office, "/students/student-demo-7");
  await expect(office.getByRole("button", { name: /^تحديد آخر يوم لـ/ })).toBeVisible();
});

test("a teacher and a parent have no Students entry and are refused", async ({ as }) => {
  for (const who of ["staff-math", "guardian-demo-1"]) {
    const page = await as(who);
    await open(page, "/");
    await expect(page.getByRole("link", { name: "Students", exact: true })).toHaveCount(0);
    for (const path of ["/students", "/students?view=leaving", "/students/student-demo-7"]) {
      await open(page, path);
      await expect(
        page.getByText("Only staff who manage people can open this page."),
      ).toBeVisible();
      await expect(page.getByRole("main")).not.toContainText("Haddad");
      await expect(page.getByRole("button", { name: /is leaving the school/ })).toHaveCount(0);
      await expect(page.getByRole("button", { name: /^Save for/ })).toHaveCount(0);
    }
  }
});

// Several at once (issue 949). Each role has its own grade and unticks everyone else in it, so
// students other journeys add or use are never saved.
for (const { who, grade, going, stays } of [
  {
    who: "staff-office",
    grade: "Grade 8",
    going: [
      ["student-3", "Huda Zaman"],
      ["student-20", "Noor Yilmaz"],
    ],
    stays: ["student-34", "Ibrahim Amin"],
  },
  {
    who: "staff-principal",
    grade: "Grade 5",
    going: [
      ["student-8", "Inaya Aziz"],
      ["student-11", "Ruqayya Abdullah"],
    ],
    stays: ["student-12", "Yusuf Abdullah"],
  },
] as const) {
  test(`@staffing ${who} sets one last day for several of a grade, and undoes it`, async ({
    as,
  }) => {
    test.slow();
    try {
      // One of them already has a last day, to be shown before it is replaced.
      host(going[1][0], "set-leaving-date", "--on", "2027-05-01");
      const page = await as(who, { refused: 500 });
      const main = page.getByRole("main");
      await open(page, "/students");
      await main.getByRole("link", { name: "Several are leaving" }).click();
      await expect(
        main.getByRole("heading", { level: 1, name: "Several are leaving" }),
      ).toBeVisible();
      // The highest grade is chosen to start with, and everyone in it.
      const grades = main.getByRole("group", { name: "Grade" });
      await expect(grades.getByRole("button").first()).toHaveAttribute("aria-pressed", "true");
      await expect(
        main.getByRole("button", { name: /^Save for \d+ students? in Grade \d+$/ }),
      ).toBeVisible();
      await grades.getByRole("button", { name: grade, exact: true }).click();
      const boxes = main.getByRole("list", { name: "Who is leaving" }).getByRole("checkbox");
      await expect(boxes.first()).toBeChecked();
      await expect(boxes.and(main.locator('[aria-checked="false"]'))).toHaveCount(0);
      const names = [...going.map(([, name]) => name), stays[1]];
      // Everyone another journey may have put in the grade.
      for (const box of await boxes.all()) {
        const label = await main
          .locator(`label[for="${await box.getAttribute("id")}"]`)
          .innerText();
        if (!names.some((name) => label.includes(name))) await box.click();
      }
      await expect(
        main.getByRole("button", { name: `Save for 3 students in ${grade}` }),
      ).toBeVisible();
      await expect(main.getByText("Last day is already Apr 30, 2027")).toBeVisible();

      // Pressing a name leaves them out, by keyboard too.
      const out = main.getByRole("checkbox", { name: new RegExp(stays[1]) });
      await out.focus();
      await page.keyboard.press("Space");
      await expect(out).not.toBeChecked();
      const save = main.getByRole("button", { name: `Save for 2 students in ${grade}` });
      const date = main.getByLabel("Last day at school");
      await expect(main.getByRole("button", { name: "Graduated" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      // No date is said by the field, and nothing can be saved.
      for (const wrong of ["", "1999-01-01"]) {
        await date.fill(wrong);
        await expect(date).toHaveAccessibleDescription("Enter a date from 2000 to 2100.");
        await expect(save).toBeDisabled();
      }
      await date.fill("2026-12-08");
      await expect(date).not.toHaveAttribute("aria-invalid", "true");
      await expect(main.getByText("2 students are off class lists and attendance.")).toBeVisible();
      await expect(main.getByText("1 student already has a last day.")).toBeVisible();
      // Counts first, the names on request.
      const stops = main.locator("summary", { hasText: /news and alerts|school news/ }).first();
      await stops.click();
      await expect(main.locator("details[open] li").first()).toBeVisible();

      // The save never arrives: nothing can be changed, and Start over sends nothing.
      await page.route(/setLeaving|\/leaving$/, (route) => route.fulfill({ status: 500 }));
      await save.click();
      const unconfirmed = main.getByText("Couldn’t confirm the save");
      await expect(unconfirmed).toBeVisible();
      await expect(date).toBeDisabled();
      await expect(out).toBeDisabled();
      await main.getByRole("button", { name: "Start over" }).click();
      await expect(unconfirmed).toHaveCount(0);
      await expect(date).toBeEnabled();
      await expect(out).not.toBeChecked();
      await page.unroute(/setLeaving|\/leaving$/);

      // The save arrives and its answer is lost: Check again says what it did.
      await page.route(/setLeaving|\/leaving$/, async (route) => {
        await route.fetch();
        await route.fulfill({ status: 500 });
      });
      await save.click();
      await expect(unconfirmed).toBeVisible();
      await page.unroute(/setLeaving|\/leaving$/);
      await main.getByRole("button", { name: "Check again" }).click();
      await expect(main.getByText("Last day saved for 2 students")).toBeVisible();
      const undo = main.getByRole("button", { name: "Undo", exact: true });
      await expect(undo).toBeFocused();

      await main.getByRole("link", { name: /^Left the school/ }).click();
      for (const [id] of going)
        await expect(main.locator(`[data-student="${id}"]`)).toContainText("Last day Dec 8, 2026");
      await expect(main.locator(`[data-student="${stays[0]}"]`)).toHaveCount(0);

      // Undo is here too, and puts each back as they were.
      await undo.click();
      await expect(main.getByText("Undone for 2 students")).toBeVisible();
      await expect(undo).toHaveCount(0);
      await expect(main.locator(`[data-student="${going[0][0]}"]`)).toHaveCount(0);
      await open(page, `/students/${going[1][0]}`);
      await expect(main.getByText("Last day is Apr 30, 2027")).toBeVisible();
    } finally {
      for (const [id] of going) host(id, "enable-person");
    }
  });
}
