import { expect, type Page } from "@playwright/test";
import { open, test, toast } from "./people.ts";

// Roles and permissions (issue 595). The staff used here hold no extra role in the fake school and
// appear in no other journey that looks at roles, so these run beside the rest.
test.describe.configure({ timeout: 90_000 });

test("a group's role lets its member add a staff link, and taking the role away stops them", async ({
  as,
}) => {
  const role = "Journey: link keepers";
  const group = "Journey: handbook team";
  const link = "Journey: field trip form";
  const principal = await as("staff-principal");
  const member = await as("staff-homeroom-5"); // Rania Hamdan
  const colleague = await as("staff-english"); // Elif Yilmaz, never in the group
  const links = (page: Page) => page.getByRole("region", { name: "Links", exact: true });
  const add = (page: Page) => links(page).getByRole("button", { name: "Add link" });
  const shared = (page: Page) => links(page).getByRole("link", { name: link });

  // Before: Rania sees the staff links and can't add one.
  await open(member, "/");
  await expect(links(member)).toBeVisible();
  await expect(add(member)).toHaveCount(0);

  // The principal makes the role, then a group with Rania in it that has the role.
  await open(principal, "/permissions");
  await principal.getByRole("button", { name: "New role", exact: true }).click();
  const newRole = principal.getByRole("dialog", { name: "New role" });
  await newRole.getByLabel("Role name").fill(role);
  await newRole.getByRole("checkbox", { name: /^Add links to forms and folders/ }).check();
  await newRole.getByRole("button", { name: "Save", exact: true }).click();
  await expect(toast(principal, `Saved ${role}.`)).toBeVisible();
  await expect(newRole).toHaveCount(0);
  await principal.getByRole("button", { name: "New group", exact: true }).click();
  const newGroup = principal.getByRole("dialog", { name: "New group" });
  await newGroup.getByLabel("Group name").fill(group);
  await newGroup.getByRole("checkbox", { name: /^Rania Hamdan/ }).check();
  await newGroup.getByRole("checkbox", { name: role, exact: true }).check();
  await newGroup.getByRole("button", { name: "Save", exact: true }).click();
  await expect(toast(principal, `Saved ${group}.`)).toBeVisible();

  // Rania adds a link; a colleague outside the group reads it and still can't add one.
  await open(member, "/");
  await add(member).click();
  const form = member.getByRole("dialog", { name: "Add link" });
  await form.getByLabel("Title").fill(link);
  await form.getByLabel("Address").fill("https://forms.example/field-trip");
  await form.getByRole("button", { name: "Add link" }).click();
  await expect(toast(member, "Link added")).toBeVisible();
  await expect(shared(member)).toBeVisible();
  await open(colleague, "/");
  await expect(shared(colleague)).toBeVisible();
  await expect(add(colleague)).toHaveCount(0);

  // Rania has a second link ready to save when the principal takes the role from the group.
  await add(member).click();
  await form.getByLabel("Title").fill("Journey: too late");
  await form.getByLabel("Address").fill("https://forms.example/too-late");
  await principal.getByRole("button", { name: `Edit ${group}`, exact: true }).click();
  const editGroup = principal.getByRole("dialog", { name: `Edit ${group}` });
  await editGroup.getByRole("checkbox", { name: role, exact: true }).uncheck();
  await editGroup.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editGroup).toHaveCount(0);

  // The open form is refused, and the button is gone on her next page.
  await form.getByRole("button", { name: "Add link" }).click();
  await expect(form.getByText("The link wasn't added. Try again.")).toBeVisible();
  await open(member, "/");
  await expect(shared(member)).toBeVisible();
  await expect(add(member)).toHaveCount(0);
  await expect(links(member).getByText("Journey: too late")).toHaveCount(0);

  // The principal removes what this test made.
  await principal.getByRole("button", { name: `Edit ${group}`, exact: true }).click();
  await editGroup.getByRole("button", { name: "Delete group" }).click();
  await expect(toast(principal, `Deleted ${group}.`)).toBeVisible();
  await principal.getByRole("button", { name: `Edit ${role}`, exact: true }).click();
  await principal
    .getByRole("dialog", { name: `Edit ${role}` })
    .getByRole("button", { name: "Delete role" })
    .click();
  await expect(toast(principal, `Deleted ${role}.`)).toBeVisible();
  await open(principal, "/");
  await links(principal)
    .getByRole("button", { name: `Remove ${link}` })
    .click();
  await principal
    .getByRole("dialog", { name: `Remove ${link}?` })
    .getByRole("button", { name: "Remove", exact: true })
    .click();
  await expect(shared(principal)).toHaveCount(0);
});

