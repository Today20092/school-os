// @vitest-environment happy-dom-server
import { createApiUtils } from "@school-os/contract/react";
import { firstName } from "@school-os/ui/lib/format";
import { expect, it } from "vitest";
import {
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

describeServer("the sibling switcher", () => {
  it("switches a parent to another child in one tap, and keeps it in the address", async () => {
    const school = fakeSchool(DEMO.parent);
    const { students } = await school.client.core.me({});
    expect(students.length).toBeGreaterThan(1);
    const second = firstName(students[1]!);
    const { router } = await renderApp("/", school);

    const switcher = await findGroup("Choose a child");
    const everyone = await findButton("All my children", switcher);
    expect(everyone.getAttribute("aria-pressed")).toBe("true");
    const childButton = (name: string) => findButton(new RegExp(name), switcher);
    const secondButton = await childButton(second);
    expect(secondButton.getAttribute("aria-pressed")).toBe("false");

    await click(secondButton);
    await waitFor(() => everyone.getAttribute("aria-pressed") === "false", "one child");
    expect(router.state.location.search).toEqual({ student: students[1]!.id });
    expect((await childButton(second)).getAttribute("aria-pressed")).toBe("true");
    // A name can be in either script, so each sets its own direction.
    for (const s of students)
      expect((await findText(firstName(s), switcher)).getAttribute("dir")).toBe("auto");
  });
});

describeServer("the pages for students and parents", () => {
  it.each([
    ["/grades", "Grades"],
    ["/units", "Units"],
  ])("tells staff who %s is for", async (path, title) => {
    await renderApp(path, DEMO.teacher);
    await findText("This page is for students and parents.");
    expect(document.querySelector("h1")?.textContent).toBe(title);
  });

  it.each(["/grades", "/units"])(
    "tells a parent with no linked children what to do on %s",
    async (path) => {
      const { client } = fakeSchool(DEMO.parent);
      const me = { ...(await client.core.me({})), students: [] };
      // The client is a proxy, so it can't be spread: override only core.me.
      const core = new Proxy(client.core, {
        get: (target, key) => (key === "me" ? () => Promise.resolve(me) : Reflect.get(target, key)),
      });
      const withoutChildren = new Proxy(client, {
        get: (target, key) => (key === "core" ? core : Reflect.get(target, key)),
      });
      await renderApp(path, { client: withoutChildren });
      await findText(/No children are linked to your account yet/);
      expect(queryText("This page is for students and parents.")).toBe(false);
    },
  );
});

describeServer("the app's first request fails (issue 864)", () => {
  it("loads on Try again, also after a second failure", async () => {
    const school = fakeSchool(DEMO.teacher);
    school.network.offline = true;
    const { queryClient, client } = await renderApp("/classes", school);
    const { queryKey } = createApiUtils(client).core.me.queryOptions();
    const failures = () => queryClient.getQueryState(queryKey)?.errorUpdateCount;
    await findText("school-os didn't load");
    expect(failures()).toBe(1);

    await click(await findButton("Try again"));
    // One retry per press, and the page comes back.
    await waitFor(() => failures() === 2, "the second failure");
    await findText("school-os didn't load");

    school.network.offline = false;
    await click(await findButton("Try again"));
    await findText("Math 7");
    expect(queryText("school-os didn't load")).toBe(false);
    expect(failures()).toBe(2);
  });
});

describeServer("the language switch", () => {
  it("turns the whole page right to left in Arabic, and remembers it on this device", async () => {
    await renderApp("/", DEMO.teacher);
    const trigger = await findButton("Language: English");
    expect(document.documentElement.dir).toBe("ltr");
    await click(trigger);
    await click(await findButton("العربية"));

    await waitFor(() => document.documentElement.dir === "rtl", "the page to turn right to left");
    expect(document.documentElement.lang).toBe("ar");
    await findButton("اللغة: العربية");
    expect(localStorage.getItem("language")).toBe("ar");
  });
});

describeServer("text people write", () => {
  it("sets its own direction, so Arabic reads right to left on an English page", async () => {
    await renderApp("/inbox?c=thread-principal-arabic", DEMO.principal);
    const body = await findText("السلام عليكم");
    expect(body.closest("[dir]")?.getAttribute("dir")).toBe("auto");
    const subject = await waitFor(
      () => document.getElementById("thread-title"),
      "the conversation's subject",
    );
    expect(subject.getAttribute("dir")).toBe("auto");
    expect(document.documentElement.dir).toBe("ltr");
  });
});
