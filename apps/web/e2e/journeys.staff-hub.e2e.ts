import { expect, type Locator, type Page } from "@playwright/test";
import { z } from "zod";
import { open, test } from "./people.ts";
import { slowFrames } from "./slow-frames.ts";

// The Staff Hub front page (issue 748): what needs a person, the places, and the way back.
// Grace Okafor, Dina Kamal and Khadija Abdullah-Rahman write only about what this journey made.
// One size after the other: both use the same people, so the same conversations.
test.describe.configure({ mode: "default", timeout: 120_000 });

/** The front page's answer on the wire, with at least one thing waiting. */
const Front = z.object({
  json: z.looseObject({
    items: z.array(z.looseObject({ topicId: z.string() })).nonempty(),
  }),
});
const Inbox = z.object({ json: z.looseObject({ more: z.boolean() }) });
const needs = (page: Page) => page.getByRole("region", { name: "Needs you" });
const places = (page: Page) => page.getByRole("navigation", { name: "Staff Hub places" });
const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: true });

async function write(page: Page, to: string, text: string) {
  await button(page, "New message").first().click();
  const dialog = page.getByRole("dialog", { name: "New message" });
  await dialog.getByRole("combobox", { name: "Who?" }).fill(to);
  await dialog.getByRole("option", { name: new RegExp(to) }).click();
  await dialog.getByRole("textbox", { name: "Message" }).fill(text);
  await dialog.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("article").filter({ hasText: text })).toBeVisible();
}

async function answer(page: Page, text: string) {
  await page.getByRole("textbox", { name: /^Reply/ }).fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("article").filter({ hasText: text })).toBeVisible();
}

for (const phone of [false, true])
  test(`a teacher and the office see what needs them, answer or set it aside, ${phone ? "on phones" : "on computers"}`, async ({
    as,
  }) => {
    const size = phone ? "phone" : "computer";
    const ask = `Journey ${size}: do you have the spare key?`;
    const reply = `Journey ${size}: yes, it is in my drawer.`;
    const other = `Journey ${size}: can we move the assembly?`;
    const principal = await as("staff-principal", { phone });
    await open(principal, "/staff-hub");
    await write(principal, "Grace Okafor", other);
    const office = await as("staff-office", { phone });
    await open(office, "/staff-hub");
    await write(office, "Grace Okafor", ask);

    const teacher = await as("staff-homeroom-1", { phone });
    await open(teacher, "/staff-hub");
    const item = needs(teacher).getByRole("listitem").filter({ hasText: ask });
    await expect(item).toContainText("Wrote to you");
    // Reading it does not clear it.
    await item.getByRole("button").first().click();
    await expect(teacher.getByRole("article").filter({ hasText: ask })).toBeVisible();
    await expect(teacher).toHaveURL(/message=/);
    await open(teacher, "/staff-hub");
    await expect(item).toBeVisible();
    // No reply needed, twice in a row: each time focus goes to Undo, and Undo gives the row back.
    const undo = needs(teacher).getByRole("button", { name: "Undo" });
    const assembly = needs(teacher).getByRole("listitem").filter({ hasText: other });
    await assembly.getByRole("button", { name: /^No reply needed/ }).press("Enter");
    await expect(assembly).toHaveCount(0);
    await expect(undo).toBeFocused();
    await item.getByRole("button", { name: /^No reply needed/ }).press("Enter");
    await expect(item).toHaveCount(0);
    await expect(undo).toBeFocused();
    await undo.press("Enter");
    await expect(item.getByRole("button").first()).toBeFocused();
    await expect(undo).toHaveCount(0);
    // A reply clears it.
    await item.getByRole("button").first().click();
    await answer(teacher, reply);
    await open(teacher, "/staff-hub");
    await expect(needs(teacher)).toBeVisible();
    await expect(item).toHaveCount(0);

    // The office now needs to answer the teacher, on its own front page.
    await open(office, "/staff-hub");
    const back = needs(office).getByRole("listitem").filter({ hasText: reply });
    await expect(back).toContainText("Wrote to you");
    await back.getByRole("button", { name: /^No reply needed/ }).click();
    await expect(back).toHaveCount(0);
    await office.reload();
    await expect(needs(office)).toBeVisible();
    await expect(back).toHaveCount(0);

    // A channel unfolds; a conversation opens under it; each step has a way back.
    const channels = teacher.getByRole("region", { name: "Channels" });
    await channels.getByRole("button", { name: /^All staff/ }).click();
    await expect(teacher).toHaveURL(/channel=/);
    const inChannel = teacher.getByRole("list", { name: "Conversations" });
    if (phone) await inChannel.getByRole("button").first().click();
    else
      await places(teacher)
        .getByRole("list", { name: "Open in All staff" })
        .getByRole("button")
        .first()
        .click();
    await expect(teacher).toHaveURL(/topic=/);
    await expect(teacher.getByRole("article").first()).toBeVisible();
    if (phone) {
      await expect(places(teacher)).toBeHidden();
      await button(teacher, "Back").click();
      await expect(teacher).toHaveURL(/channel=/);
      await button(teacher, "Back").click();
    } else {
      await places(teacher)
        .getByRole("button", { name: /^Needs you/ })
        .click();
    }
    await expect(needs(teacher)).toBeVisible();

    // Browsing to a channel they aren't in, joining it, and leaving it again.
    await button(teacher, "Browse channels").click();
    const modal = teacher.getByRole("dialog");
    await modal.getByRole("button", { name: /^Events/ }).click();
    await modal.getByRole("button", { name: "Join", exact: true }).click();
    await expect(teacher.getByRole("heading", { name: "Events" })).toBeVisible();
    await teacher.getByRole("button", { name: /^Channel members/ }).click();
    await modal.getByRole("button", { name: "Leave channel" }).click();
    await expect(needs(teacher)).toBeVisible();
    await expect(channels.getByRole("button", { name: /^Events/ })).toHaveCount(0);

    // A person's row opens the conversation with them.
    await teacher
      .getByRole("region", { name: "People" })
      .getByRole("button", { name: /Dina Kamal/ })
      .click();
    await expect(teacher.getByRole("heading", { name: "Dina Kamal" })).toBeVisible();
    await expect(teacher.getByRole("article").filter({ hasText: reply })).toBeVisible();

    // One unread, one saved and, for a moment, one resolved, so each chip has something to list.
    const thanks = `Journey ${size}: thank you.`;
    await teacher
      .getByRole("article")
      .filter({ hasText: reply })
      .getByRole("button", { name: /^Message actions/ })
      .click();
    await teacher.getByRole("menuitem", { name: "Save message" }).click();
    // Only a channel conversation can be resolved, so they start one and resolve it.
    const posted = `Journey ${size}: the fraction tiles are back.`;
    await open(teacher, "/staff-hub?channel=demo-math");
    await button(teacher, "New topic").click();
    await modal.getByRole("textbox", { name: "Message" }).fill(posted);
    await modal.getByRole("button", { name: "Send", exact: true }).click();
    await expect(teacher.getByRole("article").filter({ hasText: posted })).toBeVisible();
    await button(teacher, "Resolve").click();
    await modal.getByRole("button", { name: "Resolve", exact: true }).click();
    await expect(button(teacher, "Reopen")).toBeVisible();
    await open(teacher, "/staff-hub?view=all");
    const chip = (name: string) => button(teacher, name).click();
    const list = teacher.getByRole("list", { name: "Conversations" });
    const row = list.getByRole("button", { name: /^Dina Kamal/ });
    const settled = list.getByRole("button", { name: new RegExp(posted) });
    await chip("Resolved");
    await expect(settled.first()).toBeVisible();
    await expect(row).toHaveCount(0);
    await chip("Open");
    await expect(row).toBeVisible();
    await expect(settled).toHaveCount(0);

    await open(office, "/staff-hub");
    await office
      .getByRole("region", { name: "People" })
      .getByRole("button", { name: /Grace Okafor/ })
      .click();
    await answer(office, thanks);
    await open(teacher, "/staff-hub?view=all");
    await chip("Unread");
    await expect(row).toContainText(thanks);
    await chip("Saved");
    await expect(teacher.getByRole("article").filter({ hasText: reply })).toBeVisible();
    await chip("Open");
    await expect(row).toContainText(thanks);
    // Every row has a face, channel conversations too.
    for (const each of await list.getByRole("button").all())
      await expect(each.locator('[data-slot="avatar"]')).toHaveCount(1);
  });

