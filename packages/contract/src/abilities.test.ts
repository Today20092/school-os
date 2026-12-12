import { describe, expect, it } from "vitest";
import { ABILITIES, holds, SET_ABILITIES } from "./abilities.ts";

describe("abilities", () => {
  it("gives each admin permission set exactly these (#26, docs/privacy.md)", () => {
    expect([...SET_ABILITIES.principal]).toEqual(Object.keys(ABILITIES));
    expect([...SET_ABILITIES.office]).toEqual([
      "viewStudents",
      "viewWork",
      "keepRegister",
      "sendAnnouncements",
      "startConversations",
      "overseeMessages",
      "grantCover",
      "managePeople",
    ]);
    expect([...SET_ABILITIES.billing]).toEqual([]);
  });

  it("adds sets up, and counts them only with the admin role", () => {
    expect(holds({ roles: ["admin"], permissions: ["billing", "office"] }, "viewWork")).toBe(true);
    expect(holds({ roles: ["admin"], permissions: ["office"] }, "changeGrades")).toBe(false);
    expect(holds({ roles: ["teacher"], permissions: ["principal"] }, "viewWork")).toBe(false);
    expect(holds({ roles: ["admin"], permissions: [] }, "viewWork")).toBe(false);
  });
});
