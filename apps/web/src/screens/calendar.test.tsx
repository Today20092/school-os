// @vitest-environment happy-dom-server
import { act } from "react";
import { expect, it } from "vitest";
import {
  DEMO,
  describeServer,
  fakeSchool,
  findButton,
  findText,
  queryText,
  renderApp,
  waitFor,
} from "../testing/app.tsx";

/** The teacher's client, with `calendar.sections` failing as if offline. */
const withoutSections = () => {
  const { client } = fakeSchool(DEMO.teacher);
  const calendar = new Proxy(client.calendar, {
    get: (target, key) =>
      key === "sections" ? () => Promise.reject(new Error("offline")) : Reflect.get(target, key),
  });
  return new Proxy(client, {
    get: (target, key) => (key === "calendar" ? calendar : Reflect.get(target, key)),
  });
};

describeServer("a teacher who shows other teachers' events", () => {
  it("sees them as one entry a day", async () => {
    localStorage.setItem(`calendar-other-teachers:${DEMO.teacher}`, "true");
    await renderApp("/calendar");
    const summary = /^Other teachers · \d+ events?$/;
    expect(await findText(summary)).toBeTruthy();

    for (const view of ["List", "Month"]) {
      await act(async () => (await findButton(view)).click());
      expect(await findText(summary)).toBeTruthy();
    }

    await act(async () => (await findButton(summary)).click());
    expect(await findText("Other teachers' events")).toBeTruthy();
  });

  it("chooses grades and individual classes for other teachers' events", async () => {
    localStorage.setItem(`calendar-other-teachers:sections:${DEMO.teacher}`, JSON.stringify([]));
    await renderApp("/calendar");
    const grade = await findText(/^Grade /);
    const gradeLabel = grade.closest("label");
    const gradeCheckbox = gradeLabel?.querySelector<HTMLElement>(
      '[role="checkbox"], [data-slot="checkbox"]',
    );
    expect(gradeCheckbox).toBeTruthy();
    await act(async () => gradeCheckbox?.click());
    await waitFor(() => {
      const nested = [...document.querySelectorAll("label")].find((label) =>
        label.className.includes("ps-5"),
      );
      return nested?.querySelector<HTMLElement>('[role="checkbox"], [data-slot="checkbox"]');
    }, "a class checkbox after the grade is selected");
    expect(await findText(/^Other teachers · \d+ events?$/)).toBeTruthy();
  });

  it("turns all other-teacher events on with the master choice", async () => {
    localStorage.setItem(`calendar-other-teachers:sections:${DEMO.teacher}`, JSON.stringify([]));
    await renderApp("/calendar");
    const master = await waitFor(
      () =>
        document.querySelector<HTMLElement>(
          '[role="checkbox"][aria-label="Other teachers\' events"]',
        ),
      "the Other teachers' events choice",
    );
    await act(async () => master.click());
    expect(await findText(/^Other teachers · \d+ events?$/)).toBeTruthy();
  });

  it("gets an error when their own classes don't load, since nothing can be told apart", async () => {
    localStorage.setItem(`calendar-other-teachers:${DEMO.teacher}`, "true");
    await renderApp("/calendar", { client: withoutSections() });
    expect(await findText("The calendar could not load.")).toBeTruthy();
    expect(queryText("Other teachers ·")).toBeFalsy();
  });
});

describeServer("a teacher who keeps other teachers' events hidden", () => {
  // Issue 427: their own class events vanished, with no error, when their classes didn't load.
  it("gets an error, not a calendar missing their classes, when their classes don't load", async () => {
    localStorage.setItem(`calendar-other-teachers:${DEMO.teacher}`, "false");
    await renderApp("/calendar", { client: withoutSections() });
    expect(await findText("The calendar could not load.")).toBeTruthy();
  });
});
