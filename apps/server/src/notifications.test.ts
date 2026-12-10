// Needs PostgreSQL: set CONTROL_DATABASE_URL (CI does). Email goes to a local SMTP capture server.
import { PersonId } from "@school-os/contract";
import { generateDataset } from "@school-os/fake-data";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, expect, it } from "vitest";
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
      enqueue: async (job) => void queued.push(job),
      email: smtpEmail("smtp://127.0.0.1:2526", "school@example.test"),
      sms: async (to, text) => {
        texts.push({ to, text });
        return { status: "queued", id: `SM${texts.length}` };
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
      enqueue: async (job) => void jobs.push(job),
      email: async (mail) => {
        if (emailDown) throw new Error("SMTP unreachable");
        sent.push(`email ${mail.to}`);
      },
      sms: async (to) => {
        sent.push(`sms ${to}`);
        return { status: "queued" };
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
    expect(url).toMatch(/^https:\/\/school\.test\/auth\/magic-link\/verify\?token=\w+/);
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
      })),
    );
    const got = await n.inbox(school, dad);
    expect(got).toHaveLength(INBOX_LIMIT);
    expect(got.map((x) => x.title)).toContain(`Old ${INBOX_LIMIT}`);
    expect(got.map((x) => x.title)).not.toContain("Old 0");
  });
});
