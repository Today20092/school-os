// @vitest-environment happy-dom-server
import { personName } from "@school-os/ui/lib/format";
import { act } from "react";
import { expect, it, onTestFinished } from "vitest";
import {
  click,
  DEMO,
  describeServer,
  fakeSchool,
  findButton,
  findField,
  findText,
  paperWork,
  queryText,
  renderApp,
  type,
  waitFor,
} from "../testing/app.tsx";

async function teacherClass() {
  const school = fakeSchool(DEMO.teacher);
  const [section] = await school.client.core.sections({});
  const list = await school.client.assignments.list({ sectionId: section!.id });
  const online = list.assignments.find((a) => a.assignment.submission === "online")!;
  return { school, sectionId: section!.id, assignmentId: online.assignment.lineItem.id };
}

/** Work on paper, so grading goes through the whole class. */
async function onPaper() {
  const { school, sectionId } = await teacherClass();
  return { school, sectionId, assignmentId: await paperWork(school, sectionId) };
}

const described = (field: HTMLElement) =>
  (field.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent)
    .join(" ");

describeServer("the assignment form", () => {
  it("marks what's missing, keeps the dialog open, then saves", async () => {
    const { school, sectionId } = await teacherClass();
    await renderApp(`/classes/${sectionId}/assignments`, school);
    await click(await findButton("New assignment"));

    const title = await findField("Title");
    const due = await findField("Due");
    const points = await findField("Points");
    await type(points, "");
    // Save waits for the form's standards (issue 807).
    await findButton("Add standards");
    await click(await findButton("Save assignment"));
    for (const field of [title, due, points]) {
      expect(field.getAttribute("aria-invalid")).toBe("true");
      expect(described(field)).toBe("Fill this in.");
    }
    expect(document.activeElement).toBe(title);
    expect(queryText("Assignment saved")).toBe(false);

    // The contract's limits, in words that say them.
    const instructions = await findField("Instructions");
    await type(title, "a".repeat(201));
    expect(described(title)).toBe("Use no more than 200 characters.");
    await type(points, "10001");
    expect(described(points)).toBe("Enter 10000 or less.");
    await type(points, "0");
    expect(described(points)).toBe("Enter a number more than 0.");
    await type(instructions, "a".repeat(10_001));
    expect(described(instructions)).toBe("Use no more than 10000 characters.");
    await type(instructions, "");

    await type(title, "Fractions practice");
    await type(due, "2026-12-20T09:00");
    await type(points, "20");
    expect(title.hasAttribute("aria-invalid")).toBe(false);
    await click(await findButton("Save assignment"));
    await findText("Assignment saved");
    await waitFor(() => !document.querySelector("[role=dialog]"), "the dialog to close");

    const list = await school.client.assignments.list({ sectionId });
    const made = list.assignments.find((a) => a.assignment.lineItem.title === "Fractions practice");
    expect(made?.assignment.lineItem).toMatchObject({
      dueAt: "2026-12-20T09:00:00",
      pointsPossible: 20,
    });
  });
});

describeServer("the assignment form in Arabic", () => {
  it("says what is wrong in Arabic", async () => {
    const { school, sectionId } = await teacherClass();
    await school.client.core.setLanguage({ language: "ar" });
    onTestFinished(async () => {
      await school.client.core.setLanguage({ language: "en" });
    });
    await renderApp(`/classes/${sectionId}/assignments`, school);
    await click(await findButton("واجب جديد"));
    const title = await findField("العنوان");
    await findButton("إضافة معايير");
    await click(await findButton("حفظ الواجب"));
    await findText("املأ هذا الحقل.");
    await type(title, "ا".repeat(201));
    expect(described(title)).toBe("لا تستخدم أكثر من 200 حرف.");
    await type(await findField("الدرجات"), "0");
    await findText("أدخل عددًا أكبر من 0.");
  });
});

