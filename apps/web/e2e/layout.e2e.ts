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

/** On a parent's Home, opens the form that asks why their child is away (issue 769). */
async function openReason(page: Page, viewer: string, path: string) {
  if (viewer !== parent || path !== "/") return;
  await page.getByRole("button", { name: /^(Give a reason|اذكر السبب): / }).click();
  await expect(page.locator("main form")).toBeVisible();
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
    // The phone's bottom menu floats over the page; `main` ends with padding of its height (below).
    if (el.matches("[data-phone-bar]")) continue;
    if (!/fixed|sticky/.test(getComputedStyle(el).position)) continue;
    const r = el.getBoundingClientRect();
    const w = Math.min(r.right, m.right) - Math.max(r.left, m.left);
    const h = Math.min(r.bottom, m.bottom) - Math.max(r.top, m.top);
    if (w > 1 && h > 1)
      problems.push(`${name(el)} covers <main> by ${Math.round(w)}x${Math.round(h)}px`);
  }

  // With the page scrolled to its end, the bottom menu covers none of it.
  const bar = document.querySelector("[data-phone-bar]");
  if (bar && shown(bar)) {
    scrollTo(0, doc.scrollHeight);
    const end =
      main.getBoundingClientRect().bottom - parseFloat(getComputedStyle(main).paddingBottom);
    const top = bar.getBoundingClientRect().top;
    if (end > top + 1)
      problems.push(`the bottom menu covers ${Math.round(end - top)}px of the page's end`);
    scrollTo(0, 0);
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
  // Late data can still enable one, so loading finishes first.
  await page.waitForLoadState("networkidle");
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
  more: { route: "/more", viewer: teacher, path: "/more" },
  "office home": { route: "/", viewer: "staff-office", path: "/" },
  "parent home": { route: "/", viewer: parent, path: "/" },
  "student home": { route: "/", viewer: student, path: "/" },
  "K-5 home": { route: "/", viewer: studentK5, path: "/" },
  "student work": {
    route: "/work/$assignmentId",
    viewer: student,
    path: (page) => firstHref(page, student, "/", "/work/"),
  },
  "weekly memo": { route: "/memo", viewer: principal, path: "/memo" },
  classes: { route: "/classes", viewer: teacher, path: "/classes" },
  students: { route: "/students", viewer: principal, path: "/students" },
  "one student": {
    route: "/students/$studentId",
    viewer: principal,
    path: "/students/student-demo-7",
  },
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
  "class coverage": {
    route: `${inClass}/units/coverage`,
    viewer: teacher,
    path: async (page) => `${await geometry(page)}/units/coverage`,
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
  "family class page": {
    route: `${inClass}/student/$studentId`,
    viewer: parent,
    path: "/classes/section-55/student/student-demo-10",
  },
  "student discussions": { route: "/discussions", viewer: student, path: "/discussions" },
  calendar: { route: "/calendar", viewer: teacher, path: "/calendar" },
  conferences: { route: "/conferences", viewer: parent, path: "/conferences" },
  lunch: { route: "/lunch", viewer: parent, path: "/lunch" },
  "lunch menus": { route: "/lunch/manage", viewer: principal, path: "/lunch/manage" },
  inbox: { route: "/inbox", viewer: teacher, path: "/inbox" },
  "quiet hours": { route: "/quiet-hours", viewer: teacher, path: "/quiet-hours" },
  "Staff Hub": { route: "/staff-hub", viewer: teacher, path: "/staff-hub" },
  "Staff Hub discussion": {
    route: "/staff-hub",
    viewer: teacher,
    path: "/staff-hub?topic=demo-cover",
  },
  "inbox conversation": {
    route: "/inbox",
    viewer: teacher,
    path: (page) => firstHref(page, teacher, "/inbox", "?c="),
  },
  projects: { route: "/projects", viewer: principal, path: "/projects" },
  groups: { route: "/groups", viewer: principal, path: "/groups" },
  group: { route: "/groups/$groupId", viewer: principal, path: "/groups/group-reading" },
  "group settings": { route: "/groups/settings", viewer: principal, path: "/groups/settings" },
  surveys: { route: "/surveys", viewer: principal, path: "/surveys" },
  "group attendance": {
    route: "/groups/$groupId/attendance",
    viewer: teacher,
    // The school starts with group attendance off (issue 511): the principal turns it on first.
    path: async (page) => {
      await open(page, principal, "/groups/settings");
      const allow = page.getByRole("checkbox", { name: "Groups can take attendance" });
      // The box shows the saved setting, so it turns checked only once the save comes back.
      if (!(await allow.isChecked())) await allow.click();
      await expect(allow).toBeChecked();
      return "/groups/group-soccer/attendance";
    },
  },
  import: { route: "/import", viewer: principal, path: "/import" },
  exports: { route: "/exports", viewer: principal, path: "/exports" },
  permissions: { route: "/permissions", viewer: principal, path: "/permissions" },
  cover: { route: "/cover", viewer: principal, path: "/cover" },
  webhooks: { route: "/webhooks", viewer: principal, path: "/webhooks" },
  feedback: { route: "/feedback", viewer: principal, path: "/feedback" },
  alerts: { route: "/alerts", viewer: principal, path: "/alerts" },
  drills: { route: "/drills", viewer: principal, path: "/drills" },
  standards: { route: "/standards", viewer: principal, path: "/standards" },
  "school settings": { route: "/school-settings", viewer: principal, path: "/school-settings" },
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
  for (const [, path = ""] of source.matchAll(/classTab\(\s*"([^"]+)"/g)) {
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
        await openReason(page, screen.viewer, path);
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

// Phones with large text (issue 894): at 200% on the narrowest phone, no page is wider than the screen,
// a date field shows its whole date, and titles that once shrank to nothing keep room.
const c = "/classes/section-49";
const largeText: Record<string, string[]> = {
  [teacher]: [
    "/",
    "/inbox",
    "conversation",
    "/classes",
    c,
    `${c}/announcements`,
    `${c}/syllabus`,
    `${c}/units`,
    `${c}/units/coverage`,
    `${c}/assignments`,
    `${c}/assignments/section-49-item-10`,
    `${c}/assignments/section-49-item-10/rubric`,
    `${c}/assignments/section-49-quiz-1/questions`,
    `${c}/discussions`,
    `${c}/grades`,
    `${c}/attendance`,
    `${c}/people`,
    "/calendar",
    "/conferences",
  ],
  [principal]: ["/", "/calendar", "/memo", "/lunch/manage"],
  "staff-office": ["/", "/inbox", "/calendar"],
  [parent]: ["/", "/inbox", "/calendar", "/grades", "/classes/section-55/student/student-demo-10"],
  "student-demo-10": ["/", "/classes", "/calendar", "/grades", "/discussions"],
  "student-demo-k5": ["/"],
};
for (const [viewer, paths] of Object.entries(largeText)) {
  for (const language of languages) {
    test(`large text fits a small phone for ${viewer} (${language})`, async ({ page }) => {
      test.slow();
      await page.setViewportSize({ width: 320, height: 640 });
      const tooWide: string[] = [];
      let path = "/";
      for (const next of paths) {
        path = next === "conversation" ? await firstHref(page, viewer, "/inbox", "?c=") : next;
        await open(page, viewer, path, language);
        await openReason(page, viewer, path);
        await page.addStyleTag({ content: "html { font-size: 200% }" });
        await expect(page.locator("html")).toHaveCSS("font-size", "32px");
        await expect(page.locator("html")).toHaveAttribute("data-large-text", "");
        const extra = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        if (extra > 0) tooWide.push(`${path}: ${extra}px`);
        const squeezed = await page.evaluate(() => {
          const pen = document.createElement("canvas").getContext("2d");
          const narrow = (selector: string, needs: (el: Element) => number) =>
            [...document.querySelectorAll(selector)]
              .filter((el) => el.getClientRects().length && el.clientWidth < needs(el))
              .map(
                (el) =>
                  `${el.id || el.getAttribute("type") || el.textContent}: ${el.clientWidth}px`,
              );
          return [
            // A date, then room for the browser's picker button.
            ...narrow("input[type=date], input[type=datetime-local]", (el) => {
              const { font, fontSize, paddingLeft, paddingRight } = getComputedStyle(el);
              if (pen) pen.font = font;
              const date = pen?.measureText("00/00/0000").width ?? 0;
              return (
                date + parseFloat(fontSize) + parseFloat(paddingLeft) + parseFloat(paddingRight)
              );
            }),
            // A conversation's subject and a list row's title: never squeezed to a few letters.
            // The same for a calendar list's titles and a unit's heading.
            ...narrow("#thread-title, main li a .truncate, main li a .line-clamp-2", () => 100),
            ...narrow("main li button span[dir=auto], main section h3[dir=auto]", () => 100),
            // A young student's work card: the title goes under its icon, not beside it.
            ...narrow("main li.rounded-2xl > span.flex-col", () => 100),
            // A row that wraps: its title column takes a line before it is squeezed to nothing.
            ...narrow("main li.flex-wrap > .flex-1.flex-col", () => 100),
          ];
        });
        tooWide.push(...squeezed.map((found) => `${path}: ${found}`));
      }
      expect(tooWide).toEqual([]);
    });
  }
}

// A wider phone, where a row's number and tag still fit beside the name and can squeeze it away.
test("large text keeps the names of students falling behind", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 640 });
  await open(page, teacher, c, "en");
  await page.addStyleTag({ content: "html { font-size: 200% }" });
  await expect(page.locator("html")).toHaveAttribute("data-large-text", "");
  const names = page.locator("main li > span.truncate.flex-1");
  await expect(names.first()).toBeVisible();
  const seen = await names.evaluateAll((all) => all.map((el) => el.clientWidth));
  expect(seen.filter((width) => width < 100)).toEqual([]);
});

