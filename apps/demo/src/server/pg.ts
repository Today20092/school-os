// Stands in for the `pg` package (vite.config.ts, seed/register.ts): the server's pools and
// clients, on one PGlite database in this process. Only what apps/server and Drizzle use.
import type { ParserOptions, PGlite } from "@electric-sql/pglite";

let database: PGlite | undefined;
/** The database every pool below talks to. Call it before the first query. */
export const openDatabase = (db: PGlite) => {
  database = db;
};
const current = () => {
  if (!database) throw new Error("The demo's database isn't open yet.");
  return database;
};

// PGlite is one connection. A transaction must keep every other query out until it ends.
let last: Promise<void> = Promise.resolve();
async function lock() {
  const before = last;
  let release = () => {};
  const turn = new Promise<void>((resolve) => (release = resolve));
  // A timed-out waiter skips its turn only after the current holder releases the connection.
  last = before.then(() => turn);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("Timed out waiting for the demo database connection.")),
        30_000,
      );
    });
    await Promise.race([before, deadline]);
    return release;
  } catch (error) {
    release();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
/** Runs `work` with no query or transaction in progress. */
export async function alone<T>(work: (db: PGlite) => Promise<T>): Promise<T> {
  const release = await lock();
  try {
    return await work(current());
  } finally {
    release();
  }
}

type Parser = (value: string) => unknown;
type Query = {
  text: string;
  values?: unknown[];
  rowMode?: "array";
  types?: { getTypeParser: (oid: number, format?: string) => Parser | undefined };
};

// pg's own defaults, where PGlite's differ: pg leaves int8 and numeric as text.
const json: Parser = (value) => JSON.parse(value) as unknown;
const instant: Parser = (value) =>
  new Date(value.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00"));
const PARSERS = new Map<number, Parser>([
  [16, (value) => value === "t"],
  ...[21, 23, 26, 700, 701].map((oid): [number, Parser] => [oid, Number]),
  [114, json],
  [3802, json],
  [1114, instant],
  [1184, instant],
]);
// bool, int2, int4, text, varchar, int8, float4, float8 and jsonb lists: PGlite reads them as pg does.
const LISTS = new Set([1000, 1005, 1007, 1009, 1015, 1016, 1021, 1022, 3807]);
const text: Parser = (value) => value;
export const types = {
  builtins: { DATE: 1082, TIMESTAMP: 1114, TIMESTAMPTZ: 1184, INTERVAL: 1186 },
  getTypeParser: (oid: number) => PARSERS.get(oid) ?? (LISTS.has(oid) ? undefined : text),
};

async function run(db: PGlite, query: string | Query, params?: unknown[]) {
  const q: Query = typeof query === "string" ? { text: query } : query;
  const values = params ?? q.values ?? [];
  const parsers = new Proxy<ParserOptions>(
    {},
    { get: (_, oid) => (q.types ?? types).getTypeParser(Number(oid), "text") },
  );
  const options = { parsers, ...(q.rowMode && { rowMode: q.rowMode }) };
  // Like pg: a query without parameters may hold several statements, and the last one answers.
  const result = values.length
    ? await db.query(q.text, values, options)
    : (await db.exec(q.text, options)).at(-1);
  const rows = result?.rows ?? [];
  return {
    rows,
    rowCount: rows.length || (result?.affectedRows ?? 0),
    fields: result?.fields ?? [],
  };
}

type Listener = (message: { payload: string }) => void;
/** Nothing here drops a connection, so no listener for one is ever called. */
class Quiet {
  on(_event: string, _listener: Listener) {
    return this;
  }
}

/**
 * The control database (ADR 0004) lives in a schema of the same database, so a visitor downloads
 * one. Drizzle's own list of migrations needs a second home there too.
 */
const isControl = (url: string) => new URL(url).pathname.endsWith("_control");
const inControl = <Q extends string | Query>(query: Q) =>
  typeof query === "string"
    ? query.replaceAll('"drizzle"', '"drizzle_control"')
    : Object.assign({}, query, { text: query.text.replaceAll('"drizzle"', '"drizzle_control"') });

export class Pool extends Quiet {
  readonly options: { connectionString: string };
  ended = false;
  constructor(options: { connectionString: string }) {
    super();
    this.options = options;
  }
  async connect() {
    const release = await lock();
    const db = current();
    const control = isControl(this.options.connectionString);
    if (control) await db.exec("create schema if not exists control; set search_path to control");
    return {
      query: (query: string | Query, params?: unknown[]) =>
        run(db, control ? inControl(query) : query, params),
      release: () => {
        if (!control) release();
        else void db.exec("reset search_path").finally(release);
      },
    };
  }
  async query(query: string | Query, params?: unknown[]) {
    const client = await this.connect();
    try {
      return await client.query(query, params);
    } finally {
      client.release();
    }
  }
  async end() {
    this.ended = true;
  }
}

/** Only LISTEN uses a client of its own (db/index.ts). */
export class Client extends Quiet {
  private listener: Listener | undefined;
  private stop: (() => Promise<void>) | undefined;
  override on(event: string, listener: Listener) {
    if (event === "notification") this.listener = listener;
    return this;
  }
  async connect() {}
  async query(statement: string) {
    const channel = /^listen "(.+)"$/.exec(statement)?.[1];
    if (!channel) throw new Error("The demo's client only listens.");
    this.stop = await alone((db) => db.listen(channel, (payload) => this.listener?.({ payload })));
  }
  async end() {
    await this.stop?.();
  }
}

export default { Pool, Client, types };
