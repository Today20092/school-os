// For the PostgreSQL test suites: per-run database names on the server in CONTROL_DATABASE_URL, and
// cleanup through the server's `postgres` maintenance database. A suite never needs the shared
// control database to exist, and two runs at once never share a control database or a school.
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ApiClient } from "@school-os/contract";
import { Client } from "pg";

export function suiteDatabases(suite: string) {
  const base = process.env["CONTROL_DATABASE_URL"] ?? "postgres://localhost/unset";
  const run = `${process.pid}_${Date.now().toString(36)}`;
  const names = new Set<string>();
  const on = (name: string) => {
    const u = new URL(base);
    u.pathname = `/${name}`;
    return u.toString();
  };
  return {
    /** A database for this suite and run; seed or ensureDatabase creates it. */
    url: (name: string) => {
      const db = `school_os_${suite}_${name}_${run}`;
      names.add(db);
      return on(db);
    },
    /** Drops every database `url` named, plus any extra names. */
    async drop(...extra: string[]) {
      const pg = new Client({ connectionString: on("postgres") });
      await pg.connect();
      try {
        for (const db of [...names, ...extra])
          await pg.query(`drop database if exists "${db}" with (force)`);
      } finally {
        await pg.end();
      }
    },
  };
}

/** An instant on the fake school's fixed day (2026-12-09, 10:00 in New York): pin the clock to it. */
export const FAKE_SCHOOL_NOW = "2026-12-09T15:00:00Z";

/** The cookies a response sets, as one Cookie header. */
export const cookieOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

/**
 * Clients of the server under test on `host`, signed in with the development picker as View as does
 * against a local server. A person signs in lazily on their first call, once per `serverAs`.
 * `app` is a function because the test files import the app only once their databases exist.
 */
export function serverAs(
  app: () => { fetch: (request: Request) => Response | Promise<Response> },
  host = "localhost",
) {
  const cookies = new Map<string, string>();
  const signIn = async (personId: string) => {
    const res = await app().fetch(
      new Request(`http://${host}/auth/dev/sign-in`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ personId }),
      }),
    );
    return { status: res.status, cookie: cookieOf(res) };
  };
  /** The person's session cookie, signing them in on first use. */
  const cookie = async (personId: string) => {
    let value = cookies.get(personId);
    if (value === undefined) {
      value = (await signIn(personId)).cookie;
      cookies.set(personId, value);
    }
    return value;
  };
  /** A client as this person (none: signed out), sending these extra headers on every call. */
  const as = (personId?: string, headers: Record<string, string> = {}): ApiClient =>
    createORPCClient(
      new RPCLink({
        url: `http://${host}/rpc`,
        fetch: async (request, init) => {
          const req = new Request(request, init);
          if (personId !== undefined) req.headers.set("cookie", await cookie(personId));
          for (const [name, value] of Object.entries(headers)) req.headers.set(name, value);
          return app().fetch(req);
        },
      }),
    );
  return Object.assign(as, { signIn, cookie });
}