for (const phone of [false, true])
  test(`a teacher reads a conversation as bubbles, reacts, quotes and sees who can read it, ${phone ? "on phones" : "on computers"} (issue 751)`, async ({
    as,
  }) => {
    const size = phone ? "phone" : "computer";
    const asked = `Bubbles ${size}: is the projector free?`;
    const more = `Bubbles ${size}: we need it after lunch.`;
    const office = await as("staff-office", { phone });
    await open(office, "/staff-hub");
    await write(office, "Grace Okafor", asked);
    await answer(office, more);

    const teacher = await as("staff-homeroom-1", { phone });
    await open(teacher, "/staff-hub" + new URL(office.url()).search);
    const bubble = (page: Page, text: string) =>
      page.getByRole("article").filter({ hasText: text }).last();
    // Two messages in a row share one name.
    const name = (post: Locator) => post.getByRole("button", { name: "Dina Kamal", exact: true });
    await expect(name(teacher.getByRole("article")).first()).toBeVisible();
    await expect(name(bubble(teacher, more))).toHaveCount(0);

    // The name looks small; a finger still has 44px, counted where a press really lands.
    if (phone)
      expect(
        await name(teacher.getByRole("article"))
          .last()
          .evaluate((el) => {
            el.scrollIntoView({ block: "center" });
            const box = el.getBoundingClientRect();
            const x = box.x + box.width / 2;
            let hit = 0;
            for (let y = box.y - 30; y < box.bottom + 30; y++)
              if (el.contains(document.elementFromPoint(x, y))) hit++;
            return hit;
          }),
      ).toBeGreaterThanOrEqual(44);

    // A mouse gets buttons on hover; a finger gets one menu with the same actions.
    const target = bubble(teacher, asked);
    const act = async (label: "Quote" | "React", item: string) => {
      if (phone) {
        await expect(target.getByRole("button", { name: label, exact: true })).toBeHidden();
        await target.getByRole("button", { name: /^Message actions/ }).tap();
        await teacher.getByRole("menuitem", { name: item, exact: true }).tap();
      } else {
        await target.hover();
        await target.getByRole("button", { name: label, exact: true }).click();
      }
    };
    await act("React", "React");
    // The reaction makes the row taller, and the page follows at once. If it moved only when the
    // school answers, the buttons would slide away under a finger (issue 980).
    let release = () => {};
    const school = new Promise<void>((resolve) => {
      release = resolve;
    });
    await teacher.route(/staffHub\/history/, async (route) => {
      await school;
      await route.continue();
    });
    await button(teacher, "React with 👍").click();
    await expect(target.getByRole("button", { name: "👍 · 1 reaction" })).toBeVisible();
    const below = await teacher
      .locator("section", { has: teacher.getByRole("article") })
      .last()
      .evaluate((pane) => pane.scrollHeight - pane.scrollTop - pane.clientHeight);
    expect(below).toBeLessThan(2);
    release();
    await act("Quote", "Quote selection");
    await expect(button(teacher, "Remove quote")).toBeVisible();
    const reply = `Bubbles ${size}: yes, take it.`;
    await answer(teacher, reply);

    // Your own words sit on the other side of the screen from theirs.
    const left = async (page: Page, text: string) =>
      (await bubble(page, text).getByText(text).last().boundingBox())?.x ?? 0;
    expect(await left(teacher, reply)).toBeGreaterThan(await left(teacher, more));
    await expect(bubble(office, reply)).toBeVisible();
    expect(await left(office, reply)).toBeLessThan(await left(office, asked));

    // The faces open the people, files and pins beside the conversation, and close again.
    await teacher.getByRole("button", { name: /^2 people can read this/ }).click();
    const panel = teacher.getByRole("dialog", { name: "Dina Kamal" });
    await expect(panel.getByText("Grace Okafor")).toBeVisible();
    await expect(
      panel.getByRole("combobox", { name: "Files, links, polls and pins" }),
    ).toBeVisible();
    await panel.getByRole("button", { name: "Close", exact: true }).click();
    await expect(panel).toHaveCount(0);
  });

for (const ar of [false, true])
  test(`on a small phone ${ar ? "in Arabic " : ""}a conversation fills the screen, its tools are under "+", and Back brings the menu back (issue 905)`, async ({
    as,
  }) => {
    const words = ar
      ? {
          more: "المزيد من خيارات الإرسال",
          mention: "الإشارة إلى شخص",
          files: "إرفاق ملفات",
          mic: "تسجيل رسالة صوتية",
          send: "إرسال",
          back: "رجوع",
          latest: "الأحدث",
        }
      : {
          more: "More sending options",
          mention: "Mention someone",
          files: "Attach files",
          mic: "Record a voice message",
          send: "Send",
          back: "Back",
          latest: "Latest",
        };
    const page = await as("staff-math", {
      phone: true,
      language: ar ? "ar" : "en",
    });
    await page.setViewportSize({ width: 320, height: 640 });
    await open(page, "/staff-hub?topic=demo-cover");
    await expect(page.locator("html")).toHaveAttribute("dir", ar ? "rtl" : "ltr");
    const reply = page.getByRole("textbox", { name: /Lunch duty/ });
    const bars = page.locator("[data-app-bar], [data-phone-bar]");
    const edges = () =>
      page.getByRole("region", { name: /^Lunch duty/ }).evaluate((el) => {
        const { top, bottom } = el.getBoundingClientRect();
        return [Math.round(top), Math.round(innerHeight - bottom)];
      });
    await expect(reply).toBeVisible();
    for (const each of await bars.all()) await expect(each).toBeHidden();
    await expect.poll(edges).toEqual([0, 0]);

    // One line, the microphone beside it, and room for a finger on everything.
    const height = async () => (await reply.boundingBox())?.height ?? 0;
    expect(await height()).toBeLessThanOrEqual(48);
    await expect(button(page, words.mic)).toBeVisible();
    await expect(button(page, words.send)).toHaveCount(0);
    await expect(button(page, words.files)).toHaveCount(0);
    await button(page, words.more).tap();
    await expect(button(page, words.files)).toContainText(words.files);
    const small = () =>
      page.getByRole("main").evaluate((main) =>
        [...main.querySelectorAll("button:not([data-small])")]
          .map((el) => ({ box: el.getBoundingClientRect(), text: el.textContent }))
          .filter(({ box }) => box.width > 0 && Math.min(box.width, box.height) < 43.5)
          .map(({ box, text }) => `${text} ${box.width}x${box.height}`),
      );
    expect(await small()).toEqual([]);

    // A message taller than the screen, so there is something to scroll.
    await reply.fill(Array.from({ length: 30 }, (_, i) => `Shift ${i + 1}`).join("\n"));
    await button(page, words.send).tap();
    await expect(button(page, words.mic)).toBeVisible();
    // The conversation scrolls; the page around it never does.
    expect(
      await page.evaluate(() => document.documentElement.scrollHeight - innerHeight),
    ).toBeLessThanOrEqual(0);
    await button(page, words.more).tap();

    // Picking a tool goes back to the box; writing swaps the microphone for Send.
    await button(page, words.mention).tap();
    await expect(button(page, words.files)).toHaveCount(0);
    await page
      .locator("fieldset")
      .getByRole("button", { name: /Imran Siddiqui/ })
      .tap();
    await expect(button(page, words.mic)).toHaveCount(0);
    const text = `Journey 905 ${ar ? "Arabic" : "English"}: I can bring the sign-in sheet.`;
    await page.keyboard.type(text);
    expect(await height()).toBeGreaterThan(48);
    await button(page, words.send).tap();
    const sent = page.getByRole("article").filter({ hasText: text });
    await expect(sent).toBeInViewport({ ratio: 1 });
    await expect(button(page, words.mic)).toBeVisible();
    expect(await height()).toBeLessThanOrEqual(48);

    // Opening it again, and Latest, both end at the newest message.
    const gap = () =>
      page
        .locator("section:has(> [data-message])")
        .evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
    await open(page, "/staff-hub?topic=demo-cover");
    await expect(sent).toBeInViewport({ ratio: 1 });
    expect(await gap()).toBeLessThan(2);
    await page.locator("section:has(> [data-message])").evaluate((el) => el.scrollTo(0, 0));
    await button(page, words.latest).tap();
    await expect(sent).toBeInViewport({ ratio: 1 });
    expect(await gap()).toBeLessThan(2);
    // The tools make the conversation shorter, and it stays at its end.
    await button(page, words.more).tap();
    await expect(button(page, words.files)).toBeVisible();
    await expect.poll(gap).toBeLessThan(2);
    await expect(button(page, words.latest)).toHaveCount(0);

    await button(page, words.back).tap();
    for (const each of await bars.all()) await expect(each).toBeVisible();
    expect(await small()).toEqual([]);

    // A conversation that never loads still has its way back.
    await page.route("**/rpc/staffHub/history", () => {});
    await page.goto("/staff-hub?topic=demo-cover");
    await button(page, words.back).tap();
    for (const each of await bars.all()) await expect(each).toBeVisible();
  });

