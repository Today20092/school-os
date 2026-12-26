import { describe, expect, it } from "vitest";
import {
  type AdminPermission,
  commandsFor,
  navFor,
  phonePlaces,
  recentRecord,
  SectionId,
  PersonId,
  starterAccess,
  type ModuleNavItem,
  type Person,
} from "@school-os/contract";
import { createInstance } from "i18next";
import { ar } from "./locales/ar.ts";
import { en } from "./locales/en.ts";
import { helpSlugFor, manifests, recordLabels } from "./menu.ts";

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
  it("shows Groups to billing staff only when they run one (issue 962)", () => {
    const billing = person("admin", ["billing"]);
    expect(menu(billing)).not.toContain("groups");
    const running = navFor(manifests, { ...billing, runsGroup: true }).map((i) => i.to);
    expect(running).toContain("/groups");
  });

  it("shows students Lunch only where everyone just reads the menu (issue 831)", () => {
    const student = person("student");
    expect(menu(student)).not.toContain("lunch");
    const reading = navFor(manifests, { ...student, readsLunch: true }).map((i) => i.to);
    expect(reading).toContain("/lunch");
  });

  it("shows each role only its own entries", () => {
    expect(menu(person("parent"))).toEqual([
      "home",
      "memo",
      "grades",
      "units",
      "messages",
      "calendar",
      "conferences",
      "lunch",
      "surveys",
    ]);
    expect(menu(person("student"))).toEqual([
      "home",
      "memo",
      "grades",
      "units",
      "discussions",
      "calendar",
      "surveys",
    ]);
    expect(menu(person("teacher"))).toEqual([
      "home",
      "memo",
      "classes",
      "groups",
      "messages",
      "staffHub",
      "calendar",
      "conferences",
      "lunch",
      "projects",
      "surveys",
      "drills",
    ]);
    expect(menu(person("admin", ["principal"]))).toEqual([
      "home",
      "memo",
      "students",
      "groups",
      "messages",
      "staffHub",
      "calendar",
      "lunch",
      "projects",
      "surveys",
      "import",
      "exports",
      "permissions",
      "cover",
      "webhooks",
      "feedback",
      "drills",
      "standards",
      "schoolSettings",
    ]);
    expect(menu(person("admin", ["office"]))).toEqual([
      "home",
      "memo",
      "students",
      "groups",
      "messages",
      "staffHub",
      "calendar",
      "lunch",
      "projects",
      "surveys",
      "import",
      "cover",
      "drills",
    ]);
    expect(menu(person("admin", ["billing"]))).toEqual([
      "home",
      "memo",
      "staffHub",
      "calendar",
      "lunch",
      "projects",
      "surveys",
      "drills",
    ]);
  });

  it("shows a teacher who is also a parent both menus, once each (issue 119)", () => {
    expect(menu(person(["teacher", "parent"]))).toEqual([
      "home",
      "memo",
      "classes",
      "groups",
      "grades",
      "units",
      "messages",
      "staffHub",
      "calendar",
      "conferences",
      "lunch",
      "projects",
      "surveys",
      "drills",
    ]);
  });
});

describe("the phone's bottom menu (issue 840)", () => {
  const places = (p: Person) =>
    phonePlaces(navFor(manifests, p), p).bar.map((i) => i.labelKey.slice(4));

  it("starts each role with its own four places, More after them", () => {
    expect(places(person("parent"))).toEqual(["home", "classes", "messages", "calendar"]);
    expect(places(person("teacher"))).toEqual(["home", "classes", "messages", "staffHub"]);
    expect(places(person("admin", ["principal"]))).toEqual([
      "home",
      "messages",
      "staffHub",
      "calendar",
    ]);
  });

  it("moves the next usable place up, never leaving a gap", () => {
    // Students have no messages; billing staff none either.
    expect(places(person("student"))).toEqual(["home", "classes", "calendar", "discussions"]);
    expect(places(person("admin", ["billing"]))).toEqual(["home", "staffHub", "calendar", "memo"]);
  });

  it("lists everything else in More, once", () => {
    const p = person("admin", ["office"]);
    const { bar, more } = phonePlaces(navFor(manifests, p), p);
    expect([...bar, ...more].map((i) => i.to).toSorted()).toEqual(
      navFor(manifests, p)
        .map((i) => i.to)
        .toSorted(),
    );
  });

  it("has no More when everything fits", () => {
    const p = person("parent");
    expect(phonePlaces(navFor(manifests, p).slice(0, 5), p).more).toEqual([]);
  });
});

// Issue 474: the palette offers each role only what it may do.
const i18n = createInstance();
await i18n.init({ resources: { en: { translation: en }, ar: { translation: ar } }, lng: "en" });
const commands = (p: Person) => commandsFor(manifests, p).map((c) => i18n.t(c.labelKey));
const SAVE_NEXT = ["Save and next", "Next student", "Previous student"];
const ATTENDANCE = "Take attendance";
const GRADEBOOK = "Open a gradebook";

describe("palette commands by role (issue 474)", () => {
  it("offers each role only what it may do", () => {
    expect(commands(person("teacher"))).toEqual([
      ...SAVE_NEXT,
      GRADEBOOK,
      ATTENDANCE,
      "New message",
      "Add event",
    ]);
    expect(commands(person("parent"))).toEqual(["New message", "Add event"]);
    expect(commands(person("student"))).toEqual(["Add event"]);
    expect(commands(person("admin", ["principal"]))).toEqual([
      ...SAVE_NEXT,
      GRADEBOOK,
      ATTENDANCE,
      "New message",
      "Add event",
      "Give someone a role",
      "Arrange cover",
    ]);
    expect(commands(person("admin", ["office"]))).toEqual([
      "Next student",
      "Previous student",
      GRADEBOOK,
      ATTENDANCE,
      "New message",
      "Add event",
      "Arrange cover",
    ]);
    // Billing handles money: no class commands and no messages.
    expect(commands(person("admin", ["billing"]))).toEqual(["Add event"]);
  });

  it("gives a teaching assistant attendance in their class, and no grade commands", () => {
    const assistant: Person = {
      ...person("admin"),
      access: [{ ...starterAccess("assistant"), sectionIds: [SectionId.parse("section-36")] }],
    };
    expect(commands(assistant)).toEqual([ATTENDANCE, "Add event"]);
  });

  it("has every label and keyword in English and Arabic", () => {
    for (const c of manifests.flatMap((m) => m.commands ?? [])) {
      for (const key of [c.labelKey, c.keywordsKey]) {
        for (const lng of ["en", "ar"])
          expect([key, i18n.exists(key, { lng })]).toEqual([key, true]);
      }
    }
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

describe("go-to sequences (issue 475)", () => {
  it("gives each screen its own lowercase letter, never g itself", () => {
    const letters = manifests.flatMap((m) => m.nav ?? []).flatMap((i) => i.sequence ?? []);
    expect(letters).toEqual(["h", "c", "m", "l"]);
    expect(new Set(letters).size).toBe(letters.length);
    for (const l of letters) expect(l).toMatch(/^[a-fh-z]$/);
  });
});

it("registers every server record kind and both translations through the modules", () => {
  const labels = recordLabels(manifests);
  expect(Object.keys(labels).sort()).toEqual([...recentRecord.shape.kind.options].sort());
  for (const m of manifests) {
    for (const key of Object.values(m.records))
      for (const lng of ["en", "ar"]) expect(i18n.exists(key, { lng })).toBe(true);
    expect(Array.isArray(m.nav)).toBe(true);
    expect(Array.isArray(m.commands)).toBe(true);
  }
});
