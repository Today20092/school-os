// Needs PostgreSQL: set CONTROL_DATABASE_URL (CI does). Students-and-families CSV import (issues 22 and 132):
// Office previews and commits, families get guardianships, a re-run can't add the same people twice.
import { createORPCClient, ORPCError } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { IMPORT_COLUMNS, type ApiClient } from "@school-os/contract";
import { DEMO } from "@school-os/fake-data";
import { desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { describePostgres } from "./testing.ts";

describePostgres("import on PostgreSQL", () => {
  let app: typeof import("./app.ts").app;
  let index: typeof import("./db/index.ts");
  let schoolDb: import("./db/index.ts").SchoolDb;
  const run = `${process.pid}_${Date.now().toString(36)}`;
  const dbUrl = (name: string) => {
    const u = new URL(process.env["CONTROL_DATABASE_URL"]!);
    u.pathname = `/school_os_import_${name}_${run}`;
    return u.toString();
  };

  beforeAll(async () => {
    const control = dbUrl("control");
    const { Client } = await import("pg");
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
    const { Client } = await import("pg");
    const server = new URL(dbUrl("control"));
    server.pathname = "/postgres";
    const client = new Client({ connectionString: server.toString() });
    await client.connect();
    for (const name of ["a", "control"])
      await client.query(`DROP DATABASE IF EXISTS "${new URL(dbUrl(name)).pathname.slice(1)}"`);
    await client.end();
  });

  const as = async (personId: string): Promise<ApiClient> => {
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

  // Two siblings sharing a parent's email make one family; the Arabic surname must survive.
  const csv = [
    IMPORT_COLUMNS.join(","),
    "Yusuf,النجار,3,Huda,النجار,huda.najjar@example.org,(813) 555-0142",
    "Maryam,النجار,5,Huda,النجار,huda.najjar@example.org,",
    "Idris,Okafor,1,Chidi,Okafor,chidi@example.org,813-555-0199",
  ].join("\n");

  it("lets only Principal and Office import", async () => {
    expect(await code((await as(DEMO.teacher)).imports.preview({ csv }))).toBe("FORBIDDEN");
    expect(await code((await as(DEMO.parent)).imports.commit({ csv, decisions: {} }))).toBe(
      "FORBIDDEN",
    );
    expect(await code((await as(DEMO.billing)).imports.preview({ csv }))).toBe("FORBIDDEN");
  });

  it("previews families without changing anything", async () => {
    const office = await as(DEMO.office);
    const before = (await schoolDb.select().from(index.schoolSchema.person)).length;
    const preview = await office.imports.preview({ csv });
    expect(preview.rows).toHaveLength(3);
    expect(preview.families).toHaveLength(2);
    expect((await schoolDb.select().from(index.schoolSchema.person)).length).toBe(before);
  });

  it("adds students, guardians, families and guardianships in one go, then refuses duplicates", async () => {
    const office = await as(DEMO.office);
    const preview = await office.imports.preview({ csv });
    const decisions = Object.fromEntries(preview.uncertain.map((u) => [u.id, "separate" as const]));
    const report = await office.imports.commit({ csv, decisions });
    expect(report).toMatchObject({ studentsAdded: 3, guardiansAdded: 2, familiesAdded: 2 });

    const t = index.schoolSchema;
    const [huda] = await schoolDb
      .select()
      .from(t.person)
      .where(eq(t.person.email, "huda.najjar@example.org"));
    expect(huda).toMatchObject({ familyName: "النجار", roles: ["parent"] });
    const links = await schoolDb
      .select()
      .from(t.guardianship)
      .where(eq(t.guardianship.guardianId, huda!.id));
    expect(links).toHaveLength(2);

    // The same file again: every row now matches someone already here, so nothing is added silently.
    const again = await office.imports.preview({ csv });
    expect(again.uncertain.some((u) => u.kind === "possibleDuplicate")).toBe(true);
    expect(await code(office.imports.commit({ csv, decisions: {} }))).toBe("BAD_REQUEST");
  });

  it("reuses a guardian already in school-os, lists a child once, and audits the import", async () => {
    const t = index.schoolSchema;
    const [teacher] = await schoolDb.select().from(t.person).where(eq(t.person.id, DEMO.teacher));
    // The teacher is also a parent; the child appears once per guardian, as office files often do,
    // and the two guardians share a home phone, so the rows are one family.
    const surname = teacher!.familyName;
    const file = [
      IMPORT_COLUMNS.join(","),
      `Zaid,${surname},4,${teacher!.givenName},${surname},${teacher!.email!.toUpperCase()},813-555-0177`,
      `Zaid,${surname},4,Omar,${surname},omar.rahman@example.org,813-555-0177`,
    ].join("\n");
    const office = await as(DEMO.office);
    const preview = await office.imports.preview({ csv: file });
    expect(preview.families).toHaveLength(1);
    const decisions = Object.fromEntries(preview.uncertain.map((u) => [u.id, "separate" as const]));
    const report = await office.imports.commit({ csv: file, decisions });
    expect(report).toMatchObject({ studentsAdded: 1, guardiansAdded: 1, familiesAdded: 1 });

    const sameEmail = await schoolDb
      .select()
      .from(t.person)
      .where(eq(t.person.email, teacher!.email!));
    expect(sameEmail).toHaveLength(1);
    expect(sameEmail[0]!.roles).toEqual([...teacher!.roles, "parent"]);
    const links = await schoolDb
      .select()
      .from(t.guardianship)
      .where(eq(t.guardianship.guardianId, DEMO.teacher));
    expect(links).toHaveLength(1);
    const [entry] = await schoolDb
      .select()
      .from(t.auditEntry)
      .where(eq(t.auditEntry.action, "people.imported"))
      .orderBy(desc(t.auditEntry.at))
      .limit(1);
    expect(entry).toMatchObject({ actorId: DEMO.office });
    expect(entry!.details).toMatchObject({
      studentsAdded: 1,
      guardiansAdded: 1,
      guardiansReused: 1,
    });
  });

  it("adds people once when the same import is sent twice at the same moment", async () => {
    const t = index.schoolSchema;
    const file = [
      IMPORT_COLUMNS.join(","),
      "Zephyrine,Quillfeather,2,Lina,Quillfeather,lina.q@example.org,",
    ].join("\n");
    const office = await as(DEMO.office);
    const results = await Promise.all([
      code(office.imports.commit({ csv: file, decisions: {} })),
      code(office.imports.commit({ csv: file, decisions: {} })),
    ]);
    expect(results.toSorted((a, b) => a.localeCompare(b))).toEqual(["BAD_REQUEST", "ok"]);
    expect(
      await schoolDb.select().from(t.person).where(eq(t.person.email, "lina.q@example.org")),
    ).toHaveLength(1);
  });
});
