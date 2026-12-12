import { readFileSync } from "node:fs";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./sign-in.ts";

/** Phone, tablet (the sidebar's md breakpoint), small laptop, desktop. */
const widths = [375, 768, 1024, 1440];

const languages = ["en", "ar"] as const;
type Language = (typeof languages)[number];

/** Opens `path` as `viewer` in `language` and waits for the page heading and its data. */
async function open(page: Page, viewer: string, path: string, language: Language = "en") {
  await signIn(page, viewer, language);
  await page.goto(path);
  await expect(page.getByRole("main").getByRole("heading").first()).toBeVisible();
  await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0);
}

/** The first link on `path` whose href matches, so the check needs no generated IDs. */
async function firstHref(page: Page, viewer: string, path: string, href: string) {
  await open(page, viewer, path);
  const found = await page.locator(`main a[href*="${href}"]`).first().getAttribute("href");
  expect(found, `no link matching ${href} on ${path}`).toBeTruthy();
  return found ?? path;
}

/** Layout breaks on the current page, as readable lines. Runs in the browser. */
function layoutProblems(): string[] {
  const problems: string[] = [];
  const doc = document.documentElement;
  if (doc.scrollWidth > doc.clientWidth) {
    problems.push(`page scrolls sideways: ${doc.scrollWidth}px content in ${doc.clientWidth}px`);
  }
  const main = document.querySelector("main");
  if (!main) return [...problems, "no <main>"];
  const m = main.getBoundingClientRect();
  const name = (el: Element) =>
    `<${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""} class="${(el.getAttribute("class") ?? "").slice(0, 60)}">`;
  const shown = (el: Element) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && s.display !== "none";
  };

  // Fixed or sticky parts of the frame (sidebar, top bar) must not cover the main region.
  for (const el of document.body.querySelectorAll("*")) {
    if (main.contains(el) || el.contains(main) || !shown(el)) continue;
    if (!/fixed|sticky/.test(getComputedStyle(el).position)) continue;
    const r = el.getBoundingClientRect();
    const w = Math.min(r.right, m.right) - Math.max(r.left, m.left);
    const h = Math.min(r.bottom, m.bottom) - Math.max(r.top, m.top);
    if (w > 1 && h > 1)
      problems.push(`${name(el)} covers <main> by ${Math.round(w)}x${Math.round(h)}px`);
  }

  // Content must stay inside main's columns, or it slides under the sidebar or off the screen.
  const clipped = (el: Element) => {
    for (let p = el.parentElement; p && p !== main; p = p.parentElement) {
      if (getComputedStyle(p).overflowX !== "visible") return true;
    }
    return false;
  };
  for (const el of main.querySelectorAll("*")) {
    if (!shown(el) || clipped(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.left < m.left - 1 || r.right > m.right + 1) {
      problems.push(
        `${name(el)} spills out of <main> (${Math.round(r.left)}–${Math.round(r.right)}px, main ${Math.round(m.left)}–${Math.round(m.right)}px)`,
      );
    }
  }
  return problems;
}

/** Serious and critical axe-core findings on the current page, as readable lines. */
async function blockingAxe(page: Page) {
  // A control that just turned enabled fades in from half opacity; check it once it has settled.
  await page.waitForFunction(() =>
    document.getAnimations().every((a) => !(a instanceof CSSTransition)),
  );
  const { violations } = await new AxeBuilder({ page }).analyze();
  return (
    violations
      .filter((v) => v.impact === "serious" || v.impact === "critical")
      // With axe's data (measured colours and ratio for contrast), so a CI-only failure explains itself.
      .map(
        (v) =>
          `${v.impact} ${v.id}: ${v.help} (${v.nodes.map((n) => `${n.target.join(" ")} ${JSON.stringify(n.any[0]?.data ?? null)}`).join(", ")})`,
      )
  );
}

/** `route` is the screen's path in src/router.tsx, so the coverage test can find what is missing. */
type Screen = { route: string; viewer: string; path: string | ((page: Page) => Promise<string>) };

const teacher = "staff-math";
const parent = "guardian-demo-1";
const student = "student-demo-7";
const studentK5 = "student-demo-k5";
const principal = "staff-principal";
const someClass = (page: Page) => firstHref(page, teacher, "/classes", "/classes/");
/** The fake school's Geometry class holds its quiz and its rubric (packages/fake-data). */
async function geometry(page: Page) {
  await open(page, teacher, "/classes");
  const link = page.locator('main a[href*="/classes/"]', { hasText: "Geometry" }).first();
  const href = await link.getAttribute("href");
  expect(href, "no Geometry class on /classes").toBeTruthy();
  return href ?? "/classes";
}
const geometryAssignment = async (page: Page, item: string) => {
  const href = await geometry(page);
  return `${href}/assignments/${href.split("/").pop() ?? ""}-${item}`;
};

const inClass = "/classes/$sectionId";

