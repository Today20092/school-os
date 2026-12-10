// Vitest global setup, run once in the main process before any test file. Without
// CONTROL_DATABASE_URL it points the PostgreSQL suites at the `pnpm db:up` server when one answers;
// with neither it warns here, because Vitest hides console output from skipped suites in workers.
import { Client } from "pg";

const DB_UP_URL = "postgres://postgres:postgres@localhost:5432/school_os_control";

export default async function setup() {
  if (process.env["CONTROL_DATABASE_URL"] || process.env["CI"]) return;
  if (await answers(DB_UP_URL)) {
    // Workers start after this and inherit the environment.
    process.env["CONTROL_DATABASE_URL"] = DB_UP_URL;
    return;
  }
  // Not log.ts: this is a message for the developer's terminal, not a server log line.
  process.stderr.write(
    "\n!!! Server suites SKIPPED: no PostgreSQL, so server changes are NOT tested. !!!\n" +
      `!!! Run \`pnpm db:up\`, or set CONTROL_DATABASE_URL (default ${DB_UP_URL}). !!!\n`,
  );
}

async function answers(target: string) {
  const server = new URL(target);
  server.pathname = "/postgres";
  const client = new Client({ connectionString: server.toString(), connectionTimeoutMillis: 2000 });
  try {
    await client.connect();
    return true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => {});
  }
}
