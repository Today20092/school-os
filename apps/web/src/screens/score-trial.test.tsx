// @vitest-environment happy-dom-server
// Issue 454: the gradebook cases the trial must keep, asked of the screen only, so the same file runs
// on main and on the prototype. Prints what each one does; the note compares them.
import { act } from "react";
import { expect, it } from "vitest";
import {
  buttons,
  click,
  DEMO,
  describeServer,
  fakeSchool,
  findField,
  findText,
  queryText,
  renderApp,
  type,
  waitFor,
} from "../testing/app.tsx";

const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));
const enter = (cell: HTMLInputElement) =>
  act(async () => {
    cell.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    cell.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
const sends = (school: ReturnType<typeof fakeSchool>) =>
  school.network.calls.filter((c) => c === "gradebook/setResult").length;

async function open(which = 0) {
  const school = fakeSchool(DEMO.teacher);
  school.queue.setOwner(DEMO.teacher);
  const section = (await school.client.core.sections({}))[which]!;
  const book = await school.client.gradebook.section({ sectionId: section.id });
  const items = book.lineItems.filter(
    (i) => i.dueAt < "2026-12-09" && book.lineItems.filter((o) => o.title === i.title).length === 1,
  );
  const cells = book.students.flatMap((s) =>
    items.map((i) => ({ s, i, label: `${s.givenName} ${s.familyName}, ${i.title}` })),
  );
  const app = await renderApp(`/classes/${section.id}/grades`, school);
  const field = (n: number) => findField(cells[n]!.label);
  const onServer = async (n: number) => {
    const now = await school.client.gradebook.section({ sectionId: section.id });
    return now.results.find(
      (r) => r.lineItemId === cells[n]!.i.id && r.studentId === cells[n]!.s.id,
    )?.score;
  };
  await field(0);
  return { school, section, app, cells, field, onServer };
}

describeServer("scores on the gradebook", () => {
  it("offline: shown, kept across screens, sent once", async () => {
    const { school, section, app, field, onServer } = await open();
    const cell = await field(0);
    const was = await onServer(0);
    const next = was === 1 ? "2" : "1";
    school.network.offline = true;
    const before = sends(school);
    await type(cell, next);
    await enter(cell);
    await wait(50);
    console.log(
      "RESULT offline shown:",
      cell.value === next,
      "queued:",
      school.queue.pending().length,
    );
    await act(async () => app.router.history.push(`/classes/${section.id}/people`));
    await waitFor(() => !document.querySelector("[data-cell]"), "the grid to go");
    await act(async () => app.router.history.push(`/classes/${section.id}/grades`));
    console.log(
      "RESULT offline, back on the screen, shows typed score:",
      (await field(0)).value === next,
    );
    school.network.offline = false;
    await act(() => school.queue.flush());
    await wait(100);
    console.log(
      "RESULT after reconnect: server",
      (await onServer(0)) === Number(next),
      "cell",
      (await field(0)).value === next,
      "sends that arrived:",
      sends(school) - before - 1,
    );
    expect(await onServer(0)).toBe(Number(next));
    expect((await field(0)).value).toBe(next);
  });

  it("offline, then refused on resend", async () => {
    const { school, field, onServer } = await open();
    const cell = await field(1);
    const shown = cell.value;
    school.network.offline = true;
    await type(cell, shown === "3" ? "4" : "3");
    await enter(cell);
    await wait(50);
    school.network.offline = false;
    school.network.refuse = "gradebook/setResult";
    await act(() => school.queue.flush());
    await wait(100);
    console.log(
      "RESULT refused on resend: cell back to server's:",
      (await field(1)).value === shown,
      `(${(await field(1)).value} was ${shown})`,
      "refusals:",
      school.queue.refused().length,
    );
    expect(await onServer(1)).toBe(shown === "" ? null : Number(shown));
  });

  it("two teachers change the same score", async () => {
    const { school, app, field, onServer, cells } = await open();
    const cell = await field(2);
    await type(cell, "5");
    await enter(cell);
    await wait(100);
    // The principal changes it; the teacher is typing in another cell when the refetch lands.
    const principal = fakeSchool(DEMO.principal);
    await principal.client.gradebook.setResult({
      lineItemId: cells[2]!.i.id,
      studentId: cells[2]!.s.id,
      score: 6,
    });
    const other = await field(3);
    await type(other, "4");
    await act(() => app.queryClient.invalidateQueries());
    await wait(100);
    console.log(
      "RESULT two teachers: mine 5, theirs 6, shown",
      (await field(2)).value,
      "half-typed cell keeps",
      other.value,
    );
    await enter(other);
    await wait(100);
    console.log(
      "RESULT after my other score:",
      (await field(2)).value,
      "server",
      await onServer(2),
      await onServer(3),
    );
    // Both at once, on the same cell: the last write wins and shows after a refetch.
    await type(cell, "7");
    await principal.client.gradebook.setResult({
      lineItemId: cells[2]!.i.id,
      studentId: cells[2]!.s.id,
      score: 8,
    });
    await act(() => app.queryClient.invalidateQueries());
    await wait(50);
    console.log("RESULT typing over their change keeps mine:", (await field(2)).value);
    await enter(cell);
    await wait(100);
    expect(await onServer(2)).toBe(7);
    expect((await field(2)).value).toBe("7");
  });

  it("saved, but the refresh after it fails", async () => {
    const { school, field, onServer } = await open();
    const cell = await field(4);
    const next = cell.value === "3" ? "4" : "3";
    school.network.broken = "gradebook/section";
    await type(cell, next);
    await enter(cell);
    await wait(150);
    console.log(
      "RESULT saved, refresh failed: cell",
      (await field(4)).value,
      "typed",
      next,
      "says not saved:",
      queryText("wasn't saved"),
    );
    school.network.broken = undefined;
    expect(await onServer(4)).toBe(Number(next));
  });

  it("leaving the screen while a score is being saved", async () => {
    const { school, section, app, field, onServer } = await open();
    const cell = await field(5);
    const next = cell.value === "3" ? "4" : "3";
    let release = () => {};
    school.network.held = new Promise<void>((r) => (release = r));
    school.network.heldOnly = "gradebook/setResult";
    await type(cell, next);
    await enter(cell);
    await act(async () => app.router.history.push(`/classes/${section.id}/people`));
    await wait(50);
    release();
    await wait(100);
    console.log(
      "RESULT left while saving: says not saved:",
      queryText("wasn't saved"),
      "server",
      (await onServer(5)) === Number(next),
    );
    await act(async () => app.router.history.push(`/classes/${section.id}/grades`));
    await wait(100);
    expect((await field(5)).value).toBe(next);
  });

  it("access taken away while the gradebook is open, then given back", async () => {
    const { school, app, cells, field } = await open();
    school.network.refuse = "gradebook/section";
    await act(() => app.queryClient.invalidateQueries());
    await wait(100);
    console.log(
      "RESULT refused refresh: cells left on screen:",
      document.querySelectorAll("[data-cell]").length,
      "message:",
      buttons("Try again").length > 0 || queryText("access"),
    );
    expect(document.querySelectorAll("[data-cell]")).toHaveLength(0);
    school.network.refuse = undefined;
    const again = buttons("Try again")[0];
    if (again) await click(again);
    else await act(() => app.queryClient.invalidateQueries());
    await field(0);
    expect(cells.length).toBeGreaterThan(0);
  });

  it("switching person with the gradebook open", async () => {
    const { school, app, cells, field } = await open();
    const name = cells[0]!.s.givenName;
    school.viewAs("staff-science");
    await act(() => app.queryClient.resetQueries());
    await wait(200);
    console.log(
      "RESULT switched to a teacher of another class: cells:",
      document.querySelectorAll("[data-cell]").length,
    );
    expect(document.querySelectorAll("[data-cell]")).toHaveLength(0);
    school.viewAs(DEMO.teacher);
    await act(() => app.queryClient.resetQueries());
    await field(0);
    expect(queryText(name)).toBe(true);
    await findText("Average");
  });
});
