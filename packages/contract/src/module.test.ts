import { lazy } from "react";
import { describe, expect, it } from "vitest";
import {
  homeLayout,
  PersonId,
  widgetsFor,
  type ModuleManifest,
  type ModuleWidget,
  type Person,
} from "./index.ts";

// Issue 436: the home layout comes from the manifests, the person and their saved changes.
const component = lazy(async () => ({ default: () => null }));
const widget = (
  id: string,
  defaultOrder: number,
  more: Partial<ModuleWidget> = {},
): ModuleWidget => ({
  id,
  titleKey: `widgets.${id}`,
  roles: ["teacher"],
  homes: ["teacher"],
  width: "narrow",
  defaultOrder,
  defaultShown: true,
  component,
  ...more,
});
const manifest = (
  id: string,
  widgets: ModuleWidget[],
  roles: ModuleManifest["roles"] = ["teacher", "parent"],
) =>
  ({
    id,
    name: id,
    roles,
    pages: [],
    widgets,
    permissions: [],
    events: { sends: [], receives: [] },
  }) satisfies ModuleManifest;
const person = (roles: Person["roles"], title?: string): Person => ({
  id: PersonId.parse("p"),
  schoolId: "s",
  givenName: "A",
  familyName: "B",
  roles,
  access: [],
  title,
});

const manifests = [
  manifest("a", [
    widget("a.alerts", 0, { pinned: true, width: "wide" }),
    widget("a.extra", 3, { defaultShown: false }),
  ]),
  manifest("b", [widget("b.classes", 1), widget("b.todo", 2)]),
];
const ids = (ws: ModuleWidget[]) => ws.map((w) => w.id);
const teacher = person(["teacher"]);

describe("homeLayout", () => {
  it("shows the default layout when nothing is saved", () => {
    expect(ids(homeLayout(manifests, teacher, "teacher"))).toEqual([
      "a.alerts",
      "b.classes",
      "b.todo",
    ]);
  });

  it("follows the saved order, hides and adds", () => {
    const saved = {
      order: ["b.todo", "a.extra", "a.alerts"],
      hidden: ["b.classes"],
      added: ["a.extra"],
    };
    expect(ids(homeLayout(manifests, teacher, "teacher", saved))).toEqual([
      "b.todo",
      "a.extra",
      "a.alerts",
    ]);
  });

  it("skips saved ids that no longer exist", () => {
    const saved = { order: ["gone", "b.todo"], hidden: ["gone"], added: ["also-gone"] };
    expect(ids(homeLayout(manifests, teacher, "teacher", saved))).toEqual([
      "b.todo",
      "a.alerts",
      "b.classes",
    ]);
  });

  it("puts widgets the saved order doesn't name at the end, in default order", () => {
    const later = [...manifests, manifest("c", [widget("c.new2", 9), widget("c.new1", 4)])];
    const saved = { order: ["b.todo", "b.classes", "a.alerts"], hidden: [], added: [] };
    expect(ids(homeLayout(later, teacher, "teacher", saved))).toEqual([
      "b.todo",
      "b.classes",
      "a.alerts",
      "c.new1",
      "c.new2",
    ]);
  });

  it("always shows pinned widgets", () => {
    const saved = { order: [], hidden: ["a.alerts"], added: [] };
    expect(ids(homeLayout(manifests, teacher, "teacher", saved))).toContain("a.alerts");
  });
});

describe("widgetsFor", () => {
  it("offers only widgets for this person's roles, module and home", () => {
    const mixed = [
      ...manifests,
      manifest("p", [widget("p.child", 0, { roles: ["parent"], homes: ["parent"] })]),
      // The module itself is for admins only, so its teacher widget never reaches a teacher.
      manifest("o", [widget("o.office", 0)], ["admin"]),
    ];
    expect(ids(widgetsFor(mixed, teacher, "teacher"))).toEqual([
      "a.alerts",
      "b.classes",
      "b.todo",
      "a.extra",
    ]);
    expect(ids(widgetsFor(mixed, person(["parent"]), "parent"))).toEqual(["p.child"]);
    expect(ids(widgetsFor(mixed, teacher, "parent"))).toEqual([]);
  });

  it("applies a widget's visible check", () => {
    const narrow = [
      manifest("s", [widget("s.science", 0, { visible: (p) => p.title === "Science" })]),
    ];
    expect(ids(widgetsFor(narrow, person(["teacher"], "Science"), "teacher"))).toEqual([
      "s.science",
    ]);
    expect(ids(widgetsFor(narrow, teacher, "teacher"))).toEqual([]);
  });
});
