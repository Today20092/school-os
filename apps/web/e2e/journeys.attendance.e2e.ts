import { expect, type Page } from "@playwright/test";
import { open, test, toast } from "./people.ts";

// Staff never mark their own child (#119), and the rest of the class still gets saved (#804). The
// 4th grade teacher's daughter Sofia is in their Math 4 class, which no other journey looks at.
test.describe.configure({ timeout: 90_000 });

test("a teacher saves the register but not their own child's mark, which the office sets", async ({
  as,
}) => {
  const register = "/classes/section-21/attendance";

  const teacher = await as("staff-homeroom-4");
  await open(teacher, register);
  const main = teacher.getByRole("main");
  const own = main.getByRole("listitem").filter({ hasText: "Sofia Zaman" });
  await expect(own).toContainText("The office marks this child.");
  await expect(own.getByRole("button")).toHaveCount(0);
  await main.getByRole("button", { name: "Save: everyone present" }).click();
  await expect(toast(teacher, "Attendance saved")).toBeVisible();
  await open(teacher, register);
  await expect(main.getByText("Already taken today.")).toBeVisible();

  const office = await as("staff-office");
  await open(office, "/");
  const home = office.getByRole("main");
  await expect(home.getByRole("heading", { name: "Still needs a mark" })).toBeVisible();
  await expect(home.getByText("Everyone is here today.")).toHaveCount(0);
  await home.getByRole("link", { name: /^Mark ?: Sofia Zaman · Math 4/ }).click();
  const sofia = office.getByRole("group", { name: "Sofia Zaman" });
  await expect(office.getByText("Not marked yet. Check, then save.")).toBeVisible();
  await sofia.getByRole("button", { name: "Late" }).click();
  await office.getByRole("button", { name: "Save: 1 not present" }).click();
  await expect(toast(office, "Attendance saved")).toBeVisible();

  await open(office, "/");
  await expect(home.getByRole("heading", { name: "Today's absences" })).toBeVisible();
  // The list itself may stay for a child in a group, from journeys.groups.e2e.ts.
  await expect(home.getByRole("link", { name: /^Mark ?: Sofia Zaman · Math 4/ })).toHaveCount(0);
});

// Issue 784. Math 3: no other journey takes this register.
test("a teacher marks only who isn't there, with the keyboard, and the office corrects it on an Arabic phone", async ({
  as,
}) => {
  const register = "/classes/section-16/attendance";
  const teacher = await as("staff-homeroom-3");
  await open(teacher, register);
  const main = teacher.getByRole("main");
  await expect(main.getByText(/ · Not taken yet$/)).toBeVisible();
  const rows = main.getByRole("listitem").filter({ has: teacher.getByRole("group") });
  const students = await rows.count();
  expect(students).toBeGreaterThan(2);
  await expect(main.getByRole("group", { name: / Present$/ })).toHaveCount(students);
  await expect(main.locator('[aria-pressed="true"]')).toHaveCount(0);

  // The first student is away, the second comes late, and a slip on the third is taken back.
  const names = await rows.locator('[id^="name-"]').allTextContents();
  const mark = (page: Page, student: number, status: string) =>
    page.getByRole("button", { name: `${status}, ${names[student]}`, exact: true });
  const keys = teacher.keyboard;
  await mark(teacher, 0, "Absent").focus();
  await keys.press("Space");
  await expect(mark(teacher, 0, "Absent")).toHaveAttribute("aria-pressed", "true");
  await expect(main.getByRole("group", { name: `${names[0]} Absent` })).toBeVisible();
  await keys.press("Tab");
  await expect(mark(teacher, 1, "Absent")).toBeFocused();
  await keys.press("ArrowRight");
  await keys.press("Enter");
  await expect(mark(teacher, 1, "Late")).toHaveAttribute("aria-pressed", "true");
  await keys.press("Tab");
  await keys.press("Space");
  await expect(main.getByRole("button", { name: "Save: 3 not present" })).toBeVisible();
  await keys.press("Space");
  await expect(mark(teacher, 2, "Absent")).toHaveAttribute("aria-pressed", "false");
  await expect(main.getByRole("group", { name: `${names[2]} Present` })).toBeVisible();
  await expect(main.getByRole("status")).toHaveText(`Present, ${names[2]}`);
  // One Tab for each student left, then the save button.
  for (let i = 2; i < students; i++) await keys.press("Tab");
  await expect(main.getByRole("button", { name: "Save: 2 not present" })).toBeFocused();
  await expect(main.getByText(/ · Not taken yet$/)).toBeVisible();
  await keys.press("Enter");
  await expect(toast(teacher, "Attendance saved")).toBeVisible();
  await open(teacher, register);
  await expect(main.getByText("Already taken today.")).toBeVisible();
  await expect(mark(teacher, 0, "Absent")).toHaveAttribute("aria-pressed", "true");
  await expect(mark(teacher, 1, "Late")).toHaveAttribute("aria-pressed", "true");

  // The first student was here after all.
  const phone = await as("staff-office", { phone: true, language: "ar" });
  await open(phone, register);
  const away = phone.getByRole("button", { name: /^غائب، / }).first();
  await expect(away).toHaveAttribute("aria-pressed", "true");
  await away.tap();
  await phone.getByRole("button", { name: "حفظ: طالب واحد غير حاضر" }).tap();
  await expect(toast(phone, "تم حفظ الحضور")).toBeVisible();
  await open(teacher, register);
  await expect(main.getByRole("group", { name: `${names[0]} Present` })).toBeVisible();
  await expect(mark(teacher, 1, "Late")).toHaveAttribute("aria-pressed", "true");
});

