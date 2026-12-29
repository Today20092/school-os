import { expect, type Locator, type Page } from "@playwright/test";

import { open, test } from "./people.ts";

// The phone's bottom menu (issue 840): each role goes to every place on it and to one page in More.

const bar = (page: Page) => page.getByRole("navigation", { name: "Menu" });
const place = (page: Page, name: string) => bar(page).getByRole("link", { name });
const heading = (page: Page) => page.getByRole("main").getByRole("heading").first();

/** Where the bar should lead, and the heading that shows it got there. */
type Place = [name: string, url: RegExp, heading: RegExp];

const home: Place = ["Home", /\/$/, /^(Good|Today)/];
const messages: Place = ["Messages", /\/inbox$/, /^Messages$/];
const staffHub: Place = ["Staff Hub", /\/staff-hub$/, /./];
const calendar: Place = ["Calendar", /\/calendar$/, /^Calendar$/];

const roles: { who: string; person: string; places: Place[]; more: Place }[] = [
  {
    who: "a parent",
    person: "guardian-demo-1",
    places: [home, ["Classes", /\/classes$/, /'s classes$/], messages, calendar],
    more: ["Weekly memo", /\/memo$/, /^Memo/],
  },
  {
    who: "a student",
    person: "student-demo-10",
    places: [
      home,
      ["Classes", /\/classes$/, /^Your classes$/],
      calendar,
      ["Discussions", /\/discussions$/, /./],
    ],
    more: ["Surveys", /\/surveys$/, /^Surveys$/],
  },
  {
    who: "a teacher",
    person: "staff-math",
    places: [home, ["Classes", /\/classes$/, /^Your classes$/], messages, staffHub],
    more: ["Calendar", /\/calendar$/, /^Calendar$/],
  },
  {
    who: "the office",
    person: "staff-office",
    places: [home, messages, staffHub, calendar],
    more: ["Cover", /\/cover$/, /./],
  },
  {
    who: "the principal",
    person: "staff-principal",
    places: [home, messages, staffHub, calendar],
    more: ["School settings", /\/school-settings$/, /./],
  },
];

for (const { who, person, places, more } of roles) {
  test(`on a phone ${who} goes to every place on the bottom menu and one page in More`, async ({
    as,
  }) => {
    const page = await as(person, { phone: true });
    await open(page, "/");
    // Five places, in this order, and no other menu on the page.
    await expect(bar(page).getByRole("listitem")).toHaveText([
      ...places.map(([name]) => new RegExp(name)),
      /^More$/,
    ]);
    await expect(page.getByRole("navigation", { name: "Menu" })).toHaveCount(1);
    for (const [name, url, title] of places) {
      await place(page, name).click();
      await expect(page).toHaveURL(url);
      await expect(heading(page)).toHaveText(title);
      await expect(bar(page).locator('[aria-current="page"]')).toHaveText(new RegExp(name));
    }
    await place(page, "More").click();
    await expect(heading(page)).toHaveText("More");
    const [name, url, title] = more;
    await page.getByRole("main").getByRole("link", { name }).click();
    await expect(page).toHaveURL(url);
    await expect(heading(page)).toHaveText(title);
    // More stays marked while one of its pages is open, and leads back to its list.
    await expect(bar(page).locator('[aria-current="page"]')).toHaveText("More");
    await place(page, "More").click();
    await expect(page).toHaveURL(/\/more$/);
  });
}

test("on a phone the current place leads to its first page, and typing hides the menu", async ({
  as,
}) => {
  const page = await as("staff-math", { phone: true });
  await open(page, "/staff-hub?topic=demo-cover");
  const reply = page.getByRole("textbox", { name: /Lunch duty/ });
  await expect(reply).toBeInViewport({ ratio: 1 });
  // An open conversation has the whole screen; Back brings the menu back (issue 905).
  await expect(page.locator("[data-phone-bar]")).toBeHidden();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(bar(page)).toBeVisible();
  const search = page.getByRole("main").getByRole("searchbox");
  await search.click();
  await expect(bar(page)).toBeHidden();
  await search.blur();
  await expect(bar(page)).toBeVisible();
  const top = async () => (await bar(page).boundingBox())?.y ?? 0;

  await place(page, "Staff Hub").click();
  await expect(page).toHaveURL(/\/staff-hub$/);

  // A page's main button sits just above the menu, and the account button still opens the rest.
  await place(page, "Messages").click();
  const compose = page.getByRole("main").getByRole("link", { name: "New message" });
  await expect(compose).toBeInViewport({ ratio: 1 });
  const box = await compose.boundingBox();
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(await top());
  await page.getByRole("button", { name: "Account and theme" }).click();
  const sheet = page.getByRole("dialog", { name: "Account and theme" });
  await expect(sheet.getByRole("button", { name: /Sara Mansour/ })).toBeVisible();
  await expect(sheet.getByRole("group", { name: "Colour theme" })).toBeVisible();
  await expect(sheet.getByRole("link")).toHaveCount(0);
  // Nowhere to go from under a sheet, so the menu is away.
  await expect(page.locator("[data-phone-bar]")).toBeHidden();
});

/** Presses `button`, stays down a while as a person can, and lets go. */
async function hold(page: Page, button: Locator, finger: boolean) {
  await expect(button).toBeEnabled();
  const box = await button.boundingBox();
  const x = (box?.x ?? 0) + (box?.width ?? 0) / 2;
  const y = (box?.y ?? 0) + (box?.height ?? 0) / 2;
  if (finger) {
    const session = await page.context().newCDPSession(page);
    await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await page.waitForTimeout(250);
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } else {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.waitForTimeout(1200);
    await page.mouse.up();
  }
}

const hands = [
  { how: "a mouse", device: {}, finger: false },
  { how: "a mouse on a touch screen", device: { touch: true }, finger: false },
  { how: "a finger", device: { phone: true }, finger: true },
];

for (const { how, device, finger } of hands) {
  test(`on a narrow screen Send works with ${how} held down, in Messages and Staff Hub`, async ({
    as,
  }) => {
    const page = await as("staff-math", device);
    if (!finger) await page.setViewportSize({ width: 640, height: 500 });
    const main = page.getByRole("main");
    const send = main.getByRole("button", { name: "Send", exact: true });

    await open(page, "/inbox");
    await main.locator('a[href*="/inbox?"]:not([href*="compose"])').first().click();
    const answer = main.getByRole("textbox").last();
    const written = `Held with ${how}: see you Monday.`;
    await answer.fill(written);
    await answer.focus();
    await hold(page, send, finger);
    await expect(answer).toHaveValue("");
    await expect(main.getByText(written).filter({ visible: true }).first()).toBeVisible();

    await open(page, "/staff-hub?topic=demo-cover");
    const reply = page.getByRole("textbox", { name: /Lunch duty/ });
    const hub = `Held with ${how}: I can take Thursday.`;
    await reply.fill(hub);
    await reply.focus();
    await hold(page, send, finger);
    await expect(reply).toHaveText("");
    await expect(main.getByText(hub).filter({ visible: true }).first()).toBeVisible();
  });
}

test("on a phone a page's main button sits above the menu, and grading keeps the menu", async ({
  as,
}) => {
  const page = await as("staff-math", { phone: true });
  const main = page.getByRole("main");
  const above = async (button: Locator) => {
    await expect(button).toBeInViewport({ ratio: 1 });
    // Polled: the page is still settling as it arrives.
    const gap = async () => {
      const box = await button.boundingBox();
      const menu = await bar(page).boundingBox();
      return (menu?.y ?? 0) - (box?.y ?? 0) - (box?.height ?? 0);
    };
    await expect.poll(gap).toBeGreaterThanOrEqual(0);
    await expect.poll(gap).toBeLessThan(40);
  };
  await open(page, "/staff-hub");
  const account = await page.getByRole("button", { name: "Account and theme" }).boundingBox();
  expect(Math.min(account?.width ?? 0, account?.height ?? 0)).toBeGreaterThanOrEqual(44);

  await above(main.getByRole("button", { name: "New message" }));

  await open(page, "/classes");
  const href = await main.locator('a[href*="/classes/"]').first().getAttribute("href");
  const section = href?.split("?")[0]?.split("/").slice(0, 3).join("/") ?? "";
  await open(page, `${section}/assignments`);
  await above(main.getByRole("button", { name: "New assignment" }));
  // Work someone turned in: grading opens on nobody while there is none (issue 788).
  const turnedIn = main.getByRole("listitem").filter({ hasText: /[1-9]\d* of \d+ turned in/ });
  await turnedIn.first().locator('a[href*="/assignments/"]').first().click();
  const score = main.getByRole("textbox", { name: /Score/ }).or(main.getByRole("spinbutton"));
  await expect(score.first()).toBeVisible();
  await expect(score.first()).not.toBeFocused();
  await expect(bar(page)).toBeVisible();

  // With the message form open the list's button is away, and leaves no room for itself.
  await open(page, "/inbox?compose=true");
  await expect(page.locator("main")).toHaveCSS(
    "padding-bottom",
    `${String((await bar(page).boundingBox())?.height)}px`,
  );

  // An open conversation hides the list's button, which then leaves no room for itself either.
  await open(page, "/inbox");
  await main.locator('a[href*="/inbox?"]:not([href*="compose"])').first().click();
  await expect(main.getByRole("textbox").last()).toBeVisible();
  await expect(page.locator("main")).toHaveCSS(
    "padding-bottom",
    `${String((await bar(page).boundingBox())?.height)}px`,
  );

  // In a short window the button stays in the page, where it doesn't take the room.
  await page.setViewportSize({ width: 640, height: 375 });
  await open(page, `${section}/assignments`);
  await expect(main.getByRole("button", { name: "New assignment" })).toHaveCSS(
    "position",
    "static",
  );

  // At the largest text More keeps every word inside its card.
  await page.setViewportSize({ width: 320, height: 640 });
  await open(page, "/more");
  await page.addStyleTag({ content: "html { font-size: 200% }" });
  const spills = await main.locator("ul").evaluate((list) => {
    const edge = list.getBoundingClientRect().right;
    return [...list.querySelectorAll("span, svg")].filter(
      (el) => el.getBoundingClientRect().right > edge + 0.5 || el.scrollWidth > el.clientWidth + 1,
    ).length;
  });
  expect(spills).toBe(0);

  const principal = await as("staff-principal", { phone: true });
  await open(principal, "/memo");
  await expect(
    principal.getByRole("main").getByRole("button", { name: "Add to the memo" }),
  ).toHaveCSS("position", "fixed");
});

for (const language of ["en", "ar"] as const) {
  test(`every place stays on screen at any text size, whole words and the top bar fit, in ${language}`, async ({
    as,
  }) => {
    test.setTimeout(180_000);
    for (const { person } of roles) {
      const page = await as(person, { phone: true, language });
      await page.setViewportSize({ width: 320, height: 640 });
      await open(page, "/");
      const links = page.locator("[data-phone-bar] a");
      /** Words cut short, and places over an edge of the screen. */
      // The device's screen, not innerWidth: that grows with a page that is too wide, and takes
      // the menu off the screen with it.
      const problems = () =>
        links.evaluateAll((all, screen) => {
          return all.flatMap((a) => {
            const word = a.querySelectorAll(":scope > span")[1];
            const box = a.getBoundingClientRect();
            return [
              ...(word && word.scrollWidth > word.clientWidth ? [`cut: ${word.textContent}`] : []),
              ...(box.left < 0 ||
              box.right > (screen?.width ?? 0) + 0.5 ||
              box.bottom > (screen?.height ?? 0) + 0.5
                ? [
                    `off screen: ${word?.textContent ?? ""} to ${Math.round(box.right)}x${Math.round(box.bottom)}`,
                  ]
                : []),
            ];
          });
        }, page.viewportSize());
      // Each role's current place in turn is bold, so wider: look on every place the bar has.
      for (let i = 0; i < (await links.count()); i++) {
        await links.nth(i).click();
        await expect(links.nth(i)).toHaveAttribute("aria-current", "page");
        expect(await problems(), person).toEqual([]);
      }
      const spill = await page
        .locator("header")
        .first()
        .evaluate(
          (header) =>
            [...header.querySelectorAll("button")]
              .map((b) => b.getBoundingClientRect())
              .filter((box) => box.width && (box.left < 0 || box.right > innerWidth)).length,
        );
      expect(spill, person).toBe(0);
      // Back on Home, whose lists are the widest thing at large text.
      await open(page, "/");
      for (const width of [320, 375])
        for (const text of [100, 150, 200]) {
          await page.setViewportSize({ width, height: 640 });
          await page.evaluate((size) => {
            document.documentElement.style.fontSize = `${String(size)}%`;
          }, text);
          // The phone rescales a moment after the page grows.
          await page.waitForTimeout(400);
          expect(await problems(), `${person} at ${String(width)}px, ${String(text)}%`).toEqual([]);
        }
    }
  });

  test(`on a phone a class opens with its current tab in view, in ${language}`, async ({ as }) => {
    const page = await as("staff-math", { phone: true, language });
    await page.setViewportSize({ width: 320, height: 640 });
    await open(page, "/classes");
    const href = await page.locator('main a[href*="/classes/"]').first().getAttribute("href");
    const section = href?.split("?")[0]?.split("/").slice(0, 3).join("/") ?? "";
    for (const tab of ["discussions", "assignments"]) {
      await open(page, `${section}/${tab}`);
      // Not quite 1: the underline overlaps the row's border by a pixel, which the row clips.
      await expect(page.locator('main li[data-tab] a[data-status="active"]')).toBeInViewport({
        ratio: 0.95,
      });
      expect(await page.evaluate(() => [scrollX, scrollY])).toEqual([0, 0]);
    }
  });
}

const words = {
  en: { send: "Send", notSent: "Couldn't send. Your reply is still here; try again." },
  ar: { send: "إرسال", notSent: "تعذّر الإرسال. ردك ما زال هنا؛ حاول مرة أخرى." },
};

for (const language of ["en", "ar"] as const)
  for (const person of ["staff-math", "guardian-demo-1"]) {
    test(`on a phone a failed reply says so above the reply box, for ${person} in ${language}`, async ({
      as,
    }) => {
      test.slow();
      const page = await as(person, { phone: true, language, refused: 400 });
      await page.route("**/rpc/messaging/send", (route) => route.fulfill({ status: 400 }));
      const main = page.getByRole("main");
      for (const size of [
        { width: 320, height: 640 },
        { width: 375, height: 667 },
      ])
        // Six lines makes the box as tall as it gets.
        for (const reply of ["One", "One\nTwo\nThree\nFour\nFive\nSix"])
          for (const text of [100, 200]) {
            await page.setViewportSize(size);
            await open(page, "/inbox");
            await page.addStyleTag({ content: `html { font-size: ${text}% }` });
            await main.locator('a[href*="/inbox?"]:not([href*="compose"])').first().click();
            const box = main.getByRole("textbox").last();
            await box.fill(reply);
            await main.getByRole("button", { name: words[language].send, exact: true }).click();
            await expect(page.getByText(words[language].notSent).first()).toBeVisible();
            await expect(box).toHaveValue(reply);
            const toast = page.locator('[data-slot="toast-content"]').first();
            if (text === 100) {
              const gap = async () => {
                const said = await toast.boundingBox();
                const form = await main.locator("form").last().boundingBox();
                return (form?.y ?? 0) - (said?.y ?? 0) - (said?.height ?? 0);
              };
              await expect.poll(gap).toBeGreaterThanOrEqual(0);
            } else {
              // No room for both at this size: the message and its close button win.
              await expect(toast).toBeInViewport({ ratio: 1 });
              for (const button of await toast.getByRole("button").all())
                await expect(button).toBeInViewport({ ratio: 1 });
            }
            await box.fill("");
          }
    });
  }