test("an old activity link lands on the front page", async ({ as }) => {
  const teacher = await as("staff-homeroom-1");
  await open(teacher, "/staff-hub?view=activity");
  await expect(needs(teacher)).toBeVisible();
});

test("a mention stays on the row under a later reply (issue 848)", async ({ as }) => {
  const started = "Journey 848: who has the art trolley?";
  const asked = "can you bring it on Monday?";
  const after = "Journey 848: never mind the glue.";
  const teacher = await as("staff-homeroom-1");
  await open(teacher, "/staff-hub?channel=staff");
  await button(teacher, "New topic").click();
  const modal = teacher.getByRole("dialog");
  await modal.getByRole("textbox", { name: "Message" }).fill(started);
  await modal.getByRole("button", { name: "Send", exact: true }).click();
  await expect(teacher.getByRole("article").filter({ hasText: started })).toBeVisible();
  const topic = new URL(teacher.url()).searchParams.get("topic");
  await open(teacher, "/staff-hub");

  const principal = await as("staff-principal");
  // Keys typed right after picking the name must all land, in order, also on a slow device.
  await slowFrames(principal);
  await open(principal, `/staff-hub?channel=staff&topic=${topic}`);
  const box = principal.getByRole("textbox", { name: /^Reply/ });
  await box.pressSequentially("@Grace");
  await principal.locator("fieldset").getByRole("button", { name: "Grace Okafor" }).click();
  // Typed as a person would, into whatever has the focus.
  await principal.keyboard.type(asked);
  await principal.getByRole("button", { name: "Send", exact: true }).click();
  await expect(principal.getByRole("article").filter({ hasText: asked })).toBeVisible();
  await answer(principal, after);

  await open(teacher, "/staff-hub");
  const item = needs(teacher).getByRole("listitem").filter({ hasText: asked });
  await expect(item).toContainText("Mentioned you");
  await expect(item).not.toContainText(after);
  await item.getByRole("button", { name: /^No reply needed/ }).click();
  // The unread reply to their own conversation is what is left.
  await expect(needs(teacher).getByRole("listitem").filter({ hasText: after })).toContainText(
    "Replied to your conversation",
  );
});

test("People stays on the front page when every private chat is waiting (issue 848)", async ({
  as,
}) => {
  const billing = await as("staff-billing");
  await open(billing, "/staff-hub");
  const people = billing.getByRole("region", { name: "People" });
  await expect(people).toContainText("All your private chats are in Needs you.");
  await people.getByRole("button", { name: "Write to a colleague" }).press("Enter");
  await expect(
    billing.getByRole("dialog", { name: "New message" }).getByRole("combobox", { name: "Who?" }),
  ).toBeFocused();
  // With older private chats not loaded, it must not claim that all of them are waiting.
  await billing.route("**/rpc/staffHub/inbox", async (route) => {
    const response = await route.fetch();
    const body = Inbox.parse(await response.json());
    body.json.more = true;
    await route.fulfill({ response, json: body });
  });
  await open(billing, "/staff-hub");
  await expect(people.getByRole("button", { name: "Write to a colleague" })).toBeVisible();
  await expect(people.locator('[data-slot="skeleton"]')).toHaveCount(0);
  await expect(people).not.toContainText("All your private chats");
});

test("a failed load says so beside the conversations, and a long list has more (issue 848)", async ({
  as,
}) => {
  const teacher = await as("staff-homeroom-1", { refused: 500 });
  const front = "**/rpc/staffHub/front";
  let answering = true;
  let reloads = 0;
  await teacher.route(front, async (route) => {
    if (answering) await route.fulfill({ status: 500 });
    else reloads += 1;
  });
  await open(teacher, "/staff-hub?view=all");
  const retry = places(teacher).getByRole("button", { name: "Try again" });
  await expect(retry).toBeVisible();

  // A colleague posts while the load is failed. Try again stays: it must not go back to loading, which
  // on a busy day it would never leave. Held here, so a second load could not bring the button back.
  answering = false;
  const news = "Journey: the hall is booked on Thursday.";
  const principal = await as("staff-principal");
  await open(principal, "/staff-hub?channel=staff");
  await button(principal, "New topic").click();
  const modal = principal.getByRole("dialog");
  await modal.getByRole("textbox", { name: "Message" }).fill(news);
  await modal.getByRole("button", { name: "Send", exact: true }).click();
  const list = teacher.getByRole("list", { name: "Conversations" });
  await expect(list.getByRole("button", { name: new RegExp(news) })).toBeVisible();
  await expect(retry).toBeVisible();
  // Reading it sends a read marker on its own, which must not load again either. A held load times out
  // and brings the button back, so count the loads; the last reply gives one time to start.
  const marked = () => teacher.waitForResponse("**/rpc/staffHub/state");
  const opened = marked();
  await list.getByRole("button", { name: new RegExp(news) }).click();
  await opened;
  const again = marked();
  await answer(principal, "Journey: from two o'clock.");
  await again;
  const last = "Journey: bring your own chair.";
  await answer(principal, last);
  await expect(teacher.getByRole("article").filter({ hasText: last })).toBeVisible();
  await expect(retry).toBeVisible();
  expect(reloads).toBe(0);
  await teacher.unroute(front);
  await retry.click();
  await expect(retry).toHaveCount(0);

  // Forty-five waiting conversations, made from the real first one.
  await teacher.route(front, async (route) => {
    const response = await route.fetch();
    const body = Front.parse(await response.json());
    const [first] = body.json.items;
    body.json.items = Array.from({ length: 45 }, (_, i) => ({ ...first, topicId: `many-${i}` }));
    await route.fulfill({ response, json: body });
  });
  await open(teacher, "/staff-hub");
  const rows = needs(teacher).getByRole("listitem");
  await expect(rows).toHaveCount(40);
  await button(teacher, "Show more").press("Enter");
  await expect(rows).toHaveCount(45);
  await expect(rows.nth(40).getByRole("button").first()).toBeFocused();
});

const Receipt = z.object({ topicId: z.string() });
const HistoryPage = z.object({
  topic: z.object({ audience: z.string(), unread: z.int() }),
  messages: z.array(
    z.object({
      id: z.string(),
      seq: z.int(),
      body: z.string(),
      reactions: z.array(z.object({ count: z.int() })),
    }),
  ),
});
/** One Staff Hub call as whoever is signed in on `page`, for a colleague whose screen doesn't matter. */
async function call(page: Page, procedure: string, json: object) {
  const response = await page.request.post(`/rpc/staffHub/${procedure}`, {
    headers: { origin: new URL(page.url()).origin },
    data: { json },
  });
  expect(response.status(), await response.text()).toBe(200);
  return z.object({ json: z.unknown() }).parse(await response.json()).json;
}

/** Sends as `senderId`, whoever is signed in on `page`. */
const send = async (page: Page, senderId: string, target: object, body: string) =>
  Receipt.parse(
    await call(page, "send", {
      clientId: crypto.randomUUID(),
      senderId,
      target,
      body,
      files: [],
      quote: null,
      mentions: [],
      everyone: false,
      poll: null,
      silent: false,
      scheduledAt: null,
    }),
  );