describeServer("grading one assignment", () => {
  it("saves a score, moves to the next student, and still says who was saved", async () => {
    const { school, sectionId, assignmentId } = await onPaper();
    const { entries } = await school.client.assignments.queue({ assignmentId });
    const [first, second] = entries.map((e) => personName(e.student));
    await renderApp(`/classes/${sectionId}/assignments/${assignmentId}`, school);

    await findText(`1 / ${entries.length}`);
    // The score is focused, so a teacher can type straight away.
    const score = await findField("Score");
    expect(document.activeElement).toBe(score);
    await type(score, "7");
    await click(await findButton("Save and next"));

    await findText(`2 / ${entries.length}`);
    expect(document.querySelector("form h3")?.textContent).toBe(second);
    await findText(`Saved for ${first}`);
    const { entries: after } = await school.client.assignments.queue({ assignmentId });
    expect(after[0]?.result?.score).toBe(7);
  });

  it("says when no other work that is due waits for a score", async () => {
    const { school, sectionId } = await teacherClass();
    const { assignments } = school.client;
    const waiting = (await assignments.list({ sectionId })).assignments.filter(
      (a) => a.waiting > 0,
    );
    const ids = waiting.map((a) => a.assignment.lineItem.id);
    for (const assignmentId of ids)
      for (const { student, result } of (await assignments.queue({ assignmentId })).entries)
        if (result?.score === null)
          await assignments.grade({ assignmentId, studentId: student.id, score: 5 });
    expect(ids).not.toEqual([]);
    await renderApp(`/classes/${sectionId}/assignments/${ids[0]}`, school);

    await findText("No other turned-in work that is due in this class is waiting for a score.");
    expect(queryText("Next: ")).toBeFalsy();
  });

  it("gives one student their own due date, and takes it back", async () => {
    const { school, sectionId, assignmentId } = await teacherClass();
    const { entries } = await school.client.assignments.queue({ assignmentId });
    const name = personName(entries[0]!.student);
    await renderApp(`/classes/${sectionId}/assignments/${assignmentId}`, school);

    // Nobody turned this in, so they are among the names above the form.
    const { familyName, givenName } = entries[0]!.student;
    await click(await findButton(`${familyName}, ${givenName}`));
    await type(await findField(`Due date for ${name}`), "2026-12-30T08:00");
    await click(await findButton("Save date"));
    await findText("Due date saved");
    await findText(`${name} has their own due date.`);
    let queue = await school.client.assignments.queue({ assignmentId });
    expect(queue.entries[0]?.dueAt).toBe("2026-12-30T08:00:00");

    await click(await findButton("Use the class's date"));
    await waitFor(() => !queryText("has their own due date"), "the class's date to return");
    queue = await school.client.assignments.queue({ assignmentId });
    expect(queue.entries[0]?.dueAt).toBe(queue.assignment.lineItem.dueAt);
  });

  // The old window listeners kept stepping and saving under the Edit dialog (issue 472).
  it("moves with Alt+Down, and its shortcuts pause while a dialog is open", async () => {
    const { school, sectionId, assignmentId } = await onPaper();
    const { entries } = await school.client.assignments.queue({ assignmentId });
    await renderApp(`/classes/${sectionId}/assignments/${assignmentId}`, school);
    const press = (init: KeyboardEventInit) =>
      act(async () => {
        (document.activeElement ?? document.body).dispatchEvent(
          new KeyboardEvent("keydown", { bubbles: true, ...init }),
        );
      });

    await findText(`1 / ${entries.length}`);
    await press({ key: "ArrowDown", code: "ArrowDown", altKey: true });
    await findText(`2 / ${entries.length}`);

    await click(await findButton("Edit"));
    await waitFor(() => document.querySelector("[role=dialog]"), "the dialog to open");
    await press({ key: "ArrowDown", code: "ArrowDown", altKey: true });
    await press({ key: "Enter", code: "Enter", ctrlKey: true });
    expect(queryText(`2 / ${entries.length}`)).toBe(true);
    const after = await school.client.assignments.queue({ assignmentId });
    expect(after.entries[1]?.result).toEqual(entries[1]?.result);
  });
});