// The phone number, the reason box and the buttons once squeezed the name to "No…" (issue 769).
test("the office reads every absent child's whole name and grade", async ({ page }) => {
  const cut: string[] = [];
  for (const [width, size] of [
    [320, "200%"],
    [375, "100%"],
    [768, "100%"],
    [1024, "100%"],
    [1024, "200%"],
    [1280, "100%"],
  ] as const) {
    await page.setViewportSize({ width, height: 800 });
    await open(page, "staff-office", "/", "en");
    await page.addStyleTag({ content: `html { font-size: ${size} }` });
    await expect(page.locator("html")).toHaveCSS("font-size", size === "200%" ? "32px" : "16px");
    const rows = page.getByRole("region", { name: "Today's absences" }).getByRole("listitem");
    await expect(rows.filter({ hasText: /Grade \d+/ }).first()).toBeVisible();
    for (const lines of await rows.locator("> span:first-child > span").all())
      cut.push(
        ...(
          await lines.evaluateAll((all) =>
            all.flatMap((el) =>
              el.clientWidth < 100 || el.scrollWidth > el.clientWidth ? [el.textContent] : [],
            ),
          )
        ).map((text) => `${width}px at ${size}: ${text}`),
      );
  }
  expect(cut).toEqual([]);
});

test("large text keeps the date and time readable in the add event form", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await open(page, teacher, "/calendar", "en");
  await page.addStyleTag({ content: "html { font-size: 200% }" });
  await expect(page.locator("html")).toHaveAttribute("data-large-text", "");
  await page.getByRole("button", { name: "Add event" }).click();
  const fields = page.getByRole("dialog").locator("input[type=date], input[type=time]");
  // The day, and the start and end times.
  await expect(fields).toHaveCount(3);
  const seen = await fields.evaluateAll((all) => all.map((el) => el.clientWidth));
  expect(seen.filter((width) => width < 220)).toEqual([]);
});

