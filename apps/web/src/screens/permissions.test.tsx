// @vitest-environment happy-dom-server
import { expect, it } from "vitest";
import {
  click,
  DEMO,
  describeServer,
  fakeSchool,
  findButton,
  findText,
  renderApp,
} from "../testing/app.tsx";

const inARow = (text: string) =>
  [...document.querySelectorAll("li")].filter(
    (li) => !li.querySelector("li") && li.textContent?.includes(text),
  );

describeServer("taking the teacher role", () => {
  const keeps = (name: string) =>
    `${name} will no longer see the classes they teach or the students in them. What they see through another role, such as parent, or a staff group stays. You can make them a teacher again here.`;
  const nothing = (name: string) =>
    `${name} will see no school data until you make them a teacher again.`;

  it.each([
    ["a staff group with a role", ["role-office"], keeps, "Not a teacher", false],
    ["a staff group with no role", [], nothing, "No role yet: sees nothing", true],
  ])("says what stays for a teacher in %s", async (_, roleIds, says, label, seesNothing) => {
    const school = fakeSchool(DEMO.principal);
    const { core } = school.client;
    const { staff } = await core.permissions();
    const { id, givenName, familyName } = staff.find((p) => p.roles.join() === "teacher")!;
    const name = `${givenName} ${familyName}`;
    const group = await core.saveGroup({
      name: "Front desk",
      members: { kind: "people", personIds: [id] },
      roles: roleIds.map((roleId) => ({ roleId, scope: { kind: "school" as const } })),
    });
    await renderApp("/permissions", school);
    await click(await findButton(`Remove the teacher role from ${name}`));
    await findText(says(name));
    await click(await findButton("Remove the teacher role"));
    await findButton(`Make ${name} a teacher`);
    await findText(label);
    expect(inARow(name).some((li) => li.textContent?.includes("sees nothing"))).toBe(seesNothing);
    await core.setTeacher({ personId: id, teacher: true });
    await core.deleteGroup({ groupId: group.id });
  });
});
