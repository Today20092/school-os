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
  it("says what stays for a teacher whose other role comes through a staff group", async () => {
    const school = fakeSchool(DEMO.principal);
    const { core } = school.client;
    const { group, id } = await (async () => {
      const { staff } = await core.permissions();
      const person = staff.find((p) => p.roles.join() === "teacher")!;
      const saved = await core.saveGroup({
        name: "Front desk",
        members: { kind: "people", personIds: [person.id] },
        roles: [{ roleId: "role-office", scope: { kind: "school" } }],
      });
      return { group: saved, id: person.id };
    })();
    const { staff } = await core.permissions();
    const person = staff.find((p) => p.id === id)!;
    const name = `${person.givenName} ${person.familyName}`;
    await renderApp("/permissions", school);
    await click(await findButton(`Remove the teacher role from ${name}`));
    await findText(
      `${name} will no longer see the classes they teach or the students in them. What they see through another role, such as parent, or a staff group stays. You can make them a teacher again here.`,
    );
    await click(await findButton("Remove the teacher role"));
    await findButton(`Make ${name} a teacher`);
    await findText("Not a teacher");
    expect(inARow(name).some((li) => li.textContent?.includes("sees nothing"))).toBe(false);
    await core.setTeacher({ personId: id, teacher: true });
    await core.deleteGroup({ groupId: group.id });
  });
});
