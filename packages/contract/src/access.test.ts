import { describe, expect, it } from "vitest";

import { canSeeStudent, inForce, reachOf, type ViewerFacts, workView } from "./access.ts";
import { starterAccess } from "./abilities.ts";
import { type AdminPermission, PersonId, type Role, SectionId } from "./schemas.ts";

const kid = PersonId.parse("kid");
const [math, art] = [SectionId.parse("math"), SectionId.parse("art")];
const facts = (
  roles: Role[],
  more: Partial<Omit<ViewerFacts, "person">> & { permissions?: AdminPermission[] } = {},
): ViewerFacts => ({
  person: { id: PersonId.parse("me"), roles, access: (more.permissions ?? []).map(starterAccess) },
  today: "2026-12-10",
  teaches: new Set(),
  covers: new Set(),
  staff: false,
  children: [],
  ...more,
});

describe("inForce", () => {
  it("treats a missing date as open and both ends as inclusive", () => {
    expect(inForce(null, null, "2026-12-10")).toBe(true);
    expect(inForce("2026-12-10", "2026-12-10", "2026-12-10")).toBe(true);
    expect(inForce("2026-09-01", "2026-11-20", "2026-12-10")).toBe(false);
  });
});

describe("canSeeStudent", () => {
  const teacher = facts(["teacher"], { teaches: new Set([math]) });

  it("lets a teacher see a student only while enrolled in a class they teach", () => {
    expect(canSeeStudent(teacher, kid, [math])).toBe(true);
    expect(canSeeStudent(teacher, kid, [art])).toBe(false);
    expect(canSeeStudent(teacher, kid, [])).toBe(false);
  });

  it("lets the office see anyone but not billing", () => {
    expect(canSeeStudent(facts(["admin"], { permissions: ["office"] }), kid, [])).toBe(true);
    expect(canSeeStudent(facts(["admin"], { permissions: ["billing"] }), kid, [])).toBe(false);
  });
});

describe("workView", () => {
  it("shows a teacher-parent their own child as a parent, posted scores only", () => {
    const v = facts(["teacher", "parent"], {
      teaches: new Set([math]),
      children: [{ studentId: kid, seesGrades: true }],
    });
    expect(workView(v, kid, [math, art])).toEqual({ seesHeld: false, sectionIds: [math, art] });
  });

  it("refuses a guardian without seesGrades even when they teach the child", () => {
    const v = facts(["teacher", "parent"], {
      teaches: new Set([math]),
      children: [{ studentId: kid, seesGrades: false }],
    });
    expect(workView(v, kid, [math])).toBeUndefined();
  });

  it("shows a teacher held scores in the classes they teach, and a cover teacher nothing", () => {
    expect(workView(facts(["teacher"], { teaches: new Set([math]) }), kid, [math, art])).toEqual({
      seesHeld: true,
      sectionIds: [math],
    });
    expect(workView(facts(["teacher"], { covers: new Set([math]) }), kid, [math])).toBeUndefined();
  });
});

describe("reachOf", () => {
  it("drops the classes of a teacher who lost the role", () => {
    const v = facts(["parent"], { teaches: new Set([math]) });
    expect([...reachOf(v, [], [art], false).sectionIds]).toEqual([art]);
  });

  it("counts the classes taught today and the students' classes today", () => {
    const r = reachOf(facts(["teacher"], { teaches: new Set([math]) }), [], [art], false);
    expect([...r.sectionIds].sort()).toEqual([art, math]);
    expect(r.everything).toBe(false);
  });

  it("gives admins everything unless they ask about one student", () => {
    const admin = facts(["admin"], { permissions: ["office"] });
    expect(reachOf(admin, [], [], false).everything).toBe(true);
    expect(reachOf(admin, [], [], true).everything).toBe(false);
  });
});

describe("person and section IDs", () => {
  it("refuse a NUL byte, which PostgreSQL text can't hold", () => {
    expect(PersonId.safeParse("kid\u0000").success).toBe(false);
    expect(SectionId.safeParse("\u0000").success).toBe(false);
    expect(PersonId.safeParse("student-demo-10").success).toBe(true);
  });
});
