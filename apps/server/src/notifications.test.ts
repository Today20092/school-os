// Needs PostgreSQL: set CONTROL_DATABASE_URL (CI does). Email goes to a local SMTP capture server.
import { PersonId } from "@school-os/contract";
import { generateDataset } from "@school-os/fake-data";
import { SMTPServer } from "smtp-server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { suiteDatabases } from "./test-databases.ts";
import { describePostgres } from "./testing.ts";
import type { SchoolConnection } from "./db/index.ts";

const kid = PersonId.parse("kid");
const mum = PersonId.parse("mum");
const dad = PersonId.parse("dad");

type Mail = { to: string[]; raw: string };

describePostgres("notifications on PostgreSQL", () => {
  let school: SchoolConnection;
  let n: import("./notifications.ts").Notifications;
  let closeAll: () => Promise<void>;
  let dbName: string;
  const mails: Mail[] = [];
  const texts: { to: string; text: string }[] = [];
  const pushes: { endpoint: string; payload: string }[] = [];
  const queued: { schoolId: string; noticeId: string }[] = [];
  const smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ["STARTTLS"],
    onData(stream, session, done) {
      let raw = "";
      stream.on("data", (chunk: Buffer) => (raw += chunk.toString()));
      stream.on("end", () => {
        // Undo quoted-printable soft breaks and escapes, enough to read the text.
        raw = raw.replace(/=\r\n/g, "").replace(/=3D/g, "=");
        mails.push({ to: session.envelope.rcptTo.map((r) => r.address), raw });
        done();
      });
    },
  });

  beforeAll(async () => {
    await new Promise<void>((resolve) => smtp.listen(2526, "127.0.0.1", resolve));
    const index = await import("./db/index.ts");
    const { ensureDatabase, migrateSchool } = await import("./db/migrate.ts");
    closeAll = index.closeAll;
    const url = new URL(index.CONTROL_DATABASE_URL);
    url.pathname = `/school_os_notify_test_${process.pid}_${Date.now()}`;
    dbName = url.pathname.slice(1);
    await ensureDatabase(url.toString());
    await migrateSchool(url.toString());
    const db = index.schoolDb(url.toString());
    const t = index.schoolSchema;
    school = { schoolId: "notify-school", db };
    await db.insert(t.school).values({
      id: school.schoolId,
      name: "Notify",
      shortName: "N",
      accentHue: 0,
      timeZone: "UTC",
      scoreScale: generateDataset().school.scoreScale,
    });
    const person = (id: PersonId, roles: ("student" | "parent")[], phone?: string) => ({
      id,
      schoolId: school.schoolId,
      givenName: id,
      familyName: "Test",
      email: `${id}@example.test`,
      phone: phone ?? null,
      roles,
    });
    await db
      .insert(t.person)
      .values([
        person(kid, ["student"]),
        person(mum, ["parent"], "+15550001"),
        person(dad, ["parent"], "+15550002"),
      ]);
    const link = (id: string, guardianId: PersonId, receivesNotices: boolean) => ({
      id,
      schoolId: school.schoolId,
      guardianId,
      studentId: kid,
      seesGrades: true,
      receivesNotices,
      canPickUp: true,
      separateHousehold: true,
    });
    await db.insert(t.guardianship).values([link("g1", mum, true), link("g2", dad, false)]);

    const { createNotifications, smtpEmail } = await import("./notifications.ts");
    n = createNotifications({
      schoolFor: async () => school,
      enqueue: async (batch) => void queued.push(...batch),
      email: smtpEmail("smtp://127.0.0.1:2526", "school@example.test"),
      sms: async (to, text) => {
        texts.push({ to, text });
        return { kind: "accepted", status: "queued", id: `SM${texts.length}` };
      },
      push: async (sub, payload) => void pushes.push({ endpoint: sub.endpoint, payload }),
      signInLink: async (_school, email) => `https://school.test/auth/link?for=${email}`,
    });
  }, 60_000);

  afterAll(async () => {
    await new Promise<void>((resolve) => smtp.close(resolve));
    await closeAll();
    await suiteDatabases("cleanup").drop(dbName);
  }, 60_000);

  const deliverQueued = async () => {
    for (const job of queued.splice(0)) await n.deliver(job);
  };

  it("stores a notice in the inbox of guardians who receive notices, and queues delivery", async () => {
    await n.send(school, { title: "Trip", body: "Trip on Friday.", guardiansOf: [kid] });
    expect((await n.inbox(school, mum)).map((x) => x.title)).toEqual(["Trip"]);
    expect(await n.inbox(school, dad)).toEqual([]);
    expect(queued).toHaveLength(1);
  });

  it("stores several notices at once, each to its own recipients", async () => {
    const { createNotifications } = await import("./notifications.ts");
    const quiet = createNotifications({
      schoolFor: async () => school,
      enqueue: async () => undefined,
      email: async () => undefined,
      signInLink: async () => "",
    });
    const ids = await quiet.store(school, [
      { title: "Ordinary", body: "Hi", guardiansOf: [kid] },
      { title: "Urgent", body: "Now", guardiansOf: [kid], emergency: true },
    ]);
    // Queued, so the recovery test below never finds them.
    await quiet.enqueue(school, ids);
    const { notice } = await import("./db/school-schema.ts");
    const rows = (await school.db.select().from(notice)).filter((r) => ids.includes(r.id));
    const to = (title: string) =>
      rows
        .filter((r) => r.title === title)
        .map((r) => r.recipientId)
        .toSorted();
    expect(to("Ordinary")).toEqual([mum]);
    expect(to("Urgent")).toEqual([dad, mum].toSorted());
  });

  it("emails each recipient alone, with a sign-in link, and sends no SMS for ordinary notices", async () => {
    await deliverQueued();
    expect(mails).toHaveLength(1);
    expect(mails[0]!.to).toEqual(["mum@example.test"]);
    expect(mails[0]!.raw).toContain("Trip on Friday.");
    expect(mails[0]!.raw).toContain("https://school.test/auth/link?for=mum@example.test");
    expect(mails[0]!.raw).not.toContain("dad@example.test");
    expect(texts).toEqual([]);
  });

  it("sends an emergency to every guardian, by SMS too, and logs each delivery", async () => {
    mails.length = 0;
    const ids = await n.send(school, {
      title: "Closed",
      body: "School closed today.",
      emergency: true,
      guardiansOf: [kid],
    });
    await deliverQueued();
    expect(texts.map((x) => x.to).toSorted((a, b) => a.localeCompare(b))).toEqual([
      "+15550001",
      "+15550002",
    ]);
    expect(mails.map((m) => m.to[0] ?? "").toSorted((a, b) => a.localeCompare(b))).toEqual([
      "dad@example.test",
      "mum@example.test",
    ]);
    const log = await n.deliveries(school, ids[0]!);
    expect(
      log.map((d) => `${d.channel}:${d.status}`).toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(["email:sent", "sms:queued"]);
  });

  it("does not send a channel twice when a delivery job is retried", async () => {
    texts.length = 0;
    const [id] = await n.send(school, { title: "X", body: "Y", emergency: true, people: [mum] });
    await n.deliver({ schoolId: school.schoolId, noticeId: id! });
    await n.deliver({ schoolId: school.schoolId, noticeId: id! });
    queued.length = 0;
    expect(texts).toHaveLength(1);
  });

  it("pushes notices to each saved device", async () => {
    await n.savePushSubscription(school, mum, {
      endpoint: "https://fcm.googleapis.com/fcm/send/1",
      keys: { p256dh: "k", auth: "a" },
    });
    await n.send(school, { title: "Push", body: "Hello", people: [mum] });
    await deliverQueued();
    expect(pushes.map((p) => p.endpoint)).toEqual(["https://fcm.googleapis.com/fcm/send/1"]);
    expect(JSON.parse(pushes[0]!.payload)).toMatchObject({ title: "Push", body: "Hello" });
  });

  it("still texts an emergency when email is down, and retries only the email", async () => {
    const { createNotifications } = await import("./notifications.ts");
    const sent: string[] = [];
    let emailDown = true;
    const jobs: { schoolId: string; noticeId: string }[] = [];
    const flaky = createNotifications({
      schoolFor: async () => school,
      enqueue: async (batch) => void jobs.push(...batch),
      email: async (mail) => {
        if (emailDown) throw new Error("SMTP unreachable");
        sent.push(`email ${mail.to}`);
      },
      sms: async (to) => {
        sent.push(`sms ${to}`);
        return { kind: "accepted", status: "queued" };
      },
      signInLink: async () => "https://school.test/link",
    });
    const [id] = await flaky.send(school, {
      title: "Fire",
      body: "Leave now.",
      emergency: true,
      people: [mum],
    });
    const job = { schoolId: school.schoolId, noticeId: id! };
    await expect(flaky.deliver(job)).rejects.toThrow(/not fully delivered/);
    expect(sent).toEqual(["sms +15550001"]);
    emailDown = false;
    await flaky.deliver(job);
    expect(sent).toEqual(["sms +15550001", expect.stringMatching(/^email /)]);
  });

  it("forgets a device the push service says is gone, and still reaches the others", async () => {
    const { createNotifications } = await import("./notifications.ts");
    await n.savePushSubscription(school, dad, {
      endpoint: "https://push.test/gone",
      keys: { p256dh: "k", auth: "a" },
    });
    await n.savePushSubscription(school, dad, {
      endpoint: "https://push.test/live",
      keys: { p256dh: "k", auth: "a" },
    });
    const reached: string[] = [];
    const pusher = createNotifications({
      schoolFor: async () => school,
      enqueue: async () => undefined,
      email: async () => undefined,
      push: async (sub) => {
        if (sub.endpoint.endsWith("/gone"))
          throw Object.assign(new Error("Gone"), { statusCode: 410 });
        reached.push(sub.endpoint);
      },
      signInLink: async () => "https://school.test/link",
    });
    const [id] = await pusher.send(school, { title: "Hi", body: "Hello", people: [dad] });
    await pusher.deliver({ schoolId: school.schoolId, noticeId: id! });
    expect(reached).toEqual(["https://push.test/live"]);
    const { pushSubscription } = await import("./db/school-schema.ts");
    const left = await school.db.select().from(pushSubscription);
    expect(left.filter((s) => s.personId === dad).map((s) => s.endpoint)).toEqual([
      "https://push.test/live",
    ]);
  });

  it("makes a real one-time sign-in link for a notice email, without sending a second email", async () => {
    const { devOutbox, signInLinkFor } = await import("./auth.ts");
    const before = devOutbox.length;
    const url = await signInLinkFor(school, "mum@example.test", "https://school.test", "/inbox");
    expect(url).toMatch(/^https:\/\/school\.test\/auth\/magic-link\/verify\?token=[\w-]+/);
    expect(devOutbox.length).toBe(before);
  });

  it("returns only a person's newest notices, newest first", async () => {
    const { INBOX_LIMIT } = await import("./notifications.ts");
    const { schoolSchema: t } = await import("./db/index.ts");
    const base = Date.parse("2020-01-01T00:00:00Z");
    await school.db.insert(t.notice).values(
      Array.from({ length: INBOX_LIMIT + 1 }, (_, i) => ({
        id: `old-${i}`,
        schoolId: school.schoolId,
        recipientId: dad,
        title: `Old ${i}`,
        body: "x",
        createdAt: new Date(base + i * 60_000).toISOString(),
        // Delivered long ago, so the outbox sweep in the recovery test leaves them alone.
        queuedAt: new Date(base + i * 60_000).toISOString(),
      })),
    );
    const got = await n.inbox(school, dad);
    expect(got).toHaveLength(INBOX_LIMIT);
    expect(got.map((x) => x.title)).toContain(`Old ${INBOX_LIMIT}`);
    expect(got.map((x) => x.title)).not.toContain("Old 0");
  });

  it("queues a many-recipient notice in one batch and marks each notice queued", async () => {
    const batches: { schoolId: string; noticeId: string }[][] = [];
    const { createNotifications } = await import("./notifications.ts");
    const batcher = createNotifications({
      schoolFor: async () => school,
      enqueue: async (batch) => void batches.push(batch),
      email: async () => undefined,
      signInLink: async () => "",
    });
    const ids = await batcher.send(school, {
      title: "Two",
      body: "Both",
      emergency: true,
      guardiansOf: [kid],
    });
    expect(ids).toHaveLength(2);
    expect(batches.map((b) => b.map((j) => j.noticeId).toSorted())).toEqual([ids.toSorted()]);
    const { schoolSchema: t } = await import("./db/index.ts");
    const { inArray } = await import("drizzle-orm");
    const rows = await school.db.select().from(t.notice).where(inArray(t.notice.id, ids));
    expect(rows.every((r) => r.queuedAt !== null)).toBe(true);
  });

  it("holds email and push until quiet hours end on the school's clock, and the inbox has the notice at once (issue 759)", async () => {
    const { createNotifications, deliveryJobId } = await import("./notifications.ts");
    const { setNow } = await import("./clock.ts");
    const { schoolSchema: t } = await import("./db/index.ts");
    const { eq } = await import("drizzle-orm");
    const { db } = school;
    type Job = Parameters<typeof n.deliver>[0];
    const jobs: { job: Job; after: number }[] = [];
    const sent: string[] = [];
    const night = createNotifications({
      schoolFor: async () => school,
      enqueue: async (batch, after = 0) => void jobs.push(...batch.map((job) => ({ job, after }))),
      email: async (mail) => void sent.push(`email ${mail.subject}`),
      push: async (_sub, payload) => void sent.push(`push ${JSON.parse(payload).title}`),
      sms: async () => ({ kind: "accepted", status: "queued" }),
      signInLink: async () => "https://school.test/link",
    });
    /** Runs what is queued now; what it holds stays queued. */
    const run = async () => {
      for (const { job } of jobs.splice(0)) await night.deliver(job);
    };
    const tell = async (title: string, more = {}) => {
      await night.send(school, { title, body: "x", people: [mum], ...more });
      await run();
    };
    const own = (quietHours: typeof t.person.$inferInsert.quietHours) =>
      db.update(t.person).set({ quietHours }).where(eq(t.person.id, mum));
    try {
      await db.update(t.school).set({
        timeZone: "America/New_York",
        quietHours: { kind: "daily", from: "21:00", to: "07:00" },
      });
      await db.delete(t.pushSubscription);
      await night.savePushSubscription(school, mum, {
        endpoint: "https://push.test/night",
        keys: { p256dh: "k", auth: "a" },
      });
      setNow("2026-12-10T01:59:00Z"); // 8:59 PM
      await tell("Evening");
      expect(sent.splice(0)).toEqual(["email Evening", "push Evening"]);

      setNow("2026-12-10T02:00:00Z"); // 9:00 PM: the school's start counts, she chose nothing
      await tell("Night");
      expect(sent).toEqual([]);
      expect((await night.inbox(school, mum)).map((x) => x.title)).toContain("Night");
      expect(jobs).toEqual([{ job: expect.objectContaining({ waits: 1 }), after: 3600 }]);
      const { noticeId } = jobs[0]!.job;
      expect(deliveryJobId(noticeId, 1)).not.toBe(deliveryJobId(noticeId));

      // Neither an emergency nor news about today waits.
      const held = jobs.splice(0);
      await tell("Fire", { emergency: true });
      await tell("No practice", { atOnce: true });
      expect(sent.splice(0)).toEqual([
        "email Fire",
        "push Fire",
        "email No practice",
        "push No practice",
      ]);
      jobs.push(...held);

      setNow("2026-12-10T11:40:00Z"); // 6:40 AM, past midnight
      await run();
      expect(sent).toEqual([]);
      expect(jobs).toEqual([{ job: expect.objectContaining({ waits: 2 }), after: 1200 }]);
      setNow("2026-12-10T12:00:00Z"); // 7:00 AM
      await run();
      expect(sent.splice(0)).toEqual(["email Night", "push Night"]);
      expect(jobs).toEqual([]);

      // Her own hours count, not the school's; turning them off lets a held notice go.
      await own({ kind: "daily", from: "08:00", to: "16:00" });
      setNow("2026-12-10T03:00:00Z"); // 10 PM
      await tell("Late");
      expect(sent.splice(0)).toEqual(["email Late", "push Late"]);
      setNow("2026-12-10T15:00:00Z"); // 10 AM
      await tell("Asleep");
      expect(sent).toEqual([]);
      await own({ kind: "off" });
      await run();
      expect(sent.splice(0)).toEqual(["email Asleep", "push Asleep"]);

      // The clocks go forward in this night: 7:00 AM comes an hour sooner.
      await own(null);
      setNow("2027-03-14T05:00:00Z"); // midnight
      await tell("Spring");
      for (let at = Date.parse("2027-03-14T05:00:00Z"); jobs.length;) {
        at += jobs[0]!.after * 1000;
        setNow(new Date(at));
        await run();
        if (!jobs.length) expect(new Date(at).toISOString()).toBe("2027-03-14T11:00:00.000Z");
      }
      expect(sent).toEqual(["email Spring", "push Spring"]);
    } finally {
      setNow(undefined);
      await own(null);
      await db.delete(t.pushSubscription);
      await db.update(t.school).set({ timeZone: "UTC", quietHours: { kind: "off" } });
    }
  });

  it("recovers a notice stored but never queued, once, with a job ID that dedupes", async () => {
    const { createNotifications, deliveryJobId } = await import("./notifications.ts");
    const { schoolSchema: t } = await import("./db/index.ts");
    const { eq, sql } = await import("drizzle-orm");
    const batches: { schoolId: string; noticeId: string }[][] = [];
    const sweeper = createNotifications({
      schoolFor: async () => school,
      enqueue: async (batch) => void batches.push(batch),
      email: async () => undefined,
      signInLink: async () => "",
    });
    // The process stopped after the change committed, before the notice was queued.
    const [id] = await sweeper.store(school, [{ title: "Lost", body: "Crash", people: [mum] }]);
    expect(await sweeper.recover(school)).toBe(0); // under a minute old: maybe still being queued
    await school.db
      .update(t.notice)
      .set({ createdAt: sql`now() - interval '2 minutes'` })
      .where(eq(t.notice.id, id!));
    batches.length = 0;
    expect(await sweeper.recover(school)).toBeGreaterThanOrEqual(1);
    expect(batches.flat().map((j) => j.noticeId)).toContain(id);
    batches.length = 0;
    expect(await sweeper.recover(school)).toBe(0);
    expect(batches).toEqual([]);
    expect(deliveryJobId(id!)).toBe(deliveryJobId(id!));
    expect(deliveryJobId(id!)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });

  it("retries an emergency SMS the provider couldn't take, and never resends one it refused", async () => {
    const { createNotifications } = await import("./notifications.ts");
    const outcomes = [
      { kind: "transient", detail: "Twilio 503" },
      { kind: "accepted", status: "queued", id: "SM9" },
    ] as const;
    let calls = 0;
    const retrying = createNotifications({
      schoolFor: async () => school,
      enqueue: async () => undefined,
      email: async () => undefined,
      sms: async () => (calls++ === 0 ? outcomes[0] : outcomes[1]),
      signInLink: async () => "",
    });
    const [id] = await retrying.send(school, {
      title: "Fire",
      body: "Out",
      emergency: true,
      people: [mum],
    });
    const job = { schoolId: school.schoolId, noticeId: id! };
    await expect(retrying.deliver(job)).rejects.toThrow(/not fully delivered/);
    await retrying.deliver(job);
    await retrying.deliver(job);
    expect(calls).toBe(2);
    const sms = (await retrying.deliveries(school, id!)).filter((d) => d.channel === "sms");
    expect(sms.map((d) => d.status).toSorted()).toEqual(["queued", "retrying"]);

    let refusals = 0;
    const refusing = createNotifications({
      schoolFor: async () => school,
      enqueue: async () => undefined,
      email: async () => undefined,
      sms: async () => {
        refusals++;
        return { kind: "rejected", detail: "Twilio 400" };
      },
      signInLink: async () => "",
    });
    const [other] = await refusing.send(school, {
      title: "Fire",
      body: "Out",
      emergency: true,
      people: [mum],
    });
    await refusing.deliver({ schoolId: school.schoolId, noticeId: other! });
    await refusing.deliver({ schoolId: school.schoolId, noticeId: other! });
    expect(refusals).toBe(1);
  });
});

describe("twilioSms", () => {
  afterEach(() => vi.restoreAllMocks());
  const send = async () => {
    const { twilioSms } = await import("./notifications.ts");
    return twilioSms({ sid: "AC1", token: "t", from: "+15550000" })("+15550001", "Hi");
  };

  it("treats an HTML 5xx page as transient, not a JSON parse error", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("<html>Bad gateway</html>", { status: 502 }),
    );
    expect(await send()).toEqual({ kind: "transient", detail: "Twilio 502" });
  });

  it("treats a refused number as rejected, and a timeout as transient", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json({ message: "Invalid To number" }, { status: 400 }),
    );
    expect(await send()).toEqual({ kind: "rejected", detail: "Twilio 400: Invalid To number" });
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(
      new DOMException("The operation timed out.", "TimeoutError"),
    );
    expect(await send()).toMatchObject({ kind: "transient" });
  });

  it("returns the message ID when Twilio accepts the text", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ sid: "SM1", status: "queued" }, { status: 201 }),
    );
    expect(await send()).toEqual({ kind: "accepted", status: "queued", id: "SM1" });
  });
});