// Reading & Writing 3: no other journey saves this register.
test("a held key chooses a mark once and no other, and a separate press takes it back", async ({
  as,
}) => {
  const register = "/classes/section-15/attendance";
  const teacher = await as("staff-homeroom-3", { refused: 500 });
  await open(teacher, register);
  const mark = (student: number, status: string) =>
    teacher
      .getByRole("main")
      .getByRole("listitem")
      .filter({ has: teacher.getByRole("group") })
      .nth(student)
      .getByRole("button", { name: `${status}, ` });
  /** Down again without going up is a repeat, as when the key is held. */
  const hold = async (key: string) => {
    for (let i = 0; i < 4; i++) await teacher.keyboard.down(key);
    await teacher.keyboard.up(key);
  };
  const pressed = async (student: number, status: string, on: boolean) =>
    expect(mark(student, status)).toHaveAttribute("aria-pressed", `${on}`);

  for (const [student, key] of [
    [0, "Enter"],
    [1, "Space"],
  ] as const) {
    await mark(student, "Absent").focus();
    await hold(key);
    await pressed(student, "Absent", true);
    await teacher.keyboard.press(key);
    await pressed(student, "Absent", false);
    await hold(key);
    await pressed(student, "Absent", true);
  }

  // Space still down while focus or the mouse moves on: only a press that starts on a mark changes it.
  const keys = teacher.keyboard;
  const chosen = teacher.getByRole("main").locator('[aria-pressed="true"]');
  for (const move of ["Tab", "Shift+Tab", "ArrowRight"]) {
    await mark(3, "Absent").focus();
    await keys.down("Space");
    await keys.down("Space");
    await keys.press(move);
    await keys.down("Space");
    await keys.up("Space");
    await expect(chosen, `Space held, then ${move}`).toHaveCount(2);
  }
  await mark(3, "Absent").focus();
  await keys.down("Space");
  await mark(4, "Late").hover();
  await teacher.mouse.down();
  await keys.up("Space");
  await teacher.mouse.up();
  await pressed(4, "Late", true);
  await mark(4, "Late").click();
  await expect(chosen).toHaveCount(2);

  // The Present button of a row that couldn't be checked works the same way.
  await teacher.route("**/rpc/attendance/sectionToday*", (route) => route.fulfill({ status: 500 }));
  await teacher.getByRole("button", { name: "Save: 2 not present" }).click();
  for (const [student, key] of [
    [2, "Enter"],
    [3, "Space"],
  ] as const) {
    await mark(student, "Present").focus({ timeout: 30_000 });
    await hold(key);
    await pressed(student, "Present", true);
  }

  await teacher.unroute("**/rpc/attendance/sectionToday*");
  await open(teacher, register);
  for (const student of [0, 1]) await pressed(student, "Absent", true);
});

