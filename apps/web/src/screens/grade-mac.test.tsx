// @vitest-environment happy-dom-server
// Its own file: UI SDK reads the platform once per page, so the rest of the screen tests stay on
// Windows/Linux and this one runs as a Mac from the first key press.
import { act } from "react";
import { expect, it } from "vitest";
import {
  DEMO,
  describeServer,
  fakeSchool,
  findField,
  findText,
  paperWork,
  renderApp,
  type,
} from "../testing/app.tsx";

Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });

describeServer("grading on a Mac", () => {
  // The hint under the form says Ctrl+Enter; on a Mac `mod` alone is Command (PR 504 review).
  it("saves with Ctrl+Enter and with Command+Enter", async () => {
    const school = fakeSchool(DEMO.teacher);
    const [section] = await school.client.core.sections({});
    const assignmentId = await paperWork(school, section!.id);
    const { entries } = await school.client.assignments.queue({ assignmentId });
    await renderApp(`/classes/${section!.id}/assignments/${assignmentId}`, school);
    const save = async (score: string, init: KeyboardEventInit) => {
      const field = await findField("Score");
      await type(field, score);
      await act(async () => {
        field.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, ...init }),
        );
      });
    };

    await findText(`1 / ${entries.length}`);
    await save("6", { ctrlKey: true });
    await findText(`2 / ${entries.length}`);
    await save("8", { metaKey: true });
    await findText(`3 / ${entries.length}`);
    const after = await school.client.assignments.queue({ assignmentId });
    expect(after.entries.slice(0, 2).map((e) => e.result?.score)).toEqual([6, 8]);
  });
});