/** Whether `person` is let into a class: it is on their list, and its page opens. */
async function expectClass(person: Page, course: string, sectionId: string, allowed: boolean) {
  const main = person.getByRole("main");
  await open(person, "/classes");
  await expect(main.getByRole("link", { name: course, exact: true })).toHaveCount(allowed ? 1 : 0);
  await open(person, `/classes/${sectionId}/people`);
  await expect(
    main.getByRole("heading", { name: allowed ? course : "Class not found", exact: true }),
  ).toBeVisible();
  // The class list is a table; a refusal shows no student.
  await expect(main.getByRole("table")).toHaveCount(allowed ? 1 : 0);
}

test("a teaching assistant opens only the classes the principal chose, and none once the role is taken", async ({
  as,
}) => {
  const [chemistry, government, english] = [
    ["Chemistry", "section-52"],
    ["US Government", "section-56"],
    ["English 11–12", "section-54"],
  ] as const;
  const principal = await as("staff-principal");
  const assistant = await as("staff-homeroom-0"); // Hana Saleh, a kindergarten teacher

  await expectClass(assistant, ...chemistry, false);

  // The principal gives the role for two classes.
  await open(principal, "/permissions");
  await principal.getByRole("button", { name: "Give a role to Hana Saleh" }).click();
  const giving = principal.getByRole("dialog", { name: "Give a role to Hana Saleh" });
  await giving.getByRole("combobox", { name: "Role" }).click();
  await principal.getByRole("option", { name: "Teaching assistant", exact: true }).click();
  await giving.getByRole("radio", { name: "Some classes" }).check();
  await giving.getByRole("checkbox", { name: /^Chemistry/ }).check();
  await giving.getByRole("checkbox", { name: /^US Government/ }).check();
  // The new list of roles takes her off the teachers' cards, and with them the pop-up. It may arrive
  // well before the rest of what is asked again: the school still says it saved (issue 998).
  let answer = () => {};
  const held = new Promise<void>((done) => (answer = done));
  const me = "**/rpc/core/me";
  await principal.route(me, async (route) => {
    await held;
    await route.continue();
  });
  const listed = principal.waitForResponse("**/rpc/core/permissions");
  await giving.getByRole("button", { name: "Give a role" }).click();
  await listed;
  await expect(
    principal.getByRole("button", { name: "Change Teaching assistant for Hana Saleh" }),
  ).toBeVisible();
  answer();
  await expect(toast(principal, /^Saved\. Hana Saleh sees the change/)).toBeVisible();
  await expect(giving).toHaveCount(0);
  await principal.unroute(me);

  await expectClass(assistant, ...chemistry, true);
  await expectClass(assistant, ...government, true);
  await expectClass(assistant, ...english, false);

  // One class fewer: only that one closes.
  const change = principal.getByRole("button", {
    name: "Change Teaching assistant for Hana Saleh",
  });
  await change.click();
  const changing = principal.getByRole("dialog", {
    name: "Change Teaching assistant for Hana Saleh",
  });
  await changing.getByRole("checkbox", { name: /^US Government/ }).uncheck();
  await changing.getByRole("button", { name: "Save", exact: true }).click();
  await expect(changing).toHaveCount(0);
  await expectClass(assistant, ...government, false);
  await expectClass(assistant, ...chemistry, true);

  await change.click();
  await changing.getByRole("button", { name: "Take this role away" }).click();
  await expect(change).toHaveCount(0);
  await expectClass(assistant, ...chemistry, false);
  // Her own class never came from the role.
  await expectClass(assistant, "Math K", "section-1", true);
});

test("on an Arabic phone the principal gives a class to an assistant and takes it back", async ({
  as,
}) => {
  const principal = await as("staff-principal", { phone: true, language: "ar" });
  const assistant = await as("staff-homeroom-3", { phone: true, language: "ar" }); // Asma Qureshi
  const biology = assistant.getByRole("main").getByRole("link", { name: "Biology", exact: true });
  await open(assistant, "/classes");
  await expect(assistant.getByRole("heading", { name: "فصولك" })).toBeVisible();
  await expect(biology).toHaveCount(0);

  await open(principal, "/permissions");
  await principal.getByRole("button", { name: /^امنح دورًا إلى .*Qureshi/ }).click();
  const giving = principal.getByRole("dialog", { name: /^امنح دورًا إلى/ });
  await giving.getByRole("combobox", { name: "الدور" }).click();
  await principal.getByRole("option", { name: "مساعد معلم" }).click();
  await giving.getByRole("radio", { name: "بعض الصفوف" }).check();
  await giving.getByRole("checkbox", { name: /^Biology/ }).check();
  await giving.getByRole("button", { name: "امنح دورًا" }).click();
  await expect(giving).toHaveCount(0);
  await open(assistant, "/classes");
  await expect(biology).toBeVisible();

  await principal.getByRole("button", { name: /^تغيير دور مساعد معلم لدى .*Qureshi/ }).click();
  await principal.getByRole("button", { name: "اسحب هذا الدور" }).click();
  await expect(
    principal.getByRole("button", { name: /^تغيير دور مساعد معلم لدى .*Qureshi/ }),
  ).toHaveCount(0);
  await open(assistant, "/classes");
  await expect(biology).toHaveCount(0);
});
