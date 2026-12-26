import { mkdtemp, readFile, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { hubTitle } from "@school-os/contract/staff-text";
import { type HubSend, type HubTarget, type HubPoll, PersonId } from "@school-os/contract";
import { DEMO } from "@school-os/fake-data";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { z } from "zod";
import { describePostgres } from "./testing.ts";
import { FAKE_SCHOOL_NOW, serverAs, suiteDatabases } from "./test-databases.ts";

describePostgres("Staff Hub on PostgreSQL", () => {
  const dbs = suiteDatabases("staffhub");
  let app: typeof import("./app.ts").app;
  let index: typeof import("./db/index.ts");
  let clock: typeof import("./clock.ts");
  let live: typeof import("./staff-hub/live.ts");
  let access: typeof import("./access.ts");
  let deliverDue: typeof import("./staff-hub/scheduled.ts").deliverDue;
  let schoolId: string;
  const db = () => index.schoolDb(dbs.url("a"));
  const as = serverAs(() => app);
  const sara = as(DEMO.teacher).staffHub;
  const imranId = PersonId.parse("staff-science");
  const imran = as(imranId).staffHub;
  const head = as(DEMO.principal).staffHub;
  const outside = as(DEMO.homeroomTeacher).staffHub;
  const send = (
    senderId: PersonId,
    target: HubTarget,
    body: string,
    extra: Partial<HubSend> = {},
  ): HubSend => ({
    clientId: crypto.randomUUID(),
    senderId,
    target,
    body,
    files: [],
    poll: null,
    quote: null,
    mentions: [],
    everyone: false,
    silent: false,
    scheduledAt: null,
    ...extra,
  });
  const grade = async (): Promise<HubTarget> => {
    const ch = (await sara.directory()).channels.find((c) => c.id === "group:demo-grade-six")!;
    return { kind: "channel", channelId: ch.id, title: "", audience: ch.audience };
  };
  const reply = async (topicId: string): Promise<HubTarget> => ({
    kind: "topic",
    topicId,
    audience: (await sara.history({ topicId })).topic.audience,
  });
  const refused = (p: Promise<unknown>, code = "FORBIDDEN") =>
    expect(p).rejects.toMatchObject({ code });
  beforeAll(async () => {
    process.env["CONTROL_DATABASE_URL"] = dbs.url("control");
    clock = await import("./clock.ts");
    clock.setNow(FAKE_SCHOOL_NOW);
    index = await import("./db/index.ts");
    ({ app } = await import("./app.ts"));
    live = await import("./staff-hub/live.ts");
    access = await import("./access.ts");
    ({ deliverDue } = await import("./staff-hub/scheduled.ts"));
    const { seed } = await import("./db/seed.ts");
    schoolId = (await seed({ databaseUrl: dbs.url("a") })).school.id;
  }, 120_000);
  afterAll(async () => {
    await index.closeAll();
    await dbs.drop();
  }, 60000);
  it("starts with channels for each role and things waiting for the teacher (issue 754)", async () => {
    const unread = (await sara.inbox({ filter: "unread" })).topics;
    expect(Object.fromEntries(unread.map((t) => [t.id, t.unread]))).toEqual({
      "demo-chat-elif": 1,
      "demo-math-january": 2,
      "demo-tests-six": 1,
    });
    expect(
      (await sara.activity({ filter: "mentions" })).items.map((i) => i.message.topicId),
    ).toEqual(["demo-tests-six"]);
    const decided = (await sara.inbox({ filter: "resolved" })).topics;
    expect(decided.find((t) => t.id === "demo-projector")?.summary).toContain("HDMI cable");
    const joined = async (id: PersonId) =>
      (await as(id).staffHub.directory()).channels
        .filter((ch) => ch.joined)
        .map((ch) => ch.name || ch.kind)
        .toSorted();
    expect({
      teacher: await joined(DEMO.teacher),
      homeroom: await joined(DEMO.homeroomTeacher),
      teacherParent: await joined(DEMO.teacherParent),
      principal: await joined(DEMO.principal),
      office: await joined(DEMO.office),
      billing: await joined(DEMO.billing),
      assistant: await joined(DEMO.assistant),
    }).toEqual({
      teacher: ["Events", "Facilities", "Grade 6 team", "Math", "staff"],
      homeroom: ["Events", "Facilities", "Math", "staff"],
      teacherParent: ["Events", "Math", "staff"],
      principal: ["Events", "Facilities", "Front office", "Math", "staff"],
      office: ["Events", "Facilities", "Front office", "staff"],
      billing: ["Facilities", "Front office", "staff"],
      assistant: ["Events", "staff"],
    });
    const rows = await db().select().from(index.schoolSchema.hubMessage);
    expect(rows.filter((m) => m.sentAt > new Date(FAKE_SCHOOL_NOW).toISOString())).toEqual([]);
  });

  it("keeps a mention or direct message in Needs you until a reply or No reply needed (issue 748)", async () => {
    const needs = async () => (await sara.front()).items;
    const row = async (topicId: string) => (await needs()).find((i) => i.topicId === topicId);
    const grade6 = await grade();
    const mention = await imran.send(
      send(imranId, grade6, "Sara, can you take the gate?", { mentions: [DEMO.teacher] }),
    );
    const direct = await imran.send(
      send(imranId, { kind: "direct", recipients: [DEMO.teacher] }, "Do you have a spare key?"),
    );
    const own = await sara.send(send(DEMO.teacher, grade6, "Who has the projector?"));
    const answered = await imran.send(send(imranId, await reply(own.topicId!), "It is in room 4."));
    expect((await row(mention.topicId!))?.kind).toBe("mention");
    expect((await row(direct.topicId!))?.kind).toBe("direct");
    expect((await row(own.topicId!))?.kind).toBe("reply");
    const counted = (await sara.front()).channels.find(
      (c) => c.channelId === "group:demo-grade-six",
    );
    expect(counted?.unread).toBeGreaterThanOrEqual(2);

    // Reading clears a reply to her own conversation, never a mention or a direct message.
    for (const sent of [mention, direct, answered]) {
      const seq = (await sara.history({ topicId: sent.topicId! })).messages.at(-1)!.seq;
      await sara.state({ topicId: sent.topicId!, action: { kind: "read", through: seq } });
    }
    expect(await row(own.topicId!)).toBeUndefined();
    expect(await row(mention.topicId!)).toBeDefined();
    expect(await row(direct.topicId!)).toBeDefined();

    const waiting = (await row(direct.topicId!))!;
    await sara.state({
      topicId: direct.topicId!,
      action: { kind: "noReply", through: waiting.seq },
    });
    expect(await row(direct.topicId!)).toBeUndefined();
    await sara.state({
      topicId: direct.topicId!,
      action: { kind: "noReply", through: waiting.doneSeq },
    });
    expect(await row(direct.topicId!)).toBeDefined();
    await sara.send(send(DEMO.teacher, await reply(direct.topicId!), "Yes, I will bring it."));
    expect(await row(direct.topicId!)).toBeUndefined();
    // A later message asks again.
    await imran.send(send(imranId, await reply(direct.topicId!), "Thank you. When?"));
    expect(await row(direct.topicId!)).toBeDefined();

    // Leaving a channel takes its words out of Needs you.
    const everyone = (await sara.directory()).channels.find((c) => c.name === "Events")!;
    await imran.channel({ kind: "join", channelId: everyone.id, join: true });
    const theirs = (await imran.directory()).channels.find((c) => c.id === everyone.id)!;
    const posted = await imran.send(
      send(
        imranId,
        { kind: "channel", channelId: everyone.id, title: "", audience: theirs.audience },
        "Sara, chairs for Friday?",
        { mentions: [DEMO.teacher] },
      ),
    );
    expect(await row(posted.topicId!)).toBeDefined();
    await sara.channel({ kind: "join", channelId: everyone.id, join: false });
    expect(await row(posted.topicId!)).toBeUndefined();
    expect((await sara.front()).channels.map((c) => c.channelId)).not.toContain(everyone.id);
    await sara.channel({ kind: "join", channelId: everyone.id, join: true });
  });

  it("keeps an unanswered mention waiting behind a later reply to your own conversation (issue 748)", async () => {
    const group = await makeGroup("Projector cover", [DEMO.teacher, imranId]);
    const own = await sara.send(send(DEMO.teacher, toChannel(group), "Projector rota"));
    const topicId = own.topicId!;
    await imran.send(
      send(imranId, await reply(topicId), "Sara, can you do Monday?", { mentions: [DEMO.teacher] }),
    );
    await imran.send(send(imranId, await reply(topicId), "I have Tuesday."));
    const seq = (await sara.history({ topicId })).messages.at(-1)!.seq;
    await sara.state({ topicId, action: { kind: "read", through: seq } });
    const row = (await sara.front()).items.find((i) => i.topicId === topicId);
    expect(row).toMatchObject({ kind: "mention", excerpt: "Sara, can you do Monday?" });
  });

  it("keeps a dismissal through a merge and a split, and hides nothing else (issue 748)", async () => {
    const group = await makeGroup("Gate cover", [DEMO.teacher, imranId]);
    const ask = async (body: string) =>
      (await imran.send(send(imranId, toChannel(group), body, { mentions: [DEMO.teacher] })))
        .topicId!;
    const row = async (topicId: string) =>
      (await sara.front()).items.find((i) => i.topicId === topicId);
    const dismiss = async (topicId: string) =>
      sara.state({
        topicId,
        action: { kind: "noReply", through: (await row(topicId))!.seq },
      });
    const merge = (from: string, into: string) =>
      head.organise({ topicId: from, action: { kind: "merge", into } });
    const plain = (await imran.send(send(imranId, toChannel(group), "Gate notes"))).topicId!;
    const done = await ask("Can you open the gate?");
    await dismiss(done);
    await merge(done, plain);
    expect(await row(plain)).toBeUndefined();

    // An older mention she never dismissed still waits after a dismissed one joins it.
    const open = await ask("Can you lock the gate?");
    const later = await ask("Can you check the gate?");
    await dismiss(later);
    await merge(later, open);
    expect(await row(open)).toBeDefined();

    await dismiss(open);
    const [, second] = (await sara.history({ topicId: open })).messages;
    const split = await head.organise({
      topicId: open,
      action: { kind: "split", messageId: second!.id, title: "Checking the gate" },
    });
    expect(await row(split.topicId)).toBeUndefined();
  });

  it("keeps an unread mention on the row when a plain reply follows it (issue 848)", async () => {
    const group = await makeGroup("Unread cover", [DEMO.teacher, imranId]);
    const topicId = (await sara.send(send(DEMO.teacher, toChannel(group), "Bus rota"))).topicId!;
    await imran.send(
      send(imranId, await reply(topicId), "Sara, the early bus?", { mentions: [DEMO.teacher] }),
    );
    await imran.send(send(imranId, await reply(topicId), "Mine is the late one."));
    const row = async () => (await sara.front()).items.find((i) => i.topicId === topicId);
    expect(await row()).toMatchObject({ kind: "mention", excerpt: "Sara, the early bus?" });
    // Set aside, the unread reply to her own conversation is what is left.
    await sara.state({ topicId, action: { kind: "noReply", through: (await row())!.seq } });
    expect(await row()).toMatchObject({ kind: "reply", excerpt: "Mine is the late one." });
  });

  it("counts a post as an answer only if it came after the mention in that conversation (issue 848)", async () => {
    const group = await makeGroup("Merge cover", [DEMO.teacher, imranId]);
    const ask = async (body: string) =>
      (await imran.send(send(imranId, toChannel(group), body, { mentions: [DEMO.teacher] })))
        .topicId!;
    const note = async (body: string) =>
      (await imran.send(send(imranId, toChannel(group), body))).topicId!;
    const row = async (topicId: string) =>
      (await sara.front()).items.find((i) => i.topicId === topicId);
    const answer = async (topicId: string, body: string) =>
      sara.send(send(DEMO.teacher, await reply(topicId), body));
    const merge = (from: string, into: string) =>
      head.organise({ topicId: from, action: { kind: "merge", into } });

    // Her post in the conversation merged into, later than the mention, is not an answer.
    const lunch = await note("Lunch notes");
    const asked = await ask("Can you cover lunch?");
    await answer(lunch, "The list is on the door.");
    await merge(asked, lunch);
    const cover = { kind: "mention", excerpt: "Can you cover lunch?" };
    expect(await row(lunch)).toMatchObject(cover);
    // Nor after a second merge.
    const second = await note("More lunch notes");
    await answer(second, "Trays are clean.");
    await merge(lunch, second);
    expect(await row(second)).toMatchObject(cover);
    // A split carries it too.
    const mentionId = (await row(second))!.messageId;
    const split = await head.organise({
      topicId: second,
      action: { kind: "split", messageId: mentionId, title: "Lunch cover" },
    });
    expect(await row(split.topicId)).toMatchObject(cover);
    // Writing after the merge answers it.
    await answer(split.topicId, "I will cover lunch.");
    expect(await row(split.topicId)).toBeUndefined();

    // A dismissed conversation joining it doesn't carry "No reply needed" past it.
    const waits = await note("Chair notes");
    const chairs = await ask("Can you stack chairs?");
    await answer(waits, "Which chairs?");
    await merge(chairs, waits);
    const later = await ask("Can you fold the tables?");
    await sara.state({
      topicId: later,
      action: { kind: "noReply", through: (await row(later))!.seq },
    });
    await merge(later, waits);
    expect(await row(waits)).toBeDefined();
    await sara.state({
      topicId: waits,
      action: { kind: "noReply", through: (await row(waits))!.seq },
    });

    // The mention in the conversation merged into, her post in the one merged.
    const kept = await ask("Can you count the trays?");
    const from = await note("Tray notes");
    await answer(from, "Noted.");
    await merge(from, kept);
    expect(await row(kept)).toMatchObject({ excerpt: "Can you count the trays?" });

    // Answered in its own conversation before the merge stays answered.
    const done = await ask("Can you lock up?");
    await answer(done, "Yes.");
    const into = await note("Lock notes");
    await merge(done, into);
    expect(await row(into)).toBeUndefined();
  });

  it("keeps an unread reply to your conversation waiting through a split or merge (issue 848)", async () => {
    const group = await makeGroup("Reply cover", [DEMO.teacher, imranId]);
    const mine = async (body: string) =>
      (await sara.send(send(DEMO.teacher, toChannel(group), body))).topicId!;
    const theirs = async (body: string) =>
      (await imran.send(send(imranId, toChannel(group), body))).topicId!;
    const say = async (topicId: string, body: string) =>
      imran.send(send(imranId, await reply(topicId), body));
    const row = async (topicId: string) =>
      (await sara.front()).items.find((i) => i.topicId === topicId);
    const read = async (topicId: string) => {
      const through = (await sara.history({ topicId })).messages.at(-1)!.seq;
      await sara.state({ topicId, action: { kind: "read", through } });
    };
    const merge = (from: string, into: string) =>
      head.organise({ topicId: from, action: { kind: "merge", into } });
    const splitLast = async (topicId: string) => {
      const messageId = (await sara.history({ topicId })).messages.at(-1)!.id;
      const action = { kind: "split" as const, messageId, title: "Split off" };
      return (await head.organise({ topicId, action })).topicId;
    };

    // Split: the moderator starts the new conversation, the reply is still hers to read.
    const rota = await mine("Rota");
    await say(rota, "Read already.");
    await read(rota);
    await say(rota, "Unread reply.");
    const moved = await splitLast(rota);
    expect(await row(moved)).toMatchObject({ excerpt: "Unread reply." });
    expect(await row(rota)).toBeUndefined();
    await read(moved);
    expect(await row(moved)).toBeUndefined();

    // A read reply does not come back.
    const bells = await mine("Bells");
    await say(bells, "Seen.");
    await read(bells);
    expect(await row(await splitLast(bells))).toBeUndefined();

    // Merge into someone else's conversation, read further than the reply that moves in.
    const keys = await mine("Keys");
    await say(keys, "Unread keys.");
    const other = await theirs("Other notes");
    await read(other);
    await merge(keys, other);
    expect(await row(other)).toMatchObject({ excerpt: "Unread keys." });
    // And through a second merge, past a "No reply needed" there.
    const last = await theirs("Last notes");
    await say(last, "Newer note.");
    const through = (await sara.history({ topicId: last })).messages.at(-1)!.seq;
    await sara.state({ topicId: last, action: { kind: "noReply", through } });
    await read(last);
    await merge(other, last);
    expect(await row(last)).toMatchObject({ excerpt: "Unread keys." });
    await read(last);
    expect(await row(last)).toBeUndefined();

    // Muted stays quiet.
    const quiet = await mine("Quiet");
    await say(quiet, "Muted reply.");
    await sara.state({ topicId: quiet, action: { kind: "mute", active: true } });
    expect(await row(await splitLast(quiet))).toBeUndefined();
    const hushed = await mine("Hushed");
    await say(hushed, "Muted reply.");
    await sara.state({ topicId: hushed, action: { kind: "mute", active: true } });
    const host = await theirs("Host");
    await merge(hushed, host);
    expect(await row(host)).toBeUndefined();

    // Read before the merge stays read.
    const done = await mine("Done");
    await say(done, "Seen too.");
    await read(done);
    const into = await theirs("Into");
    await merge(done, into);
    expect(await row(into)).toBeUndefined();
  });

  /** Conversations in a new channel that Sara and Imran share, to merge and split (issue 866). */
  const carriedSetup = async (name: string) => {
    const group = await makeGroup(name, [DEMO.teacher, imranId]);
    const say = async (topicId: string, body: string, mentions: PersonId[] = []) =>
      imran.send(send(imranId, await reply(topicId), body, { mentions }));
    const items = async () => (await sara.front()).items;
    const row = async (topicId: string) => (await items()).find((i) => i.topicId === topicId);
    const last = async (topicId: string) => (await sara.history({ topicId })).messages.at(-1)!;
    return {
      say,
      items,
      row,
      mine: async (body: string) =>
        (await sara.send(send(DEMO.teacher, toChannel(group), body))).topicId!,
      theirs: async (body: string, mentions: PersonId[] = []) =>
        (await imran.send(send(imranId, toChannel(group), body, { mentions }))).topicId!,
      read: async (topicId: string) =>
        sara.state({ topicId, action: { kind: "read", through: (await last(topicId)).seq } }),
      dismiss: async (topicId: string) =>
        sara.state({
          topicId,
          action: { kind: "noReply", through: (await row(topicId))!.seq },
        }),
      mute: async (topicId: string, active: boolean) =>
        sara.state({ topicId, action: { kind: "mute", active } }),
      merge: (from: string, into: string) =>
        head.organise({ topicId: from, action: { kind: "merge", into } }),
      splitLast: async (topicId: string) => {
        const action = {
          kind: "split" as const,
          messageId: (await last(topicId)).id,
          title: "Split off",
        };
        return (await head.organise({ topicId, action })).topicId;
      },
    };
  };

  it("keeps a dismissed mention dismissed through a merge that carries a reply (issue 866)", async () => {
    const c = await carriedSetup("Dismiss cover");
    const keys = await c.mine("Keys");
    await c.say(keys, "Unread keys.");
    const other = await c.theirs("Can you lock up?", [DEMO.teacher]);
    await c.dismiss(other);
    await c.merge(keys, other);
    expect(await c.row(other)).toMatchObject({ kind: "reply", excerpt: "Unread keys." });
    await c.say(other, "And the windows?", [DEMO.teacher]);
    expect(await c.row(other)).toMatchObject({ kind: "mention", excerpt: "And the windows?" });
    await c.dismiss(other);
    expect(await c.row(other)).toMatchObject({ kind: "reply", excerpt: "Unread keys." });
    await c.read(other);
    expect(await c.row(other)).toBeUndefined();
  });

  it("shows the newest reply while a carried one is unread (issue 866)", async () => {
    const c = await carriedSetup("Newest cover");
    const newest = async (topicId: string, body: string) => {
      expect((await c.items())[0]).toMatchObject({ topicId, excerpt: body });
    };
    // Carried into someone else's conversation.
    const keys = await c.mine("Keys");
    await c.say(keys, "Unread keys.");
    const other = await c.theirs("Other notes");
    await c.read(other);
    await c.merge(keys, other);
    await c.theirs("Elsewhere", [DEMO.teacher]);
    await c.say(other, "Found them.");
    await newest(other, "Found them.");
    // Split off into the moderator's conversation.
    const rota = await c.mine("Rota");
    await c.say(rota, "Unread rota.");
    const moved = await c.splitLast(rota);
    await c.say(moved, "Rota changed.");
    await newest(moved, "Rota changed.");
    await c.read(moved);
    expect(await c.row(moved)).toBeUndefined();
    await c.say(moved, "After reading.");
    expect(await c.row(moved)).toBeUndefined();
    // Both hers: what she had read in the one merged into never takes the row.
    const bells = await c.mine("Bells");
    await c.say(bells, "Unread bells.");
    const gate = await c.mine("Gate");
    await c.say(gate, "Read at the gate.");
    await c.read(gate);
    await c.merge(bells, gate);
    expect(await c.row(gate)).toMatchObject({ excerpt: "Unread bells." });
    await c.say(gate, "New at the gate.");
    await newest(gate, "New at the gate.");
  });

  it("brings back a muted conversation's unread reply when unmuted, after a split (issue 866)", async () => {
    const c = await carriedSetup("Muted cover");
    const rota = await c.mine("Rota");
    await c.say(rota, "Muted rota.");
    await c.mute(rota, true);
    const moved = await c.splitLast(rota);
    expect(await c.row(moved)).toBeUndefined();
    await c.mute(moved, false);
    expect(await c.row(moved)).toMatchObject({ excerpt: "Muted rota." });
  });

  it("never mutes a conversation merged into, and leaves a muted reply to its unread count (issue 866)", async () => {
    const c = await carriedSetup("Muted merge");
    const keys = await c.mine("Keys");
    await c.say(keys, "Muted keys.");
    await c.mute(keys, true);
    const other = await c.theirs("Other notes");
    await c.read(other);
    await c.merge(keys, other);
    expect(await c.row(other)).toBeUndefined();
    const { topic } = await sara.history({ topicId: other });
    expect(topic.muted).toBe(false);
  });

  it("lets No reply needed clear a mention a merge carried (issue 866)", async () => {
    const c = await carriedSetup("Carried mention");
    const b = await c.theirs("Can you lock up?", [DEMO.teacher]);
    const a = await c.mine("Keys");
    await c.merge(a, b);
    expect(await c.row(b)).toMatchObject({ kind: "mention" });
    await c.dismiss(b);
    expect(await c.row(b)).toBeUndefined();
  });

  it("follows a carried reply only in the conversation that holds it (issue 866)", async () => {
    const c = await carriedSetup("Followed cover");
    const keys = await c.mine("Keys");
    await c.say(keys, "Unread keys.");
    const other = await c.theirs("Other notes");
    await c.merge(keys, other);
    await c.say(other, "Side talk.");
    const moved = await c.splitLast(other);
    await c.say(moved, "More side talk.");
    expect(await c.row(moved)).toBeUndefined();
    expect(await c.row(other)).toMatchObject({ excerpt: "Unread keys." });
  });

  it("keeps the newest followed reply on the row through a second merge (issue 866)", async () => {
    const c = await carriedSetup("Twice merged");
    const keys = await c.mine("Keys");
    await c.say(keys, "Unread keys.");
    const other = await c.theirs("Other notes");
    await c.merge(keys, other);
    await c.say(other, "Found them.");
    const third = await c.theirs("Third notes");
    await c.merge(other, third);
    expect(await c.row(third)).toMatchObject({ excerpt: "Found them." });
    await c.read(third);
    expect(await c.row(third)).toBeUndefined();
  });

  it("leaves muted channels and conversations out of the unread counts (issue 748)", async () => {
    const group = await makeGroup("Quiet cover", [DEMO.teacher, imranId]);
    const first = await imran.send(send(imranId, toChannel(group), "First note"));
    await imran.send(send(imranId, toChannel(group), "Second note"));
    const target = toChannel(group);
    if (target.kind !== "channel") throw new Error("Expected a channel");
    const count = async () =>
      (await sara.front()).channels.find((c) => c.channelId === target.channelId)?.unread ?? 0;
    expect(await count()).toBe(2);
    await sara.state({ topicId: first.topicId!, action: { kind: "mute", active: true } });
    expect(await count()).toBe(1);
    const { preferences } = await sara.directory();
    await sara.preferences({ ...preferences, mutedChannels: [target.channelId] });
    expect(await count()).toBe(0);
    await sara.preferences(preferences);
  });

  it("opens for someone who saved a layout before there was only one (issue 748)", async () => {
    const profile = index.schoolSchema.hubProfile;
    const { preferences } = await sara.directory();
    const old = { ...preferences, layout: "chats", activity: true };
    await db()
      .insert(profile)
      .values({ personId: DEMO.teacher, preferences: old })
      .onConflictDoUpdate({ target: profile.personId, set: { preferences: old } });
    const now = (await sara.directory()).preferences;
    expect(now).not.toHaveProperty("layout");
    await sara.preferences(now);
  });

  it("uses live grade groups, shows only professional identity and excludes families, including on direct links", async () => {
    const d = await sara.directory();
    expect(d.people.find((p) => p.id === DEMO.teacher)).not.toHaveProperty("email");
    expect(d.people.some((p) => p.id === DEMO.parent)).toBe(false);
    expect((await grade()).kind).toBe("channel");
    expect(d.channels.find((c) => c.name === "Grade 6 team")?.members).toContain(imranId);
    for (const id of [DEMO.student612, DEMO.parent, DEMO.newStaff]) {
      await refused(as(id).staffHub.directory());
      await refused(as(id).staffHub.history({ topicId: "demo-cover" }));
    }
    for (const client of [head, outside]) {
      expect((await client.directory()).channels.map((c) => c.name)).not.toContain("Grade 6 team");
      await refused(client.history({ anchor: "demo-message-cover" }), "NOT_FOUND");
      expect((await client.activity({ phrase: "courtyard" })).items).toEqual([]);
    }
    expect((await sara.activity({ phrase: "courtyard" })).items[0]?.message.id).toBe(
      "demo-message-cover",
    );
    expect((await as(DEMO.teacher).messaging.threads()).some((t) => t.id === "demo-cover")).toBe(
      false,
    );
  });

  it("lets colleagues change availability together without blocking each other's profile updates", async () => {
    const clients = [sara, imran, head, outside, as(DEMO.office).staffHub];
    const profiles = await Promise.all(
      clients.map(async (client) => {
        const { viewerId, preferences } = await client.directory();
        return { client, viewerId, preferences };
      }),
    );
    try {
      const results = await Promise.allSettled(
        profiles.map(({ client, preferences }) =>
          client.preferences({ ...preferences, available: "busy" }),
        ),
      );
      expect(results.filter((r) => r.status === "rejected")).toEqual([]);
      const { people } = await sara.directory();
      for (const { viewerId } of profiles) {
        expect(people.find((p) => p.id === viewerId)?.available).toBe("busy");
      }
    } finally {
      await Promise.all(profiles.map(({ client, preferences }) => client.preferences(preferences)));
    }
  });

  it.each([
    ["a conversation", "read"],
    ["a direct chat", "pin"],
  ] as const)(
    "sends to %s while the sender's other tab first saves a %s there (issue 851)",
    async (place, kind) => {
      const target: HubTarget =
        place === "a direct chat" ? { kind: "direct", recipients: [DEMO.teacher] } : await grade();
      const { topicId } = await imran.send(send(imranId, target, "Is the hall free?"));
      const through = (await sara.history({ topicId: topicId! })).messages.at(-1)!.seq;
      const other = await imran.send(send(imranId, await grade(), "Another conversation"));
      const { hubMessage: m, hubState: s } = index.schoolSchema;
      // Sara has no row for this conversation yet, so both requests try to create it.
      const own = and(eq(s.topicId, topicId!), eq(s.personId, DEMO.teacher));
      const rows = () => db().select().from(s).where(own);
      if (place === "a direct chat") await db().delete(s).where(own);
      expect(await rows()).toEqual([]);

      const message = send(
        DEMO.teacher,
        place === "a direct chat"
          ? { kind: "direct", recipients: [imranId] }
          : await reply(topicId!),
        "Yes, all morning.",
      );
      const blocked = async () => {
        const { rows: found } = await db().execute<{ n: number }>(sql`select count(*)::int as n
          from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
        return found[0]!.n;
      };
      // Hold the send between its topic lock and its read marker: an uncommitted message with the
      // same key makes its insert wait until this transaction rolls back.
      let release = () => {};
      const released = new Promise<void>((resolve) => (release = resolve));
      let holding = () => {};
      const held = new Promise<void>((resolve) => (holding = resolve));
      const undo = new Error("undo");
      const blocker = db()
        .transaction(async (tx) => {
          await tx.insert(m).values({
            id: crypto.randomUUID(),
            topicId: other.topicId!,
            authorId: DEMO.teacher,
            senderId: DEMO.teacher,
            clientId: message.clientId,
            body: "",
            sentAt: new Date().toISOString(),
          });
          holding();
          await released;
          throw undo;
        })
        .catch((error: unknown) => {
          if (error !== undo) throw error;
        });
      await Promise.race([held, blocker]);
      const sending = sara.send(message);
      await vi.waitFor(async () => expect(await blocked()).toBe(1), 5000);
      let marked = false;
      const marking = sara
        .state({
          topicId: topicId!,
          action: kind === "read" ? { kind, through } : { kind, active: true },
        })
        .finally(() => (marked = true));
      const both = Promise.allSettled([sending, marking]);
      try {
        await vi.waitFor(async () => expect(marked || (await blocked()) === 2).toBe(true), 5000);
      } finally {
        release();
        await blocker;
      }
      expect((await both).filter((result) => result.status === "rejected")).toEqual([]);

      const sent = (await sara.history({ topicId: topicId! })).messages.filter(
        (row) => row.body === message.body,
      );
      expect(sent).toHaveLength(1);
      expect(await rows()).toMatchObject([{ readSeq: sent[0]!.seq, pinned: kind === "pin" }]);
    },
  );

  it("resends after acceptance exactly once, protects recipients and wakes a waiting tab", async () => {
    const first = send(DEMO.teacher, await grade(), "Cover the east wing?\nI have a meeting.", {
      mentions: [imranId],
    });
    const before = await imran.pulse({ after: "", wait: false });
    const listening = imran.pulse({ after: before.version, wait: true });
    const [a, b] = await Promise.all([sara.send(first), sara.send(first)]);
    expect(a).toEqual(b);
    const after = await listening;
    if (before.kind !== "updated" || after.kind !== "updated")
      throw new Error("Missed live update");
    expect(after.alerts).toBe(before.alerts + 1);
    await refused(sara.send({ ...first, body: "changed" }), "CONFLICT");
    await refused(imran.send(first));
    const topicId = a.topicId!;
    const initial = await imran.history({ topicId });
    expect(initial.topic.title).toBe("Cover the east wing?");
    expect(initial.messages).toHaveLength(1);
    expect(initial.topic.unread).toBe(1);
    // Only the sender can match the school's copy to the one already on screen.
    expect(initial.messages[0]?.clientId).toBeNull();
    expect((await sara.history({ topicId })).messages[0]?.clientId).toBe(first.clientId);
    const destination = await reply(topicId);
    await refused(sara.send(send(DEMO.teacher, destination, "broad", { everyone: true })));
    await refused(sara.send(send(DEMO.teacher, destination, "wrong", { mentions: [DEMO.parent] })));
    await refused(outside.send(send(DEMO.homeroomTeacher, destination, "intrusion")), "NOT_FOUND");
    await imran.state({ topicId, action: { kind: "read", through: initial.messages[0]!.seq } });
    expect((await imran.history({ topicId })).topic.unread).toBe(0);
    const quote = { messageId: a.messageId!, passage: "east wing" };
    await imran.send(send(imranId, destination, "Yes, I can.", { quote }));
    expect((await sara.history({ topicId })).messages[1]?.quote?.passage).toBe("east wing");
    await refused(
      sara.send(
        send(DEMO.teacher, destination, "fake", { quote: { ...quote, passage: "west wing" } }),
      ),
      "NOT_FOUND",
    );
    await sara.organise({ topicId, action: { kind: "resolve", summary: "Covered." } });
    await refused(imran.send(send(imranId, destination, "uninvited")));
    await imran.act({
      messageId: a.messageId!,
      action: { kind: "react", active: true, emoji: "👍🏾" },
    });
    expect((await sara.history({ anchor: a.messageId! })).messages[0]?.reactions[0]?.count).toBe(1);
    await imran.act({
      messageId: a.messageId!,
      action: { kind: "react", active: false, emoji: "👍🏾" },
    });
    expect((await imran.inbox({ filter: "resolved" })).topics.map((t) => t.id)).toContain(topicId);
    await sara.organise({ topicId, action: { kind: "reopen" } });
    await imran.send(send(imranId, destination, "Thanks"));
    expect((await sara.history({ topicId })).messages).toHaveLength(3);
  });

  it("keeps a direct chat continuous, refuses outsiders and declined contact, including queued retries", async () => {
    const a = await sara.send(
      send(DEMO.teacher, { kind: "direct", recipients: [imranId] }, "Secret planning"),
    );
    const b = await imran.send(
      send(imranId, { kind: "direct", recipients: [DEMO.teacher] }, "Same chat"),
    );
    expect(b.topicId).toBe(a.topicId);
    const target = await reply(a.topicId!);
    await refused(head.history({ topicId: a.topicId! }), "NOT_FOUND");
    await refused(
      sara.send(send(DEMO.teacher, { kind: "direct", recipients: [DEMO.parent] }, "No")),
    );
    const { preferences } = await imran.directory();
    const deferred = send(DEMO.teacher, target, "Deferred until after lunch", {
      scheduledAt: "2026-12-09T15:10:00.000Z",
    });
    await sara.send(deferred);
    await imran.preferences({ ...preferences, acceptDirect: false });
    try {
      await refused(sara.send(send(DEMO.teacher, target, "try")));
      await refused(
        sara.send(send(DEMO.teacher, { kind: "direct", recipients: [imranId, DEMO.office] }, "no")),
      );
    } finally {
      await imran.preferences(preferences);
    }
    expect((await sara.scheduled()).items).toMatchObject([{ kind: "scheduled", failed: true }]);
    await sara.reschedule({ clientId: deferred.clientId, at: null, body: "" });
  });

  it("publishes anonymous totals only after close and at the safe threshold, with no names", async () => {
    const channel = (await head.directory()).channels.find((c) => c.id === "staff")!;
    const poll: HubPoll = {
      question: "Lunch?",
      mode: "one",
      options: ["Rice", "Soup"],
      anonymous: true,
      changes: true,
      suggestions: false,
      results: "immediate",
      eligible: [],
      closesAt: null,
    };
    const { messageId } = await head.send(
      send(
        DEMO.principal,
        { kind: "channel", channelId: "staff", title: "", audience: channel.audience },
        "",
        { poll },
      ),
    );
    const read = async () => (await head.history({ anchor: messageId! })).messages[0]!.poll;
    const vote = (id: PersonId) =>
      as(id).staffHub.act({ messageId: messageId!, action: { kind: "vote", choices: [0] } });
    await Promise.all([
      vote(DEMO.teacher),
      vote(DEMO.teacher),
      vote(imranId),
      vote(DEMO.office),
      vote(DEMO.principal),
      vote(DEMO.homeroomTeacher),
    ]);
    expect((await read())?.tallies).toBeNull();
    await head.act({
      messageId: messageId!,
      action: { kind: "closePoll", closed: true, closesAt: null },
    });
    expect((await read())?.tallies).toEqual([
      { total: 5, voters: [] },
      { total: 0, voters: [] },
    ]);
    await refused(
      head.act({
        messageId: messageId!,
        action: { kind: "closePoll", closed: false, closesAt: null },
      }),
    );
    await refused(vote(DEMO.teacher));
  });

  it("rechecks deferred delivery, and cancels without sending", async () => {
    const draft = send(DEMO.teacher, await grade(), "Scheduled test", {
      scheduledAt: "2026-12-09T15:02:00.000Z",
    });
    const second = { ...draft, clientId: crypto.randomUUID() };
    await sara.send(draft);
    await sara.send(second);
    await sara.reschedule({ clientId: second.clientId, at: null, body: "" });
    expect(await deliverDue({ schoolId, db: db() })).toBe(0);
    clock.setNow("2026-12-09T15:02:01Z");
    try {
      await Promise.all([deliverDue({ schoolId, db: db() }), deliverDue({ schoolId, db: db() })]);
      expect((await sara.activity({ phrase: "Scheduled test" })).items).toHaveLength(1);
      expect((await sara.scheduled()).items).toHaveLength(0);
    } finally {
      clock.setNow(FAKE_SCHOOL_NOW);
    }
  });

  it("withholds a scheduled quote when its source changes or is removed, and still lets the author cancel", async () => {
    const passage = "Hand over the west gate key.";
    const source = await sara.send(send(DEMO.teacher, await grade(), passage));
    const messageId = source.messageId!;
    const draft = send(imranId, await reply(source.topicId!), "I can cover this.", {
      quote: { messageId, passage },
      scheduledAt: "2026-12-09T15:20:00.000Z",
    });
    await imran.send(draft);
    const { clientId } = draft;
    try {
      const addresses = [
        {
          kind: "topic" as const,
          topicId: source.topicId!,
          source: { messageId, sourceEditedAt: null },
        },
      ];
      expect((await imran.destinations({ addresses }))[0]?.quoteChanged).toBeUndefined();
      expect((await imran.scheduled()).items).toMatchObject([{ send: { quote: draft.quote } }]);
      await sara.act({
        messageId,
        action: { kind: "edit", editedAt: null, body: "Meet in the office." },
      });
      const hidden = [{ kind: "unavailable", clientId }];
      expect((await imran.destinations({ addresses }))[0]?.quoteChanged).toBe(true);
      expect((await imran.scheduled()).items).toEqual(hidden);
      await sara.act({ messageId, action: { kind: "delete", reason: "Out of date" } });
      expect((await imran.destinations({ addresses }))[0]?.quoteChanged).toBe(true);
      expect((await imran.scheduled()).items).toEqual(hidden);
      await refused(
        imran.reschedule({ clientId, at: draft.scheduledAt, body: draft.body }),
        "NOT_FOUND",
      );
    } finally {
      await imran.reschedule({ clientId, at: null, body: "" });
    }
  });

  it("keeps a scheduled poll open at delivery, including after an edit", async () => {
    const closesAt = "2026-12-09T15:04:00.000Z";
    const poll: HubPoll = {
      question: "When should we meet?",
      mode: "one",
      options: ["Lunch", "After class"],
      anonymous: false,
      changes: true,
      suggestions: false,
      results: "immediate",
      eligible: [],
      closesAt,
    };
    const draft = send(DEMO.teacher, await grade(), "", {
      poll,
      scheduledAt: "2026-12-09T15:02:00.000Z",
    });
    await refused(sara.send({ ...draft, scheduledAt: closesAt }), "BAD_REQUEST");
    await sara.send(draft);
    const clientId = draft.clientId;
    await refused(
      sara.reschedule({ clientId, at: "2026-12-09T15:05:00.000Z", body: "" }),
      "BAD_REQUEST",
    );
    expect((await sara.scheduled()).items).toMatchObject([
      { send: { scheduledAt: draft.scheduledAt } },
    ]);
    await sara.reschedule({ clientId, at: null, body: "" });
  });

  it("pages equal delivery times without gaps, including when the cursor message was cancelled", async () => {
    const target = await grade();
    const at = "2026-12-09T15:40:00.000Z";
    const drafts = Array.from({ length: 21 }, (_, n) =>
      send(DEMO.teacher, target, `Scheduled pagination ${n}`, { scheduledAt: at }),
    );
    await Promise.all(drafts.map((draft) => sara.send(draft)));
    const first = await sara.scheduled();
    try {
      expect(first.items).toHaveLength(20);
      expect(first.next?.at).toBe(at);
      await sara.reschedule({ clientId: first.next!.clientId, at: null, body: "" });
      const second = await sara.scheduled({ after: first.next! });
      expect(second.next).toBeNull();
      const ids = [...first.items, ...second.items].map((row) =>
        row.kind === "scheduled" ? row.send.clientId : row.clientId,
      );
      expect(ids).toEqual(drafts.map((draft) => draft.clientId).toSorted());
      expect((await imran.scheduled()).items).toEqual([]);
    } finally {
      await Promise.all(
        drafts
          .filter((draft) => draft.clientId !== first.next?.clientId)
          .map(({ clientId }) => sara.reschedule({ clientId, at: null, body: "" })),
      );
    }
  });

  const settings = {
    purpose: "Organise the lunch break",
    history: "all",
    since: null,
    start: "members",
    reply: "members",
    archived: false,
    idleDays: 0,
  } as const;
  const makeGroup = async (name: string, members: PersonId[]) => {
    const { id } = await head.channel({ kind: "create", name, mode: "managed", members, settings });
    return (await head.directory()).channels.find((row) => row.id === id)!;
  };
  const toChannel = ({ id, audience }: { id: string; audience: string }): HubTarget => ({
    kind: "channel",
    channelId: id,
    audience,
    title: "",
  });
  /** An open /staff-hub/events stream as this person, read frame by frame. */
  const events = async (personId: PersonId, watch?: string, session = as) => {
    const controller = new AbortController();
    const res = await app.fetch(
      new Request(`http://localhost/staff-hub/events${watch ? `?watch=${watch}` : ""}`, {
        headers: { cookie: await session.cookie(personId) },
        signal: controller.signal,
      }),
    );
    expect(res.status).toBe(200);
    return readStream(res, controller);
  };
  /** An open stream straight from the server's events(), with a short keepalive and access recheck. */
  const fastEvents = async (personId: PersonId, keepaliveMs = 40) => {
    const [row] = await db()
      .select()
      .from(index.schoolSchema.person)
      .where(eq(index.schoolSchema.person.id, personId));
    const hot = await access.schoolWide(db(), schoolId);
    const today = clock.todayIn(hot.timeZone);
    const [viewer] = await access.withAccess(db(), [row!], { hot, today });
    const controller = new AbortController();
    const c = { db: db(), schoolId, viewer: viewer!, viewerId: personId, today, origin: "" };
    return readStream(
      await live.events(c, undefined, controller.signal, { keepaliveMs }),
      controller,
    );
  };
  const readStream = (res: Response, controller: AbortController) => {
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let raw = "";
    const frames: { event: string; data: Record<string, unknown> }[] = [];
    const pull = async () => {
      const { value, done } = await reader.read();
      if (done) throw new Error("The event stream ended");
      const text = decoder.decode(value, { stream: true });
      raw += text;
      buffer += text;
      for (let end = buffer.indexOf("\n\n"); end !== -1; end = buffer.indexOf("\n\n")) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const event = /^event: (.*)$/m.exec(block)?.[1];
        const data = /^data: (.*)$/m.exec(block)?.[1];
        if (event && data)
          frames.push({ event, data: z.record(z.string(), z.unknown()).parse(JSON.parse(data)) });
      }
    };
    /** The next frame of this kind, waiting up to `ms`. */
    const next = async (event: string, ms = 3000) => {
      const deadline = Date.now() + ms;
      for (;;) {
        const at = frames.findIndex((f) => f.event === event);
        if (at !== -1) return frames.splice(0, at + 1).at(-1)!.data;
        const left = deadline - Date.now();
        if (left <= 0) throw new Error(`No ${event} frame within ${ms} ms`);
        await Promise.race([pull(), new Promise((resolve) => setTimeout(resolve, left))]);
      }
    };
    const close = async () => {
      controller.abort();
      await reader.cancel().catch(() => {});
    };
    return { next, close, raw: () => raw, frames };
  };

  it("streams status, changes and typing without chat content, including expiry and other workers", async () => {
    const topicId = "demo-cover";
    const stream = await events(imranId, topicId);
    const quiet = await events(DEMO.principal);
    try {
      expect(await stream.next("status")).toMatchObject({ kind: "updated", enabled: true });
      await quiet.next("status");
      const body = "Secret staffroom plan for Friday";
      await sara.send(send(DEMO.teacher, await reply(topicId), body));
      expect(await stream.next("change")).toMatchObject({
        scope: "topic",
        topicId,
        actorId: DEMO.teacher,
        channelId: "group:demo-grade-six",
      });
      await sara.state({ topicId, action: { kind: "typing", active: true } });
      expect(await stream.next("typing")).toEqual({ topicId, people: [DEMO.teacher] });
      // Nobody stops typing explicitly: the server's five-second expiry still tells the tab.
      expect(await stream.next("typing", 7000)).toEqual({ topicId, people: [] });

      // Another worker's change and typing arrive through LISTEN/NOTIFY.
      const notify = (payload: object) =>
        db().execute(sql`select pg_notify('hub_live', ${JSON.stringify(payload)})`);
      await notify({
        w: "other-worker",
        k: "t",
        t: topicId,
        p: DEMO.teacher,
        a: true,
        to: [imranId],
      });
      expect(await stream.next("typing")).toEqual({ topicId, people: [DEMO.teacher] });
      expect((await imran.history({ topicId })).typing).toEqual([DEMO.teacher]);
      await notify({ w: "other-worker", k: "t", t: topicId, p: DEMO.teacher, a: false });
      expect(await stream.next("typing")).toEqual({ topicId, people: [] });
      await notify({
        w: "other-worker",
        k: "c",
        p: [imranId],
        c: { scope: "personal", topicId, actorId: imranId },
      });
      expect(await stream.next("change")).toMatchObject({ scope: "personal", topicId });

      // The principal is not in the grade group: no frame names its topic, and no frame has text.
      expect(JSON.stringify(quiet.frames)).not.toContain(topicId);
      expect(stream.raw()).not.toContain(body);
      expect(quiet.raw()).not.toContain(body);
    } finally {
      await stream.close();
      await quiet.close();
    }
  }, 30_000);

  it("ends the stream at once for someone removed from the hub or signed out", async () => {
    const personId = DEMO.newStaff;
    const core = as(DEMO.principal).core;
    const role = { roleId: "role-office", personId };
    await core.giveRole({ ...role, scope: { kind: "school" } });
    const removed = await events(personId);
    try {
      await removed.next("status");
      await core.takeRole(role);
      expect(await removed.next("revoked")).toEqual({});
      await expect(removed.next("change", 1000)).rejects.toThrow("The event stream ended");
    } finally {
      await removed.close();
    }
    // A session of its own, so signing it out leaves the suite's sessions alone.
    const other = serverAs(() => app);
    const leaving = await events(imranId, undefined, other);
    try {
      await leaving.next("status");
      const out = await app.fetch(
        new Request("http://localhost/auth/sign-out", {
          method: "POST",
          headers: { cookie: await other.cookie(imranId), origin: "http://localhost" },
        }),
      );
      expect(out.status).toBe(200);
      await expect(leaving.next("change", 1000)).rejects.toThrow("The event stream ended");
    } finally {
      await leaving.close();
    }
  });

  it("never keeps a roster read while a membership change is still uncommitted", async () => {
    const sm = index.schoolSchema.sectionMember;
    const where = and(
      eq(sm.personId, imranId),
      eq(sm.kind, "teacher"),
      sql`${sm.sectionId} in (select id from section where grade_level=6)`,
    );
    const inGrade = async () =>
      (await imran.directory()).channels.some((c) => c.id === "group:demo-grade-six");
    expect(await inGrade()).toBe(true);
    try {
      await db().transaction(async (tx) => {
        await tx.update(sm).set({ endsOn: "2026-12-08" }).where(where);
        // Read while the change is uncommitted: the old roster, which must not be kept.
        expect(await inGrade()).toBe(true);
      });
      expect(await inGrade()).toBe(false);
    } finally {
      await db().update(sm).set({ endsOn: null }).where(where);
    }
    expect(await inGrade()).toBe(true);
  });

  it("tells an open stream within one keepalive when a timetable change outside the hub moves a channel", async () => {
    const sec = index.schoolSchema.section;
    const sm = index.schoolSchema.sectionMember;
    const taught = (
      await db()
        .select({ id: sec.id })
        .from(sec)
        .innerJoin(sm, eq(sm.sectionId, sec.id))
        .where(and(eq(sm.personId, DEMO.teacher), eq(sm.kind, "teacher"), eq(sec.gradeLevel, 6)))
    ).map((row) => row.id);
    expect(taught.length).toBeGreaterThan(0);
    const stream = await fastEvents(DEMO.teacher);
    try {
      const before = await stream.next("status");
      // No Staff Hub write and no NOTIFY: only the keepalive recheck can notice.
      await db().update(sec).set({ gradeLevel: 7 }).where(inArray(sec.id, taught));
      expect((await stream.next("status"))["version"]).not.toBe(before["version"]);
      expect(await stream.next("change")).toMatchObject({
        scope: "directory",
        structural: true,
        topicId: null,
        channelId: null,
      });
      expect((await sara.directory()).channels.map((c) => c.name)).not.toContain("Grade 6 team");
    } finally {
      await stream.close();
      await db().update(sec).set({ gradeLevel: 6 }).where(inArray(sec.id, taught));
    }
  });

  it("tells an open stream when a class membership ends at local midnight", async () => {
    const sm = index.schoolSchema.sectionMember;
    const where = and(
      eq(sm.personId, imranId),
      eq(sm.kind, "teacher"),
      sql`${sm.sectionId} in (select id from section where grade_level=6)`,
    );
    const inGrade = async () =>
      (await imran.directory()).channels.some((c) => c.id === "group:demo-grade-six");
    await db().update(sm).set({ endsOn: "2026-12-09" }).where(where);
    const stream = await fastEvents(imranId);
    try {
      expect(await inGrade()).toBe(true);
      const before = await stream.next("status");
      clock.setNow("2026-12-10T05:00:00.000Z"); // Midnight in New York
      expect((await stream.next("status"))["version"]).not.toBe(before["version"]);
      expect(await stream.next("change")).toMatchObject({ scope: "directory", structural: true });
      expect(await inGrade()).toBe(false);
    } finally {
      await stream.close();
      clock.setNow(FAKE_SCHOOL_NOW);
      await db().update(sm).set({ endsOn: null }).where(where);
    }
  });

  it("never names an older topic or its author to a late joiner through another worker", async () => {
    const { id } = await head.channel({
      kind: "create",
      name: "Late joiners",
      mode: "open",
      members: [],
      settings: { ...settings, history: "joining" },
    });
    const owner = async () => (await head.directory()).channels.find((row) => row.id === id)!;
    const old = (await head.send(send(DEMO.principal, toChannel(await owner()), "Before you")))
      .topicId!;
    const notes: string[] = [];
    let stopListening: (() => void) | undefined;
    clock.setNow("2026-12-09T15:01:00Z");
    await sara.channel({ kind: "join", channelId: id, join: true });
    const joiner = await events(DEMO.teacher);
    const reader = await events(DEMO.principal);
    try {
      await joiner.next("status");
      await reader.next("status");
      stopListening = index.listen(db(), "hub_live", (text) => text && notes.push(text));
      const topicNote = z.object({
        k: z.literal("c"),
        p: z.array(z.string()).optional(),
        ch: z.string().optional(),
        c: z.object({ topicId: z.string().nullish() }).loose(),
      });
      await head.send(
        send(
          DEMO.principal,
          {
            kind: "topic",
            topicId: old,
            audience: (await head.history({ topicId: old })).topic.audience,
          },
          "Still before you",
        ),
      );
      expect(await reader.next("change")).toMatchObject({ topicId: old, actorId: DEMO.principal });
      const deadline = Date.now() + 3000;
      let sent: z.infer<typeof topicNote> | undefined;
      while (!sent && Date.now() < deadline) {
        sent = notes
          .map((text) => topicNote.safeParse(JSON.parse(text)))
          .find((m) => m.success && m.data.c.topicId === old)?.data;
        if (!sent) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      // The note names the topic's readers, not the channel, whose members include the joiner.
      expect(sent).toMatchObject({ p: [DEMO.principal] });
      expect(sent?.ch).toBeUndefined();
      const notify = (payload: object) =>
        db().execute(sql`select pg_notify('hub_live', ${JSON.stringify(payload)})`);
      await notify({ ...sent, w: "other-worker" });
      expect(await reader.next("change")).toMatchObject({ topicId: old, actorId: DEMO.principal });
      // A note from an older worker names only the channel: its members reload, with no details.
      await notify({
        w: "other-worker",
        k: "c",
        ch: id,
        c: { scope: "topic", topicId: old, channelId: id, actorId: DEMO.principal },
      });
      for (const stream of [joiner, reader])
        expect(await stream.next("change")).toMatchObject({
          scope: "directory",
          structural: true,
          topicId: null,
          actorId: null,
        });
      expect(joiner.raw()).not.toContain(old);
      expect(joiner.raw()).not.toContain(`"actorId":"${DEMO.principal}"`);
    } finally {
      stopListening?.();
      await joiner.close();
      await reader.close();
      clock.setNow(FAKE_SCHOOL_NOW);
    }
  });

  it("matches exact phrases in English and Arabic, never word soup, removed posts or partial words", async () => {
    const target = await grade();
    const english = await sara.send(
      send(DEMO.teacher, target, "Please check the rota... before lunch, thanks!"),
    );
    const arabic = await sara.send(
      send(DEMO.teacher, await grade(), "اجتماع يوم الإثنين: راجعوا الجدول، قبل الغداء!"),
    );
    const found = async (phrase: string) =>
      (await imran.activity({ phrase })).items.map((i) => i.message.id);
    expect(await found("lunch check")).toEqual([]);
    expect(await found("rota lunch")).toEqual([]);
    expect(await found("check the rota")).toEqual([english.messageId]);
    expect(await found('"rota before lunch"')).toEqual([english.messageId]);
    expect(await found("ROTA, before")).toEqual([english.messageId]);
    expect(await found("الاثنين راجعوا")).toEqual([arabic.messageId]);
    expect(await found("الجدول قبل الغداء")).toEqual([arabic.messageId]);
    expect(await found("الغداء الجدول")).toEqual([]);
    await sara.act({
      messageId: english.messageId!,
      action: { kind: "delete", reason: "Posted twice" },
    });
    expect(await found("check the rota")).toEqual([]);
  });

  it("refuses a channel history cutoff after the current school day on creation and later changes", async () => {
    const future = { ...settings, history: "date", since: "2026-12-10" } as const;
    const create = { kind: "create", mode: "managed", name: "Early shift" } as const;
    // Already Thursday in UTC, but still Wednesday in the fake school.
    try {
      clock.setNow("2026-12-10T04:59:59.999Z");
      expect((await head.directory()).today).toBe("2026-12-09");
      await refused(
        head.channel({ ...create, members: [DEMO.teacher], settings: future }),
        "BAD_REQUEST",
      );
      clock.setNow("2026-12-10T05:00:00.000Z");
      expect((await head.directory()).today).toBe("2026-12-10");
    } finally {
      clock.setNow(FAKE_SCHOOL_NOW);
    }
    const { id } = await head.channel({
      ...create,
      members: [DEMO.teacher],
      settings: { ...future, since: "2026-12-09" },
    });
    const channel = (await sara.directory()).channels.find((row) => row.id === id)!;
    await refused(
      head.channel({
        kind: "configure",
        channelId: id,
        audience: channel.audience,
        settings: future,
        discloseHistory: true,
      }),
      "BAD_REQUEST",
    );
    const sent = await sara.send(send(DEMO.teacher, toChannel(channel), "Today’s shift"));
    expect((await sara.history({ anchor: sent.messageId! })).topic.id).toBe(sent.topicId);
  });

  it("requires confirmation before a joining window can reveal work from before a cutoff", async () => {
    const group = await makeGroup("Rotating shifts", [DEMO.teacher]);
    const posted = await head.send(send(DEMO.principal, toChannel(group), "Previous rota"));
    const anchor = posted.messageId!;
    const changeHistory = async (history: "date" | "joining" | "year", discloseHistory = false) => {
      const channel = (await head.directory()).channels.find((c) => c.id === group.id)!;
      return head.channel({
        kind: "configure",
        channelId: group.id,
        audience: channel.audience,
        settings: { ...settings, history, since: history === "date" ? "2026-12-10" : null },
        discloseHistory,
      });
    };
    try {
      clock.setNow("2026-12-10T15:00:00Z");
      await changeHistory("date");
      await refused(sara.history({ anchor }), "NOT_FOUND");
      await refused(changeHistory("joining"));
      await refused(sara.history({ anchor }), "NOT_FOUND");
      await changeHistory("joining", true);
      expect((await sara.history({ anchor })).topic.id).toBe(posted.topicId);
      await changeHistory("joining");
      await changeHistory("year", true);
      await refused(changeHistory("joining"));
    } finally {
      clock.setNow(FAKE_SCHOOL_NOW);
    }
  });

  it("checks merged drafts at their current destination without redirecting a send", async () => {
    const group = await makeGroup("Opening team", [DEMO.teacher, imranId]);
    const narrower = await makeGroup("Key holders", [DEMO.teacher]);
    const post = (body: string) => head.send(send(DEMO.principal, toChannel(group), body));
    const first = await post("Unlock the library");
    const second = await post("Opening hours");
    const last = await post("Library rota");
    const topicId = first.topicId!;
    const messageId = first.messageId!;
    const source = { messageId, sourceEditedAt: null };
    const address = { kind: "topic" as const, topicId, source };
    const addresses = [address];
    const target = await reply(topicId);
    const accepted = send(DEMO.teacher, target, "I have a key.", {
      quote: { ...source, passage: "Unlock the library" },
    });
    const receipt = await sara.send(accepted);
    const pending = { ...address, replyClientId: accepted.clientId };
    const scheduled = send(DEMO.teacher, target, "Next shift", {
      scheduledAt: "2026-12-09T15:30:00.000Z",
    });
    await sara.send(scheduled);
    try {
      await head.organise({ topicId, action: { kind: "merge", into: second.topicId! } });
      await head.organise({
        topicId: second.topicId!,
        action: { kind: "merge", into: last.topicId! },
      });
      const [row] = await sara.destinations({ addresses });
      expect(row).toMatchObject({ index: 0, title: "Library rota", mergedInto: last.topicId });
      expect(row?.quoteChanged).toBeUndefined();
      expect(await outside.destinations({ addresses })).toEqual([]);
      expect((await sara.send(accepted)).messageId).toBe(receipt.messageId);
      expect((await sara.history({ topicId })).messages).toHaveLength(4);
      expect((await sara.scheduled()).items).toEqual([
        { kind: "unavailable", clientId: scheduled.clientId },
      ]);
      await expect(sara.send(send(DEMO.teacher, target, "Stale address"))).rejects.toMatchObject({
        code: "BAD_REQUEST",
        data: { reason: "topicMerged" },
      });
      const stale = send(DEMO.teacher, target, "About the handover", {
        quote: { ...source, passage: "Unlock the library" },
      });
      await head.act({
        messageId,
        action: { kind: "edit", editedAt: null, body: "Unlock the library at noon." },
      });
      const check = { addresses: [pending, { ...pending, replyClientId: stale.clientId }] };
      const [delivered, waiting] = await sara.destinations(check);
      expect(delivered).toMatchObject({ quoteChanged: true, replySent: true });
      expect(waiting?.replySent).toBeUndefined();
      expect((await imran.destinations(check))[0]?.replySent).toBeUndefined();
      expect(await outside.destinations(check)).toEqual([]);
      const other = await head.send(send(DEMO.principal, toChannel(group), "Separate plan"));
      const wrong = { ...pending, topicId: other.topicId! };
      expect((await sara.destinations({ addresses: [wrong] }))[0]?.replySent).toBeUndefined();
      await refused(sara.send(stale), "NOT_FOUND");
      await head.act({ messageId, action: { kind: "delete", reason: "Plan changed" } });
      expect((await sara.destinations(check))[0]?.replySent).toBe(true);
      expect((await sara.send(accepted)).messageId).toBe(receipt.messageId);
      await refused(sara.send(stale), "NOT_FOUND");
      expect((await sara.destinations({ addresses }))[0]?.quoteChanged).toBe(true);
      clock.setNow("2026-12-09T15:31:00Z");
      expect(await deliverDue({ schoolId, db: db() })).toBe(1);
      expect(await deliverDue({ schoolId, db: db() })).toBe(0);
      expect((await sara.history({ topicId })).messages).toHaveLength(4);
      await head.organise({
        topicId: last.topicId!,
        action: { kind: "move", channelId: narrower.id, audience: narrower.audience },
      });
      expect(await imran.destinations({ addresses })).toEqual([]);
      await refused(imran.history({ topicId }), "NOT_FOUND");
      await refused(imran.send(send(imranId, target, "Lost access")), "NOT_FOUND");
      expect((await sara.destinations({ addresses }))[0]?.channelId).toBe(narrower.id);
    } finally {
      clock.setNow(FAKE_SCHOOL_NOW);
      await sara.reschedule({ clientId: scheduled.clientId, at: null, body: "" });
    }
  });

  it("keeps a generated title tied to its source when an earlier topic merges into it", async () => {
    const group = await makeGroup("Wednesday staff", [DEMO.teacher, imranId]);
    const before = await head.send(send(DEMO.principal, toChannel(group), "Earlier rota"));
    const body = "Meet at the western entrance";
    const after = await sara.send(send(DEMO.teacher, toChannel(group), body));
    const topicId = after.topicId!;
    await head.organise({ topicId: before.topicId!, action: { kind: "merge", into: topicId } });
    const view = () => imran.history({ topicId });
    expect((await view()).topic.title).toBe(body);
    await sara.act({
      messageId: after.messageId!,
      action: { kind: "edit", editedAt: null, body: "Meet near the piano" },
    });
    expect((await view()).topic.title).toBe("Meet near the piano");
    await sara.act({
      messageId: after.messageId!,
      action: { kind: "delete", reason: "Cancelled" },
    });
    expect((await view()).topic.title).toBe("");
    expect((await imran.activity({ phrase: "near the piano" })).items).toEqual([]);
    expect((await imran.activity({ phrase: body })).items).toEqual([]);
  });

  it("drops the old automatic title if a split moves its source, but respects an explicit rename", async () => {
    const group = await makeGroup("West shift", [DEMO.teacher]);
    const first = await head.send(send(DEMO.principal, toChannel(group), "Morning duty"));
    const later = await head.send(send(DEMO.principal, toChannel(group), "Afternoon duty"));
    const topicId = later.topicId!;
    await head.organise({ topicId: first.topicId!, action: { kind: "merge", into: topicId } });
    const split = await head.organise({
      topicId,
      action: { kind: "split", messageId: later.messageId!, title: "Different shift" },
    });
    expect((await sara.history({ topicId })).topic.title).toBe("");
    await head.organise({ ...split, action: { kind: "rename", title: "Afternoon duty" } });
    await head.act({
      messageId: later.messageId!,
      action: { kind: "edit", editedAt: null, body: "See the office." },
    });
    expect((await sara.history(split)).topic.title).toBe("Afternoon duty");
  });

  it("keeps the selected revision through reopening, without leaking changed or private posts", async () => {
    const group = await makeGroup("Rota decisions", [DEMO.teacher, imranId]);
    const post = await head.send(send(DEMO.principal, toChannel(group), "Meet in the **yard**"));
    const topicId = post.topicId!;
    const messageId = post.messageId!;
    const select = { messageId, editedAt: null };
    const resolve = (receipts: { messageId: string; editedAt: string | null }[]) =>
      head.organise({ topicId, action: { kind: "resolve", summary: "Meet at nine", receipts } });
    await refused(resolve([{ messageId: "demo-message-library", editedAt: null }]), "CONFLICT");
    await refused(resolve([select, select]), "CONFLICT");
    await resolve([select]);
    expect((await sara.history({ topicId })).receipts).toEqual([
      { ...select, excerpt: "Meet in the yard" },
    ]);
    const question = { query: "What did we decide about Meet in the yard?" };
    expect(await as(DEMO.teacher).core.answer(question)).toMatchObject({
      kind: "FOUND",
      items: [
        {
          id: topicId,
          href: "/staff-hub?topic=" + topicId,
          answer: {
            kind: "decision",
            decisions: [
              {
                summary: "Meet at nine",
                reopenedAt: null,
                at: expect.any(String),
                resolver: expect.any(String),
                sources: [{ title: "Meet in the yard", href: "/staff-hub?message=" + messageId }],
              },
            ],
          },
        },
      ],
    });
    expect(await as(DEMO.homeroomTeacher).core.answer(question)).toEqual({
      kind: "NOT_FOUND",
      items: [],
      next: "refine",
    });
    await refused(outside.history({ topicId }), "NOT_FOUND");
    expect((await outside.resolutions({ topicId })).items).toEqual([]);
    await head.organise({ topicId, action: { kind: "reopen" } });
    expect((await sara.history({ topicId })).receipts).toEqual([]);
    expect((await sara.resolutions({ topicId })).items[0]?.receipts).toMatchObject([select]);
    await head.act({
      messageId,
      action: { kind: "edit", body: "Meet in the gym", editedAt: null },
    });
    expect((await sara.resolutions({ topicId })).items[0]?.receipts).toEqual([]);
    await refused(resolve([select]), "CONFLICT");
    const editedAt = (await head.history({ topicId })).messages[0]!.editedAt;
    await resolve([{ messageId, editedAt }]);
    const again = await as(DEMO.teacher).core.answer({
      query: "What did we decide about Meet at nine?",
    });
    expect(again.items[0]?.answer).toMatchObject({
      kind: "decision",
      decisions: [
        { reopenedAt: null, sources: [{ title: "Meet in the gym" }] },
        { reopenedAt: expect.any(String), sources: [] },
      ],
    });
    expect((await imran.history({ topicId })).receipts).toEqual([
      { messageId, editedAt, excerpt: "Meet in the gym" },
    ]);
    await refused(
      head.act({ messageId, action: { kind: "edit", editedAt, body: "Locked during resolution" } }),
      "FORBIDDEN",
    );
    await head.organise({ topicId, action: { kind: "reopen" } });
    expect((await sara.resolutions({ topicId })).items[0]?.receipts).toMatchObject([
      { messageId, editedAt },
    ]);
    // A second edit at the same fake instant must make the selected revision disappear too.
    await head.act({
      messageId,
      action: { kind: "edit", editedAt, body: "Location under review" },
    });
    expect((await sara.resolutions({ topicId })).items[0]?.receipts).toEqual([]);
    await refused(
      head.act({ messageId, action: { kind: "edit", editedAt, body: "Lost edit" } }),
      "CONFLICT",
    );
    const current = (await head.history({ topicId })).messages[0]!;
    await resolve([{ messageId, editedAt: current.editedAt }]);
    await head.act({ messageId, action: { kind: "delete", reason: "Superseded location" } });
    expect((await imran.history({ topicId })).receipts).toEqual([]);
    expect((await imran.resolutions({ topicId })).items).toHaveLength(2);
  });

  it("finds a current and previous decision even when the latest message is removed", async () => {
    const group = await makeGroup("Thursday staff", [DEMO.teacher, imranId]);
    const first = await head.send(send(DEMO.principal, toChannel(group), "Morning rota"));
    const topicId = first.topicId!;
    const sent = await sara.send(
      send(DEMO.teacher, await reply(topicId), "Superseded instructions"),
    );
    await sara.act({
      messageId: sent.messageId!,
      action: { kind: "delete", reason: "Old version" },
    });
    const summary = "Keep the north gate shut";
    await head.organise({ topicId, action: { kind: "resolve", summary } });
    const results = async () => (await imran.activity({ phrase: "north gate shut" })).items;
    const expected = [{ decision: summary, message: { id: first.messageId } }];
    expect(await results()).toMatchObject(expected);
    await head.organise({ topicId, action: { kind: "reopen" } });
    expect(await results()).toMatchObject(expected);
    expect((await imran.activity({ phrase: "Superseded instructions" })).items).toEqual([]);
  });

  it("finds the decision after the last post is removed without indexing the removed post", async () => {
    const group = await makeGroup("Visiting team", [DEMO.teacher]);
    const sent = await sara.send(send(DEMO.teacher, toChannel(group), "Withdrawn instruction"));
    const topicId = sent.topicId!;
    const summary = "Use the library for the visiting team";
    await head.organise({ topicId, action: { kind: "resolve", summary } });
    await head.act({
      messageId: sent.messageId!,
      action: { kind: "delete", reason: "Out of date" },
    });
    const search = { phrase: summary };
    const marker = { id: sent.messageId, deleted: true, body: "", files: [], quote: null };
    const hits = await sara.activity({ ...search, filter: "resolved" });
    expect(hits.items).toMatchObject([{ decision: summary, message: marker }]);
    expect((await sara.history({ anchor: sent.messageId! })).topic.summary).toBe(summary);
    expect((await sara.activity({ phrase: "Withdrawn instruction" })).items).toEqual([]);
    expect((await sara.activity({ ...search, authorId: DEMO.teacher })).items).toEqual([]);
    expect((await sara.activity({ ...search, filter: "saved" })).items).toEqual([]);
    expect((await imran.activity(search)).items).toEqual([]);
    await head.organise({ topicId, action: { kind: "reopen" } });
    expect((await sara.activity(search)).items).toMatchObject([
      { decision: summary, message: marker },
    ]);
  });

  it("preserves decisions and old links after a split, merge and narrower move", async () => {
    const group = await makeGroup("Duty moderators", [DEMO.teacher, imranId]);
    const smaller = await makeGroup("Gate pair", [DEMO.teacher]);
    const all = (await head.directory()).channels.find((ch) => ch.id === "staff")!;
    const first = await head.send(send(DEMO.principal, toChannel(group), "Gate opening"));
    const topicId = first.topicId!;
    const destination = await reply(topicId);
    const second = await sara.send(
      send(DEMO.teacher, destination, "Ask reception about the keys."),
    );
    await refused(sara.organise({ topicId, action: { kind: "lock", locked: true } }));
    await head.organise({ topicId, action: { kind: "rename", title: "Opening the gates" } });
    await head.organise({ topicId, action: { kind: "lock", locked: true } });
    await refused(sara.send(send(DEMO.teacher, destination, "Reply while locked")));
    await head.organise({ topicId, action: { kind: "lock", locked: false } });
    await refused(
      head.organise({
        topicId,
        action: { kind: "split", title: "Empty", messageId: first.messageId! },
      }),
      "BAD_REQUEST",
    );
    const split = await head.organise({
      topicId,
      action: { kind: "split", title: "Keys", messageId: second.messageId! },
    });
    const anchor = { anchor: second.messageId! };
    expect((await sara.history(anchor)).topic.id).toBe(split.topicId);
    await head.organise({
      ...split,
      action: { kind: "resolve", summary: "East keys go to reception." },
    });
    await head.organise({ ...split, action: { kind: "reopen" } });
    await head.organise({ ...split, action: { kind: "merge", into: topicId } });
    expect((await sara.history(split)).topic.id).toBe(topicId);
    expect((await imran.history(anchor)).messages).toHaveLength(2);
    expect((await sara.resolutions({ topicId })).items[0]).toMatchObject({
      resolvedBy: DEMO.principal,
      reopenedBy: DEMO.principal,
      summary: "East keys go to reception.",
    });
    expect((await imran.activity({ phrase: "East keys" })).items[0]?.decision).toBe(
      "East keys go to reception.",
    );
    await refused(
      head.organise({
        topicId,
        action: { kind: "move", channelId: all.id, audience: all.audience },
      }),
    );
    await head.organise({
      topicId,
      action: { kind: "move", channelId: smaller.id, audience: smaller.audience },
    });
    expect((await sara.history(anchor)).topic.channelId).toBe(smaller.id);
    await refused(imran.history(anchor), "NOT_FOUND");
    await refused(imran.history(split), "NOT_FOUND");
    expect((await imran.resolutions({ topicId })).items).toEqual([]);
    expect((await imran.activity({ phrase: "East keys" })).items).toEqual([]);
  });
  it("checks every destination reader in the move preview and again on submit", async () => {
    const source = await makeGroup("Cover team", [DEMO.teacher, imranId]);
    const channel = await head.channel({
      kind: "create",
      name: "Break duty",
      mode: "open",
      members: [],
      settings: { ...settings, history: "joining" },
    });
    const destination = async () =>
      (await head.directory()).channels.find((c) => c.id === channel.id)!;
    const post = async (body: string) =>
      (await head.send(send(DEMO.principal, toChannel(source), body))).topicId!;
    const first = await post("Call the office");
    const before = await destination();
    expect((await head.history({ topicId: first })).moveAudiences).toContain(before.audience);
    await sara.channel({ kind: "join", channelId: channel.id, join: true });
    const current = await destination();
    const move = (topicId: string, audience: string) =>
      head.organise({
        topicId,
        action: { kind: "move", channelId: channel.id, audience },
      });
    await refused(move(first, before.audience));
    await refused(move(first, current.audience));
    expect((await head.history({ topicId: first })).moveAudiences).not.toContain(current.audience);
    const second = await post("Hand over the keys");
    expect((await head.history({ topicId: second })).moveAudiences).toContain(current.audience);
    await move(second, current.audience);
    expect((await sara.history({ topicId: second })).topic.channelId).toBe(channel.id);
    await refused(imran.history({ topicId: second }), "NOT_FOUND");
  });

  it("keeps the original history window when a moderator splits or merges replies", async () => {
    const { id } = await head.channel({
      kind: "create",
      name: "Cover log",
      mode: "open",
      members: [],
      settings: { ...settings, history: "joining" },
    });
    const target = async () =>
      toChannel((await head.directory()).channels.find((row) => row.id === id)!);
    const first = await head.send(send(DEMO.principal, await target(), "Earlier private rota"));
    const topicId = first.topicId!;
    try {
      // An admission can share the first post's timestamp, even on a second server.
      await sara.channel({ kind: "join", channelId: id, join: true });
      await refused(sara.history({ topicId }), "NOT_FOUND");
      const publicTopic = await head.send(send(DEMO.principal, await target(), "Shared welcome"));
      expect((await sara.history({ topicId: publicTopic.topicId! })).messages).toHaveLength(1);
      clock.setNow("2026-12-09T15:02:00Z");
      const { topic } = await head.history({ topicId });
      const later = await head.send(
        send(
          DEMO.principal,
          { kind: "topic", topicId, audience: topic.audience },
          "Original rota detail",
        ),
      );
      const anchor = { anchor: later.messageId! };
      await refused(sara.history(anchor), "NOT_FOUND");
      const split = await head.organise({
        topicId,
        action: { kind: "split", messageId: later.messageId!, title: "Earlier team only" },
      });
      await refused(sara.history(anchor), "NOT_FOUND");
      expect((await sara.activity({ phrase: "Original rota detail" })).items).toEqual([]);
      const open = await head.send(send(DEMO.principal, await target(), "Shared rota update"));
      await refused(
        head.organise({ topicId: split.topicId, action: { kind: "merge", into: open.topicId! } }),
      );
      expect((await sara.history({ topicId: open.topicId! })).messages).toHaveLength(1);
      expect((await head.history(anchor)).topic.id).toBe(split.topicId);
    } finally {
      clock.setNow(FAKE_SCHOOL_NOW);
    }
  });

  it("changes the academic-year history window at local midnight and preserves unrestricted records", async () => {
    const { id } = await head.channel({
      kind: "create",
      name: "Academic year rota",
      mode: "managed",
      members: [DEMO.teacher],
      settings: { ...settings, history: "year" },
    });
    const annual = (await head.directory()).channels.find((row) => row.id === id)!;
    const ongoing = await makeGroup("Year-round rota", [DEMO.teacher]);
    try {
      clock.setNow("2027-08-01T03:59:59Z");
      const old = await head.send(send(DEMO.principal, toChannel(annual), "End of July schedule"));
      const keep = await head.send(send(DEMO.principal, toChannel(ongoing), "Always visible rota"));
      expect((await sara.history({ anchor: old.messageId! })).messages).toHaveLength(1);
      clock.setNow("2027-08-01T04:00:00Z");
      await refused(sara.history({ anchor: old.messageId! }), "NOT_FOUND");
      expect((await sara.activity({ phrase: "End of July schedule" })).items).toEqual([]);
      expect((await sara.inbox({ channelId: id })).topics).toEqual([]);
      await refused(
        sara.send(send(DEMO.teacher, toChannel(annual), "Queued last year")),
        "CONFLICT",
      );
      expect((await sara.history({ anchor: keep.messageId! })).messages).toHaveLength(1);
    } finally {
      clock.setNow(FAKE_SCHOOL_NOW);
    }
  });

  it("enforces channel join dates on topics, replies and lookups, even after a member leaves and rejoins", async () => {
    await refused(
      sara.channel({ kind: "create", name: "No grant", mode: "managed", members: [], settings }),
    );
    const { id } = await head.channel({
      kind: "create",
      name: "Volunteer club",
      mode: "open",
      members: [],
      settings: { ...settings, history: "joining" },
    });
    const owner = async () => (await head.directory()).channels.find((row) => row.id === id)!;
    const member = async () => (await sara.directory()).channels.find((row) => row.id === id)!;
    expect((await owner()).canLeave).toBe(false);
    expect(await member()).toMatchObject({ joined: false, members: [], audience: "" });
    const old = await head.send(
      send(DEMO.principal, toChannel(await owner()), "Volunteer archive"),
    );
    const join = (value: boolean) => sara.channel({ kind: "join", channelId: id, join: value });
    try {
      clock.setNow("2026-12-09T15:01:00Z");
      await join(true);
      expect((await member()).canLeave).toBe(true);
      const recent = await head.send(
        send(DEMO.principal, toChannel(await owner()), "Volunteer list"),
      );
      const target = await reply(recent.topicId!);
      const unsent = send(DEMO.teacher, target, "Private volunteer details", {
        scheduledAt: "2026-12-09T15:03:00.000Z",
      });
      await sara.send(unsent);
      const address = { kind: "topic" as const, topicId: recent.topicId! };
      expect((await sara.destinations({ addresses: [address] }))[0]?.title).toBe("Volunteer list");
      await refused(sara.history({ anchor: old.messageId! }), "NOT_FOUND");
      expect((await sara.activity({ channelId: id })).items.map((row) => row.message.body)).toEqual(
        ["Volunteer list"],
      );
      const retry = as(DEMO.teacher, { "idempotency-key": crypto.randomUUID() }).core;
      const find = (query = "Volunteer list") =>
        retry.find({ query, recent: [{ kind: "message", id: recent.messageId! }] });
      const absent = { kind: "NOT_FOUND", items: [], next: "refine" };
      expect(await retry.answer({ query: "Volunteer archive" })).toEqual(absent);
      expect(await find()).toMatchObject({ kind: "FOUND", items: [{ id: recent.messageId }] });
      expect((await find("")).items.map((r) => r.id)).toEqual([recent.messageId]);
      await join(false);
      expect(await find()).toEqual(absent);
      expect(await find("")).toEqual(absent);
      expect(
        await sara.destinations({ addresses: [address, { kind: "channel", channelId: id }] }),
      ).toEqual([]);
      expect((await sara.scheduled()).items).toEqual([
        { kind: "unavailable", clientId: unsent.clientId },
      ]);
      await refused(
        sara.reschedule({
          clientId: unsent.clientId,
          at: "2026-12-16T12:00:00.000Z",
          body: "Edited after removal",
        }),
        "NOT_FOUND",
      );
      await refused(sara.send(send(DEMO.teacher, target, "queued reply")), "NOT_FOUND");
      clock.setNow("2026-12-09T15:02:00Z");
      await join(true);
      expect((await sara.inbox({ channelId: id })).topics).toEqual([]);
      await refused(sara.history({ anchor: recent.messageId! }), "NOT_FOUND");
      expect(await find()).toEqual(absent);
      clock.setNow("2026-12-09T15:04:00Z");
      const before = await sara.pulse({ after: "", wait: false });
      await deliverDue({ schoolId, db: db() });
      const after = await sara.pulse({ after: before.version, wait: false });
      expect(after.version).not.toBe(before.version);
      expect((await head.activity({ phrase: "Private volunteer details" })).items).toEqual([]);
      await sara.reschedule({ clientId: unsent.clientId, at: null, body: "" });
      expect((await sara.scheduled()).items).toEqual([]);
      const widen = {
        kind: "configure" as const,
        channelId: id,
        settings: { ...settings, archived: true },
        audience: (await owner()).audience,
      };
      await refused(head.channel({ ...widen, discloseHistory: false }));
      await head.channel({ ...widen, discloseHistory: true });
      expect((await member()).canStart).toBe(false);
      expect((await sara.history({ anchor: old.messageId! })).topic.canReply).toBe(false);
      await refused(sara.send(send(DEMO.teacher, toChannel(await member()), "Start in archive")));
    } finally {
      clock.setNow(FAKE_SCHOOL_NOW);
    }
  });
  it("enforces scheduled and inactivity closures and permits explicit reopening only", async () => {
    const channel = await makeGroup("Timed duty", [DEMO.teacher]);
    await head.channel({
      kind: "configure",
      channelId: channel.id,
      settings: { ...settings, idleDays: 2 },
      audience: channel.audience,
      discloseHistory: false,
    });
    const current = (await head.directory()).channels.find((row) => row.id === channel.id)!;
    const receipt = await head.send(send(DEMO.principal, toChannel(current), "Schedule and idle"));
    const topicId = receipt.topicId!;
    const target = await reply(topicId);
    const closesAt = "2026-12-09T15:30:00.000Z";
    try {
      await head.organise({ topicId, action: { kind: "closeAt", closesAt } });
      expect((await sara.history({ topicId })).topic.canReply).toBe(true);
      clock.setNow(closesAt);
      expect((await sara.history({ topicId })).topic).toMatchObject({
        resolvedAt: closesAt,
        canReply: false,
      });
      await refused(sara.send(send(DEMO.teacher, target, "Late")));
      await head.organise({ topicId, action: { kind: "reopen" } });
      await sara.send(send(DEMO.teacher, target, "Accepted"));
      clock.setNow("2026-12-11T15:31:00Z");
      expect((await sara.inbox({ channelId: channel.id })).topics).toHaveLength(0);
      expect((await sara.inbox({ channelId: channel.id, filter: "resolved" })).topics).toHaveLength(
        1,
      );
      await refused(sara.send(send(DEMO.teacher, target, "Inactive")));
      await head.organise({ topicId, action: { kind: "reopen" } });
      expect((await sara.resolutions({ topicId })).items.map((r) => r.resolvedBy)).toEqual([
        null,
        null,
      ]);
    } finally {
      clock.setNow(FAKE_SCHOOL_NOW);
    }
  });

  it("requires a separate grant to moderate and keeps reasoned exceptional access within the reported message", async () => {
    const office = as(DEMO.office).staffHub;
    const member = (await office.directory()).channels.find((row) => row.id === "staff")!;
    expect(member).toMatchObject({ canPublish: true, canManage: false });
    const body = "Original handoff under review";
    const post = await sara.send(send(DEMO.teacher, await grade(), body));
    const messageId = post.messageId!;
    const topicId = post.topicId!;
    const edit = { kind: "edit" as const, body: "Changed handoff details", editedAt: null };
    await sara.act({ messageId, action: edit });
    await refused(sara.act({ messageId, action: edit }), "CONFLICT");
    await refused(
      sara.act({ messageId, action: { kind: "report", reason: "Review my own message" } }),
    );
    const review = { messageId, reason: "Check the reported location", purpose: "review" as const };
    await refused(head.inspect(review), "NOT_FOUND");
    await imran.act({
      messageId,
      action: { kind: "report", reason: "Location differs from the register" },
    });
    const r = (await head.reports()).items.find((item) => item.messageId === messageId)!;
    const hold = {
      reportId: r.id,
      decision: "hold" as const,
      reason: "Keep the original while the review is open",
    };
    await refused(imran.reports());
    await refused(office.history({ topicId }), "NOT_FOUND");
    expect((await office.inspect(review)).revisions.map((v) => v.body)).toEqual([body]);
    await refused(office.inspect({ ...review, purpose: "export" }));
    await refused(office.review(hold));
    await refused(office.review({ ...hold, decision: "redact" }));
    await head.review(hold);
    const record = await head.inspect({ ...review, purpose: "export" });
    expect(record).toMatchObject({ held: true, body: edit.body, revisions: [{ body }] });
    expect(record).not.toHaveProperty("reporter");
    await head.review({ ...hold, decision: "redact", reason: "Remove the inaccurate location" });
    const removed = (await sara.history({ topicId })).messages[0]!;
    expect(removed).toMatchObject({ deleted: true, body: "", files: [], quote: null });
    expect((await sara.activity({ phrase: "Changed handoff details" })).items).toEqual([]);
    expect((await head.inspect(review)).revisions.map((v) => v.body)).toEqual([body, edit.body]);
    await head.review({ ...hold, decision: "release", reason: "Review complete" });
    await refused(head.inspect(review), "NOT_FOUND");
    const audit = index.schoolSchema.hubAudit;
    const log = await db()
      .select()
      .from(audit)
      .where(sql`${audit.target} in (${r.id},${messageId})`);
    expect(log.map((l) => l.action)).toEqual(
      expect.arrayContaining([
        "report",
        "edit",
        "review",
        "export",
        "review.hold",
        "review.redact",
        "review.release",
      ]),
    );
    expect(JSON.stringify(log)).not.toContain(body);
    expect(JSON.stringify(log)).not.toContain(edit.body);
    expect(log.find((l) => l.action === "export")?.reason).toBe(review.reason);
  });
  it("routes a report about the principal to an independent reviewer and denies both participants self-review", async () => {
    const office = as(DEMO.office).staffHub;
    const all = (await head.directory()).channels.find((row) => row.id === "staff")!;
    const { messageId } = await head.send(send(DEMO.principal, toChannel(all), "Manager update"));
    await sara.act({
      messageId: messageId!,
      action: { kind: "report", reason: "Refer to the alternate reviewer" },
    });
    const report = (await office.reports()).items.find((r) => r.messageId === messageId)!;
    expect(report).toBeDefined();
    expect((await head.reports()).items.map((r) => r.messageId)).not.toContain(messageId);
    const check = {
      messageId: messageId!,
      purpose: "review" as const,
      reason: "Check for an independent reviewer",
    };
    await refused(head.inspect(check), "NOT_FOUND");
    await refused(head.inspect({ ...check, purpose: "export" }), "NOT_FOUND");
    await refused(
      head.review({ reportId: report.id, decision: "dismiss", reason: "Self-review" }),
      "NOT_FOUND",
    );
    expect((await office.inspect(check)).body).toBe("Manager update");
    await office.review({
      reportId: report.id,
      decision: "dismiss",
      reason: "No further action required",
    });
    const other = await sara.send(send(DEMO.teacher, await grade(), "Test another reviewer"));
    await imran.act({
      messageId: other.messageId!,
      action: { kind: "report", reason: "A second report" },
    });
    const someoneElse = (await head.reports()).items.find((r) => r.messageId === other.messageId);
    expect(someoneElse?.id).toBeDefined();
    await refused(office.inspect({ ...check, messageId: "demo-message-cover" }), "NOT_FOUND");
  });

  it("checks every item in a forward, including after delivery and changes to either audience", async () => {
    const policy = (await head.directory()).policy;
    const origin = await makeGroup("Duty coordinators", [DEMO.teacher, imranId]);
    const target = await makeGroup("Duty handover", [DEMO.teacher, imranId]);
    const team = await sara.send(
      send(DEMO.teacher, toChannel(origin), "Collect the keys with Sara"),
    );
    const extra = await imran.send(
      send(imranId, await reply(team.topicId!), "Leave them in the office"),
    );
    const dest = await sara.send(send(DEMO.teacher, toChannel(target), "Handover notes"));
    const targetId = dest.topicId!;
    const forwarded = {
      clientId: crypto.randomUUID(),
      topicId: targetId,
      audience: target.audience,
      messageIds: [extra.messageId!, team.messageId!],
    };
    await refused(sara.forward(forwarded));
    await head.policy({ ...policy, allowForward: true });
    try {
      const direct = await sara.send(
        send(DEMO.teacher, { kind: "direct", recipients: [imranId] }, "Keep my number private."),
      );
      await refused(
        sara.forward({ ...forwarded, messageIds: [team.messageId!, direct.messageId!] }),
      );
      const main = await sara.history({ topicId: "demo-cover" });
      await refused(
        sara.forward({ ...forwarded, topicId: "demo-cover", audience: main.topic.audience }),
      );
      await sara.forward(forwarded);
      await sara.forward(forwarded);
      const read = async () => (await imran.history({ topicId: targetId })).messages;
      const rows = await read();
      expect(rows).toHaveLength(3);
      expect(rows[1]).toMatchObject({
        originalId: team.messageId,
        authorId: DEMO.teacher,
        forwardedBy: DEMO.teacher,
        canEdit: false,
      });
      expect(rows[2]).toMatchObject({
        originalId: extra.messageId,
        authorId: imranId,
        forwardedBy: DEMO.teacher,
        body: "Leave them in the office",
      });
      const copy = rows[1]!;
      const original = team.messageId!;
      await refused(
        sara.act({
          messageId: copy.id,
          action: { kind: "edit", editedAt: null, body: "A fabricated instruction" },
        }),
      );
      await sara.act({
        messageId: original,
        action: { kind: "edit", editedAt: null, body: "Pick up the corrected list" },
      });
      expect((await read())[1]?.body).toBe("Pick up the corrected list");
      const mine = { topicId: targetId, authorId: DEMO.teacher };
      await imran.act({ messageId: copy.id, action: { kind: "save", saved: true } });
      await imran.act({
        messageId: copy.id,
        action: { kind: "remind", at: "2026-12-09T15:01:00.000Z" },
      });
      clock.setNow("2026-12-09T15:02:00Z");
      expect((await imran.activity(mine)).items).toHaveLength(2);
      expect((await imran.history({ topicId: targetId })).topic.unread).toBe(3);
      expect(await imran.pulse({ after: "", wait: false })).toMatchObject({
        reminder: { messageId: copy.id },
      });
      await head.channel({
        kind: "members",
        channelId: origin.id,
        members: [DEMO.principal, DEMO.teacher],
        audience: origin.audience,
        discloseHistory: false,
      });
      const hidden = await read();
      expect(hidden[1]).toMatchObject({
        originalId: null,
        body: "",
        deleted: true,
        canReact: false,
      });
      expect(JSON.stringify(hidden)).not.toContain(original);
      expect((await imran.activity(mine)).items.map((i) => i.message.id)).toEqual([dest.messageId]);
      expect((await imran.activity({ topicId: targetId, filter: "saved" })).items).toEqual([]);
      expect((await imran.history({ topicId: targetId })).topic.unread).toBe(1);
      expect(await imran.pulse({ after: "", wait: false })).toMatchObject({
        reminder: null,
        reminders: 0,
      });
      expect((await imran.activity({ phrase: "corrected list" })).items).toEqual([]);
      await refused(
        imran.act({ messageId: copy.id, action: { kind: "react", emoji: "👍", active: true } }),
        "NOT_FOUND",
      );
      await refused(imran.forward({ ...forwarded, clientId: crypto.randomUUID() }), "NOT_FOUND");
      await refused(sara.forward({ ...forwarded, clientId: crypto.randomUUID() }));
      await sara.act({ messageId: original, action: { kind: "delete", reason: "Old plan" } });
      expect((await sara.history({ topicId: targetId })).messages[1]).toMatchObject({
        body: "",
        deleted: true,
      });
    } finally {
      clock.setNow(FAKE_SCHOOL_NOW);
      await head.policy(policy);
    }
  });

  it("keeps the complaint out of the list and export, captures reactions, and prevents review through a second report", async () => {
    const office = as(DEMO.office).staffHub;
    const shared = await makeGroup("Report review", [DEMO.teacher, imranId, DEMO.office]);
    const post = await sara.send(send(DEMO.teacher, toChannel(shared), "Review the room number."));
    const messageId = post.messageId!;
    const concern = "The room number needs checking";
    const report = { messageId, action: { kind: "report" as const, reason: concern } };
    await head.act({ messageId, action: { kind: "react", emoji: "🙏", active: true } });
    await imran.act(report);
    await imran.act(report);
    await head.act({ messageId, action: { kind: "react", emoji: "🙏", active: false } });
    const cases = (await head.reports()).items.filter((r) => r.messageId === messageId);
    expect(cases).toHaveLength(1);
    expect(cases[0]).not.toHaveProperty("reporter");
    expect(cases[0]).not.toHaveProperty("reason");
    const check = {
      messageId,
      reportId: cases[0]!.id,
      reason: "Read this particular case",
      purpose: "review" as const,
    };
    const record = await head.inspect(check);
    expect(record).toMatchObject({
      concern,
      reactions: [{ personId: DEMO.principal, emoji: "🙏" }],
    });
    expect((await head.inspect({ ...check, purpose: "export" })).concern).toBeNull();
    await refused(head.inspect({ ...check, reportId: crypto.randomUUID() }), "NOT_FOUND");
    await office.act(report);
    expect((await office.reports()).items.some((r) => r.messageId === messageId)).toBe(false);
    await refused(office.inspect(check), "NOT_FOUND");
    await refused(
      office.review({
        reportId: check.reportId,
        decision: "dismiss",
        reason: "Can't judge my own report",
      }),
      "NOT_FOUND",
    );
  });

  it("orders personal and shared pins across pages without dropping newer topics after an old pin", async () => {
    const channel = (await head.directory()).channels.find((ch) => ch.kind === "staff")!;
    const target: HubTarget = {
      kind: "channel",
      channelId: channel.id,
      title: "",
      audience: channel.audience,
    };
    const ids: string[] = [];
    for (let i = 0; i < 43; i++) {
      const { topicId } = await head.send(send(DEMO.principal, target, "Rota page " + i));
      ids.push(topicId!);
    }
    await head.organise({ topicId: ids[0]!, action: { kind: "pin", pinned: true } });
    await sara.state({ topicId: ids[1]!, action: { kind: "pin", active: true } });
    const scope = { phrase: "Rota page", channelId: channel.id };
    const first = await sara.inbox(scope);
    expect(first.more).toBe(true);
    expect(first.topics.slice(0, 2).map((t) => t.id)).toEqual([ids[1], ids[0]]);
    const second = await sara.inbox({
      ...scope,
      before: first.topics.at(-1)!.latest!.seq,
      beforePinned: false,
    });
    expect(second.more).toBe(false);
    expect([...first.topics, ...second.topics].map((t) => t.id)).toEqual([
      ids[1],
      ids[0],
      ...ids.slice(2).reverse(),
    ]);
    const afterPin = await sara.inbox({
      ...scope,
      before: first.topics[0]!.latest!.seq,
      beforePinned: true,
    });
    expect(afterPin.topics.slice(0, 2).map((t) => t.id)).toEqual([ids[0], ids[42]]);
    expect((await imran.inbox(scope)).topics.slice(0, 2).map((t) => t.id)).toEqual([
      ids[0],
      ids[42],
    ]);
  }, 30000);

  it("shows typing only to the active audience, forgets it after a disconnect and honours the sender's choice", async () => {
    const topicId = "demo-cover";
    const begin = () => sara.state({ topicId, action: { kind: "typing", active: true } });
    const { preferences } = await sara.directory();
    const old = await imran.pulse({ after: "", wait: false });
    try {
      await begin();
      expect((await imran.history({ topicId })).typing).toEqual([DEMO.teacher]);
      expect((await sara.history({ topicId })).typing).toEqual([]);
      expect((await imran.pulse({ after: "", wait: false })).version).toBe(old.version);
      await refused(
        outside.state({ topicId, action: { kind: "typing", active: true } }),
        "NOT_FOUND",
      );
      clock.setNow("2026-12-09T15:00:06Z");
      expect((await imran.history({ topicId })).typing).toEqual([]);
      await begin();
      await sara.send(send(DEMO.teacher, await reply(topicId), "Typing finished"));
      expect((await imran.history({ topicId })).typing).toEqual([]);
      await sara.preferences({ ...preferences, typing: false, available: "busy" });
      await refused(begin());
      expect((await imran.directory()).people.find((p) => p.id === DEMO.teacher)?.available).toBe(
        "busy",
      );
    } finally {
      clock.setNow(FAKE_SCHOOL_NOW);
      await sara.preferences(preferences);
    }
  });

  it("distinguishes groups, direct mentions, quoted replies and follows while keeping routine posts quiet", async () => {
    const room = await makeGroup("Attention committee", [DEMO.teacher, imranId]);
    const root = await head.send(
      send(DEMO.principal, toChannel(room), "Group announcement", { everyone: true }),
    );
    const topicId = root.topicId!;
    const destination = await reply(topicId);
    const status = async () => {
      const s = await sara.pulse({ after: "", wait: false });
      if (s.kind !== "updated") throw new Error("Expected updated status");
      return s;
    };
    const initial = await status();
    expect(initial.latest?.kind).toBe("group");
    await head.send(send(DEMO.principal, destination, "No interruptions"));
    await head.send(
      send(DEMO.principal, destination, "Read when convenient", {
        mentions: [DEMO.teacher],
        silent: true,
      }),
    );
    expect((await status()).alerts).toBe(initial.alerts);
    const combined = await head.send(
      send(DEMO.principal, destination, "Read the duty note", {
        mentions: [DEMO.teacher, DEMO.teacher],
        everyone: true,
      }),
    );
    const after = await status();
    expect(after.alerts).toBe(initial.alerts + 1);
    expect(after.latest).toMatchObject({ kind: "mention", messageId: combined.messageId });
    const filter = async (view: "alerts" | "groups" | "mentions" | "replies") =>
      (await sara.activity({ filter: view, topicId })).items.map((i) => i.message.body);
    expect(await filter("alerts")).toEqual(["Read the duty note", "Group announcement"]);
    expect(await filter("groups")).toEqual(["Read the duty note", "Group announcement"]);
    expect(await filter("mentions")).toEqual(["Read the duty note", "Read when convenient"]);
    const response = await sara.send(send(DEMO.teacher, destination, "Please use gate one."));
    await head.send(
      send(DEMO.principal, destination, "Will do.", {
        quote: { messageId: response.messageId!, passage: "gate one" },
      }),
    );
    expect((await status()).latest?.kind).toBe("reply");
    expect(await filter("replies")).toEqual(["Will do."]);
    await sara.state({ topicId, action: { kind: "mute", active: true } });
    await head.send(send(DEMO.principal, destination, "Muted", { mentions: [DEMO.teacher] }));
    expect((await status()).latest?.topicId).not.toBe(topicId);
    const { preferences } = await sara.directory();
    try {
      await sara.preferences({ ...preferences, mutedChannels: [room.id] });
      await sara.state({ topicId, action: { kind: "follow", active: true } });
      await head.send(send(DEMO.principal, destination, "Followed despite channel mute"));
      expect((await status()).latest).toMatchObject({ kind: "follow", topicId });
    } finally {
      await sara.preferences(preferences);
    }
  });

  it("keeps lesson, overnight, snoozed and holiday messages readable without interruptions", async () => {
    const { preferences, policy } = await sara.directory();
    const topicId = "demo-cover";
    const dest = await reply(topicId);
    const note = (text: string) =>
      imran.send(send(imranId, dest, text, { mentions: [DEMO.teacher] }));
    try {
      clock.setNow("2026-12-09T13:15:00Z"); // Wednesday 08:15 in New York
      await sara.preferences({ ...preferences, pauseInClass: true });
      await note("Duty notice in class");
      clock.setNow("2026-12-09T21:30:00Z");
      await note("Duty notice after class");
      await sara.preferences({ ...preferences, snoozeUntil: "2026-12-09T22:00:00.000Z" });
      await note("Duty notice during a pause");
      await head.policy({ ...policy, holidays: ["2026-12-09"] });
      clock.setNow("2026-12-09T22:30:00Z");
      await note("Duty notice during a holiday");
      await head.policy(policy);
      await sara.preferences(preferences);
      await as(DEMO.teacher).core.setQuietHours({ kind: "daily", from: "21:00", to: "07:00" });
      clock.setNow("2026-12-10T03:00:00Z");
      await note("Duty notice overnight");
      clock.setNow("2026-12-10T12:00:00Z");
      await note("Duty notice at opening");
      const scope = { topicId, phrase: "Duty notice" };
      expect((await sara.activity({ ...scope, filter: "mentions" })).items).toHaveLength(6);
      expect(
        (await sara.activity({ ...scope, filter: "alerts" })).items.map((i) => i.message.body),
      ).toEqual(["Duty notice at opening", "Duty notice after class"]);
    } finally {
      const { person } = index.schoolSchema;
      await db().update(person).set({ quietHours: null }).where(eq(person.id, DEMO.teacher));
      clock.setNow(FAKE_SCHOOL_NOW);
      await sara.preferences(preferences);
      await head.policy(policy);
    }
  });

  it("applies eligibility, suggestions, withdrawals, result timing and locked ballots on the server", async () => {
    const room = await makeGroup("Vote timing", [
      DEMO.teacher,
      imranId,
      DEMO.homeroomTeacher,
      DEMO.office,
    ]);
    const poll: HubPoll = {
      question: "Which table?",
      options: ["By the door", "By the window"],
      mode: "one",
      changes: true,
      anonymous: false,
      suggestions: true,
      results: "voted",
      eligible: [DEMO.teacher, imranId],
      closesAt: null,
    };
    const post = async (extra: Partial<HubPoll>) =>
      (await head.send(send(DEMO.principal, toChannel(room), "", { poll: { ...poll, ...extra } })))
        .messageId!;
    const id = await post({});
    const see = async (client: typeof sara, anchor = id) =>
      (await client.history({ anchor })).messages.find((m) => m.id === anchor)!.poll!;
    const vote = (client: typeof sara, choices: number[], messageId = id) =>
      client.act({ messageId, action: { kind: "vote", choices } });
    const suggest = (client: typeof sara, option: string) =>
      client.act({ messageId: id, action: { kind: "suggest", option } });
    expect((await see(sara)).tallies).toBeNull();
    expect((await see(head)).mayVote).toBe(false);
    await refused(vote(head, [0]));
    await refused(suggest(head, "Desk"));
    await refused(vote(sara, [1, 0]), "BAD_REQUEST");
    await refused(vote(sara, [0, 0]), "BAD_REQUEST");
    await refused(suggest(sara, "BY THE DOOR"), "BAD_REQUEST");
    await vote(imran, [0]);
    await suggest(sara, "By the wall");
    expect((await see(sara)).options).toEqual(["By the door", "By the window", "By the wall"]);
    expect((await see(sara)).tallies).toBeNull();
    await vote(sara, [2]);
    expect((await see(sara)).tallies?.map((o) => o.total)).toEqual([1, 0, 1]);
    await vote(sara, []);
    expect((await see(sara)).tallies).toBeNull();
    await refused(
      sara.act({ messageId: id, action: { kind: "closePoll", closed: true, closesAt: null } }),
    );
    await head.act({ messageId: id, action: { kind: "closePoll", closed: true, closesAt: null } });
    expect((await see(sara)).tallies?.map((o) => o.total)).toEqual([1, 0, 0]);
    await refused(suggest(imran, "More"));
    await head.act({
      messageId: id,
      action: { kind: "closePoll", closed: false, closesAt: "2026-12-10T15:00:00.000Z" },
    });
    await vote(sara, [1]);
    const fixed = await post({
      mode: "yesNoMaybe",
      options: ["Yes", "No", "Maybe"],
      changes: false,
      results: "organiser",
    });
    await vote(sara, [2], fixed);
    await vote(sara, [2], fixed);
    await refused(vote(sara, [], fixed), "CONFLICT");
    await refused(vote(sara, [1], fixed), "CONFLICT");
    expect((await see(sara, fixed)).tallies).toBeNull();
    expect((await see(head, fixed)).tallies?.[2]).toEqual({ total: 1, voters: [DEMO.teacher] });
    await refused(post({ anonymous: true }), "BAD_REQUEST");
    const secret = await post({
      anonymous: true,
      eligible: [],
      mode: "many",
      results: "immediate",
    });
    await vote(sara, [1, 0], secret);
    await vote(imran, [0], secret);
    await head.act({
      messageId: secret,
      action: { kind: "closePoll", closed: true, closesAt: null },
    });
    const small = await see(head, secret);
    expect(small).toMatchObject({
      closed: true,
      results: "closed",
      tallies: null,
      suggestions: false,
    });
    expect(small).not.toHaveProperty("eligible");
    await refused(
      head.act({ messageId: secret, action: { kind: "closePoll", closed: false, closesAt: null } }),
    );
  });

  it("does not restore a departed member's private invitations or old deliveries on rehiring", async () => {
    const personId = DEMO.newStaff;
    const core = as(DEMO.principal).core;
    const employee = as(personId).staffHub;
    const role = { roleId: "role-office", personId };
    const hire = () => core.giveRole({ ...role, scope: { kind: "school" } });
    await hire();
    const committee = await makeGroup("Private interview rota", [personId]);
    const post = await head.send(
      send(DEMO.principal, toChannel(committee), "Prepare interview notes"),
    );
    const anchor = { anchor: post.messageId! };
    expect((await employee.history(anchor)).messages).toHaveLength(1);
    const scheduledAt = "2026-12-09T15:20:00.000Z";
    const pending = send(
      personId,
      { kind: "direct", recipients: [DEMO.principal] },
      "Old job handover",
      { scheduledAt },
    );
    await employee.send(pending);
    const incoming = send(
      DEMO.principal,
      { kind: "direct", recipients: [personId] },
      "A message for the former team",
      { scheduledAt },
    );
    await head.send(incoming);
    const before = await sara.pulse({ after: "", wait: false });
    await core.takeRole(role);
    expect((await sara.pulse({ after: before.version, wait: false })).version).not.toBe(
      before.version,
    );
    await refused(employee.directory());
    await hire();
    try {
      clock.setNow("2026-12-09T15:21:00Z");
      await deliverDue({ schoolId, db: db() });
      expect((await head.activity({ phrase: pending.body })).items).toHaveLength(0);
      expect((await employee.directory()).channels.map((row) => row.id)).not.toContain(
        committee.id,
      );
      await refused(employee.history(anchor), "NOT_FOUND");
      expect((await employee.scheduled()).items).toHaveLength(0);
      expect((await employee.activity({ phrase: incoming.body })).items).toHaveLength(0);
      expect((await head.scheduled()).items).toMatchObject([{ kind: "scheduled", failed: true }]);
      await head.reschedule({ clientId: incoming.clientId, at: null, body: "" });
    } finally {
      clock.setNow(FAKE_SCHOOL_NOW);
      await core.takeRole(role);
    }
  });

  it("denies search, links, writes and counts immediately after a grade transfer", async () => {
    const sm = index.schoolSchema.sectionMember;
    const where = and(
      eq(sm.personId, imranId),
      eq(sm.kind, "teacher"),
      sql`${sm.sectionId} in (select id from section where grade_level=6)`,
    );
    const target = await reply("demo-cover");
    await db().update(sm).set({ endsOn: "2026-12-08" }).where(where);
    try {
      expect((await imran.activity({ phrase: "courtyard" })).items).toEqual([]);
      expect((await imran.inbox({})).topics.map((t) => t.id)).not.toContain("demo-cover");
      await refused(imran.history({ anchor: "demo-message-cover" }), "NOT_FOUND");
      await refused(imran.send(send(imranId, target, "No")), "NOT_FOUND");
      await refused(sara.send(send(DEMO.teacher, target, "Changed audience")), "CONFLICT");
    } finally {
      await db().update(sm).set({ endsOn: null }).where(where);
    }
  });

  it("restores staff history, including an admission after the last topic, and accepts new posts", async () => {
    const admin = await import("./admin.ts");
    const { id } = await head.channel({
      kind: "create",
      name: "Late starters",
      mode: "managed",
      members: [DEMO.teacher],
      settings: { ...settings, history: "joining" },
    });
    const channel = async () => (await head.directory()).channels.find((c) => c.id === id)!;
    const original = await head.send(
      send(DEMO.principal, toChannel(await channel()), "Before admission"),
    );
    await head.channel({
      kind: "members",
      channelId: id,
      members: [DEMO.principal, DEMO.teacher, imranId],
      audience: (await channel()).audience,
      discloseHistory: false,
    });
    const pending = send(
      DEMO.teacher,
      toChannel(await channel()),
      "Early shift handover after recovery",
      {
        scheduledAt: "2026-12-09T15:12:00.000Z",
      },
    );
    await sara.send(pending);
    const dir = await mkdtemp(joinPath(tmpdir(), "staff-hub-restore-"));
    try {
      const { file } = (await admin.backup({ school: schoolId, dir })).schools[0]!;
      await admin.restore({ file, yes: true });
      const anchor = original.messageId!;
      expect((await sara.history({ anchor })).topic.id).toBe(original.topicId);
      await refused(imran.history({ anchor }), "NOT_FOUND");
      const posted = await imran.send(
        send(imranId, toChannel(await channel()), "First shift after restore"),
      );
      expect((await imran.history({ anchor: posted.messageId! })).topic.id).toBe(posted.topicId);
      clock.setNow("2026-12-09T15:13:00.000Z");
      await deliverDue({ schoolId, db: db() });
      await deliverDue({ schoolId, db: db() });
      expect((await imran.activity({ phrase: pending.body })).items).toHaveLength(1);
      expect((await sara.scheduled()).items).toEqual([]);
      await head.channel({
        kind: "configure",
        channelId: id,
        audience: (await channel()).audience,
        settings,
        discloseHistory: true,
      });
    } finally {
      clock.setNow(FAKE_SCHOOL_NOW);
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it("returns after queuing a PDF even when storage has not responded yet", async () => {
    const { indexUpload } = await import("./attachment-text.ts");
    let finish!: (value: undefined) => void;
    const file = new Promise<undefined>((resolve) => {
      finish = resolve;
    });
    const f = index.schoolSchema.fileText;
    const key = "waiting.pdf";
    const content = async () => (await db().select().from(f).where(eq(f.key, key)))[0]?.content;
    try {
      await indexUpload({ get: () => file }, { db: db(), schoolId }, key);
      expect(await content()).toBeNull();
    } finally {
      finish(undefined);
    }
    await expect.poll(content).toBe("");
  });

  it("retries failed reads, indexes the next file and never revives pruned text", async () => {
    const { indexAttachments } = await import("./attachment-text.ts");
    const f = index.schoolSchema.fileText;
    const school = { db: db(), schoolId };
    const keys = ["a.txt", "b.txt", "c.txt"];
    await db()
      .insert(f)
      .values(keys.map((key) => ({ key })));
    const rows = async () =>
      (await db().select().from(f).where(inArray(f.key, keys)).orderBy(f.key)).map(
        (row) => row.content,
      );
    const file = () => ({ body: new Blob(["example"]).stream(), size: 7, type: "text/plain" });
    await expect(
      indexAttachments(
        {
          get: async (_, key) => {
            if (key === "a.txt") throw new Error("Storage interrupted");
            if (key === "b.txt") await db().update(f).set({ content: "" }).where(eq(f.key, key));
            return file();
          },
        },
        school,
      ),
    ).rejects.toThrow("Attachment read deferred");
    expect(await rows()).toEqual([null, "", "example"]);
    await indexAttachments({ get: async () => file() }, school);
    expect(await rows()).toEqual(["example", "", "example"]);
  });

  it("stops retrying a PDF after three parser timeouts across sweeps", async () => {
    const { indexAttachments } = await import("./attachment-text.ts");
    const parser = await import("./pdf-text.ts");
    const read = vi.spyOn(parser, "pdfText").mockRejectedValue(new parser.PdfTimeout());
    const table = index.schoolSchema.fileText;
    const key = "always-slow.pdf";
    const inspect = async () => (await db().select().from(table).where(eq(table.key, key)))[0];
    const sweep = () =>
      indexAttachments(
        {
          get: async () => ({ body: new Blob(["pdf"]).stream(), size: 3, type: "application/pdf" }),
        },
        { db: db(), schoolId },
        key,
      );
    try {
      await db().insert(table).values({ key });
      await sweep();
      expect(await inspect()).toMatchObject({ content: null, timeouts: 1 });
      await sweep();
      await sweep();
      await sweep();
      expect(await inspect()).toMatchObject({ content: "", timeouts: 3 });
      expect(read).toHaveBeenCalledTimes(3);
    } finally {
      read.mockRestore();
    }
  });

  it("invalidates abandoned attachments while retaining delivered and scheduled files", async () => {
    const admin = await import("./admin.ts");
    const { config } = await import("./config.ts");
    const saved = { FILE_STORAGE_DIR: config.FILE_STORAGE_DIR, S3_BUCKET: config.S3_BUCKET };
    const cookie = await as.cookie(DEMO.teacher);
    const dir = await mkdtemp(joinPath(tmpdir(), "staff-hub-prune-"));
    config.FILE_STORAGE_DIR = dir;
    config.S3_BUCKET = undefined;
    const upload = async (name: string) => {
      const response = await app.fetch(
        new Request("http://localhost/files", {
          method: "POST",
          headers: { cookie, "content-type": "text/plain", "x-staff-hub": "1" },
          body: name + " encrypted exercise",
        }),
      );
      expect(response.status).toBe(201);
      const { key } = z.object({ key: z.string() }).parse(await response.json());
      const lastWeek = new Date(Date.now() - 7 * 86400000);
      await utimes(joinPath(dir, schoolId, key), lastWeek, lastWeek);
      return { key, name, type: "text/plain", caption: "" };
    };
    try {
      const abandoned = await upload("abandoned.txt");
      const posted = await upload("posted.txt");
      const second = await upload("second.txt");
      const pending = await upload("pending.txt");
      const target = await grade();
      const now = send(DEMO.teacher, target, "Rota", { files: [posted, second] });
      await sara.send(now);
      const query = "type:document encrypted exercise";
      const documents = await as(imranId).core.find({ query });
      expect(documents.kind).toBe("AMBIGUOUS");
      expect(documents.items.map((item) => item.title).toSorted()).toEqual([
        posted.name,
        second.name,
      ]);
      expect(new Set(documents.items.map((item) => item.id)).size).toBe(2);
      const one = await as(imranId).core.find({ query: "type:document posted.txt" });
      expect(one.items).toMatchObject([
        { title: posted.name, detail: "posted.txt encrypted exercise" },
      ]);
      const recent = one.items.map(({ kind, id }) => ({ kind, id }));
      expect((await as(imranId).core.find({ query: "", recent })).items).toMatchObject([
        { title: posted.name },
      ]);
      expect((await as(DEMO.homeroomTeacher).core.find({ query: "", recent })).items).toEqual([]);
      expect(await as(DEMO.homeroomTeacher).core.find({ query })).toEqual({
        kind: "NOT_FOUND",
        items: [],
        next: "refine",
      });
      const later = send(DEMO.teacher, target, "Lunch shift", {
        files: [pending],
        scheduledAt: "2026-12-09T15:28:00.000Z",
      });
      await sara.send(later);
      const result = await admin.pruneFiles({ school: schoolId, graceHours: 24 });
      expect(result.schools[0]?.removed).toEqual([abandoned.key]);
      const { createStorage } = await import("./storage.ts");
      const storage = createStorage();
      expect(await storage.get(schoolId, abandoned.key)).toBeUndefined();
      // A delayed deletion or a file-only restore cannot make an expired preview usable again.
      const bytes = new Blob([abandoned.name]);
      await storage.restore(schoolId, abandoned.key, {
        body: bytes.stream(),
        size: bytes.size,
        type: abandoned.type,
      });
      const url = "http://localhost/files/" + abandoned.key;
      expect((await app.fetch(new Request(url, { headers: { cookie } }))).status).toBe(404);
      const expired = send(DEMO.teacher, target, "Outdated document", { files: [abandoned] });
      // Never reveal whether a key expired, belongs to a colleague or is already in use.
      const unavailable = { code: "BAD_REQUEST", data: { reason: "attachmentUnavailable" } };
      await expect(sara.send(expired)).rejects.toMatchObject(unavailable);
      await expect(sara.send({ ...expired, scheduledAt: later.scheduledAt })).rejects.toMatchObject(
        unavailable,
      );
      await expect(sara.send({ ...expired, files: [posted] })).rejects.toMatchObject(unavailable);
      await expect(
        imran.send({ ...expired, senderId: imranId, files: [pending] }),
      ).rejects.toMatchObject(unavailable);
      expect((await imran.activity({ phrase: expired.body })).items).toEqual([]);
      const replacement = await upload("replacement.txt");
      const retry = { ...expired, files: [replacement] };
      const receipt = await sara.send(retry);
      expect(await sara.send(retry)).toEqual(receipt);
      expect((await imran.activity({ phrase: expired.body })).items).toHaveLength(1);
      clock.setNow("2026-12-09T15:29:00.000Z");
      await deliverDue({ schoolId, db: db() });
      const reader = await as.cookie(imranId);
      const download = async (key: string) =>
        app.fetch(new Request("http://localhost/files/" + key, { headers: { cookie: reader } }));
      expect(await (await download(posted.key)).text()).toBe(posted.name + " encrypted exercise");
      expect(await (await download(pending.key)).text()).toBe(pending.name + " encrypted exercise");
      expect(await (await download(replacement.key)).text()).toBe(
        replacement.name + " encrypted exercise",
      );
      expect((await download(abandoned.key)).status).toBe(404);
    } finally {
      Object.assign(config, saved);
      clock.setNow(FAKE_SCHOOL_NOW);
      await rm(dir, { recursive: true, force: true });
    }
  });

  // Last: the upgrade statement runs over every seeded conversation.
  it("upgrades without bringing back what was read long ago, and never drops an unread message (issue 848)", async () => {
    const group = await makeGroup("Old cover", [DEMO.teacher, imranId]);
    const ask = async (body: string, age: number) => {
      const sent = await imran.send(
        send(imranId, toChannel(group), body, { mentions: [DEMO.teacher] }),
      );
      const { hubMessage } = index.schoolSchema;
      await db()
        .update(hubMessage)
        .set({ sentAt: new Date(Date.now() - age * 86400000).toISOString() })
        .where(eq(hubMessage.topicId, sent.topicId!));
      return sent.topicId!;
    };
    const read = async (topicId: string) => {
      const seq = (await sara.history({ topicId })).messages.at(-1)!.seq;
      await sara.state({ topicId, action: { kind: "read", through: seq } });
    };
    const old = await ask("Old and read", 60);
    const unread = await ask("Old and unread", 60);
    const fresh = await ask("Read this week", 1);
    await read(old);
    await read(fresh);
    const migration = await readFile(
      new URL("../drizzle/school/0069_staff_hub_kept_waiting.sql", import.meta.url),
      "utf8",
    );
    await db().execute(sql.raw(migration.split("--> statement-breakpoint").at(-1)!));
    const waiting = (await sara.front()).items.map((i) => i.topicId);
    expect(waiting).not.toContain(old);
    expect(waiting).toEqual(expect.arrayContaining([unread, fresh]));
  });
});

it("shortens at a sentence or word without breaking a surrogate pair", () => {
  expect(hubTitle("Lunch duty? Please help.")).toBe("Lunch duty?");
  expect(hubTitle("word ".repeat(30)).length).toBeLessThanOrEqual(80);
  expect(hubTitle("😃".repeat(64))).not.toMatch(/[\uD800-\uDBFF]…/u);
});
