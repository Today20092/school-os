// The one gate for test suites that need PostgreSQL. Without CONTROL_DATABASE_URL they skip, which is
// fine on a laptop doing frontend work (postgres-setup.ts first tries the `pnpm db:up` server and
// warns loudly if there is none); in CI that would pass untested, so there it fails instead. Each
// suite also gets the control database created first, so a fresh PostgreSQL works.
import { Client, DatabaseError } from "pg";
import { beforeAll, describe } from "vitest";

const url = process.env["CONTROL_DATABASE_URL"];
if (process.env["CI"] && !url) {
  throw new Error(
    "CI must set CONTROL_DATABASE_URL: without it the PostgreSQL suites skip and CI passes untested.",
  );
}

// Uses pg directly: importing ./db here would pin the database URL before a suite can change it.
export async function ensureControlDatabase(target: string) {
  const server = new URL(target);
  const name = decodeURIComponent(server.pathname.slice(1));
  server.pathname = "/postgres";
  const client = new Client({ connectionString: server.toString() });
  await client.connect();
  try {
    const { rowCount } = await client.query("select 1 from pg_database where datname = $1", [name]);
    if (!rowCount) {
      await client
        .query(`create database "${name.replaceAll('"', '""')}"`)
        // Another test worker created it between the check and here: 42P04 duplicate_database, or
        // 23505 when both inserts reach pg_database at once.
        .catch((error: unknown) => {
          const duplicate =
            error instanceof DatabaseError && ["42P04", "23505"].includes(error.code ?? "");
          if (!duplicate) throw error;
        });
    }
  } finally {
    await client.end();
  }
}

/** `describe` for suites that need PostgreSQL. */
export const describePostgres = url ? describe : describe.skip;

// A file-level hook: it runs before any suite's own setup in each file that imports this one.
if (url) beforeAll(() => ensureControlDatabase(url), 60_000);
