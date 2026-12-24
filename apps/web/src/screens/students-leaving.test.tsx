// @vitest-environment happy-dom-server
// Several are leaving (issue 949) while the data changes under the page: a save with no answer, a
// colleague saving first, and students who come and go. With no answer nothing can be changed until
// "Check again" or "Start over"; the grade changes only on a press; nobody unseen is ticked.
import type { PersonId, StudentRow } from "@school-os/contract";
import { createApiUtils } from "@school-os/contract/react";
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
  const students = (await school.client.students.list({})).filter(
    (s) => !s.left && s.gradeLevel === grade,
  );
  const app = await renderApp("/students?view=leaving", school);
  await click(await findButton(`Grade ${grade}`));
  const refresh = () => act(() => app.queryClient.invalidateQueries());
  /** The list as if the server answered it so. */
  const change = (to: (all: StudentRow[]) => StudentRow[]) =>
    act(async () => {
      app.queryClient.setQueryData(
        createApiUtils(school.client).students.list.queryKey({ input: {} }),
        (all) => all && to(all),
      );
    });
  return { school, students, refresh, change };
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

/** The last days these students have now, on the server. */
async function lastDays(school: ReturnType<typeof fakeSchool>, ids: PersonId[]) {
  const all = await school.client.students.list({});
  return ids.map((id) => all.find((s) => s.id === id)?.lastDay ?? null);
}

/** Sets the day and presses Save, with the answer lost (or the request never sent). */
async function saveWithNoAnswer(
  school: ReturnType<typeof fakeSchool>,
  students: StudentRow[],
  grade: number,
  lastDay: string,
  how: "lost" | "offline" = "lost",
) {
  await type(await findField("Last day at school"), lastDay);
  const button = await save(students.length, grade);
  await waitFor(() => !button.hasAttribute("disabled"), "Save to be ready");
  if (how === "lost") school.network.lost = SAVE;
  else school.network.offline = true;
  await click(button);
  await findText("Couldn’t confirm the save");
  school.network.lost = undefined;
  school.network.offline = false;
}

/** Undoes what is still undoable, so the next test starts from nobody leaving. */
async function clear(students: StudentRow[]) {
  await colleague(
    students.map((s) => s.id),
    null,
  );
}

describeServer("several are leaving, as the data changes", () => {
  it("holds everything as sent after a lost answer, and Check again says what it did", async () => {
    const { school, students } = await open(12);
    const count = students.length;
    await saveWithNoAnswer(school, students, 12, PAST);

    const message = await findText("Couldn’t confirm the save");
    expect(document.activeElement?.contains(message)).toBe(true);
    const first = await box(students[0]!.familyName);
    for (const control of [first, buttons("Grade 11")[0]!, await findField("Last day at school")])
      expect(control.closest("fieldset")?.disabled).toBe(true);
    // No Save to press, so nothing else can be sent.
    expect(buttons(/^Save for|Choose who is leaving/)).toEqual([]);
    // Unticking after the failure can't happen.
    await click(first);
    expect(first.getAttribute("aria-checked")).toBe("true");
    expect(pressed("Grade 12")).toBe("true");
    expect(queryText("Changed since you opened this page")).toBe(false);

    await click(await findButton("Check again"));
    await findText(`Last day saved for ${count} students`);
    await click(await findButton("Undo"));
    await findText(`Undone for ${count} students`);
  }, 30_000);

  it("sends the same save when the first never arrived", async () => {
    const { school, students } = await open(12);
    const ids = students.map((s) => s.id);
    await saveWithNoAnswer(school, students, 12, PAST, "offline");
    expect(await lastDays(school, ids)).toEqual(ids.map(() => null));
    await click(await findButton("Check again"));
    await findText(`Last day saved for ${ids.length} students`);
    expect(await lastDays(school, ids)).toEqual(ids.map(() => PAST));
    await clear(students);
  }, 30_000);

  it.each(["one", "all"])(
    "leaves what a colleague changed before Check again: %s",
    async (which) => {
      const { school, students } = await open(12);
      const ids = students.map((s) => s.id);
      await saveWithNoAnswer(school, students, 12, PAST);
      const cleared = which === "all" ? ids : ids.slice(0, 1);
      await colleague(cleared, null);
      await click(await findButton("Check again"));
      await findText(`Last day saved for ${ids.length} students`);
      await findText("Changed again since, so left as they are:");
      expect(buttons("Undo")).toHaveLength(which === "all" ? 0 : 1);
      expect(await lastDays(school, ids)).toEqual(
        ids.map((id) => (cleared.includes(id) ? null : PAST)),
      );
      await clear(students);
    },
    30_000,
  );

  it("sends nothing on Start over, and reloads the list", async () => {
    const { school, students } = await open(12);
    const ids = students.map((s) => s.id);
    await saveWithNoAnswer(school, students, 12, PAST);
    await colleague(ids.slice(0, 1), null);
    await click(await findButton("Start over"));
    // Reloaded: only the one the colleague cleared is still here.
    await findButton("Save for 1 student in Grade 12");
    expect(queryText("Couldn’t confirm the save")).toBe(false);
    expect((await box(students[0]!.familyName)).closest("fieldset")?.disabled).toBe(false);
    expect(await lastDays(school, ids)).toEqual([null, ...ids.slice(1).map(() => PAST)]);
    await clear(students);
  }, 30_000);

  it("stays editable on its grade when a colleague saved it first, with focus on why", async () => {
    const { students } = await open(10);
    const button = await save(students.length, 10);
    await waitFor(() => !button.hasAttribute("disabled"), "Save to be ready");
    await colleague(
      students.map((s) => s.id),
      PAST,
    );
    await click(button);
    const nobody = await findText("Nobody is left in Grade 10 to mark.");
    await findText("No longer on this list:");
    await findText(students[0]!.familyName);
    expect(queryText("Couldn’t confirm the save")).toBe(false);
    await waitFor(() => document.activeElement?.contains(nobody), "focus on the message");
    expect(pressed("Grade 10")).toBe("true");
    expect((await findButton("Choose who is leaving")).hasAttribute("disabled")).toBe(true);
    expect((await findField("Last day at school")).closest("fieldset")?.disabled).toBe(false);
    await clear(students);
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

  it("never ticks someone whose grade changes to the one shown", async () => {
    const { school, students, change } = await open(8);
    const count = students.length;
    const other = (await school.client.students.list({})).find(
      (s) => !s.left && s.gradeLevel === 7,
    )!;
    const moving = students[0]!;
    const to = (id: PersonId, gradeLevel: number) =>
      change((all) => all.map((s) => (s.id === id ? { ...s, gradeLevel } : s)));
    await save(count, 8);
    await to(other.id, 8);
    await box(`${other.givenName} ${other.familyName}`);
    // Out of the grade and back again.
    await to(moving.id, 7);
    // The list shows each change a tick after it is made.
    await findButton(`Save for ${count - 1} students in Grade 8`);
    await to(moving.id, 8);
    await box(`${moving.givenName} ${moving.familyName}`);
    for (const student of [other, moving]) {
      const unticked = await box(`${student.givenName} ${student.familyName}`);
      expect(unticked.getAttribute("aria-checked")).toBe("false");
      await findText("New since you opened this page. Press to include.", unticked.closest("li")!);
    }
    await save(count - 1, 8);
  }, 30_000);
});
