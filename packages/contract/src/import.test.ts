import { PersonId, type Person } from "./schemas.ts";
import { describe, expect, it } from "vitest";

import {
  applyDecisions,
  importPlanFor,
  importRefsFor,
  parseCsv,
  proposeFamilies,
  readRows,
} from "./import.ts";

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

  it("reads any file's columns through a mapping to the template fields", () => {
    const file =
      "Pupil,Surname,Year,Parent,Parent surname,E-mail,Mobile,Ref\nOmar,حداد,7,Rania,حداد,rania@example.com,,S-9";
    const mapping = {
      student_given_name: "Pupil",
      student_family_name: "surname",
      grade_level: "Year",
      guardian_given_name: "Parent",
      guardian_family_name: "Parent surname",
      guardian_email: "E-mail",
      guardian_phone: "Mobile",
      student_id: "Ref",
    };
    const { rows, problems } = readRows(file, mapping);
    expect(problems).toEqual([]);
    expect(rows[0]!.student).toEqual({
      givenName: "Omar",
      familyName: "حداد",
      gradeLevel: 7,
      sourceId: "S-9",
    });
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
        access: [],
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
    access: [],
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

describe("re-running an import", () => {
  const withId = (...lines: string[]) => [`student_id,${header}`, ...lines].join("\n");
  const yusuf: Person = {
    id: PersonId.parse("p-yusuf"),
    schoolId: "s",
    givenName: "Yusuf",
    familyName: "Najjar",
    gradeLevel: 3,
    roles: ["student"],
    access: [],
  };
  const huda: Person = {
    id: PersonId.parse("p-huda"),
    schoolId: "s",
    givenName: "Huda",
    familyName: "Najjar",
    email: "huda@example.org",
    roles: ["parent"],
    access: [],
  };
  const known = {
    refs: [{ kind: "person" as const, source: "csv", sourceId: "S-1", recordId: yusuf.id }],
    families: [{ id: "f-1", studentIds: [yusuf.id], guardianIds: [huda.id] }],
  };

  it("updates a student found by source ID instead of adding them again", () => {
    const file = withId("S-1,Yusuf,Najjar,4,Huda,Najjar,huda@example.org,");
    expect(proposeFamilies(readRows(file).rows, [yusuf, huda], known.refs).uncertain).toEqual([]);
    const plan = importPlanFor(file, [yusuf, huda], {}, known);
    expect(plan.families[0]).toMatchObject({
      existingFamilyId: "f-1",
      students: [{ existingId: "p-yusuf", gradeLevel: 4, sourceId: "S-1" }],
      guardians: [{ existingId: "p-huda" }],
    });
    expect(plan.changes).toEqual([
      { line: 2, record: "student", action: "update", name: "Yusuf Najjar" },
      { line: 2, record: "guardian", action: "skip", name: "Huda Najjar", reason: "alreadyHere" },
    ]);
  });

  it("flags an update to a student edited in school-os since their last import", () => {
    const file = withId("S-1,Yusuf,Najjar,4,Huda,Najjar,huda@example.org,");
    const plan = importPlanFor(file, [yusuf, huda], {}, { ...known, edited: [yusuf.id] });
    expect(plan.changes[0]).toEqual({
      line: 2,
      record: "student",
      action: "update",
      name: "Yusuf Najjar",
      flag: "editedSinceImport",
    });
  });

  it("skips an unchanged student and lists rows that can't import with their reason", () => {
    const file = withId("S-1,Yusuf,Najjar,3,Huda,Najjar,huda@example.org,", "S-2,,Najjar,3,,,,");
    const plan = importPlanFor(file, [yusuf, huda], {}, known);
    expect(plan.changes).toContainEqual({
      line: 2,
      record: "student",
      action: "skip",
      name: "Yusuf Najjar",
      reason: "unchanged",
    });
    expect(plan.rowsSkipped).toEqual([{ line: 3, code: "noStudentName" }]);
  });

  it("doesn't ask again about families that are all already imported", () => {
    const amal: Person = { ...yusuf, id: PersonId.parse("p-amal"), givenName: "Amal" };
    const refs = [...known.refs, { ...known.refs[0]!, sourceId: "S-9", recordId: amal.id }];
    const file = withId(
      "S-1,Yusuf,Najjar,3,Huda,Najjar,huda@example.org,",
      "S-9,Amal,Najjar,3,Sami,Najjar,sami@example.org,",
    );
    expect(proposeFamilies(readRows(file).rows, [yusuf, amal, huda], refs).uncertain).toEqual([]);
  });

  it("adds a new sibling to the family already here", () => {
    const file = withId(
      "S-1,Yusuf,Najjar,3,Huda,Najjar,huda@example.org,",
      "S-2,Maryam,Najjar,1,Huda,Najjar,huda@example.org,",
    );
    const plan = importPlanFor(file, [yusuf, huda], {}, known);
    expect(plan.families).toHaveLength(1);
    expect(plan.families[0]!.existingFamilyId).toBe("f-1");
    expect(plan.changes.filter((c) => c.action === "create")).toEqual([
      { line: 3, record: "student", action: "create", name: "Maryam Najjar" },
    ]);
  });

  it("finds a guardian with no email or phone again by their child, so a re-run adds nobody twice", () => {
    const sami: Person = {
      ...huda,
      id: PersonId.parse("p-sami"),
      givenName: "Sami",
      email: undefined,
    };
    const file = withId("S-1,Yusuf,Najjar,3,Sami,Najjar,,");
    const first = importPlanFor(file, [yusuf], {}, { refs: known.refs });
    const [fam] = first.families;
    // What the commit stores: the student's source ID and the guardian keyed by the child.
    const refs = importRefsFor(fam!, [yusuf.id], [sami.id]);
    expect(refs).toContainEqual(
      expect.objectContaining({ source: "csv-guardian", recordId: sami.id }),
    );

    const again = importPlanFor(file, [yusuf, sami], {}, { refs: [...known.refs, ...refs] });
    expect(again.families[0]!.guardians).toEqual([
      expect.objectContaining({ existingId: sami.id }),
    ]);
    expect(again.changes).toContainEqual(
      expect.objectContaining({ record: "guardian", action: "skip", reason: "alreadyHere" }),
    );
  });

  it("links a row to a student already here when the office says it is the same student", () => {
    const file = withId("S-7,Yusuf,Najjar,3,Huda,Najjar,huda@example.org,");
    const { uncertain } = proposeFamilies(readRows(file).rows, [yusuf, huda]);
    const dup = uncertain.find((u) => u.kind === "possibleDuplicate")!;
    const plan = importPlanFor(file, [yusuf, huda], { [dup.id]: "same" });
    const [fam] = plan.families;
    expect(fam!.students).toEqual([expect.objectContaining({ existingId: yusuf.id })]);
    expect(plan.changes).toContainEqual(
      expect.objectContaining({ record: "student", action: "skip", reason: "unchanged" }),
    );
    const refs = importRefsFor(fam!, [yusuf.id], [huda.id]);
    expect(refs).toContainEqual({
      kind: "person",
      source: "csv",
      sourceId: "S-7",
      recordId: yusuf.id,
    });
    // The next run finds them by that source ID and asks nothing.
    expect(proposeFamilies(readRows(file).rows, [yusuf, huda], refs).uncertain).toEqual([]);
  });

  it("re-runs a file with no student IDs without asking again or adding anyone twice", () => {
    const maryam: Person = { ...yusuf, id: PersonId.parse("p-maryam"), givenName: "Maryam" };
    const file = csv(
      "Yusuf,Najjar,3,Huda,Najjar,huda@example.org,813-555-0101",
      "Maryam,Najjar,3,Huda,Najjar,huda@example.org,813-555-0101",
    );
    const first = importPlanFor(file, [], {});
    expect(first.undecided).toBe(0);
    // What the first commit stores for its new people.
    const refs = importRefsFor(first.families[0]!, [yusuf.id, maryam.id], [huda.id]);
    const people = [yusuf, maryam, { ...huda, phone: "813-555-0101" }];
    const families = [{ id: "f-1", studentIds: [yusuf.id, maryam.id], guardianIds: [huda.id] }];

    const { uncertain } = proposeFamilies(readRows(file).rows, people, refs, families);
    expect(uncertain).toEqual([]);
    const again = importPlanFor(file, people, {}, { refs, families });
    expect(again.families[0]!.existingFamilyId).toBe("f-1");
    expect(again.changes.filter((c) => c.action === "create")).toEqual([]);
  });

  it("remembers a same student with no student ID, so the next run matches them without asking", () => {
    const file = csv("Yusuf,Najjar,3,Huda,Najjar,huda@example.org,");
    const families = [{ id: "f-1", studentIds: [yusuf.id], guardianIds: [huda.id] }];
    const { uncertain } = proposeFamilies(readRows(file).rows, [yusuf, huda], [], families);
    expect(uncertain.map((u) => u.kind)).toEqual(["possibleDuplicate"]);
    const plan = importPlanFor(file, [yusuf, huda], { [uncertain[0]!.id]: "same" }, { families });
    const refs = importRefsFor(plan.families[0]!, [yusuf.id], [huda.id]);

    expect(proposeFamilies(readRows(file).rows, [yusuf, huda], refs, families).uncertain).toEqual(
      [],
    );
    const again = importPlanFor(file, [yusuf, huda], {}, { refs, families });
    expect(again.families[0]!.students).toEqual([
      expect.objectContaining({ existingId: yusuf.id }),
    ]);
  });

  it("asks before giving a guardian here other children than the ones they already have", () => {
    const file = withId("S-2,Maryam,Haddad,1,Huda,Najjar,huda@example.org,");
    const { uncertain } = proposeFamilies(
      readRows(file).rows,
      [yusuf, huda],
      known.refs,
      known.families,
    );
    const asked = uncertain.find((u) => u.kind === "guardianOtherChildren");
    expect(asked).toMatchObject({ lines: [2], detail: "Huda Najjar" });
    expect(importPlanFor(file, [yusuf, huda], {}, known).undecided).toBe(1);
    expect(importPlanFor(file, [yusuf, huda], { [asked!.id]: "skip" }, known).families).toEqual([]);

    // Listed with a child they already have, a new sibling is no question.
    const sibling = withId(
      "S-1,Yusuf,Najjar,3,Huda,Najjar,huda@example.org,",
      "S-2,Maryam,Najjar,1,Huda,Najjar,huda@example.org,",
    );
    expect(
      proposeFamilies(readRows(sibling).rows, [yusuf, huda], known.refs, known.families).uncertain,
    ).toEqual([]);
  });
});
