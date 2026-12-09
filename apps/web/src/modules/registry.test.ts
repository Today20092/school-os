import type { Person } from "@workspace/contract"
import { describe, expect, it } from "vitest"

import { helpSlugFor, navItems } from "./registry"

// #26 "done means": each role and each admin permission set sees only its own menu.
const person = (
  role: Person["role"],
  permissions: Person["permissions"] = []
) =>
  ({
    id: "p",
    schoolId: "s",
    givenName: "A",
    familyName: "B",
    role,
    permissions,
  }) as Person
const menu = (p: Person) =>
  navItems.filter((i) => i.visible(p)).map((i) => i.labelKey.slice(4))

describe("menus by role (#26)", () => {
  it("shows each role only its own entries", () => {
    expect(menu(person("parent"))).toEqual([
      "home",
      "grades",
      "messages",
      "calendar",
    ])
    expect(menu(person("student"))).toEqual(["home", "grades", "calendar"])
    expect(menu(person("teacher"))).toEqual([
      "home",
      "classes",
      "messages",
      "calendar",
      "projects",
    ])
    expect(menu(person("admin", ["office"]))).toEqual([
      "home",
      "messages",
      "calendar",
      "import",
      "projects",
    ])
    expect(menu(person("admin", ["billing"]))).toEqual([
      "home",
      "calendar",
      "projects",
    ])
    expect(menu(person("admin", ["principal"]))).toEqual([
      "home",
      "messages",
      "calendar",
      "import",
      "exports",
      "permissions",
      "webhooks",
      "projects",
    ])
  })

  it("gives an admin with several permission sets everything each set allows", () => {
    const both = menu(person("admin", ["office", "billing"]))
    for (const entry of menu(person("admin", ["office"])))
      expect(both).toContain(entry)
    for (const entry of menu(person("admin", ["billing"])))
      expect(both).toContain(entry)
  })
})

// The help site's English pages, by slug.
const helpPages = new Set(
  Object.keys(import.meta.glob("../../../help/src/content/docs/*.md")).map(
    (path) => path.split("/").at(-1)!.replace(/\.md$/, "")
  )
)

describe("help pages (#29)", () => {
  it("names an existing help page for every menu entry", () => {
    for (const item of navItems) {
      expect(helpPages.has(item.helpSlug), item.labelKey).toBe(true)
    }
  })
})

describe("helpSlugFor (#29)", () => {
  it("picks the page for each screen, including ones off the menu", () => {
    expect(helpSlugFor("/")).toBe("getting-started")
    expect(helpSlugFor("/grades")).toBe("see-grades")
    expect(helpSlugFor("/classes")).toBe("take-attendance")
    expect(helpSlugFor("/classes/sec-1")).toBe("enter-grades")
    expect(helpSlugFor("/classes/sec-1/attendance")).toBe("take-attendance")
    expect(helpSlugFor("/alerts")).toBe("send-emergency-alert")
    expect(helpSlugFor("/somewhere-new")).toBe("getting-started")
  })

  it("only names pages that exist", () => {
    for (const path of ["/alerts", "/classes/x", "/classes/x/attendance"]) {
      expect(helpPages.has(helpSlugFor(path)), path).toBe(true)
    }
  })
})
