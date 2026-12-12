// @vitest-environment happy-dom-server
import { errorRefOf } from "@school-os/contract";
import { act } from "react";
import { expect, it } from "vitest";
import { crashRef, offerReport } from "../lib/error-report.ts";
import {
  buttons,
  click,
  DEMO,
  describeServer,
  fakeSchool,
  findButton,
  findText,
  queryText,
  renderApp,
  waitFor,
} from "../testing/app.tsx";

const failure = (call: Promise<unknown>) =>
  call.then(
    () => undefined,
    (e: unknown) => e,
  );

describeServer("reporting a problem (issue 377)", () => {
  it("takes a wrong address from Report this to the principal's list, without a word typed", async () => {
    const school = fakeSchool(DEMO.parent);
    await renderApp("/no-such-page", school);
    await click(await findButton("Report this"));
    expect((await findButton("Something broke")).getAttribute("aria-pressed")).toBe("true");
    await click(await findButton("Send feedback"));
    await findText("Your note was sent.");

    school.viewAs(DEMO.principal);
    const [note] = await school.client.feedback.list();
    expect(note).toMatchObject({
      page: "/no-such-page",
      note: "",
      category: "broken",
      appVersion: "dev",
      language: "en",
      personId: DEMO.parent,
    });
  });

  it("offers a failed change as a report with the server's code", async () => {
    const school = fakeSchool(DEMO.parent);
    await renderApp("/", school);
    await findButton("Feedback");
    // PostgreSQL can't store a NUL character, so this fails on the server's side.
    const error = await failure(school.client.feedback.send({ page: "/", note: "\u0000" }));
    const ref = errorRefOf(error)!;
    expect(ref).toMatch(/^ERR-/);
    await act(async () => offerReport(error, undefined));
    await click(await findButton("Report this"));
    expect(await findText(new RegExp(`the error code ${ref}`))).toBeTruthy();
  });

  it("lets the principal resolve a note and open it again", async () => {
    const school = fakeSchool(DEMO.parent);
    await school.client.feedback.send({
      page: "/inbox",
      note: "Slow today",
      category: "confusing",
    });
    school.viewAs(DEMO.principal);
    await renderApp("/feedback", school);
    const card = async () => (await findText("Slow today")).closest("article")!;
    await click(await findButton("Mark resolved", await card()));
    await waitFor(() => !queryText("Slow today"), "the note to leave Open");
    await click(await findButton("Resolved"));
    await click(await findButton("Open again", await card()));
    await waitFor(() => !queryText("Slow today"), "the note to leave Resolved");
    expect((await school.client.feedback.list()).map((f) => f.status)).not.toContain("resolved");
  });

  it("refuses everyone else", async () => {
    await renderApp("/feedback", DEMO.teacher);
    await findText("Only the principal can read feedback.");
    expect(buttons("Open")).toHaveLength(0);
    const refused = await failure(fakeSchool(DEMO.teacher).client.feedback.list());
    expect(crashRef(refused)).toBeUndefined();
  });
});

it("gives one crash one code", () => {
  const crash = new TypeError("x is undefined");
  expect(crashRef(crash)).toMatch(/^ERR-/);
  expect(crashRef(crash)).toBe(crashRef(crash));
});
