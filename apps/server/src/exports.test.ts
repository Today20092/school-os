// Needs PostgreSQL: set CONTROL_DATABASE_URL (CI does). The full school data export (issue 132): every school record, so a
// school can leave at any time; Principal only, audited, and no sign-in secrets.
import { createORPCClient, ORPCError } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { type ApiClient } from "@school-os/contract";
import { DEMO } from "@school-os/fake-data";
import { desc, eq } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { suiteDatabases } from "./test-databases.ts";
import { describePostgres } from "./testing.ts";

describePostgres("full export on PostgreSQL", () => {
  let app: typeof import("./app.ts").app;
  let index: typeof import("./db/index.ts");
  let schoolDb: import("./db/index.ts").SchoolDb;
  const dbs = suiteDatabases("export");
  const dbUrl = dbs.url;

  beforeAll(async () => {
    const control = dbUrl("control");
    const pg = new Client({ connectionString: process.env["CONTROL_DATABASE_URL"] });
    await pg.connect();
    await pg.query(`CREATE DATABASE "${new URL(control).pathname.slice(1)}"`);
    await pg.end();
    process.env["CONTROL_DATABASE_URL"] = control;
    index = await import("./db/index.ts");
    ({ app } = await import("./app.ts"));
    const { seed } = await import("./db/seed.ts");
    await seed({ hostname: "localhost", databaseUrl: dbUrl("a") });
    schoolDb = index.schoolDb(dbUrl("a"));
  }, 120_000);

  afterAll(async () => {
    await index.closeAll();
    await dbs.drop();
  }, 60_000);

  const as = async (personId: string, headers: Record<string, string> = {}): Promise<ApiClient> => {
    const res = await app.fetch(
      new Request("http://localhost/auth/dev/sign-in", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ personId }),
      }),
    );
    const cookie = res.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    return createORPCClient(
      new RPCLink({
        url: "http://localhost/rpc",
        fetch: (request, init) => {
          const req = new Request(request, init);
          req.headers.set("cookie", cookie);
          for (const [name, value] of Object.entries(headers)) req.headers.set(name, value);
          return Promise.resolve(app.fetch(req));
        },
      }),
    );
  };
  const code = (p: Promise<unknown>) =>
    p.then(
      () => "ok",
      (e: unknown) => (e instanceof ORPCError ? e.code : String(e)),
    );

  it("runs a resent export again: logged each time, no copy saved, refused once access is gone (issue 720)", async () => {
    const principal = await as(DEMO.principal);
    const role = await principal.core.saveRole({
      name: "Exporter",
      abilities: ["exportRecords"],
      confirmed: true,
    });
    await principal.core.giveRole({
      roleId: role.id,
      personId: DEMO.office,
      scope: { kind: "school" },
    });
    const office = await as(DEMO.office, { "idempotency-key": "export-1" });
    const opts = { email: true, parents: true };
    const first = await office.exports.oneRoster(opts);
    expect(await office.exports.oneRoster(opts)).toEqual(first);
    const { auditEntry, idempotentRequest } = index.schoolSchema;
    const logged = await schoolDb
      .select()
      .from(auditEntry)
      .where(eq(auditEntry.action, "records.exported"));
    expect(logged.map((e) => e.actorId)).toEqual([DEMO.office, DEMO.office]);
    expect(await schoolDb.select().from(idempotentRequest)).toEqual([]);
    await principal.core.takeRole({ roleId: role.id, personId: DEMO.office });
    expect(await code(office.exports.oneRoster(opts))).toBe("FORBIDDEN");
  });

  it("lets only the principal export everything", async () => {
    expect(await code((await as(DEMO.office)).exports.full())).toBe("FORBIDDEN");
    expect(await code((await as(DEMO.teacher)).exports.full())).toBe("FORBIDDEN");
  });

  it("gives the school record tables, no sign-in secrets or private messages, and logs what it gave", async () => {
    const files = await (await as(DEMO.principal)).exports.full();
    for (const name of [
      "person",
      "family",
      "guardianship",
      "section",
      "attendance_mark",
      "line_item",
      "result",
      "audit_entry",
      "drill",
      "drill_attendance",
    ])
      expect(Object.keys(files)).toContain(`${name}.json`);
    for (const left of [
      "auth_session",
      "auth_account",
      "auth_verification",
      "push_subscription",
      "message",
      "message_thread",
      "thread_participant",
      "notice",
    ])
      expect(Object.keys(files)).not.toContain(`${left}.json`);
    const people: unknown = JSON.parse(files["person.json"]!);
    expect(Array.isArray(people) && people.length).toBeGreaterThan(0);
    // Someone's own quiet hours are for them alone (issue 759).
    expect(files["person.json"]).not.toContain("quietHours");

    const t = index.schoolSchema;
    const [entry] = await schoolDb
      .select()
      .from(t.auditEntry)
      .where(eq(t.auditEntry.action, "records.exported"))
      .orderBy(desc(t.auditEntry.at))
      .limit(1);
    expect(entry).toMatchObject({
      actorId: DEMO.principal,
      details: { format: "full", files: Object.keys(files).toSorted() },
    });
  });

  const t = () => index.schoolSchema;
  const openOneThread = async (reason: string) => {
    const [thread] = await schoolDb.select().from(t().messageThread).limit(1);
    await (await as(DEMO.principal)).messaging.oversee({ threadId: thread!.id, reason });
  };
  const lastExport = async () =>
    (
      await schoolDb
        .select()
        .from(t().auditEntry)
        .where(eq(t().auditEntry.action, "records.exported"))
        .orderBy(desc(t().auditEntry.at))
        .limit(1)
    )[0];

  it("leaves out the reasons for opening threads unless messages are included", async () => {
    await openOneThread("Quoting the message: secret words");
    const files = await (await as(DEMO.principal)).exports.full();
    expect(files["audit_entry.json"]).not.toContain("thread.opened");
    expect(files["audit_entry.json"]).not.toContain("secret words");
  });

  it("leaves out an earlier export's reason unless messages are included", async () => {
    const principal = await as(DEMO.principal);
    await principal.exports.full({ messagesReason: "Inquiry about a named pupil" });
    const files = await principal.exports.full();
    expect(files["audit_entry.json"]).toContain("records.exported");
    expect(files["audit_entry.json"]).not.toContain("Inquiry about a named pupil");
  });

  it("includes private messages only with a written reason, and logs the reason", async () => {
    const principal = await as(DEMO.principal);
    expect(await code(principal.exports.full({ messagesReason: "  " }))).toBe("BAD_REQUEST");
    await openOneThread("A safeguarding check");
    const files = await principal.exports.full({ messagesReason: "Court order 42" });
    for (const name of ["message", "message_thread", "thread_participant"])
      expect(Object.keys(files)).toContain(`${name}.json`);
    expect(Object.keys(files)).not.toContain("notice.json");
    expect(files["audit_entry.json"]).toContain("A safeguarding check");
    expect(await lastExport()).toMatchObject({
      actorId: DEMO.principal,
      details: {
        format: "full",
        includes: ["email", "parents", "messages"],
        reason: "Court order 42",
        files: Object.keys(files).toSorted(),
      },
    });
  });
});
