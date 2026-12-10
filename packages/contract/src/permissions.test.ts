import { describe, expect, it } from "vitest";
import { planPermissionChange } from "./permissions.ts";
import { PersonId, type AdminPermission, type Role } from "./schemas.ts";

const who = (id: string, roles: Role[], permissions: AdminPermission[]) => ({
  id: PersonId.parse(id),
  roles,
  permissions,
});
const head = who("head", ["admin"], ["principal"]);
const office = who("office", ["admin"], ["office"]);
const teacher = who("teacher", ["teacher"], []);

describe("planPermissionChange", () => {
  it("lets only a principal change permissions, as they stand now", () => {
    expect(planPermissionChange([head, office], "office", "office", ["billing"])).toMatchObject({
      ok: false,
      code: "FORBIDDEN",
    });
  });

  it("needs the admin role, and keeps one principal", () => {
    expect(planPermissionChange([head, teacher], "head", "teacher", ["office"])).toMatchObject({
      code: "NOT_FOUND",
    });
    expect(planPermissionChange([head, office], "head", "head", ["office"])).toMatchObject({
      code: "BAD_REQUEST",
    });
  });

  it("dedupes and sorts, and reports a no-op so nothing is audited", () => {
    expect(
      planPermissionChange([head, office], "head", "office", ["office", "billing", "office"]),
    ).toEqual({
      ok: true,
      before: ["office"],
      after: ["billing", "office"],
      changed: true,
    });
    expect(planPermissionChange([head, office], "head", "office", ["office"])).toMatchObject({
      changed: false,
    });
  });
});