// Each route, as someone who sees content on it.
const screens: Record<string, Screen> = {
  "teacher home": { route: "/", viewer: teacher, path: "/" },
  "parent home": { route: "/", viewer: parent, path: "/" },
  "student home": { route: "/", viewer: student, path: "/" },
  "K-5 home": { route: "/", viewer: studentK5, path: "/" },
  "student work": {
    route: "/work/$assignmentId",
    viewer: student,
    path: (page) => firstHref(page, student, "/", "/work/"),
  },
  classes: { route: "/classes", viewer: teacher, path: "/classes" },
  "class at a glance": { route: inClass, viewer: teacher, path: someClass },
  attendance: {
    route: `${inClass}/attendance`,
    viewer: teacher,
    path: async (page) => `${await someClass(page)}/attendance`,
  },
  gradebook: {
    route: `${inClass}/grades`,
    viewer: teacher,
    path: async (page) => `${await someClass(page)}/grades`,
  },
  "class units": {
    route: `${inClass}/units`,
    viewer: teacher,
    path: async (page) => `${await someClass(page)}/units`,
  },
  "class syllabus": {
    route: `${inClass}/syllabus`,
    viewer: teacher,
    path: async (page) => `${await someClass(page)}/syllabus`,
  },
  assignments: {
    route: `${inClass}/assignments`,
    viewer: teacher,
    path: async (page) => `${await someClass(page)}/assignments`,
  },
  grading: {
    route: `${inClass}/assignments/$assignmentId`,
    viewer: teacher,
    path: async (page) =>
      firstHref(page, teacher, `${await someClass(page)}/assignments`, "/assignments/"),
  },
  "quiz questions": {
    route: `${inClass}/assignments/$assignmentId/questions`,
    viewer: teacher,
    path: async (page) => `${await geometryAssignment(page, "quiz-1")}/questions`,
  },
  rubric: {
    route: `${inClass}/assignments/$assignmentId/rubric`,
    viewer: teacher,
    path: async (page) => `${await geometryAssignment(page, "item-10")}/rubric`,
  },
  announcements: {
    route: `${inClass}/announcements`,
    viewer: teacher,
    path: async (page) => `${await someClass(page)}/announcements`,
  },
  people: {
    route: `${inClass}/people`,
    viewer: teacher,
    path: async (page) => `${await someClass(page)}/people`,
  },
  discussions: {
    route: `${inClass}/discussions`,
    viewer: teacher,
    path: async (page) => `${await someClass(page)}/discussions`,
  },
  "parent grades": { route: "/grades", viewer: parent, path: "/grades" },
  "parent units": { route: "/units", viewer: parent, path: "/units" },
  "student discussions": { route: "/discussions", viewer: student, path: "/discussions" },
  calendar: { route: "/calendar", viewer: teacher, path: "/calendar" },
  conferences: { route: "/conferences", viewer: parent, path: "/conferences" },
  inbox: { route: "/inbox", viewer: teacher, path: "/inbox" },
  "inbox conversation": {
    route: "/inbox",
    viewer: teacher,
    path: (page) => firstHref(page, teacher, "/inbox", "?c="),
  },
  projects: { route: "/projects", viewer: principal, path: "/projects" },
  import: { route: "/import", viewer: principal, path: "/import" },
  exports: { route: "/exports", viewer: principal, path: "/exports" },
  permissions: { route: "/permissions", viewer: principal, path: "/permissions" },
  cover: { route: "/cover", viewer: principal, path: "/cover" },
  webhooks: { route: "/webhooks", viewer: principal, path: "/webhooks" },
  feedback: { route: "/feedback", viewer: principal, path: "/feedback" },
  alerts: { route: "/alerts", viewer: principal, path: "/alerts" },
};

/** Every route path in src/router.tsx, read from its source so a new screen can't be missed. */
function routerPaths(): Set<string> {
  const source = readFileSync(new URL("../src/router.tsx", import.meta.url), "utf8");
  const paths = new Set<string>();
  for (const [, parentRoute, path = ""] of source.matchAll(
    /getParentRoute: \(\) => (\w+),\s*path: "([^"]+)"/g,
  )) {
    paths.add(parentRoute === "classRoute" ? `${inClass}${path}` : path);
  }
  for (const [, path = ""] of source.matchAll(/classTab\("([^"]+)"/g)) {
    paths.add(path === "/" ? inClass : `${inClass}${path}`);
  }
  return paths;
}

test("every route in the router has a screen here", () => {
  const routes = routerPaths();
  expect(routes.size, "found no routes in src/router.tsx").toBeGreaterThan(10);
  const covered = new Set(Object.values(screens).map((s) => s.route));
  expect([...routes].filter((r) => !covered.has(r))).toEqual([]);
  expect(
    [...covered].filter((r) => !routes.has(r)),
    "screens for routes that are gone",
  ).toEqual([]);
});

for (const [label, screen] of Object.entries(screens)) {
  for (const language of languages) {
    test(`${label} (${language})`, async ({ page }) => {
      const path = typeof screen.path === "string" ? screen.path : await screen.path(page);
      const problems: string[] = [];
      for (const width of widths) {
        await page.setViewportSize({ width, height: 900 });
        await open(page, screen.viewer, path, language);
        problems.push(
          ...(await page.evaluate(layoutProblems)).map((p) => `${width}px ${path}: ${p}`),
        );
      }
      expect(problems).toEqual([]);
      await expect(page.locator("html")).toHaveAttribute("dir", language === "ar" ? "rtl" : "ltr");
      // Accessibility at the last width, light then dark: serious and critical axe-core findings fail.
      expect(await blockingAxe(page), "light mode").toEqual([]);
      await page.emulateMedia({ colorScheme: "dark" });
      await page.reload();
      await expect(page.locator("html")).toHaveClass(/\bdark\b/);
      await expect(page.getByRole("main").getByRole("heading").first()).toBeVisible();
      await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0);
      expect(await blockingAxe(page), "dark mode").toEqual([]);
    });
  }
}
