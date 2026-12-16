// @vitest-environment happy-dom-server
import { IMPORT_COLUMNS, IMPORT_OPTIONAL_COLUMNS } from "@school-os/contract";
import { expect, it } from "vitest";
import {
  buttons,
  choose,
  chooseFile,
  click,
  DEMO,
  describeServer,
  findButton,
  findText,
  queryText,
  renderApp,
  waitFor,
} from "../testing/app.tsx";

const COLUMNS = [...IMPORT_OPTIONAL_COLUMNS, ...IMPORT_COLUMNS];
// Made-up people only.
const ROWS = [
  "T-1,Adam,Haddad,3,Rana,Haddad,rana.h@example.com,813-555-0190",
  "T-2,Sara,Haddad,5,Rana,Haddad,rana.h@example.com,",
];

async function upload(header: string, rows = ROWS) {
  const input = await waitFor(
    () => document.querySelector<HTMLInputElement>("input[type=file]"),
    "the file chooser",
  );
  const csv = [header, ...rows].join("\n");
  await chooseFile(input, new File([csv], "students.csv", { type: "text/csv" }));
}

describeServer("importing students and families", () => {
  it("holds the import until every uncertain family is decided and the plan is checked", async () => {
    await renderApp("/import", DEMO.office);
    await click(await findButton("Try a sample file"));
    await findText("Needs your decision");

    const groups = () => [
      ...document.querySelectorAll<HTMLElement>("[role=group][aria-label=Decision]"),
    ];
    const check = () => buttons("Check what will happen")[0];
    expect(groups().length).toBeGreaterThan(1);
    expect(check()?.hasAttribute("disabled")).toBe(true);
    await findText(`Decide ${groups().length} more to import.`);

    for (const group of groups()) await click(group.querySelector("button")!);
    expect(queryText("more to import")).toBe(false);
    await click(check()!);
    await findButton(/^Import \d+ students?$/);

    // Changing a decision throws the checked plan away, so the import can't run on a stale one.
    await click(groups()[0]!.querySelectorAll("button")[1]!);
    expect(buttons(/^Import \d+ students?$/)).toHaveLength(0);
    await click(check()!);
    await click(await findButton(/^Import \d+ students?$/));
    await findText("Import finished");
  });

  it("asks for a column it can't find by name, and remembers the choice", async () => {
    await renderApp("/import", DEMO.office);
    const header = COLUMNS.map((c) => (c === "grade_level" ? "Year" : c)).join(",");
    await upload(header);
    await findText("Match the columns");
    await findText("Still to choose: Grade.");
    expect((await findButton("Continue")).hasAttribute("disabled")).toBe(true);

    await choose("Grade", "Year");
    expect(queryText("Still to choose")).toBe(false);
    await click(await findButton("Continue"));
    await findText("2 students are ready to import");

    // The same columns next time go straight to the review.
    await click(await findButton("Choose another file"));
    await upload(header);
    await findText("2 students are ready to import");
  });

  it("reads a file whose header row ends in a comma", async () => {
    await renderApp("/import", DEMO.office);
    await upload(
      `${COLUMNS.join(",")},`,
      ROWS.map((r) => `${r},`),
    );
    await findText("2 students are ready to import");
    expect(queryText("Match the columns")).toBe(false);
  });
});

describeServer("importing records", () => {
  it("names an empty required column by its label", async () => {
    await renderApp("/import", DEMO.principal);
    await click(await findButton("Staff"));
    await upload("staff_id,given_name,family_name,email", ["T-9,Adam,Haddad,"]);
    expect(await findText("The “Email” column is empty.")).toBeTruthy();
  });
});
