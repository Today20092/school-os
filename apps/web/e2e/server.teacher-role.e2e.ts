import { expect } from "@playwright/test";
import { open, test } from "./people.ts";

// Taking the teacher role and giving it back (issues 284, 1090). Daniel Toure, a teacher and a father,
// is in other journeys too, so this runs alone and gives his role back.
test("the principal takes the teacher role from a teacher who is also a parent, and gives it back", async ({
  as,
}) => {
  test.setTimeout(90_000);
  const roster = "/classes/section-21/people";
  const principal = await as("staff-principal");
  const daniel = await as("staff-homeroom-4");
  const classList = daniel.getByRole("main").getByRole("table");
  await open(daniel, roster);
  await expect(classList).toBeVisible();

  await open(principal, "/permissions");
  const teachers = principal.getByRole("region", { name: "Teachers", exact: true });
  const row = teachers.getByRole("listitem").filter({ hasText: "Daniel Toure" });
  // A parent who never taught is never offered the role.
  await expect(teachers.getByText("Nadia Haddad")).toHaveCount(0);
  await row.getByRole("button", { name: "Remove the teacher role from Daniel Toure" }).click();
  const dialog = principal.getByRole("dialog");
  await expect(dialog).toContainText(
    "What they see through another role, such as parent, or a staff group stays.",
  );
  await dialog.getByRole("button", { name: "Remove the teacher role", exact: true }).click();
  await expect(row).toContainText("No longer a teacher");
  await expect(principal.getByText(/removed the teacher role from Daniel Toure/)).toBeVisible();

  await open(daniel, roster);
  await expect(classList).toHaveCount(0);

  // Still there after a reload, with the way back.
  await open(principal, "/permissions");
  await row.getByRole("button", { name: "Make Daniel Toure a teacher" }).click();
  await expect(
    row.getByRole("button", { name: "Remove the teacher role from Daniel Toure" }),
  ).toBeVisible();
  await open(daniel, roster);
  await expect(classList).toBeVisible();
});