// Android Chrome: index.html's `text-scale` tag makes the root font follow the phone's own text size.
// Chromium can stand in for that setting; without the tag the root stays 16px.
test("the phone's own text size turns large text on", async ({ page }) => {
  await page.setViewportSize({ width: 411, height: 789 });
  const phone = await page.context().newCDPSession(page);
  await open(page, parent, "/", "en");
  await expect(page.locator("html")).toHaveCSS("font-size", "16px");
  await expect(page.locator("html")).not.toHaveAttribute("data-large-text");
  await phone.send("Emulation.setEmulatedOSTextScale", { scale: 2 });
  await expect(page.locator("html")).toHaveCSS("font-size", "32px");
  await expect(page.locator("html")).toHaveAttribute("data-large-text", "");
});

// The phone's text size moves the CSS breakpoints, so what JavaScript asks must move with them, or a
// tablet gets neither the sidebar nor the bottom menu.
for (const [width, height, scale] of [
  [800, 1280, 1.3],
  [1180, 820, 2],
  [700, 400, 0.82],
] as const) {
  test(`there is a menu at ${width}x${height} with the phone's text at ${scale}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const phone = await page.context().newCDPSession(page);
    await phone.send("Emulation.setEmulatedOSTextScale", { scale });
    await open(page, teacher, "/", "en");
    const menu = page.locator('[data-phone-bar], [data-slot="sidebar-container"]');
    await expect(menu.filter({ visible: true })).toHaveCount(1);
    if (await page.locator("[data-phone-bar]").isVisible()) {
      await page.locator('[data-sidebar="trigger"]').click();
      await expect(page.locator('[data-mobile="true"]')).toBeVisible();
    }
  });
}

// At large text a toast's message has a row of its own, a few lines at least, and Close stays on screen:
// a long one, and a short one.
for (const [kind, width, height] of [
  ["long", 320, 640],
  ["long", 568, 320],
  ["short", 320, 640],
] as const) {
  test(`large text keeps a ${kind} toast readable at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page, principal, "/school-settings", "en");
    await page.addStyleTag({ content: "html { font-size: 200% }" });
    await expect(page.locator("html")).toHaveAttribute("data-large-text", "");
    // Neither request arrives, so the app says what didn't happen.
    await page.route(/sign-out|\/rpc\//, (route) => route.abort());
    if (kind === "long") {
      await page.getByRole("button", { name: "Account and theme" }).click();
      await page.getByRole("button", { name: /Khadija/ }).click();
      await page.getByRole("menuitem", { name: "Sign out" }).click();
    } else {
      await page.getByRole("checkbox", { name: /confidential/ }).click();
    }
    const toast = page.locator('[data-slot="toast"]');
    const close = toast.getByRole("button", { name: "Close" });
    await expect(close).toBeInViewport({ ratio: 1 });
    await expect(toast).toBeInViewport({ ratio: 1 });
    const message = await toast.locator('[data-slot="toast-content"] > div').boundingBox();
    const button = await close.boundingBox();
    expect(message?.width).toBeGreaterThan(150);
    expect(message?.height).toBeGreaterThanOrEqual(70);
    expect(message?.y).toBeGreaterThanOrEqual((button?.y ?? 0) + (button?.height ?? 0));
  });
}

