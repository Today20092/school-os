// Projects (#31), emergency alerts (#23) and webhooks (#34). The alert sender's choice runs anywhere;
// the rest needs PostgreSQL: set CONTROL_DATABASE_URL (CI does). It serves the seeded school and
// refuses what access.ts forbids. Nothing is texted: tests use the dry-run sender, and webhooks
// go only to a server on this machine.
import { ORPCError } from "@orpc/client";
import { DEMO } from "@school-os/fake-data";
import { eq } from "drizzle-orm";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { alertSms, dryRunSms } from "./alerts.ts";
import { config, parseConfig } from "./config.ts";
import { describePostgres } from "./testing.ts";
import { FAKE_SCHOOL_NOW, serverAs, suiteDatabases } from "./test-databases.ts";
import { signedHeaders } from "./webhooks.ts";

describe("the alert SMS sender", () => {
  const twilio = { TWILIO_ACCOUNT_SID: "s", TWILIO_AUTH_TOKEN: "t", TWILIO_FROM: "+1" };
  it("texts nobody in development and tests", () => {
    expect(alertSms(parseConfig({ NODE_ENV: "test", ...twilio }))).toBe(dryRunSms);
    expect(alertSms(parseConfig({ NODE_ENV: "development" }))).toBe(dryRunSms);
  });
  it("fails closed in production without a provider, and uses the configured one", () => {
    expect(alertSms(parseConfig({}))).toBeUndefined();
    const live = alertSms(parseConfig(twilio));
    expect(live).toBeTypeOf("function");
    expect(live).not.toBe(dryRunSms);
  });
});