test("a class of 30 with long names keeps a line each on a phone, and every mark in reach", async ({
  as,
}) => {
  for (const language of ["en", "ar"] as const) {
    const phone = await as("staff-homeroom-3", { phone: true, language });
    await phone.setViewportSize({ width: 360, height: 640 });
    // No fake class has 30 students, so the real answer is stretched on its way.
    await phone.route("**/rpc/attendance/sectionToday*", async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      // Another journey may have saved this register.
      body.json.taken = false;
      const [entry] = body.json.entries;
      const names = [
        ["Abdur-Rahman", "Haddad-Al-Rashidi"],
        ["Tariq", "Barakat"],
        ["عبد الرحمن", "الحدّاد الراشدي"],
      ];
      body.json.entries = Array.from({ length: 30 }, (_, i) => {
        const [givenName, familyName] = names[i % names.length] ?? [];
        const student = { ...entry.student, id: `student-${i}`, givenName, familyName };
        return { ...entry, student, status: null };
      });
      await route.fulfill({ response, json: body });
    });
    await open(phone, "/classes/section-15/attendance");
    const rows = phone
      .getByRole("main")
      .getByRole("listitem")
      .filter({ has: phone.getByRole("group") });
    await expect(rows).toHaveCount(30);
    /** What is wrong with the rows: marks under the name, too small to tap, or off the screen. */
    const problems = (oneLine: boolean) =>
      rows.evaluateAll(
        (items, single) =>
          items.flatMap((row, i) => {
            const name = row.querySelector('[id^="name-"]')?.getBoundingClientRect();
            const marks = [...row.querySelectorAll("button")].map((b) => b.getBoundingClientRect());
            const box = row.getBoundingClientRect();
            return [
              marks.length === 3 ? "" : `row ${i}: ${marks.length} marks`,
              name && name.left >= box.left && name.right <= box.right ? "" : `row ${i}: name cut`,
              ...marks.map((m) => {
                if (m.width < 44 || m.height < 44) return `row ${i}: ${m.width}x${m.height}`;
                if (m.left < box.left || m.right > box.right) return `row ${i}: off the row`;
                if (single && name && (m.top >= name.bottom || m.bottom <= name.top))
                  return `row ${i}: marks aren't beside the name`;
                return "";
              }),
              single && i % 3 === 1 && box.height > 56 ? `row ${i}: ${box.height}px tall` : "",
            ].filter(Boolean);
          }),
        oneLine,
      );
    expect(await problems(true)).toEqual([]);
    // The last student's marks aren't hidden behind the save button.
    await rows.last().getByRole("button").last().tap();
    await expect(rows.last().getByRole("button").last()).toHaveAttribute("aria-pressed", "true");

    await phone.addStyleTag({ content: "html { font-size: 200% }" });
    await expect(phone.locator("html")).toHaveAttribute("data-large-text", "");
    expect(await problems(false)).toEqual([]);
    const wider = await phone.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(wider).toBe(0);
  }
});

test("a fresh school shows today's absence to the office and the parent, with real counts", async ({
  as,
}) => {
  const parent = await as("guardian-demo-1");
  await open(parent, "/?student=student-demo-k5");
  const main = parent.getByRole("main");
  const alert = main.getByText(/was marked absent today$/);
  await expect(alert).toBeVisible();
  const name = (await alert.textContent())?.replace(" was marked absent today", "") ?? "";
  await open(parent, "/grades?student=student-demo-k5");
  await expect(main.locator("dl > div").filter({ hasText: "Present" })).toHaveText(
    /^Present[1-9]\d*$/,
  );

  const office = await as("staff-office");
  await open(office, "/");
  const absences = office.getByRole("region", { name: "Today's absences" });
  await expect(absences.getByText(/\d+ away today/)).toBeVisible();
  await expect(absences.getByRole("listitem").filter({ hasText: name })).toBeVisible();
  await expect(absences.getByText("Everyone is here today.")).toHaveCount(0);
});
