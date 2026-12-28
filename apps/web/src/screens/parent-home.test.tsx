// @vitest-environment happy-dom-server
import { manifest as cafeteria } from "@school-os/module-cafeteria";
import { expect, it, onTestFinished } from "vitest";
import {
  buttons,
  click,
  DEMO,
  describeServer,
  fakeSchool,
  findButton,
  findGroup,
  findText,
  queryText,
  renderApp,
  waitFor,
} from "../testing/app.tsx";

/** The section with this heading. */
const region = (name: string) =>
  waitFor(
    () =>
      [...document.querySelectorAll("section")].find((s) =>
        s.querySelector("h2")?.textContent.startsWith(name),
      ),
    `the section ${name}`,
  );

describeServer("a parent's Home (issue 768)", () => {
  it("shows every child from one request, and names whom each row is about", async () => {
    const parent = fakeSchool(DEMO.parent);
    await renderApp("/", parent);
    const needs = await region("Needs you");
    const calls = parent.network.calls.filter((c) => !/^(core|updates)\//.test(c));
    expect(calls.filter((c) => c === "home/parent")).toHaveLength(1);
    expect(
      calls.some((c) => /^(gradebook|assignments|calendar|announcements|attendance)\//.test(c)),
    ).toBe(false);

    const rows = [...needs.querySelectorAll("li[data-kind]")];
    expect(new Set(rows.map((r) => r.getAttribute("data-kind")))).toEqual(
      new Set(["family", "missing", "conference"]),
    );
    const named = /^\u2068?(Maryam|Abdur-Rahman|Layla|Whole family|You)\b.* · /;
    for (const section of ["Needs you", "Coming up"])
      for (const row of (await region(section)).querySelectorAll("li > a"))
        expect(row.textContent).toMatch(named);
    const doing = await region("How they are doing");
    expect([...doing.querySelectorAll("li > a")].map((a) => a.getAttribute("href"))).toEqual([
      "/grades?student=student-demo-k5",
      "/grades?student=student-demo-7",
      "/grades?student=student-demo-10",
    ]);
  });

  it("filters every section to the child picked, and back", async () => {
    const { router } = await renderApp("/", fakeSchool(DEMO.parent));
    const children = await findGroup("Choose a child");
    await region("Coming up");
    await click(await findButton(/Layla/, children));
    await waitFor(() => !queryText("Maryam was marked absent today"), "Layla alone");
    for (const name of ["Needs you", "Coming up", "How they are doing", "Announcements"]) {
      const text = (await region(name)).textContent;
      expect(text).toMatch(/Layla|Whole family/);
      expect(text).not.toMatch(/Maryam · |Abdur-Rahman · /);
    }
    await click(await findButton("All my children", children));
    await findText("Maryam was marked absent today");
    expect(router.state.location.search).toEqual({});
  });

  it("asks again after a failure, and never says that nothing is waiting", async () => {
    const parent = fakeSchool(DEMO.parent);
    parent.network.broken = "home/parent";
    await renderApp("/", parent);
    const again = await findButton("Try again");
    expect(queryText("Nothing is waiting for you.")).toBe(false);
    parent.network.broken = undefined;
    await click(again);
    await region("Needs you");
  });

  it("shows a guardian who may not see grades the attendance alone, without a hint", async () => {
    // One child, so there is nobody to choose either.
    await renderApp("/", fakeSchool("guardian-62"));
    const doing = await region("How they are doing");
    expect(doing.textContent).toContain("excused");
    expect(doing.textContent).not.toMatch(/grade|missing|\bAll [A-F]\b/i);
    expect(buttons(/./, doing)).toHaveLength(0);
    expect(document.querySelector("main a[href*='/work/'], main a[href*='/grades']")).toBeNull();
    expect(queryText("All my children")).toBe(false);
  });

  it("keeps lunch off until someone adds it, then shows each child's next one", async () => {
    await renderApp("/", fakeSchool(DEMO.parent));
    await region("How they are doing");
    expect(document.querySelector("main")?.textContent).not.toContain("Lunch");

    const lunch = cafeteria.widgets?.find((w) => w.id === "cafeteria.lunch");
    if (!lunch) throw new Error("Expected the lunch widget");
    Object.assign(lunch, { defaultShown: true });
    onTestFinished(() => void Object.assign(lunch, { defaultShown: false }));
    await renderApp("/", fakeSchool(DEMO.parent));
    const rows = await waitFor(() => {
      const found = [...document.querySelectorAll("section li > a[href='/lunch']")];
      return found.length > 0 && found;
    }, "the lunches");
    expect(rows.map((r) => r.textContent)).toEqual([
      "Maryam · Chicken wrapMonday, December 14",
      "Abdur-Rahman · No lunchMonday, December 14",
      "Layla · No lunchMonday, December 14",
    ]);
  });
});
