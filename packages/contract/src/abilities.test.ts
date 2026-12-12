import { describe, expect, it } from "vitest";
import {
  Ability,
  beyondPrivacyTable,
  hasFullAccess,
  holds,
  holdsForGrade,
  sectionsHeld,
  roleAllows,
  starterAccess,
  withNeeded,
  withoutAbility,
} from "./abilities.ts";
import { type Access, SectionId } from "./schemas.ts";

const [math, art] = [SectionId.parse("math"), SectionId.parse("art")];
const admin = (...access: Access[]) => ({ roles: ["admin" as const], access });
const coordinator: Access = {
  roleId: "role-x",
  roleName: "Grade 6 coordinator",
  full: false,
  abilities: ["viewWork", "sendAnnouncements", "exportRecords"],
  sectionIds: [math],
  gradeLevels: [6],
};

describe("starter roles", () => {
  it("allow exactly these (#26, docs/privacy.md)", () => {
    expect(starterAccess("principal").abilities).toEqual(Ability.options);
    expect(starterAccess("office").abilities).toEqual([
      "viewStudents",
      "takeAttendance",
      "viewWork",
      "sendAnnouncements",
      "startConversations",
      "readNotices",
      "keepRegister",
      "overseeMessages",
      "grantCover",
      "managePeople",
    ]);
    expect(starterAccess("billing").abilities).toEqual(["readNotices"]);
  });

  it("warn about what only a Principal has in the privacy table", () => {
    expect(beyondPrivacyTable(["viewWork", "changeGrades", "exportRecords"])).toEqual([
      "changeGrades",
      "exportRecords",
    ]);
  });
});

describe("holds", () => {
  it("adds roles up, and counts them only with the admin role", () => {
    expect(holds(admin(starterAccess("billing"), starterAccess("office")), "viewWork")).toBe(true);
    expect(holds(admin(starterAccess("office")), "changeGrades")).toBe(false);
    expect(holds(admin(), "viewWork")).toBe(false);
    const teacher = { roles: ["teacher" as const], access: [starterAccess("principal")] };
    expect(holds(teacher, "viewWork")).toBe(false);
    expect(hasFullAccess(teacher)).toBe(false);
  });

  it("keeps a limited role to its classes and grades", () => {
    const person = admin(coordinator);
    expect(holds(person, "viewWork", math)).toBe(true);
    expect(holds(person, "viewWork", art)).toBe(false);
    expect(holds(person, "viewWork")).toBe(false);
    expect(sectionsHeld(person, "viewWork")).toEqual([math]);
    expect(holdsForGrade(person, "sendAnnouncements", 6)).toBe(true);
    expect(holdsForGrade(person, "sendAnnouncements", 7)).toBe(false);
    // An always school-wide ability gives nothing through a limited role.
    expect(holds(person, "exportRecords")).toBe(false);
  });
});

describe("role editing helpers (issue 381)", () => {
  it("adds what an ability needs, and drops what can't work without one", () => {
    expect(withNeeded(["changeGrades"])).toEqual(["viewStudents", "viewWork", "changeGrades"]);
    expect(withoutAbility(withNeeded(["changeGrades", "readNotices"]), "viewStudents")).toEqual([
      "readNotices",
    ]);
  });

  it("gives nothing school-wide through a limited role", () => {
    const role = { full: false, abilities: ["viewStudents", "managePeople"] as const };
    expect(roleAllows(role, { kind: "school" })).toEqual(["viewStudents", "managePeople"]);
    expect(roleAllows(role, { kind: "classes" })).toEqual(["viewStudents"]);
    expect(roleAllows({ full: true, abilities: [] }, { kind: "school" })).toEqual(Ability.options);
  });
});
