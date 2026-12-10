// Needs PostgreSQL: set CONTROL_DATABASE_URL (CI does). Issue 127 (ADR 0003): a change resent from the
// offline queue with the same Idempotency-Key is saved once.
import { DEMO } from "@school-os/fake-data";
import { afterAll, beforeAll, expect, it } from "vitest";
import { describePostgres } from "./testing.ts";
import { FAKE_SCHOOL_NOW, serverAs, suiteDatabases } from "./test-databases.ts";
import * as z from "zod";

const Body = z.object({ json: z.unknown() });
const obj = (v: unknown) => z.record(z.string(), z.unknown()).parse(v);

describePostgres("idempotency keys on PostgreSQL", () => {
  let app: typeof import("./app.ts").app;
  let index: typeof import("./db/index.ts");
  const dbs = suiteDatabases("idem");
  const dbUrl = dbs.url;

  beforeAll(async () => {
    // Its own control database, which seed creates through the maintenance database.
    process.env["CONTROL_DATABASE_URL"] = dbUrl("control");
    // The fake school's fixed day, so "today" and "late" don't depend on when this runs.
    (await import("./clock.ts")).setNow(FAKE_SCHOOL_NOW);
    index = await import("./db/index.ts");
    ({ app } = await import("./app.ts"));
    const { seed } = await import("./db/seed.ts");
    await seed({ hostname: "localhost", databaseUrl: dbUrl("a") });
  }, 120_000);

  afterAll(async () => {
    await index.closeAll();
    await dbs.drop();
  }, 60_000);

  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    app.fetch(
      new Request(`http://localhost${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      }),
    );
  const cookieFor = serverAs(() => app).cookie;
  const rpc = async (path: string, input: unknown, cookie: string, key?: string) => {
    const res = await post(
      `/rpc/${path}`,
      { json: input },
      {
        cookie,
        ...(key && { "idempotency-key": key }),
      },
    );
    return { status: res.status, body: Body.parse(await res.json()) };
  };

  it("saves a resent change once and answers the resend with the first result", async () => {
    const office = await cookieFor(DEMO.office);
    const principal = await cookieFor(DEMO.principal);
    const { body: sections } = await rpc("core/sections", {}, principal);
    const sectionId = z.array(z.object({ id: z.string() })).parse(sections.json)[0]!.id;
    const grant = {
      sectionId,
      teacherId: DEMO.teacher,
      startsOn: "2026-12-01",
      endsOn: "2026-12-02",
    };
    const coverCount = async () => {
      const { body } = await rpc("core/permissions", undefined, principal);
      return z
        .array(z.object({ action: z.string() }))
        .parse(obj(body.json)["log"])
        .filter((e) => e.action === "cover.granted").length;
    };
    const before = await coverCount();
    const first = await rpc("core/grantCover", grant, office, "key-1");
    const again = await rpc("core/grantCover", grant, office, "key-1");
    expect(first.status).toBe(200);
    expect(again).toEqual(first);
    expect(await coverCount()).toBe(before + 1);
    // A new key is a new change.
    const other = await rpc("core/grantCover", grant, office, "key-2");
    expect(obj(other.body.json)["id"]).not.toBe(obj(first.body.json)["id"]);
    expect(await coverCount()).toBe(before + 2);
  });

  it("answers two resends sent at once with one saved change", async () => {
    const office = await cookieFor(DEMO.office);
    const principal = await cookieFor(DEMO.principal);
    const { body: sections } = await rpc("core/sections", {}, principal);
    const sectionId = z.array(z.object({ id: z.string() })).parse(sections.json)[0]!.id;
    const grant = {
      sectionId,
      teacherId: DEMO.teacher,
      startsOn: "2026-12-03",
      endsOn: "2026-12-03",
    };
    // The change and its saved answer commit together, so the second waits for the first's answer.
    const [a, b] = await Promise.all([
      rpc("core/grantCover", grant, office, "race-key"),
      rpc("core/grantCover", grant, office, "race-key"),
    ]);
    expect(a.status).toBe(200);
    expect(b).toEqual(a);
  });

  it("refuses a key reused for a different request instead of replaying the first answer", async () => {
    const office = await cookieFor(DEMO.office);
    const { body: sections } = await rpc("core/sections", {}, office);
    const sectionId = z.array(z.object({ id: z.string() })).parse(sections.json)[0]!.id;
    const grant = {
      sectionId,
      teacherId: DEMO.teacher,
      startsOn: "2026-12-04",
      endsOn: "2026-12-04",
    };
    expect((await rpc("core/grantCover", grant, office, "reused-key")).status).toBe(200);
    const changed = await post(
      "/rpc/core/grantCover",
      { json: { ...grant, endsOn: "2026-12-05" } },
      { cookie: office, "idempotency-key": "reused-key" },
    );
    expect(changed.status).toBe(422);
    expect(obj(await changed.json())["message"]).toBe(
      "This Idempotency-Key was used for a different request.",
    );
  });

  it("keeps one person's key away from another person", async () => {
    const office = await cookieFor(DEMO.office);
    const teacher = await cookieFor(DEMO.teacher);
    const { body } = await rpc("core/me", undefined, office, "shared-key");
    const mine = await rpc("core/me", undefined, teacher, "shared-key");
    expect(obj(mine.body.json)["person"]).not.toEqual(obj(body.json)["person"]);
  });

  it("forgets a failed change, so a retry runs it again", async () => {
    const teacher = await cookieFor(DEMO.teacher);
    const grant = {
      sectionId: "x",
      teacherId: DEMO.teacher,
      startsOn: "2026-12-01",
      endsOn: "2026-12-01",
    };
    expect((await rpc("core/grantCover", grant, "", "retry-key")).status).toBe(401);
    expect((await rpc("core/grantCover", grant, teacher, "retry-key")).status).toBe(403);
  });

  it("counts a key once per procedure, so reusing it elsewhere never replays another answer", async () => {
    const office = await cookieFor(DEMO.office);
    const me = await rpc("core/me", undefined, office, "same-key");
    const sections = await rpc("core/sections", {}, office, "same-key");
    expect(sections.status).toBe(200);
    expect(Array.isArray(sections.body.json)).toBe(true);
    expect(sections.body.json).not.toEqual(me.body.json);
  });

  it("forgets saved answers past their retention", async () => {
    const { eq, sql } = await import("drizzle-orm");
    const r = index.schoolSchema.idempotentRequest;
    const db = index.schoolDb(dbUrl("a"));
    const office = await cookieFor(DEMO.office);
    const key = "/rpc/core/me old";
    expect((await rpc("core/me", undefined, office, "old")).status).toBe(200);
    expect(await db.select().from(r).where(eq(r.key, key))).toHaveLength(1);
    // A saved answer older than 30 days is deleted (docs/privacy.md, Retention).
    await db
      .update(r)
      .set({ at: sql`now() - interval '31 days'` })
      .where(eq(r.key, key));
    await rpc("core/me", undefined, office, "another");
    expect(await db.select().from(r).where(eq(r.key, key))).toEqual([]);
  });
});
