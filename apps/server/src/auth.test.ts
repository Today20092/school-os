// Needs PostgreSQL: set CONTROL_DATABASE_URL (CI does). Sign-in hardening (issue 211): notice links
// never touch the sign-in rate limit, each client has its own bucket, and revoking or disabling ends
// every way in. Its own databases, because revoking signs out the whole school.
import { DEMO } from "@school-os/fake-data";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cookieOf, FAKE_SCHOOL_NOW, serverAs, suiteDatabases } from "./test-databases.ts";
import { describePostgres } from "./testing.ts";
import type { SchoolConnection } from "./db/index.ts";

describe("listSetting", () => {
  it("drops spaces and empty entries", async () => {
    const { listSetting } = await import("./auth.ts");
    expect(listSetting(" https://a.test , ,https://b.test,")).toEqual([
      "https://a.test",
      "https://b.test",
    ]);
    expect(listSetting(undefined)).toBeUndefined();
  });
});

describePostgres("sign-in hardening on PostgreSQL", () => {
  let app: typeof import("./app.ts").app;
  let auth: typeof import("./auth.ts");
  let admin: typeof import("./admin.ts");
  let school: SchoolConnection;
  let closeAll: () => Promise<void>;
  const dbs = suiteDatabases("auth");
  // Now, not in beforeAll: the listSetting test above loads the settings first, which would leave
  // this suite on the shared control database.
  process.env["CONTROL_DATABASE_URL"] = dbs.url("control");

  beforeAll(async () => {
    (await import("./clock.ts")).setNow(FAKE_SCHOOL_NOW);
    ({ app } = await import("./app.ts"));
    auth = await import("./auth.ts");
    admin = await import("./admin.ts");
    const index = await import("./db/index.ts");
    closeAll = index.closeAll;
    await (
      await import("./db/seed.ts")
    ).seed({ hostname: "localhost", databaseUrl: dbs.url("school") });
    const found = await index.schoolForHost("localhost");
    if (!found) throw new Error("The seeded school is missing.");
    school = found;
  }, 60_000);
  afterAll(async () => {
    await closeAll();
    await dbs.drop();
  }, 60_000);

  const server = serverAs(() => app);
  const emailOf = async (personId: string) => {
    const { person } = await server(personId).core.me();
    if (!person.email) throw new Error(`${personId} has no email.`);
    return person.email;
  };
  /** Follows a sign-in link; the session cookie it set, or "" for none. */
  const follow = async (url: string) =>
    cookieOf(await app.fetch(new Request(url.replace(/^https?:\/\/[^/]+/, "http://localhost"))));
  const whoIs = async (cookie: string) => {
    const res = await app.fetch(
      new Request("http://localhost/auth/get-session", { headers: { cookie } }),
    );
    const body: unknown = await res.json();
    return body;
  };

  it("makes many notice links at once, each its own, beside a parent's own sign-in", async () => {
    const email = await emailOf(DEMO.parent);
    const before = auth.devOutbox.length;
    const [own, ...links] = await Promise.all([
      app.fetch(
        new Request("http://localhost/auth/sign-in/magic-link", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email }),
        }),
      ),
      ...Array.from({ length: 12 }, () =>
        auth.signInLinkFor(school, email, "https://school.test", "/inbox"),
      ),
    ]);
    expect(own.status).toBe(200);
    // The parent's own link still reaches them, not a notice.
    expect(auth.devOutbox.slice(before).map((m) => m.email)).toEqual([email]);
    expect(new Set(links).size).toBe(12);
    for (const url of links) {
      expect(url).toMatch(/^https:\/\/school\.test\/auth\/magic-link\/verify\?token=/);
      expect(await whoIs(await follow(url))).toMatchObject({ user: { personId: DEMO.parent } });
    }
  });

  it("keeps a rate-limit bucket per forwarded client address", async () => {
    const limited = auth.createAuth(school, { rateLimit: true });
    const ask = (ip: string) =>
      limited.handler(
        new Request("http://localhost/auth/sign-in/magic-link", {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": ip },
          body: JSON.stringify({ email: "stranger@example.com" }),
        }),
      );
    const first: number[] = [];
    for (let i = 0; i < 6; i++) first.push((await ask("203.0.113.1")).status);
    expect(first.at(-1)).toBe(429);
    expect((await ask("203.0.113.2")).status).toBe(200);
  });

  it("disables a person: no new sign-in, and their open session ends", async () => {
    const email = await emailOf(DEMO.teacher);
    const cookie = await follow(await auth.signInLinkFor(school, email, "http://localhost"));
    expect(await whoIs(cookie)).toMatchObject({ user: { personId: DEMO.teacher } });
    const pending = await auth.signInLinkFor(school, email, "http://localhost");
    const flags = ["--school", school.schoolId, "--person", DEMO.teacher, "--reason", "left"];
    expect(await admin.main(["admin", "disable-person", ...flags, "--json"], () => {})).toBe(0);
    expect(await auth.signedInPerson(school, new Headers({ cookie }))).toBeUndefined();
    expect(await follow(pending)).not.toContain("session_token");
    expect((await server.signIn(DEMO.teacher)).status).toBe(403);
    expect(await admin.main(["admin", "enable-person", ...flags, "--json"], () => {})).toBe(0);
    expect((await server.signIn(DEMO.teacher)).status).toBe(200);
  });

  // Last: it signs out the whole school.
  it("revoke-sessions kills sign-in links made before it and deletes sessions", async () => {
    const { schoolSchema: t } = await import("./db/index.ts");
    const email = await emailOf(DEMO.office);
    const before = await auth.signInLinkFor(school, email, "http://localhost");
    expect(
      await admin.main(["revoke-sessions", "--school", school.schoolId, "--json"], () => {}),
    ).toBe(0);
    expect(await school.db.select().from(t.authSession)).toEqual([]);
    expect(await follow(before)).not.toContain("session_token");
  });
});
