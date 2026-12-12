import { describe, expect, it } from "vitest";
import {
  type AdminPermission,
  navFor,
  PersonId,
  starterAccess,
  type ModuleNavItem,
  type Person,
} from "@school-os/contract";
import { helpSlugFor, manifests } from "./menu.ts";

// #26 "done means": each role and each admin permission set sees only its own menu.
const person = (
  role: Person["roles"][number] | Person["roles"],
  permissions: AdminPermission[] = [],
): Person => ({
  id: PersonId.parse("p"),
  schoolId: "s",
  givenName: "A",
  familyName: "B",
  roles: typeof role === "string" ? [role] : role,
  access: permissions.map(starterAccess),
});
const menu = (p: Person) => navFor(manifests, p).map((i) => i.labelKey.slice(4));

describe("menus by role (#26)", () => {
  it("shows each role only its own entries", () => {
    expect(menu(person("parent"))).toEqual([
      "home",
      "grades",
      "units",
      "messages",
      "calendar",
      "conferences",
    ]);
    expect(menu(person("student"))).toEqual(["home", "grades", "units", "discussions", "calendar"]);
    expect(menu(person("teacher"))).toEqual([
      "home",
      "classes",
      "messages",
      "calendar",
      "conferences",
      "projects",
    ]);
    expect(menu(person("admin", ["principal"]))).toEqual([
      "home",
      "messages",
      "calendar",
      "projects",
      "import",
      "exports",
      "permissions",
      "cover",
      "webhooks",
      "feedback",
    ]);
    expect(menu(person("admin", ["office"]))).toEqual([
      "home",
      "messages",
      "calendar",
      "projects",
      "import",
      "cover",
    ]);
    expect(menu(person("admin", ["billing"]))).toEqual(["home", "calendar", "projects"]);
  });

  it("shows a teacher who is also a parent both menus, once each (issue 119)", () => {
    expect(menu(person(["teacher", "parent"]))).toEqual([
      "home",
      "classes",
      "grades",
      "units",
      "messages",
      "calendar",
      "conferences",
      "projects",
    ]);
  });
});

// The help site's pages, by slug, per language.
const helpPages = (dir: string) =>
  new Set(
    Object.keys(import.meta.glob("../../help/src/content/docs/**/*.md"))
      .filter((path) => path.split("/").at(-2) === dir)
      .map((path) => path.split("/").at(-1)!.replace(/\.md$/, "")),
  );

describe("help pages (#29)", () => {
  const items = manifests.flatMap((m): readonly ModuleNavItem[] => m.nav ?? []);

  it("names an existing English and Arabic help page for every menu entry", () => {
    for (const item of items) {
      expect([item.helpSlug, helpPages("docs").has(item.helpSlug)]).toEqual([item.helpSlug, true]);
      expect([item.helpSlug, helpPages("ar").has(item.helpSlug)]).toEqual([item.helpSlug, true]);
    }
  });

  it("picks the page for each screen, including ones off the menu", () => {
    expect(helpSlugFor("/")).toBe("getting-started");
    expect(helpSlugFor("/classes/sec-1/people")).toBe("take-attendance");
    expect(helpSlugFor("/classes/sec-1/grades")).toBe("enter-grades");
    expect(helpSlugFor("/grades")).toBe("see-grades");
    expect(helpSlugFor("/alerts")).toBe("send-emergency-alert");
    expect(helpSlugFor("/import")).toBe("import-students");
    expect(helpSlugFor("/importer")).toBe("getting-started");
    expect(helpPages("ar").has("send-emergency-alert")).toBe(true);
  });
});
