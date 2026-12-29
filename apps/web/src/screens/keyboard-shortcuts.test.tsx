// @vitest-environment happy-dom-server
import { act } from "react";
import { expect, it } from "vitest";
import {
  click,
  DEMO,
  describeServer,
  fakeSchool,
  findButton,
  findText,
  paperWork,
  renderApp,
  waitFor,
} from "../testing/app.tsx";

const press = (init: KeyboardEventInit, target: Element = document.body) =>
  act(async () => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
    );
  });

// English and Arabic layouts: the same physical keys type different letters.
const EN = { g: { key: "g", code: "KeyG" }, h: { key: "h", code: "KeyH" } };
const AR = { g: { key: "ل", code: "KeyG" }, h: { key: "ا", code: "KeyH" } };
const question = { key: "?", code: "Slash", shiftKey: true };

const dialog = () => document.querySelector<HTMLElement>("[role=dialog]");
const sheet = () => waitFor(dialog, "the shortcut sheet");
const closed = () => waitFor(() => !dialog(), "the dialog to close");
// No dialog opened and the path didn't change: give a wrong handler time to act first.
const settle = () => act(() => new Promise((r) => setTimeout(r, 50)));

describeServer("single-key shortcuts (issue 475)", () => {
  it.each([
    ["English", EN],
    ["Arabic", AR],
  ])("g then h goes Home on an %s layout", async (_, keys) => {
    const { router } = await renderApp("/calendar", DEMO.teacher);
    await findButton(/Search or jump to/);
    await press(keys.g);
    await press(keys.h);
    await expect.poll(() => router.state.location.pathname).toBe("/");
  });

  it("does nothing while typing in a field, while an input method composes, or h alone", async () => {
    const { router } = await renderApp("/calendar", DEMO.teacher);
    await findButton(/Search or jump to/);
    const field = document.createElement("input");
    document.body.append(field);
    field.focus();
    await press(EN.g, field);
    await press(EN.h, field);
    await press({ ...EN.g, isComposing: true });
    await press({ ...EN.h, isComposing: true });
    await press(EN.h);
    await press(question, field);
    await settle();
    expect(router.state.location.pathname).toBe("/calendar");
    expect(dialog()).toBeNull();
    field.remove();
  });

  it("? lists the grade screen's shortcuts there, and not on Home", async () => {
    const school = fakeSchool(DEMO.teacher);
    const [section] = await school.client.core.sections({});
    const assignmentId = await paperWork(school, section!.id);
    const { router } = await renderApp(
      `/classes/${section!.id}/assignments/${assignmentId}`,
      school,
    );
    await findText(/1 \/ \d+/);
    await press(question);
    const open = await sheet();
    expect(open.getAttribute("aria-modal")).toBe("true");
    const title = document.getElementById(open.getAttribute("aria-labelledby") ?? "");
    expect(title?.textContent).toBe("Keyboard shortcuts");
    await findText("Next student", open);
    await findText("Go to Home", open);
    await press({ key: "Escape", code: "Escape" });
    await closed();

    await act(() => router.navigate({ to: "/" }));
    await waitFor(() => router.state.location.pathname === "/", "Home");
    // The help panel's entry opens the same sheet, still listing only this screen's shortcuts.
    await click(await findButton("Help"));
    await click(await findButton("Keyboard shortcuts"));
    const home = await waitFor(
      () => dialog()?.textContent?.includes("Single-key shortcuts") && dialog(),
      "the sheet from the help panel",
    );
    await findText("This screen has no shortcuts of its own.", home);
    expect(home.textContent).not.toContain("Next student");
  });

  it("with the switch off, ? and g sequences do nothing, and Ctrl+K still works", async () => {
    const school = fakeSchool(DEMO.teacher);
    const { router } = await renderApp("/calendar", school);
    await findButton(/Search or jump to/);
    // Shift+/ types ؟ on an Arabic layout, and opens the sheet too.
    await press({ key: "؟", code: "Slash", shiftKey: true });
    const open = await sheet();
    const box = await waitFor(
      () => open.querySelector<HTMLElement>("[role=checkbox]"),
      "the switch",
    );
    expect(box.getAttribute("aria-checked")).toBe("true");
    try {
      await click(box);
      await waitFor(() => box.getAttribute("aria-checked") === "false", "the switch off");
      await expect.poll(async () => (await school.client.core.me()).singleKeyShortcuts).toBe(false);
      await press({ key: "Escape", code: "Escape" });
      await closed();

      await press(question);
      await press(EN.g);
      await press(EN.h);
      await settle();
      expect(dialog()).toBeNull();
      expect(router.state.location.pathname).toBe("/calendar");

      await press({ key: "k", code: "KeyK", ctrlKey: true });
      await waitFor(() => dialog()?.querySelector("[role=combobox]"), "the palette");
    } finally {
      await school.client.core.setSingleKeyShortcuts({ on: true });
    }
  });
});
