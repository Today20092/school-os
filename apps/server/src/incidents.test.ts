// Needs PostgreSQL: set CONTROL_DATABASE_URL (CI does). Issue 375: an unexpected error gets a code
// the host can look up, and nothing about a person reaches the log or the incident table.
import { errorRefOf, newErrorRef } from "@school-os/contract";
import { DEMO } from "@school-os/fake-data";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { describePostgres } from "./testing.ts";
import { serverAs, suiteDatabases } from "./test-databases.ts";

describePostgres("incidents on PostgreSQL", () => {
  let app: typeof import("./app.ts").app;
  let index: typeof import("./db/index.ts");
  let admin: typeof import("./admin.ts");
  let incidents: typeof import("./incidents.ts");
  let log: typeof import("./log.ts").log;
  let schoolId: string;
  const dbs = suiteDatabases("incidents");

  beforeAll(async () => {
    process.env["CONTROL_DATABASE_URL"] = dbs.url("control");
    // Not a static import: log.ts reads the settings, which would pin the shared control database.
    ({ log } = await import("./log.ts"));
    index = await import("./db/index.ts");
    ({ app } = await import("./app.ts"));
    admin = await import("./admin.ts");
    incidents = await import("./incidents.ts");
    const { seed } = await import("./db/seed.ts");
    await seed({ hostname: "localhost", databaseUrl: dbs.url("a") });
    schoolId = (await as(DEMO.principal).core.me()).school.id;
  }, 120_000);

  afterAll(async () => {
    await index.closeAll();
    await dbs.drop();
  }, 60_000);

  const as = serverAs(() => app);
  const db = async () => (await admin.connect(schoolId)).db;
  const cli = async (...argv: string[]) => {
    const lines: string[] = [];
    const code = await admin.main(["incidents", "--school", schoolId, "--json", ...argv], (l) =>
      lines.push(l),
    );
    return { code, out: JSON.parse(lines.join("\n")) };
  };

  it.each([
    ["a plain call", {}],
    // With a key the change runs in a transaction that rolls back; the incident must survive it.
    ["a change that rolls back", { "idempotency-key": "incident-1" }],
  ])(
    "gives %s a code and keeps personal data out",
    async (_name, headers: Record<string, string>) => {
      const errors = vi.spyOn(log, "error").mockImplementation(() => true);
      // PostgreSQL can't store a NUL character, and Drizzle puts every parameter in the error message.
      const note = "Zainab Farouk\n    at Zainab's house (dana@example.org)\u0000";
      const error = await as(DEMO.parent, headers)
        .feedback.send({ page: "/inbox", note })
        .then(
          () => undefined,
          (e: unknown) => e,
        );
      const ref = errorRefOf(error);
      expect(ref).toMatch(/^ERR-/);
      const logged = errors.mock.calls.find(([message]) => message === "request failed");
      expect(logged?.[1]).toMatchObject({ ref, procedure: "feedback.send" });

      const saved = await incidents.incidentList(await db(), { ref, limit: 10 });
      expect(saved).toEqual([
        expect.objectContaining({
          source: "server",
          procedure: "feedback.send",
          route: "/rpc/feedback/send",
          errorCode: "22021",
          appVersion: expect.stringMatching(/^\d/),
        }),
      ]);
      expect(saved[0]?.frames[0]).toMatch(/^at .+:\d+:\d+\)?$/);
      for (const text of [JSON.stringify(errors.mock.calls), JSON.stringify(saved)])
        expect(text).not.toMatch(/Zainab|dana@|guardian-demo/);
      errors.mockRestore();
    },
  );

  it("records a crashed screen by code and masked route", async () => {
    const ref = newErrorRef();
    const report = {
      ref,
      route: "/classes/section-49/person-1?student=Haddad#top",
      errorName: "TypeError: Layla Haddad is undefined",
      appVersion: "1.2.3",
    };
    expect(await as(DEMO.parent).incidents.reportClient(report)).toEqual({ ref });
    expect(await incidents.incidentList(await db(), { ref, limit: 10 })).toEqual([
      expect.objectContaining({
        source: "client",
        route: "/classes/$id/$id",
        errorName: "Error",
        appVersion: "1.2.3",
        procedure: null,
        frames: [],
      }),
    ]);
  });

  it("limits crash reports per person", async () => {
    const send = () =>
      as(DEMO.billing)
        .incidents.reportClient({
          ref: newErrorRef(),
          route: "/",
          errorName: "Error",
          appVersion: "1",
        })
        .then(
          () => "ok",
          (e: unknown) => String(e),
        );
    for (let i = 0; i < incidents.CRASH_REPORTS_PER_HOUR; i++) expect(await send()).toBe("ok");
    expect(await send()).not.toBe("ok");
  });

  it("lists them newest first on the command line, finds one by code, and logs the access", async () => {
    const { out, code } = await cli("--limit", "5");
    expect(code).toBe(0);
    const times = out.incidents.map((i: { at: string }) => i.at);
    expect(times).toHaveLength(5);
    expect(times).toEqual(times.toSorted().toReversed());
    const { ref } = out.incidents[2];
    expect((await cli("--ref", ref)).out.incidents).toEqual([out.incidents[2]]);
    expect((await cli("--limit", "0")).code).toBe(1);
    const audit = await (await db()).select().from(index.schoolSchema.auditEntry);
    expect(
      audit.filter((e) => e.action === "host.accessed" && e.details["reason"] === "incidents"),
    ).toHaveLength(2);
  });

  it("drops incidents older than 90 days when a new one arrives", async () => {
    const t = index.schoolSchema.incident;
    const old = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const row = {
      schoolId,
      source: "server",
      route: "/",
      errorName: "E",
      appVersion: "1",
    } as const;
    await (await db()).insert(t).values([
      { ...row, id: "old", ref: "ERR-000001", at: old(91) },
      { ...row, id: "recent", ref: "ERR-000002", at: old(89) },
    ]);
    await incidents.saveIncident(await db(), { ...row, ref: newErrorRef() });
    const ids = (await (await db()).select().from(t)).map((i) => i.id);
    expect(ids).not.toContain("old");
    expect(ids).toContain("recent");
  });
});