describePostgres("projects, alerts and webhooks on PostgreSQL", () => {
  let app: typeof import("./app.ts").app;
  let index: typeof import("./db/index.ts");
  const dbs = suiteDatabases("staff");
  const hits: { headers: IncomingHttpHeaders; body: string }[] = [];
  let receiver: Server;
  let hook = "";

  beforeAll(async () => {
    process.env["CONTROL_DATABASE_URL"] = dbs.url("control");
    (await import("./clock.ts")).setNow(FAKE_SCHOOL_NOW);
    index = await import("./db/index.ts");
    ({ app } = await import("./app.ts"));
    const { seed } = await import("./db/seed.ts");
    await seed({ hostname: "localhost", databaseUrl: dbs.url("school") });
    receiver = createServer((req, res) => {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString()));
      req.on("end", () => {
        hits.push({ headers: req.headers, body });
        res.writeHead(200).end("thanks");
      });
    });
    await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
    hook = `http://127.0.0.1:${Reflect.get(receiver.address() ?? {}, "port")}/hook`;
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((resolve) => receiver.close(() => resolve()));
    await index.closeAll();
    await dbs.drop();
  }, 60_000);

  const as = serverAs(() => app);
  const code = (p: Promise<unknown>) =>
    p.then(
      () => "ok",
      (e: unknown) => (e instanceof ORPCError ? e.code : String(e)),
    );
  const board = async () =>
    (await as(DEMO.principal).projects.list()).projects.map((p) => [p.id, p.stage, p.position]);
  /** Each stage's positions are 0..n-1, in order. */
  const tidy = (rows: (string | number)[][]) =>
    ["idea", "doing", "waiting", "done"].every((stage) =>
      rows.filter((r) => r[1] === stage).every((r, i) => r[2] === i),
    );

  it("projects: staff see the seeded board; families are refused", async () => {
    expect(await board()).toEqual([
      ["project-winter-concert", "doing", 0],
      ["project-accreditation", "doing", 1],
      ["project-open-house-flyers", "doing", 2],
      ["project-math-night", "doing", 3],
      ["project-fundraiser", "done", 0],
      ["project-science-fair", "idea", 0],
      ["project-quran-judges", "idea", 1],
      ["project-library-move", "idea", 2],
      ["project-field-trip", "waiting", 0],
      ["project-masjid-hall", "waiting", 1],
    ]);
    const { staff } = await as(DEMO.teacher).projects.list();
    expect(staff.map((p) => p.id)).toContain(DEMO.office);
    expect(staff.map((p) => p.id)).not.toContain(DEMO.parent);
    expect(await code(as(DEMO.parent).projects.list())).toBe("FORBIDDEN");
    expect(await code(as(DEMO.student612).projects.list())).toBe("FORBIDDEN");
    expect(
      await code(as(DEMO.parent).projects.comment({ id: "project-science-fair", body: "x" })),
    ).toBe("FORBIDDEN");
  });

  it("projects: create, edit, comment, move and delete keep each stage's places", async () => {
    const teacher = as(DEMO.teacher);
    expect(await code(teacher.projects.create({ title: "x", ownerId: DEMO.parent }))).toBe(
      "BAD_REQUEST",
    );
    const ideas = (await board()).filter((r) => r[1] === "idea").length;
    const made = await teacher.projects.create({ title: "Bake sale", ownerId: DEMO.teacher });
    expect([made.stage, made.position]).toEqual(["idea", ideas]);
    // The office isn't involved, so it comments but can't edit or move.
    expect(await code(as(DEMO.office).projects.update({ id: made.id, title: "y" }))).toBe(
      "FORBIDDEN",
    );
    expect(await code(as(DEMO.office).projects.move({ id: made.id, stage: "done" }))).toBe(
      "FORBIDDEN",
    );
    const commented = await as(DEMO.office).projects.comment({ id: made.id, body: "Count me in" });
    expect(commented.comments).toMatchObject([{ authorId: DEMO.office, body: "Count me in" }]);
    const edited = await teacher.projects.update({
      id: made.id,
      dueOn: "2026-12-20",
      labels: ["event"],
    });
    expect([edited.dueOn, edited.labels]).toEqual(["2026-12-20", ["event"]]);
    expect((await teacher.projects.update({ id: made.id, dueOn: null })).dueOn).toBeUndefined();

    expect(await code(teacher.projects.move({ id: made.id, stage: "doing" }))).toBe("BAD_REQUEST");
    const moved = await teacher.projects.move({
      id: made.id,
      stage: "doing",
      position: 0,
      nextStep: "Ask families",
    });
    expect([moved.stage, moved.position, moved.nextStep]).toEqual(["doing", 0, "Ask families"]);
    expect(tidy(await board())).toBe(true);
    const { log } = await teacher.projects.list();
    expect(log[0]).toMatchObject({
      action: "project.moved",
      subjectId: made.id,
      from: "idea",
      to: "doing",
    });

    // Many moves at once still leave every stage numbered 0..n-1.
    const mine = (await board()).filter((r) => r[0] !== made.id).map((r) => String(r[0]));
    const stages = ["idea", "waiting", "done"] as const;
    await Promise.all(
      mine.map((id, i) =>
        as(DEMO.principal).projects.move({
          id,
          stage: stages[i % 3] ?? "idea",
          position: i % 2,
          waitingOn: "The board",
        }),
      ),
    );
    expect(tidy(await board())).toBe(true);

    expect(await code(as(DEMO.office).projects.delete({ id: made.id }))).toBe("FORBIDDEN");
    expect(await teacher.projects.delete({ id: made.id })).toEqual({ ok: true });
    expect(tidy(await board())).toBe(true);
    expect((await teacher.projects.list()).log[0]).toMatchObject({
      action: "project.deleted",
      subjectId: made.id,
    });
    expect(await code(teacher.projects.delete({ id: made.id }))).toBe("NOT_FOUND");
  });

  it("alerts: Principal only; the audience matches the fake school and texts go nowhere", async () => {
    const principal = as(DEMO.principal);
    for (const who of [DEMO.office, DEMO.teacher, DEMO.parent])
      expect(await code(as(who).alerts.audience())).toBe("FORBIDDEN");
    expect(
      await code(as(DEMO.office).alerts.send({ template: "custom", message: "x", test: false })),
    ).toBe("FORBIDDEN");
    const audience = await principal.alerts.audience();
    // The seeded school's families, mobile numbers, and those with no mobile.
    expect([audience.families, audience.phones, audience.noMobile]).toEqual([37, 63, 1]);
    expect(await principal.alerts.latest()).toBeNull();

    // A test goes only to the sender, who has no phone in the fake school.
    const test = await principal.alerts.send({ template: "weather", message: "Test", test: true });
    expect(test.report).toMatchObject({ sent: 0, noMobile: 1 });
    expect(await principal.alerts.latest()).toBeNull();

    const message = "School is closed today. Stay safe.";
    const sent = await principal.alerts.send({ template: "closure", message, test: false });
    expect(sent.report.notReached.map((f) => f.reason)).toEqual(
      Array(audience.noMobile).fill("noMobile"),
    );
    expect(sent.report.delivered).toBe(sent.report.sent);
    expect(await principal.alerts.latest()).toEqual(sent);
    const news = await as(DEMO.parent).announcements.list({});
    expect(news.find((a) => a.id === `announcement-${sent.id}`)).toMatchObject({
      title: "School is closed today",
      urgent: true,
    });
  });

  it("webhooks: Principal only, a private address only when allowed, signed, sealed and logged", async () => {
    const principal = as(DEMO.principal);
    const add = (url: string, allowPrivate: boolean) =>
      principal.webhooks.create({ url, events: ["alert.sent"], allowPrivate });
    for (const url of [hook, "http://169.254.169.254/latest", "http://localhost/x"])
      expect(await code(add(url, false))).toBe("BAD_REQUEST");
    // Ticking the box isn't enough: the host must allow its own network (issue 527).
    expect(await code(add(hook, true))).toBe("BAD_REQUEST");
    config.WEBHOOKS_ALLOW_PRIVATE = "on";
    onTestFinished(() => {
      config.WEBHOOKS_ALLOW_PRIVATE = undefined;
    });
    // Cloud metadata and other link-local addresses stay out of reach even then.
    expect(await code(add("http://169.254.169.254/latest", true))).toBe("BAD_REQUEST");
    expect(await code(as(DEMO.office).webhooks.list())).toBe("FORBIDDEN");
    expect(
      await code(
        as(DEMO.office).webhooks.create({ url: hook, events: ["alert.sent"], allowPrivate: true }),
      ),
    ).toBe("FORBIDDEN");

    const { endpoint, secret } = await add(hook, true);
    expect(endpoint.secretEnd).toBe(secret.slice(-4));
    // The secret is never shown again, and is stored sealed.
    expect(JSON.stringify(await principal.webhooks.list())).not.toContain(secret);
    const t = index.schoolSchema;
    const [stored] = await index
      .schoolDb(dbs.url("school"))
      .select()
      .from(t.webhookEndpoint)
      .where(eq(t.webhookEndpoint.id, endpoint.id));
    expect(stored?.sealedSecret).not.toContain(secret.slice(6));

    hits.length = 0;
    const alert = await principal.alerts.send({
      template: "allClear",
      message: "All clear.",
      test: false,
    });
    expect(hits).toHaveLength(1);
    const [hit] = hits;
    const id = String(hit?.headers["webhook-id"]);
    const timestamp = Number(hit?.headers["webhook-timestamp"]);
    expect(hit?.headers["webhook-signature"]).toBe(
      signedHeaders(secret, id, timestamp, hit?.body ?? "")["webhook-signature"],
    );
    expect(JSON.parse(hit?.body ?? "{}")).toMatchObject({
      type: "alert.sent",
      data: { alertId: alert.id, template: "allClear" },
    });
    const [delivery] = (await principal.webhooks.list()).deliveries;
    expect(delivery).toMatchObject({ id, status: "delivered", responseCode: 200, test: false });

    const test = await principal.webhooks.test({ id: endpoint.id });
    expect([test.test, test.status, hits.length]).toEqual([true, "delivered", 2]);
    const again = await principal.webhooks.resend({ deliveryId: id });
    expect(again.id).not.toBe(id);
    expect(JSON.parse(again.body).data).toEqual({ alertId: alert.id, template: "allClear" });

    // An endpoint saved while the host allowed it is refused once the host stops allowing it.
    config.WEBHOOKS_ALLOW_PRIVATE = undefined;
    const refused = await principal.webhooks.test({ id: endpoint.id });
    expect([refused.status, refused.responseCode, hits.length]).toEqual(["failed", null, 3]);
    config.WEBHOOKS_ALLOW_PRIVATE = "on";

    // A delivery that throws is logged, not lost silently.
    await index
      .schoolDb(dbs.url("school"))
      .update(t.webhookEndpoint)
      .set({ sealedSecret: "not sealed" })
      .where(eq(t.webhookEndpoint.id, endpoint.id));
    const logged = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    onTestFinished(() => logged.mockRestore());
    await principal.alerts.send({ template: "custom", message: "Broken.", test: false });
    expect(logged).toHaveBeenCalledWith(expect.stringContaining(endpoint.id));
    expect(hits).toHaveLength(3);

    await principal.webhooks.setPaused({ id: endpoint.id, paused: true });
    await principal.alerts.send({ template: "custom", message: "Paused.", test: false });
    expect(hits).toHaveLength(3);
    expect(await principal.webhooks.delete({ id: endpoint.id })).toEqual({ ok: true });
    expect(await principal.webhooks.list()).toEqual({ endpoints: [], deliveries: [] });
    expect(await code(principal.webhooks.test({ id: endpoint.id }))).toBe("NOT_FOUND");
  });
});
