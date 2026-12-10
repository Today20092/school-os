import { describe, expect, it } from "vitest";

import { postedAs } from "./announcements.ts";
import { type AdminPermission, isOffice, isPrincipal, PersonId, type Role } from "./schemas.ts";

const person = (roles: Role[], permissions: AdminPermission[]) => ({
  id: PersonId.parse("p"),
  roles,
  permissions,
});

describe("isPrincipal and isOffice", () => {
  it("count admin permissions only with the admin role", () => {
    const teacher = person(["teacher"], ["principal", "office"]);
    expect(isPrincipal(teacher)).toBe(false);
    expect(isOffice(teacher)).toBe(false);
  });

  it("treat the principal as the office too", () => {
    const principal = person(["admin"], ["principal"]);
    expect(isPrincipal(principal)).toBe(true);
    expect(isOffice(principal)).toBe(true);
  });

  it("give the office no principal powers, and billing neither", () => {
    expect(isPrincipal(person(["admin"], ["office"]))).toBe(false);
    expect(isOffice(person(["admin"], ["office"]))).toBe(true);
    expect(isOffice(person(["admin"], ["billing"]))).toBe(false);
    expect(isOffice(person(["admin"], []))).toBe(false);
  });

  it("decide how a notice is signed", () => {
    const school = { scope: "school" } as const;
    expect(postedAs(person(["admin"], ["principal", "office"]), school)).toBe("principal");
    expect(postedAs(person(["admin"], ["office"]), school)).toBe("office");
    expect(postedAs(person(["admin"], ["billing"]), school)).toBeUndefined();
    expect(postedAs(person(["teacher"], ["principal"]), school)).toBeUndefined();
  });
});
