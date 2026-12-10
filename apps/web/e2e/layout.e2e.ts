import { expect, test, type Page } from "@playwright/test";

/** Phone, tablet (the sidebar's md breakpoint), small laptop, desktop. */
const widths = [375, 768, 1024, 1440];

/** Opens `path` as `viewer` and waits for the page heading and its data. */
async function open(page: Page, viewer: string, path: string) {
  await page.addInitScript((id) => {
    localStorage.setItem("view-as", id);
    localStorage.setItem("language", "en");
  }, viewer);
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

type Screen = { viewer: string; path: string | ((page: Page) => Promise<string>) };

const teacher = "staff-math";
const parent = "guardian-demo-1";
const student = "student-demo-7";
const principal = "staff-principal";
const someClass = (page: Page) => firstHref(page, teacher, "/classes", "/classes/");

// Each main route, as someone who sees content on it.
const screens: Record<string, Screen> = {
  "teacher home": { viewer: teacher, path: "/" },
  "parent home": { viewer: parent, path: "/" },
  "student home": { viewer: student, path: "/" },
  "student work": { viewer: student, path: (page) => firstHref(page, student, "/", "/work/") },
  classes: { viewer: teacher, path: "/classes" },
  "class at a glance": { viewer: teacher, path: someClass },
  attendance: { viewer: teacher, path: async (page) => `${await someClass(page)}/attendance` },
  gradebook: { viewer: teacher, path: async (page) => `${await someClass(page)}/grades` },
  assignments: { viewer: teacher, path: async (page) => `${await someClass(page)}/assignments` },
  grading: {
    viewer: teacher,
    path: async (page) =>
      firstHref(page, teacher, `${await someClass(page)}/assignments`, "/assignments/"),
  },
  announcements: {
    viewer: teacher,
    path: async (page) => `${await someClass(page)}/announcements`,
  },
  people: { viewer: teacher, path: async (page) => `${await someClass(page)}/people` },
  discussions: { viewer: teacher, path: async (page) => `${await someClass(page)}/discussions` },
  "parent grades": { viewer: parent, path: "/grades" },
  calendar: { viewer: teacher, path: "/calendar" },
  inbox: { viewer: teacher, path: "/inbox" },
  "inbox conversation": {
    viewer: teacher,
    path: (page) => firstHref(page, teacher, "/inbox", "?c="),
  },
  projects: { viewer: principal, path: "/projects" },
  import: { viewer: principal, path: "/import" },
  exports: { viewer: principal, path: "/exports" },
  permissions: { viewer: principal, path: "/permissions" },
  cover: { viewer: principal, path: "/cover" },
  webhooks: { viewer: principal, path: "/webhooks" },
  alerts: { viewer: principal, path: "/alerts" },
};

for (const [label, screen] of Object.entries(screens)) {
  test(label, async ({ page }) => {
    const path = typeof screen.path === "string" ? screen.path : await screen.path(page);
    const problems: string[] = [];
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      await open(page, screen.viewer, path);
      problems.push(
        ...(await page.evaluate(layoutProblems)).map((p) => `${width}px ${path}: ${p}`),
      );
    }
    expect(problems).toEqual([]);
  });
}
