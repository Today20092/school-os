import { PersonId, type Person } from "./schemas.ts";
import { describe, expect, it } from "vitest";

import { applyDecisions, importPlanFor, parseCsv, proposeFamilies, readRows } from "./import.ts";

const header =
  "student_given_name,student_family_name,grade_level,guardian_given_name,guardian_family_name,guardian_email,guardian_phone";
const csv = (...lines: string[]) => [header, ...lines].join("\n");

describe("parseCsv", () => {
  it("handles quotes, commas, newlines and Arabic", () => {
    expect(parseCsv('a,"b, c","say ""hi"""\r\n"line\nbreak",عمر,\n')).toEqual([
      ["a", "b, c", 'say "hi"'],
      ["line\nbreak", "عمر", ""],
    ]);
  });
});

describe("readRows", () => {
  it("reports problems by line in plain codes", () => {
    const { rows, problems } = readRows(
      csv(
        "Omar,Haddad,7,Rania,Haddad,rania@example.com,",
        ",Haddad,7,,,,",
        "Sara,Khan,13,,,,",
        "Ali,Khan,K,Asma,Khan,,(813) 555-0101",
      ),
    );
    expect(rows.map((r) => r.line)).toEqual([2, 5]);
    expect(rows[1]!.student.gradeLevel).toBe(0);
    expect(problems).toEqual([
      { line: 3, level: "error", code: "noStudentName" },
      { line: 4, level: "error", code: "badGrade", detail: "13" },
    ]);
  });

  it("rejects a file without the template columns", () => {
    expect(readRows("name,grade\nOmar,7").problems[0]!.code).toBe("missingColumns");
  });
});

describe("proposeFamilies", () => {
  it("joins children who share a guardian email or phone, even transitively", () => {
    const { rows } = readRows(
      csv(
        "Omar,Haddad,7,Rania,Haddad,rania@example.com,813-555-0101",
        "Huda,Haddad,3,Samir,Haddad,samir@example.com,(813) 555-0101",
        "Zayd,Haddad,1,Samir,Haddad,SAMIR@example.com,",
        "Ali,Khan,K,Asma,Khan,asma@example.com,",
      ),
    );
    const { families, uncertain } = proposeFamilies(rows, []);
    expect(families.map((f) => f.rowLines)).toEqual([[2, 3, 4], [5]]);
    expect(uncertain).toEqual([]);
  });

  it("never merges silently: same surname without a shared contact goes on the confirm list", () => {
    const { rows } = readRows(
      csv(
        "Omar,Haddad,7,Rania,Haddad,rania@example.com,",
        "Huda,Haddad,3,Samir,Haddad,samir@example.com,",
      ),
    );
    const { families, uncertain } = proposeFamilies(rows, []);
    expect(families).toHaveLength(2);
    expect(uncertain.map((u) => u.kind)).toEqual(["sameSurnameNoContact"]);
    expect(() => applyDecisions(families, uncertain, {})).toThrow("Undecided");
    expect(
      applyDecisions(families, uncertain, { [uncertain[0]!.id]: "join" }).families,
    ).toHaveLength(1);
    expect(
      applyDecisions(families, uncertain, { [uncertain[0]!.id]: "separate" }).families,
    ).toHaveLength(2);
  });

  it("flags one phone shared by different surnames, and students already in school-os", () => {
    const { rows } = readRows(
      csv("Omar,Haddad,7,Rania,Haddad,,8135550101", "Ali,Khan,K,Asma,Khan,,813 555 0101"),
    );
    const existing = [
      {
        id: PersonId.parse("s1"),
        roles: ["student"],
        givenName: "Ali",
        familyName: "Khan",
        gradeLevel: 0,
        schoolId: "school",
        permissions: [],
      },
    ] satisfies Person[];
    const { families, uncertain } = proposeFamilies(rows, existing);
    expect(uncertain.map((u) => u.kind).sort()).toEqual([
      "possibleDuplicate",
      "sharedPhoneDifferentSurnames",
    ]);
    const dup = uncertain.find((u) => u.kind === "possibleDuplicate")!;
    const phone = uncertain.find((u) => u.kind === "sharedPhoneDifferentSurnames")!;
    const out = applyDecisions(families, uncertain, {
      [dup.id]: "skip",
      [phone.id]: "join",
    });
    expect([...out.skipLines]).toEqual([3]);
  });
});

describe("importPlanFor", () => {
  const parent: Person = {
    id: PersonId.parse("p-1"),
    schoolId: "s",
    givenName: "Huda",
    familyName: "Najjar",
    email: "family@example.org",
    roles: ["parent"],
    permissions: [],
  };

  it("adds a couple sharing one address with the address on the first guardian only", () => {
    const plan = importPlanFor(
      csv(
        "Yusuf,Najjar,3,Huda,Najjar,family@example.org,",
        "Yusuf,Najjar,3,Omar,Najjar,family@example.org,",
      ),
      [],
      {},
    );
    expect(plan.families).toHaveLength(1);
    expect(plan.families[0]!.students).toHaveLength(1);
    expect(plan.families[0]!.guardians.map((g) => [g.givenName, g.email])).toEqual([
      ["Huda", "family@example.org"],
      ["Omar", undefined],
    ]);
  });

  it("reuses someone already here only when the name matches their address", () => {
    const file = csv(
      "Maryam,Najjar,1,Huda,Najjar,FAMILY@example.org,",
      "Maryam,Najjar,1,Omar,Najjar,family@example.org,",
    );
    const proposal = proposeFamilies(readRows(file).rows, [parent]);
    const decisions = Object.fromEntries(
      proposal.uncertain.map((u) => [u.id, "separate" as const]),
    );
    const [fam] = importPlanFor(file, [parent], decisions).families;
    expect(fam!.guardians.map((g) => [g.givenName, g.existingId, g.email])).toEqual([
      ["Huda", "p-1", "family@example.org"],
      ["Omar", undefined, undefined],
    ]);
  });
});
