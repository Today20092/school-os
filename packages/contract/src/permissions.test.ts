import { describe, expect, it } from "vitest";
import { starterAccess } from "./abilities.ts";
import { mayChangeAccessOf, mayManageRole, planTeacherRole } from "./permissions.ts";
import { type Access, PersonId, type Role } from "./schemas.ts";

const who = (id: string, ...access: Access[]) => ({
  id: PersonId.parse(id),
  roles: ["admin" as const],
  access,
});
const helper = who("it", {
  roleId: "role-it",
  roleName: "IT",
  full: false,
  abilities: ["manageRoles"],
  sectionIds: null,
  gradeLevels: [],
});
const principal = who("head", starterAccess("principal"));
const office = who("desk", starterAccess("office"));
const plain = { id: "role-a", full: false, abilities: ["viewWork" as const] };

describe("who may manage roles (issue 285)", () => {
  it("lets full access change any role", () => {
    expect(mayManageRole(principal, { id: "role-principal", full: true, abilities: [] })).toBe(
      true,
    );
    expect(mayChangeAccessOf(principal, "head")).toBe(true);
  });

  it("keeps a helper from raising their own access or making a principal", () => {
    expect(mayManageRole(helper, plain)).toBe(true);
    expect(mayManageRole(helper, { id: "role-principal", full: true, abilities: [] })).toBe(false);
    expect(mayManageRole(helper, { ...plain, abilities: ["manageRoles"] })).toBe(false);
    expect(mayManageRole(helper, { ...plain, id: "role-it" })).toBe(false);
    expect(mayChangeAccessOf(helper, "it")).toBe(false);
    expect(mayChangeAccessOf(helper, "desk")).toBe(true);
    expect(planTeacherRole(helper, { ...helper, roles: ["teacher"] }, false, false)).toEqual({
      ok: false,
      code: "FORBIDDEN",
    });
  });

  it("gives the teacher role back to whoever it was taken from, and to no other parent (issue 1090)", () => {
    const give = (roles: Role[], taken: boolean) =>
      planTeacherRole(principal, { id: PersonId.parse("p"), roles }, true, taken);
    expect(give(["parent"], true)).toMatchObject({ ok: true, after: ["parent", "teacher"] });
    expect(give(["admin"], true)).toMatchObject({ ok: true, after: ["admin", "teacher"] });
    expect(give([], false)).toMatchObject({ ok: true, after: ["teacher"] });
    const refused = { ok: false, code: "NOT_FOUND" };
    expect(give(["parent"], false)).toEqual(refused);
    expect(give(["admin"], false)).toEqual(refused);
    expect(give(["student"], false)).toEqual(refused);
    expect(give(["student"], true)).toEqual(refused);
  });

  it("refuses everyone else", () => {
    expect(mayManageRole(office, plain)).toBe(false);
    expect(mayChangeAccessOf(office, "it")).toBe(false);
  });
});