// A button that cuts a long name short must still do so, at normal size and at large text.
for (const size of [100, 200]) {
  test(`a long name is cut short inside its button at ${size}% text`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await open(page, principal, "/staff-hub", "en");
    await page.addStyleTag({ content: `html { font-size: ${size}% }` });
    // The list's last row must come clear of the button docked over the page (issue 937).
    await page.getByRole("button", { name: "See all conversations" }).click({ trial: true });
    await page.getByRole("button", { name: "Browse channels" }).click();
    const name = page.getByRole("dialog").locator("button .truncate").first();
    await expect(name).toBeVisible();
    await name.evaluate((el) => (el.textContent = "A very long channel name ".repeat(8)));
    const [spills, cut] = await name.evaluate((el) => {
      const button = el.closest("button");
      const box = button?.parentElement;
      return [
        !!button && !!box && button.getBoundingClientRect().width > box.clientWidth + 1,
        el.scrollWidth > el.clientWidth,
      ];
    });
    expect({ spills, cut }).toEqual({ spills: false, cut: true });
  });
}

for (const language of languages) {
  test(`Staff Hub keyboard and dialog accessibility (${language})`, async ({ page }) => {
    const ar = language === "ar";
    await page.setViewportSize(ar ? { width: 360, height: 780 } : { width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: ar ? "dark" : "light", reducedMotion: "reduce" });
    await open(page, teacher, "/staff-hub", language);
    const action = (name: string) => page.getByRole("button", { name, exact: true });
    const check = async (title: string) => {
      const dialog = page.getByRole("dialog", { name: title, exact: true });
      await expect(dialog).toBeVisible();
      await page.keyboard.press("Tab");
      await expect
        .poll(() => dialog.evaluate((d) => d.contains(document.activeElement)))
        .toBe(true);
      expect(await blockingAxe(page), title).toEqual([]);
      expect(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1), title).toBe(true);
    };
    const help = action(ar ? "مساعدة" : "Help");
    await help.press("Enter");
    await check(ar ? "كيف أرسل رسالة إلى الموظفين؟" : "How do I send a staff message?");
    await page
      .getByRole("dialog")
      .getByRole("button", { name: ar ? "إغلاق" : "Close", exact: true })
      .press("Enter");
    await expect(help).toBeFocused();
    const preferences = action(ar ? "إعدادات ملتقى الموظفين" : "Staff Hub settings");
    await preferences.press("Enter");
    await check(ar ? "التفضيلات" : "Preferences");
    await expect(
      page.getByRole("heading", {
        name: ar ? "الإشعارات وأوقات الهدوء" : "Notifications and quiet time",
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("dialog").getByRole("button", { name: ar ? "حفظ" : "Save", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(preferences).toBeFocused();
    const start = ar ? "رسالة جديدة" : "New message";
    await action(start).press("Enter");
    await check(start);
    const to = page.getByRole("searchbox", { name: ar ? "إلى" : "To", exact: true });
    await to.fill("grade 6");
    await page
      .getByRole("dialog")
      .getByRole("button", { name: /Grade 6 team/ })
      .press("Enter");
    await expect(
      page.getByRole("textbox", { name: ar ? "الرسالة" : "Message", exact: true }),
    ).toBeVisible();
    await check(start);
    // On a phone these tools are under "+", and delivery is there as "Schedule send".
    if (ar) await action("المزيد من خيارات الإرسال").press("Enter");
    for (const label of ar ? ["التسليم", "إنشاء استطلاع"] : ["Delivery", "Create a poll"]) {
      const trigger = action(label === "التسليم" ? "جدولة الإرسال" : label);
      await trigger.press("Enter");
      await check(label);
      if (label === (ar ? "إنشاء استطلاع" : "Create a poll")) {
        await expect(
          page
            .getByRole("dialog")
            .getByRole("button", { name: ar ? "إضافة الاستطلاع" : "Add poll", exact: true }),
        ).toBeVisible();
      }
      await page.keyboard.press("Escape");
      await expect(trigger).toBeFocused();
    }
    await page.keyboard.press("Escape");
    await expect(action(start)).toBeFocused();
  });
  test(`Staff Hub keeps Send reachable when rotating a short screen (${language})`, async ({
    page,
  }) => {
    await open(page, teacher, "/staff-hub?topic=demo-cover", language);
    const reply = page.getByRole("textbox", { name: /Lunch duty/ });
    const send = page.getByRole("button", {
      name: language === "ar" ? "إرسال" : "Send",
      exact: true,
    });
    const draft = "Can I cover the next shift?\n".repeat(6) + "Please confirm.";
    await page
      .getByRole("button", { name: language === "ar" ? "اقتباس" : "Quote", exact: true })
      .click();
    await reply.fill(draft);
    for (const [width, height] of [
      [568, 320],
      [740, 360],
      [768, 1024],
      [1024, 768],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(reply).toHaveValue(draft);
      await expect(send).toBeInViewport({ ratio: 1 });
      await expect(reply).toBeInViewport({ ratio: 1 });
    }
  });
  for (const theme of ["light", "dark"] as const) {
    test(`sign-in shows the product's identity in ${language}, ${theme}`, async ({ page }) => {
      await page.addInitScript(
        ([lng, pref]) => {
          localStorage.setItem("language", lng);
          localStorage.setItem("theme", pref);
        },
        [language, theme] as const,
      );
      await page.setViewportSize({ width: 320, height: 640 });
      await page.goto("/");
      await expect(page.getByRole("img", { name: "school-os" })).toBeVisible();
      await expect(page.locator("main")).toHaveAttribute("dir", language === "ar" ? "rtl" : "ltr");
      expect(await page.evaluate(layoutProblems)).toEqual([]);
      expect(await blockingAxe(page)).toEqual([]);
    });
  }
}

for (const [language, palette, calendar] of [
  ["en", "Search or jump to", "Calendar"],
  ["ar", "ابحث أو انتقل إلى", "التقويم"],
] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`the command palette passes axe in ${language}, ${theme} mode (issues 473, 477)`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: theme });
      await open(page, "staff-math", "/", language);
      await page.keyboard.press("ControlOrMeta+k");
      await expect(page.getByRole("dialog", { name: palette })).toBeVisible();
      await expect(page.getByRole("option", { name: calendar })).toBeVisible();
      expect(await blockingAxe(page)).toEqual([]);
      const violations = async () => {
        // A dialog that is still fading in has less contrast than it will have.
        await page.waitForFunction(() =>
          document
            .getAnimations()
            .every(
              (a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity,
            ),
        );
        return (await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations;
      };
      expect(await violations()).toEqual([]);
      const search = page.getByRole("dialog").getByRole("combobox");
      await search.fill(language === "ar" ? "من يدرّس الرياضيات الصف ٨؟" : "Who teaches Math 8?");
      const result = page.getByRole("option", { name: /Math 8.*Sara Mansour/ });
      await expect(result).toBeVisible();
      await expect(search).toBeFocused();
      await expect(search).toHaveAttribute("aria-activedescendant", /.+/);
      expect(await violations()).toEqual([]);
      await search.fill("type:student before:tomorrow");
      await expect(page.getByRole("dialog").getByRole("alert")).toBeVisible();
      await expect(result).toHaveCount(0);
      expect(await violations()).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toBeHidden();
      await page.keyboard.press("?");
      await expect(page.getByRole("dialog").getByRole("checkbox")).toBeVisible();
      expect(await violations()).toEqual([]);
    });
  }
}

test("the school's accent replaces the product's, which keeps the tab and app icons", async ({
  page,
}) => {
  const primary = () =>
    page.evaluate(() => getComputedStyle(document.body).getPropertyValue("--primary"));
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const before = await primary();
  await open(page, "staff-math", "/");
  expect(await primary()).not.toBe(before);

  const manifest = await (await page.request.get("/manifest.webmanifest")).json();
  const links = await page
    .locator('link[rel$="icon"]')
    .evaluateAll((all) => all.map((l) => l.getAttribute("href")));
  for (const path of [...links, ...manifest.icons.map((icon: { src: string }) => icon.src)]) {
    const icon = await page.request.get(String(path));
    expect(icon.headers()["content-type"], String(path)).toMatch(/^image\//);
  }
});
