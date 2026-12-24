// @vitest-environment happy-dom-server
// Several are leaving (issue 949) while the data changes under the page: a lost answer, a colleague
// saving first, and students who come and go. The grade changes only on a press, and nobody the
// person hasn't seen is ticked.
import type { PersonId } from "@school-os/contract";
import { act } from "react";
import { expect, it } from "vitest";
import {
  buttons,
  click,
  DEMO,
  describeServer,
  fakeSchool,
  findButton,
  findField,
  findText,
  queryText,
  renderApp,
  type,
  waitFor,
} from "../testing/app.tsx";

const SAVE = "students/setLeavingGroup";
const PAST = "2026-12-08";

/** The page on one grade, with its students as the server has them. */
async function open(grade: number) {
  const school = fakeSchool(DEMO.office);
  const here = async () =>
    (await school.client.students.list({})).filter((s) => !s.left && s.gradeLevel === grade);
  const students = await here();
  const app = await renderApp("/students?view=leaving", school);
  await click(await findButton(`Grade ${grade}`));
  const refresh = () => act(() => app.queryClient.invalidateQueries());
  return { school, students, here, refresh };
}

const pressed = (name: string) => buttons(name)[0]?.getAttribute("aria-pressed");
const save = (count: number, grade: number) =>
  findButton(`Save for ${count} students in Grade ${grade}`);
const box = (name: string) =>
  waitFor(() => {
    const label = [...document.querySelectorAll("label")].find((l) =>
      l.textContent?.includes(name),
    );
    return label && document.getElementById(label.htmlFor);
  }, `the box for ${name}`);

/** A colleague, on their own device. */
async function colleague(studentIds: PersonId[], lastDay: string | null) {
  const { client } = fakeSchool(DEMO.principal);
  await Promise.all(
    studentIds.map((studentId) => client.students.setLeaving({ studentId, lastDay })),
  );
}

/** Who has a last day, outside this grade. */
async function othersLeaving(school: ReturnType<typeof fakeSchool>, grade: number) {
  const all = await school.client.students.list({});
  return all.filter((s) => s.gradeLevel !== grade && s.lastDay !== undefined);
}

describeServer("several are leaving, as the data changes", () => {
  it("stays on its grade when a lost answer emptied it, and the retry offers Undo", async () => {
    const { school, students } = await open(12);
    const count = students.length;
    await type(await findField("Last day at school"), PAST);
    const button = await save(count, 12);
    await waitFor(() => !button.hasAttribute("disabled"), "Save to be ready");
    school.network.lost = SAVE;
    await click(button);
    await findText("Couldn’t confirm the save. Try again.");
    await findText("Nobody is left in Grade 12 to mark.");
    await findText("No longer on this list:");
    expect(pressed("Grade 12")).toBe("true");
    expect(queryText("Changed since you opened this page")).toBe(false);
    expect((await findButton("Choose who is leaving")).hasAttribute("disabled")).toBe(true);
    expect(await othersLeaving(school, 12)).toEqual([]);

    school.network.lost = undefined;
    await click(await findButton("Try again"));
    await findText(`Last day saved for ${count} students`);
    await click(await findButton("Undo"));
    await findText(`Undone for ${count} students`);
  }, 30_000);

  it("says saved, not changed, when Save is pressed again after a lost answer", async () => {
    const { school, students } = await open(11);
    const count = students.length;
    await school.client.students.setLeaving({
      studentId: students[0]!.id,
      lastDay: "2027-05-01",
      reason: "movedAway",
    });
    await act(async () => {});
    const button = await save(count, 11);
    // Opened before the colleague's save: the first press is refused, and says why.
    await waitFor(() => !button.hasAttribute("disabled"), "Save to be ready");
    await click(button);
    await findText("Changed since you opened this page");
    await findText("1 student already has a reason. This one replaces it.");
    school.network.lost = SAVE;
    const again = await save(count, 11);
    await waitFor(() => !again.hasAttribute("disabled"), "Save to be ready again");
    await click(again);
    await findText("Couldn’t confirm the save. Try again.");
    expect(queryText("Changed since you opened this page")).toBe(false);
    school.network.lost = undefined;
    await click(await save(count, 11));
    await findText(`Last day saved for ${count} students`);
    await click(await findButton("Undo"));
    await findText(`Undone for ${count} students`);
  }, 30_000);

  it("stays on its grade when a colleague saved it first", async () => {
    const { school, students } = await open(10);
    const button = await save(students.length, 10);
    await waitFor(() => !button.hasAttribute("disabled"), "Save to be ready");
    await colleague(
      students.map((s) => s.id),
      PAST,
    );
    await click(button);
    await findText("Nobody is left in Grade 10 to mark.");
    await findText("No longer on this list:");
    await findText(students[0]!.familyName);
    expect(pressed("Grade 10")).toBe("true");
    expect((await findButton("Choose who is leaving")).hasAttribute("disabled")).toBe(true);
    expect(buttons("Try again")).toEqual([]);
    const mine = new Set(students.map((s) => s.id));
    const saved = (await school.client.students.list({})).filter(
      (s) => s.lastDay && !mine.has(s.id),
    );
    expect(saved.every((s) => s.gradeLevel === 11)).toBe(true);
  }, 30_000);

  it("never ticks by itself someone who joins or comes back", async () => {
    const all = (await fakeSchool(DEMO.office).client.students.list({})).filter(
      (s) => !s.left && s.gradeLevel === 9,
    );
    const [joins, returns] = [all[0]!, all[1]!];
    // Gone before the page opens, so new to it when they are back.
    await colleague([joins.id], PAST);
    const { refresh } = await open(9);
    await save(all.length - 1, 9);
    await colleague([returns.id], PAST);
    await refresh();
    await save(all.length - 2, 9);
    await colleague([joins.id, returns.id], null);
    await refresh();
    for (const student of [joins, returns]) {
      const unticked = await box(student.familyName);
      expect(unticked.getAttribute("aria-checked")).toBe("false");
      await findText("New since you opened this page. Press to include.", unticked.closest("li")!);
    }
    await save(all.length - 2, 9);
    // A press includes them.
    await click(await box(joins.familyName));
    await save(all.length - 1, 9);
  }, 30_000);
});