/**
 * A private group chat the office has filled with `total` messages, and what the office does in it.
 * `third` must be new to each test: the same people share one chat.
 */
async function longChat(office: Page, third: string, words: (n: number) => string, total: number) {
  let target: object = { kind: "direct", recipients: ["staff-principal", third] };
  const post = (body: string) => send(office, "staff-office", target, body);
  const { topicId } = await post(words(1));
  const history = async (input: object = {}, page = office) =>
    HistoryPage.parse(await call(page, "history", { topicId, ...input }));
  target = { kind: "topic", topicId, audience: (await history()).topic.audience };
  for (let n = 2; n <= total; n += 1) await post(words(n));
  const newest = (await history()).messages;
  const ids = new Map(
    [...(await history({ before: newest[0]?.seq })).messages, ...newest].map((m) => [m.body, m.id]),
  );
  const act = (n: number, action: object) =>
    call(office, "act", { messageId: ids.get(words(n)), action });
  /** Opens it for someone who has read everything. */
  const openRead = async (reader: Page) => {
    await open(reader, "/staff-hub");
    await call(reader, "state", {
      topicId,
      action: { kind: "read", through: newest.at(-1)?.seq },
    });
    await open(reader, `/staff-hub?topic=${topicId}`);
    await expect(reader.getByRole("region", { name: "History" }).getByRole("article")).toHaveCount(
      40,
    );
  };
  return { topicId, post, history, ids, act, openRead };
}
/** The messages on screen, and where one is in the list, so a list that moves under the reader shows. */
function messageList(page: Page, words: (n: number) => string) {
  const rows = page.getByRole("region", { name: "History" }).getByRole("article");
  const said = (text: string) => rows.filter({ hasText: text });
  const row = (n: number) => said(words(n));
  const place = (n: number) => row(n).evaluate((el) => Math.round(el.getBoundingClientRect().top));
  const readAt = async (n: number) => {
    await row(n).evaluate((el) => el.scrollIntoView({ block: "center" }));
    await expect(button(page, "Latest")).toBeVisible();
    return place(n);
  };
  return { rows, said, row, place, readAt };
}

for (const phone of [false, true])
  test(`someone reading older messages keeps their place while a colleague writes, ${phone ? "on phones" : "on computers"} (issue 989)`, async ({
    as,
  }) => {
    const words = (n: number) => `Place ${phone ? "phone" : "computer"} ${n}.`;
    const office = await as("staff-office", { phone });
    await open(office, "/staff-hub");
    const third = phone ? "staff-math" : "staff-homeroom-1";
    const { topicId, post, history, ids, act, openRead } = await longChat(office, third, words, 75);

    const reader = await as("staff-principal", { phone });
    await openRead(reader);
    const { said, row, place, readAt } = messageList(reader, words);
    await expect(row(75)).toBeInViewport();

    // Scrolled up in the newest messages: what a colleague does shows, and nothing moves.
    const middle = await readAt(60);
    await post(words(76));
    await expect(row(76)).toBeAttached();
    await act(62, { kind: "react", emoji: "👍", active: true });
    await expect(row(62).getByRole("button", { name: "👍 · 1 reaction" })).toBeAttached();
    await act(63, { kind: "edit", body: "Place corrected.", editedAt: null });
    await expect(said("Place corrected.")).toBeAttached();
    await act(64, { kind: "delete", reason: "Sent twice." });
    await expect(row(64)).toHaveCount(0);
    await expect(row(36)).toBeAttached();
    expect(Math.abs((await place(60)) - middle)).toBeLessThanOrEqual(2);

    // A reaction the school has not answered yet stays through a colleague's message; a refused one goes.
    let decide: (refuse: boolean) => void = () => {};
    await reader.route("**/rpc/staffHub/act", async (route) => {
      const refuse = await new Promise<boolean>((resolve) => {
        decide = resolve;
      });
      await (refuse ? route.fulfill({ status: 403 }) : route.continue());
    });
    const mine = row(62).getByRole("button", { name: "👍 · 2 reactions" });
    const theirs = row(62).getByRole("button", { name: "👍 · 1 reaction" });
    for (const refuse of [true, false]) {
      const sent = reader.waitForRequest("**/rpc/staffHub/act");
      await theirs.click();
      await sent;
      await expect(mine).toBeVisible();
      const next = refuse ? 77 : 78;
      await post(words(next));
      await expect(row(next)).toBeAttached();
      await expect(mine).toBeVisible();
      decide(refuse);
      await expect(refuse ? theirs : mine).toBeVisible();
    }
    await expect
      .poll(async () => (await history()).messages.find((m) => m.id === ids.get(words(62))))
      .toMatchObject({ reactions: [{ count: 2 }] });

    // The same in the older messages, which show what changed too.
    await button(reader, "Older messages").click();
    await expect(row(35)).toBeInViewport();
    const older = await readAt(15);
    await act(17, { kind: "react", emoji: "👍", active: true });
    await act(18, { kind: "delete", reason: "Sent twice." });
    await post(words(79));
    await expect(row(17).getByRole("button", { name: "👍 · 1 reaction" })).toBeAttached();
    await expect(row(18)).toHaveCount(0);
    await expect(row(1)).toBeAttached();
    expect(Math.abs((await place(15)) - older)).toBeLessThanOrEqual(2);

    // Back at the end, new messages are followed again. Opening it again starts at the newest.
    await button(reader, "Latest").click();
    await expect(row(79)).toBeInViewport();
    await post(words(80));
    await expect(row(80)).toBeInViewport({ ratio: 1 });
    await open(reader, `/staff-hub?topic=${topicId}`);
    await expect(row(80)).toBeInViewport({ ratio: 1 });
  });

