import { describe, expect, it } from "vitest";

import { starterAccess } from "./abilities.ts";
import { postedAs } from "./announcements.ts";
import { type AdminPermission, PersonId, type Role } from "./schemas.ts";

const person = (roles: Role[], permissions: AdminPermission[]) => ({
  id: PersonId.parse("p"),
  roles,
  access: permissions.map(starterAccess),
});

describe("postedAs", () => {
  it("decides how a notice is signed", () => {
    const school = { scope: "school" } as const;
    expect(postedAs(person(["admin"], ["principal", "office"]), school)).toBe("principal");
    expect(postedAs(person(["admin"], ["office"]), school)).toBe("office");
    expect(postedAs(person(["admin"], ["billing"]), school)).toBeUndefined();
    expect(postedAs(person(["teacher"], ["principal"]), school)).toBeUndefined();
  });
});