for (const phone of [false, true])
  test(`messages someone hasn't had on the page stay unread, and what they did last is what shows, ${phone ? "on phones" : "on computers"} (issue 989)`, async ({
    as,
  }) => {
    const words = (n: number) => `Unread ${phone ? "phone" : "computer"} ${n}.`;
    const office = await as("staff-office", { phone });
    await open(office, "/staff-hub");
    const third = phone ? "staff-assistant" : "staff-science";
    const { post, history, act, openRead } = await longChat(office, third, words, 45);
    const reader = await as("staff-principal", { phone });
    await openRead(reader);
    const { rows, row, place, readAt } = messageList(reader, words);
    const unread = async () => (await history({}, reader)).topic.unread;
    /** The reader's next page is on its way until the returned function lets it through. */
    const holdHistory = async () => {
      let release = () => {};
      const school = new Promise<void>((resolve) => {
        release = resolve;
      });
      await reader.route("**/rpc/staffHub/history", async (route) => {
        await school;
        // A newer load may have replaced this one.
        await route.continue().catch(() => undefined);
      });
      return async () => {
        release();
        await reader.unroute("**/rpc/staffHub/history");
      };
    };

    // Taking a reaction back, while the first answer is still on its way.
    await act(43, { kind: "react", emoji: "👍", active: true });
    const theirs = row(43).getByRole("button", { name: "👍 · 1 reaction" });
    const both = row(43).getByRole("button", { name: "👍 · 2 reactions" });
    let answerFirst = () => {};
    const late = new Promise<void>((resolve) => {
      answerFirst = resolve;
    });
    await reader.route(
      "**/rpc/staffHub/act",
      async (route) => {
        const response = await route.fetch();
        await late;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    const sent = reader.waitForRequest("**/rpc/staffHub/act");
    await theirs.click();
    await sent;
    await expect(both).toBeVisible();
    const removed = reader.waitForResponse("**/rpc/staffHub/act");
    await both.click();
    await removed;
    await post(words(46));
    await expect(row(46)).toBeInViewport();
    await expect(theirs).toBeVisible();
    // The first answer comes last. Nothing it does may show, also before the next page is here.
    const next = await holdHistory();
    const answered = reader.waitForResponse("**/rpc/staffHub/act");
    answerFirst();
    await answered;
    await reader.evaluate(() => new Promise((done) => setTimeout(done, 300)));
    await expect(theirs).toBeVisible();
    await next();

    // Scrolling back up while a page is on its way keeps the messages gone back to.
    await readAt(20);
    for (let n = 47; n <= 68; n += 1) await post(words(n));
    await expect(row(68)).toBeAttached();
    await button(reader, "Latest").click();
    await expect(row(68)).toBeInViewport();
    await expect.poll(unread).toBe(0);
    let release = await holdHistory();
    const asked = reader.waitForRequest("**/rpc/staffHub/history");
    await post(words(69));
    await asked;
    const back = await readAt(12);
    await release();
    await expect(row(69)).toBeAttached();
    await expect(row(12)).toBeAttached();
    expect(Math.abs((await place(12)) - back)).toBeLessThanOrEqual(2);

    // At the end, each new message is followed and read.
    await button(reader, "Latest").click();
    await post(words(70));
    await expect(row(70)).toBeInViewport({ ratio: 1 });
    await expect.poll(unread).toBe(0);

    // More arrive at once than one page holds, as after a lost connection: the first of them shows
    // next, and the rest stay unread.
    release = await holdHistory();
    for (let n = 71; n <= 129; n += 1) await post(words(n));
    await release();
    await expect(row(71)).toBeAttached();
    await expect(row(70)).toBeInViewport();
    await expect(row(129)).toHaveCount(0);
    // Longer than the page waits before it says something is read.
    await reader.evaluate(() => new Promise((done) => setTimeout(done, 1000)));
    expect(await unread()).toBeGreaterThan(40);

    // On to the last page. It stays as short as it is until more is written, then follows.
    await button(reader, "Newer messages").click();
    await expect(row(129)).toBeAttached();
    const short = await rows.count();
    expect(short).toBeLessThan(40);
    await row(129).evaluate((el) => el.scrollIntoView({ block: "end" }));
    await reader
      .getByRole("region", { name: "History" })
      .evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect.poll(unread).toBe(0);
    const reacted = z.object({ id: z.string() }).parse((await history()).messages.at(-1));
    await call(office, "act", {
      messageId: reacted.id,
      action: { kind: "react", emoji: "👍", active: true },
    });
    await expect(row(129).getByRole("button", { name: "👍 · 1 reaction" })).toBeVisible();
    await expect(rows).toHaveCount(short);
    await post(words(130));
    await expect(row(130)).toBeInViewport({ ratio: 1 });
    await expect.poll(unread).toBe(0);
  });

test("a conversation merged or split while someone has it open shows what they haven't read, and Latest always goes to the end (issue 989)", async ({
  as,
}) => {
  const principal = await as("staff-principal");
  await open(principal, "/staff-hub");
  const reader = await as("staff-math", { refused: 400 });
  await open(reader, "/staff-hub");
  const name = "Journey 989 shelves";
  const { id: channelId } = z.object({ id: z.string() }).parse(
    await call(principal, "channel", {
      kind: "create",
      name,
      mode: "managed",
      members: ["staff-principal", "staff-math"],
      settings: {
        purpose: "",
        history: "all",
        since: null,
        start: "members",
        reply: "members",
        archived: false,
        idleDays: 0,
      },
    }),
  );
  const Directory = z.object({
    channels: z.array(z.object({ id: z.string(), audience: z.string() })),
  });
  const history = async (topicId: string, page = principal) =>
    HistoryPage.parse(await call(page, "history", { topicId }));
  /** A topic someone starts in the channel, and how to write more in it. */
  const start = async (page: Page, senderId: string, body: string) => {
    const audience = Directory.parse(await call(page, "directory", {})).channels.find(
      (channel) => channel.id === channelId,
    )?.audience;
    const title = body;
    const target = { kind: "channel", channelId, title, audience };
    const { topicId } = await send(page, senderId, target, body);
    const topic = { kind: "topic", topicId, audience: (await history(topicId)).topic.audience };
    return { topicId, post: (text: string) => send(principal, "staff-principal", topic, text) };
  };
  const organise = (topicId: string, action: object) =>
    call(principal, "organise", { topicId, action });
  const said = (text: string) => reader.getByRole("article").filter({ hasText: text });
  const openRead = async (topicId: string) => {
    const through = (await history(topicId)).messages.at(-1)?.seq;
    await call(reader, "state", { topicId, action: { kind: "read", through } });
    await open(reader, `/staff-hub?topic=${topicId}`);
  };

  // An unread reply, older than everything on the page, arrives by a merge.
  for (const total of [2, 45]) {
    const reply = `Reply before ${total}.`;
    const asked = await start(reader, "staff-math", `Question before ${total}.`);
    await asked.post(reply);
    const words = (n: number) => `Shelf ${total}, note ${n}.`;
    const { topicId, post } = await start(principal, "staff-principal", words(1));
    for (let n = 2; n <= total; n += 1) await post(words(n));
    await openRead(topicId);
    await expect(said(words(total))).toBeInViewport();
    await organise(asked.topicId, { kind: "merge", into: topicId });
    await expect(said(reply)).toBeInViewport();
    if (total < 40) continue;

    // Older messages and back, then more than a page at once. Latest goes past them, to the end.
    await openRead(topicId);
    await expect(said(words(total))).toBeInViewport();
    await button(reader, "Older messages").click();
    await expect(said(reply)).toBeAttached();
    await button(reader, "Latest").click();
    await expect(said(words(total))).toBeInViewport();
    let release = () => {};
    const school = new Promise<void>((resolve) => {
      release = resolve;
    });
    await reader.route("**/rpc/staffHub/history", async (route) => {
      await school;
      await route.continue().catch(() => undefined);
    });
    for (let n = total + 1; n <= total + 59; n += 1) await post(words(n));
    release();
    await reader.unroute("**/rpc/staffHub/history");
    await expect(said(words(total + 1))).toBeInViewport();

    // Latest can't load, and they read on: a later load leaves them there. The next Latest works.
    await reader.route("**/rpc/staffHub/history", (route) => route.fulfill({ status: 400 }));
    await button(reader, "Latest").click();
    await expect(button(reader, "Try again")).toBeVisible();
    await said(words(total + 15)).evaluate((el) => el.scrollIntoView({ block: "center" }));
    await reader.unroute("**/rpc/staffHub/history");
    await post(words(total + 60));
    await expect(button(reader, "Try again")).toHaveCount(0);
    await expect(said(words(total + 15))).toBeInViewport();
    await button(reader, "Latest").click();
    await expect(said(words(total + 60))).toBeInViewport();
    await expect.poll(async () => (await history(topicId, reader)).topic.unread).toBe(0);
  }

  // Everything on the page moves to a topic of its own: what is left opens instead.
  const words = (n: number) => `Paint tin ${n}.`;
  const { topicId, post } = await start(principal, "staff-principal", words(1));
  for (let n = 2; n <= 47; n += 1) await post(words(n));
  await openRead(topicId);
  await said(words(20)).evaluate((el) => el.scrollIntoView({ block: "center" }));
  await expect(button(reader, "Latest")).toBeVisible();
  const first = (await history(topicId)).messages[0];
  expect(first?.body).toBe(words(8));
  await organise(topicId, { kind: "split", messageId: first?.id, title: "Paint tins to keep" });
  await expect(said(words(7))).toBeInViewport();
  await expect(reader.getByRole("article")).toHaveCount(7);
});

async function shareDevice(reader: Page) {
  await button(reader, "Staff Hub settings").click();
  await reader.getByRole("checkbox", { name: "Shared device mode until sign-out" }).click();
  await reader.getByRole("checkbox", { name: /Clear my saved Staff Hub drafts/ }).click();
  await button(reader, "Save").click();
  await expect(reader.getByText(/Shared device\. Send while connected/)).toBeVisible();
}

test("on a shared device, going to the first unread message keeps an unsent reply, also when nothing loads (issue 989)", async ({
  as,
}) => {
  const words = (n: number) => `Unsent ${n}.`;
  const office = await as("staff-office");
  await open(office, "/staff-hub");
  const { topicId, act } = await longChat(office, "staff-english", words, 65);
  const reader = await as("staff-english", { refused: 400 });
  await open(reader, `/staff-hub?topic=${topicId}`);
  await shareDevice(reader);

  const { rows, row, place, readAt } = messageList(reader, words);
  await expect(rows).toHaveCount(40);
  const reply = reader.getByRole("textbox", { name: /^Reply/ });
  await reply.fill("Half a reply");
  // Read a little further, so the first unread message is another one than when it opened.
  const marked = reader.waitForResponse("**/rpc/staffHub/state");
  await row(30).evaluate((el) => el.scrollIntoView({ block: "center" }));
  await marked;
  const unread = async () =>
    HistoryPage.parse(await call(reader, "history", { topicId })).topic.unread;
  await expect.poll(unread).toBeLessThan(40);
  const next = 65 - (await unread()) + 1;
  const firstUnread = async () => {
    await button(reader, "Conversation actions").click();
    await reader.getByRole("menuitem", { name: "First unread" }).click();
    await expect(row(next)).toBeInViewport();
    await expect(row(next + 4)).toBeInViewport();
    await expect(rows).toHaveCount(40);
    await expect(reply).toHaveValue("Half a reply");
    await expect(button(reader, "Conversation actions")).toBeFocused();
  };
  await act(9, { kind: "react", emoji: "👍", active: true });
  await expect(row(9).getByRole("button", { name: "👍 · 1 reaction" })).toBeAttached();
  await readAt(5);
  await firstUnread();

  // It needs nothing from the school, so it works the same when the page can't load again.
  await reader.route("**/rpc/staffHub/history", (route) => route.fulfill({ status: 400 }));
  await act(10, { kind: "react", emoji: "👍", active: true });
  await expect(button(reader, "Try again")).toBeVisible();
  await readAt(5);
  await firstUnread();
  await reader.unroute("**/rpc/staffHub/history");

  // Reading on, the reader stays there when the next load gets through.
  const at = await readAt(10);
  await act(11, { kind: "react", emoji: "👍", active: true });
  await expect(row(11).getByRole("button", { name: "👍 · 1 reaction" })).toBeAttached();
  expect(await place(10)).toBe(at);
  await expect(rows).toHaveCount(40);
  await expect(reply).toHaveValue("Half a reply");
});

test("going to a day or the first unread message on the open page never brings old messages back or takes someone from the end (issue 989)", async ({
  as,
}) => {
  const words = (n: number) => `Again ${n}.`;
  const office = await as("staff-office");
  await open(office, "/staff-hub");
  const { topicId, post, act } = await longChat(office, "staff-social", words, 30);
  const reader = await as("staff-social", { refused: 400 });
  await open(reader, `/staff-hub?topic=${topicId}`);
  const { said, row, readAt } = messageList(reader, words);
  const unread = async () =>
    HistoryPage.parse(await call(reader, "history", { topicId })).topic.unread;
  await expect(row(1)).toBeInViewport();
  await readAt(6);
  await expect.poll(unread).toBeLessThan(30);

  /** A load that a press starts is answered at once, but arrives only when let through, and later ones fail. */
  const hold = async () => {
    let state: "press" | "live" | "failing" = "press";
    let release = () => {};
    const late = new Promise<void>((resolve) => {
      release = resolve;
    });
    await reader.route("**/rpc/staffHub/history", async (route) => {
      if (state === "failing") return route.fulfill({ status: 400 });
      if (state === "live") return route.continue();
      const response = await route.fetch();
      await late;
      return route.fulfill({ response }).catch(() => undefined);
    });
    const pause = () => reader.evaluate(() => new Promise((done) => setTimeout(done, 500)));
    return {
      pressed: async () => {
        await pause();
        state = "live";
      },
      letThrough: async () => {
        state = "failing";
        release();
        await pause();
        await reader.unroute("**/rpc/staffHub/history");
      },
    };
  };
  const pick = async (name: string) => {
    await button(reader, "Conversation actions").click();
    await reader.getByRole("menuitem", { name }).click();
  };

  // "First unread", then "Latest": the later one counts.
  let held = await hold();
  await pick("First unread");
  await held.pressed();
  await button(reader, "Latest").click();
  await expect(row(30)).toBeInViewport();
  await held.letThrough();
  await expect(row(30)).toBeInViewport({ ratio: 1 });
  await expect.poll(unread).toBe(0);

  // The same day twice, and a colleague who writes, edits and deletes meanwhile.
  const day = async () => {
    await pick("Jump to date");
    await reader.locator('input[type="date"]').fill("2026-01-01");
    await button(reader, "Jump").click();
  };
  await day();
  await expect(row(1)).toBeInViewport();
  await readAt(8);
  held = await hold();
  await day();
  await held.pressed();
  await post(words(31));
  await act(3, { kind: "edit", body: "Again corrected.", editedAt: null });
  await act(4, { kind: "delete", reason: "Sent twice." });
  const shown = async () => {
    await expect(row(31)).toBeAttached();
    await expect(said("Again corrected.")).toBeAttached();
    await expect(row(4)).toHaveCount(0);
  };
  await shown();
  await held.letThrough();
  await shown();
});

for (const phone of [false, true])
  test(`on a shared device, an unsent reply stays through the pages of its conversation and goes when they leave, ${phone ? "on phones" : "on computers"} (issue 997)`, async ({
    as,
  }) => {
    const words = (n: number) => `Kept ${phone ? "phone" : "computer"} ${n}.`;
    const office = await as("staff-office");
    await open(office, "/staff-hub");
    const third = phone ? "staff-quran" : "staff-islamic";
    const { topicId, ids, history, openRead } = await longChat(office, third, words, 85);
    const { audience } = (await history()).topic;
    const passage = words(10);
    const reader = await as(third, { phone, refused: 400 });
    // The settings are in the header, which a phone puts away while a conversation is open.
    await open(reader, "/staff-hub");
    await button(reader, "Staff Hub settings").click();
    await reader.getByRole("checkbox", { name: "Shared device mode until sign-out" }).click();
    await reader.getByRole("checkbox", { name: /Clear my saved Staff Hub drafts/ }).click();
    await button(reader, "Save").click();
    await expect(reader.getByRole("dialog")).toHaveCount(0);
    await openRead(reader);
    await expect(reader.getByText(/Shared device\. Send while connected/)).toBeVisible();
    const { said, row, place, readAt } = messageList(reader, words);
    await call(office, "send", {
      clientId: crypto.randomUUID(),
      senderId: "staff-office",
      target: { kind: "topic", topicId, audience },
      body: "Is this still right?",
      files: [],
      quote: { messageId: ids.get(passage), passage, sourceEditedAt: null },
      mentions: [],
      everyone: false,
      poll: null,
      silent: false,
      scheduledAt: null,
    });
    await expect(said("Is this still right?")).toBeInViewport();
    await expect.poll(async () => (await history({}, reader)).topic.unread).toBe(0);
    const pane = reader.getByRole("region", { name: "History" });

    // A reply with everything one can hold: a quote, a photo with its caption, a mention and formatting.
    const reply = reader.getByRole("textbox", { name: /^Reply/ });
    const caption = reader.getByRole("textbox", { name: "Caption or transcript for shelf.png" });
    const mention = reader.getByRole("button", { name: /^Remove mention/ });
    await reply.fill("**Half** a reply to @");
    await reader.getByRole("group").getByRole("button", { name: "Dina Kamal" }).click();
    await button(reader, "More sending options").click();
    await button(reader, "Format text").click();
    await reader.locator('input[capture="environment"]').setInputFiles({
      name: "shelf.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      ),
    });
    await caption.fill("The empty shelf");
    await row(80)
      .getByRole("button", { name: /^Message actions/ })
      .click();
    await reader.getByRole("menuitem", { name: "Quote selection" }).click();
    const text = "**Half** a reply to @Dina Kamal ";
    const kept = async () => {
      await expect(reply).toHaveValue(text);
      await expect(caption).toHaveValue("The empty shelf");
      await expect(mention).toHaveCount(1);
      await expect(button(reader, "Remove quote")).toHaveCount(1);
      await expect(button(reader, "Bold")).toHaveCount(1);
    };
    await kept();

    // Back through the older pages and forward again. The pressed button goes, so the messages take the focus.
    await button(reader, "Older messages").click();
    await expect(row(45)).toBeInViewport();
    await kept();
    await expect(pane).toBeFocused();
    await button(reader, "Newer messages").press("Enter");
    await expect(row(47)).toBeInViewport();
    await kept();
    await expect(pane).toBeFocused();
    await button(reader, "Older messages").click();
    await expect(row(45)).toBeInViewport();
    await button(reader, "Latest").click();
    await expect(said("Is this still right?")).toBeInViewport();
    await expect(button(reader, "Latest")).toHaveCount(0);
    await kept();
    await expect(pane).toBeFocused();

    // A day, from a dialog that gives the focus back to its menu.
    await button(reader, "Conversation actions").click();
    await reader.getByRole("menuitem", { name: "Jump to date" }).click();
    await reader.locator('input[type="date"]').fill("2026-01-01");
    await button(reader, "Jump").click();
    await expect(row(1)).toBeInViewport();
    await kept();
    await expect(button(reader, "Conversation actions")).toBeFocused();
    await button(reader, "Latest").click();
    await expect(said("Is this still right?")).toBeInViewport();

    // To the quoted message, back to the reply, and there again but on to the newest.
    const toQuote = async () => {
      await button(reader, "Jump to quote").click();
      await expect(row(10)).toBeInViewport();
      await kept();
      await expect(pane).toBeFocused();
    };
    for (const back of ["Back to reply", "Latest"]) {
      await toQuote();
      await button(reader, back).click();
      await expect(said("Is this still right?")).toBeInViewport();
      await kept();
      await expect(pane).toBeFocused();
    }

    // A linked message they may not open shows nothing, and Back has the reply.
    const loads = "**/rpc/staffHub/history";
    await reader.route(loads, (route) => route.fulfill({ status: 403 }));
    await button(reader, "Jump to quote").click();
    await expect(reader.getByText(/^This conversation is unavailable/)).toBeVisible();
    await expect(reply).toBeHidden();
    await expect(button(reader, "Back")).toBeFocused();
    await reader.unroute(loads);
    await button(reader, "Back").click();
    await expect(said("Is this still right?")).toBeInViewport();
    await kept();
    await expect(pane).toBeFocused();

    await button(reader, "Latest").click();
    await expect(button(reader, "Back to reply")).toHaveCount(0);
    await expect(row(47)).toBeAttached();

    // A page that doesn't load, then loads, and one asked for without a connection.
    await reader.route(loads, (route) => route.fulfill({ status: 400 }));
    await button(reader, "Older messages").click();
    await expect(button(reader, "Try again")).toBeVisible();
    await kept();
    await expect(pane).toBeFocused();
    await reader.unroute(loads);
    await button(reader, "Try again").click();
    await expect(row(45)).toBeInViewport();
    await kept();
    await expect(pane).toBeFocused();
    await reader.evaluate(() => void window.dispatchEvent(new Event("offline")));
    await button(reader, "Older messages").click();
    await expect(row(45)).toHaveCount(0);
    await kept();
    await reader.evaluate(() => void window.dispatchEvent(new Event("online")));
    await expect(row(5)).toBeInViewport();
    await kept();
    const saved = () => reader.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
    expect(await saved()).not.toContain("a reply to");

    // The receipt for a reply comes while they read an older page: it leaves them there.
    let release = () => {};
    const school = new Promise<void>((resolve) => {
      release = resolve;
    });
    await reader.route("**/rpc/staffHub/send", async (route) => {
      await school;
      await route.continue();
    });
    await button(reader, "Latest").click();
    await expect(said("Is this still right?")).toBeInViewport();
    await button(reader, "Send").click();
    await expect(said("Sending…")).toBeVisible();
    await button(reader, "Older messages").click();
    await expect(row(46)).toBeInViewport();
    const at = await readAt(27);
    release();
    await expect(reply).toHaveValue("");
    await expect(caption).toHaveCount(0);
    await expect(row(46)).toBeAttached();
    expect(Math.abs((await place(27)) - at)).toBeLessThanOrEqual(2);
    await expect(pane).toBeFocused();

    // Leaving the conversation is where an unsent reply ends.
    await reply.fill("Half of another");
    await button(reader, "Back").click();
    await expect(reply).toHaveCount(0);
    await reader.goBack();
    await expect(said("Half a reply to")).toBeInViewport();
    await expect(reply).toHaveValue("");
    expect(await saved()).not.toContain("Half of another");
  });

test("on a shared device, an unsent reply ends when they are taken out of the channel, also at a linked message (issue 997)", async ({
  as,
}) => {
  const principal = await as("staff-principal");
  await open(principal, "/staff-hub");
  const reader = await as("staff-math", { refused: 404 });
  const both = ["staff-principal", "staff-math"];
  const { id: channelId } = z.object({ id: z.string() }).parse(
    await call(principal, "channel", {
      kind: "create",
      name: "Journey 997 keys",
      mode: "managed",
      members: both,
      settings: {
        purpose: "",
        history: "all",
        since: null,
        start: "members",
        reply: "members",
        archived: false,
        idleDays: 0,
      },
    }),
  );
  const audience = async () =>
    z
      .object({ channels: z.array(z.object({ id: z.string(), audience: z.string() })) })
      .parse(await call(principal, "directory", {}))
      .channels.find((channel) => channel.id === channelId)?.audience;
  const members = async (people: string[]) =>
    call(principal, "channel", {
      kind: "members",
      channelId,
      members: people,
      audience: await audience(),
      discloseHistory: true,
    });

  const title = "Who has the hall key?";
  const { topicId } = await send(
    principal,
    "staff-principal",
    { kind: "channel", channelId, title, audience: await audience() },
    title,
  );
  const history = async () => HistoryPage.parse(await call(principal, "history", { topicId }));
  const { topic, messages } = await history();
  await call(principal, "send", {
    clientId: crypto.randomUUID(),
    senderId: "staff-principal",
    target: { kind: "topic", topicId, audience: topic.audience },
    body: "Still looking.",
    files: [],
    quote: { messageId: messages[0]?.id, passage: title, sourceEditedAt: null },
    mentions: [],
    everyone: false,
    poll: null,
    silent: false,
    scheduledAt: null,
  });

  const reply = reader.getByRole("textbox", { name: /^Reply/ });
  const closed = reader.getByText(/^This conversation is unavailable/);
  const toQuote = button(reader, "Jump to quote");
  const back = button(reader, "Back to reply");
  const loads = "**/rpc/staffHub/history";
  const text = "Half a reply about the key";
  await open(reader, `/staff-hub?topic=${topicId}`);
  await shareDevice(reader);
  const steps = [
    "linked message",
    "linked message, then Back",
    "refused link, then Back",
    "refused link, then Back once taken out",
  ];
  for (const where of steps) {
    await test.step(where, async () => {
      await open(reader, `/staff-hub?topic=${topicId}`);
      await reply.fill(text);
      const refused = where.startsWith("refused");
      const takenOutFirst = where.endsWith("once taken out");
      if (refused) {
        await reader.route(loads, (route) => route.fulfill({ status: 403 }));
        await toQuote.click();
        await expect(closed).toBeVisible();
        await reader.unroute(loads);
        if (!takenOutFirst) await button(reader, "Back").click();
      } else {
        // The same linked message opened again.
        await toQuote.click();
        await expect(back).toBeVisible();
        await button(reader, "Latest").click();
        await expect(back).toHaveCount(0);
        await toQuote.click();
        await expect(back).toBeVisible();
      }
      if (!takenOutFirst) await expect(reply).toHaveValue(text);
      await members(["staff-principal"]);
      await expect(closed).toBeVisible();
      if (takenOutFirst || where === "linked message, then Back") {
        const asked = reader.waitForResponse(loads);
        await button(reader, "Back").click();
        await asked;
        await expect(closed).toBeVisible();
      }
      await expect(reply).toHaveCount(0);
      await members(both);
      // Without a new page load, which would empty the box anyway.
      await reader.evaluate(() => void window.dispatchEvent(new Event("visibilitychange")));
      await expect(reply).toHaveValue("");
    });
  }
});

for (const phone of [false, true])
  test(`a teacher picks who first, then writes, ${phone ? "on phones" : "on computers"} (issue 750)`, async ({
    as,
  }) => {
    const size = phone ? "phone" : "computer";
    const teacher = await as("staff-homeroom-1", { phone });
    await open(teacher, "/staff-hub");
    const dialog = teacher.getByRole("dialog", { name: "New message" });
    const who = dialog.getByRole("combobox", { name: "Who?" });
    const message = dialog.getByRole("textbox", { name: "Message", exact: true });
    const channels = dialog.getByRole("group", { name: "Channels · the whole group sees it" });
    const people = dialog.getByRole("group", { name: "People · only they see it" });
    const start = button(teacher, "New message").first();
    const text = `Who ${size}: where do the visitors park?`;

    await start.click();
    await expect(who).toBeFocused();
    await expect(channels.getByRole("option", { name: /All staff.*\d+ people/ })).toBeVisible();
    await expect(people.getByRole("option").first()).toBeVisible();
    // # and @ narrow it to one kind, and typing filters both.
    await teacher.keyboard.type("#");
    await expect(people).toHaveCount(0);
    await expect(channels.getByRole("option").first()).toBeVisible();
    await who.fill("@");
    await expect(channels).toHaveCount(0);
    await expect(people.getByRole("option").first()).toBeVisible();
    await who.fill("nobody at all");
    await expect(dialog.getByRole("option")).toHaveCount(0);
    await expect(dialog.getByText("No matches. Try a different name.")).toBeVisible();

    // Arrow keys and Enter pick, and the cursor moves on to the message.
    await who.fill("#all staff");
    await expect(channels.getByRole("option")).toHaveCount(1);
    await teacher.keyboard.press("Enter");
    await expect(message).toBeFocused();
    await expect(dialog.getByText(/^All \d+ people in All staff will see this\.$/)).toBeVisible();
    await teacher.keyboard.type(text);

    // Someone else instead: what was typed goes along, and doesn't stay behind.
    await button(teacher, "Change recipients").click();
    await expect(who).toBeFocused();
    await who.fill("@k");
    const second = people.getByRole("option").nth(1);
    const name = await second.locator("bdi").innerText();
    await teacher.keyboard.press("ArrowDown");
    await teacher.keyboard.press("Enter");
    await expect(dialog.getByText(`Only ${name} will see this.`)).toBeVisible();
    await expect(message).toHaveValue(text);
    await expect(message).toBeFocused();
    await button(teacher, "Change recipients").click();
    await who.fill("#all staff");
    await teacher.keyboard.press("Enter");
    await expect(message).toHaveValue(text);

    // An older unsent message waits at the next place: neither is lost until the writer picks one.
    await teacher.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(start).toBeFocused();
    const older = `Who ${size}: an older draft.`;
    await start.click();
    await who.fill("@Dina Kamal");
    await teacher.keyboard.press("Enter");
    await message.fill(older);
    await button(teacher, "Change recipients").click();
    await who.fill("#all staff");
    await teacher.keyboard.press("Enter");
    await expect(message).toHaveValue(older);
    await expect(dialog.getByText(/^You already had an unsent message here/)).toBeVisible();
    await button(teacher, "Use the other version").click();
    await expect(message).toHaveValue(text);

    // Several people: one private chat with all of them, and never a channel in it.
    await button(teacher, "Change recipients").click();
    await dialog.getByRole("checkbox", { name: "Write to several people" }).click();
    await expect(channels).toHaveCount(0);
    await expect(dialog.getByText(/can’t go to both people and a channel/)).toBeVisible();
    for (const person of ["Dina Kamal", "Sara Mansour"]) {
      await who.fill(person);
      await people.getByRole("option", { name: new RegExp(person) }).click();
      await expect(dialog.getByRole("button", { name: new RegExp(person) })).toBeVisible();
      await expect(who).toHaveValue("");
      await expect(who).toBeFocused();
    }
    await dialog.getByRole("button", { name: "Continue" }).click();
    await expect(dialog.getByText("Only Dina Kamal and Sara Mansour will see this.")).toBeVisible();
    // Dina's older draft is hers alone: the group starts with what was just typed.
    await expect(message).toHaveValue(text);
    await dialog.getByRole("button", { name: "Send", exact: true }).click();
    await expect(teacher.getByRole("article").filter({ hasText: text })).toBeVisible();
    const link = new URL(teacher.url()).search;

    // Both read it in the same conversation.
    for (const id of ["staff-office", "staff-math"]) {
      const reader = await as(id, { phone });
      await open(reader, "/staff-hub" + link);
      await expect(reader.getByRole("article").filter({ hasText: text })).toBeVisible();
    }

    // Inside a channel the channel is filled in already.
    await open(teacher, "/staff-hub?channel=demo-math");
    await start.click();
    await expect(message).toBeFocused();
    await expect(dialog.getByText(/people in .* will see this\.$/)).toBeVisible();
  });

test("a poll for one colleague never opens to everyone when the message goes to someone else (issue 750)", async ({
  as,
}) => {
  const teacher = await as("staff-homeroom-1");
  await open(teacher, "/staff-hub?channel=staff");
  await button(teacher, "New topic").click();
  const dialog = teacher.getByRole("dialog", { name: "New message" });
  await dialog.getByRole("button", { name: "Create a poll" }).click();
  const poll = teacher.getByRole("dialog", { name: "Create a poll" });
  await poll.getByRole("textbox", { name: "Question" }).fill("Which day suits you?");
  await poll.getByRole("textbox", { name: "Option 1" }).fill("Sunday");
  await poll.getByRole("textbox", { name: "Option 2" }).fill("Monday");
  await poll.getByRole("checkbox", { name: "Anonymous results" }).click();
  await poll.getByRole("checkbox", { name: "Limit who can vote" }).click();
  await poll.getByRole("searchbox", { name: "Find a colleague" }).fill("Sara Mansour");
  await poll.getByRole("button", { name: /Sara Mansour/ }).click();
  await poll.getByRole("button", { name: "Add poll" }).click();
  const sendNow = dialog.getByRole("button", { name: "Send", exact: true });
  await expect(sendNow).toBeEnabled();

  await button(teacher, "Change recipients").click();
  await dialog.getByRole("combobox", { name: "Who?" }).fill("@Dina Kamal");
  await teacher.keyboard.press("Enter");
  const warning = dialog.getByText(/^Some people who can vote won’t see this message/);
  await expect(warning).toBeVisible();
  await expect(sendNow).toBeDisabled();
  await dialog.getByRole("button", { name: "Edit poll" }).click();
  const edit = teacher.getByRole("dialog", { name: "Edit poll" });
  await edit.getByRole("checkbox", { name: "Limit who can vote" }).click();
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(warning).toHaveCount(0);
  await expect(sendNow).toBeEnabled();
});

test("a new staff message says when something fails to load, and keeps what was typed (issue 750)", async ({
  as,
}) => {
  const title = "Who fails: the gym key";
  const teacher = await as("staff-homeroom-1", { refused: 500 });
  await open(teacher, "/staff-hub?channel=staff");
  await button(teacher, "New topic").click();
  const dialog = teacher.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Message" }).fill(title);
  await dialog.getByRole("button", { name: "Send", exact: true }).click();
  await expect(teacher.getByRole("article").filter({ hasText: title })).toBeVisible();

  let failing = true;
  const fail = (path: string) =>
    teacher.route(path, (route) => (failing ? route.fulfill({ status: 500 }) : route.fallback()));
  const retry = dialog.getByRole("button", { name: "Try again" });
  const focusInside = () =>
    expect.poll(() => dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
  await fail("**/rpc/staffHub/directory");
  await open(teacher, "/");
  await button(teacher, "New staff message").press("Enter");
  await expect(retry).toBeVisible();
  await focusInside();
  failing = false;
  await retry.click();
  const who = dialog.getByRole("combobox", { name: "Who?" });
  await expect(who).toBeFocused();

  // Related topics, then the related topic itself.
  await who.fill("#all staff");
  await teacher.keyboard.press("Enter");
  const message = dialog.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("Is it back?");
  await fail("**/rpc/staffHub/inbox");
  failing = true;
  await dialog.getByRole("textbox", { name: "Topic title (optional)" }).fill(title);
  await expect(retry).toBeVisible();
  await expect(message).toHaveValue("Is it back?");
  failing = false;
  await retry.click();
  const related = dialog.getByRole("button", { name: title });
  await expect(related).toBeVisible();
  failing = true;
  await related.click();
  await expect(retry).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Change recipients" })).toBeVisible();
  failing = false;
  await retry.click();
  await expect(dialog.getByRole("textbox", { name: /^Reply to All staff/ })).toHaveValue(
    "Is it back?",
  );
});
