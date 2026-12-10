// Connections: one control database, and one database per school found through it (ADR 0004).
import { eq } from "drizzle-orm";
import { config } from "../config.ts";
import { log } from "../log.ts";
import { drizzle, type NodePgDatabase, type NodePgQueryResultHKT } from "drizzle-orm/node-postgres";
import type { PgDatabase } from "drizzle-orm/pg-core";
import type { Pool } from "pg";
import * as controlSchema from "./control-schema.ts";
import * as schoolSchema from "./school-schema.ts";

export { controlSchema, schoolSchema };
export type ControlDb = NodePgDatabase<typeof controlSchema> & { $client: Pool };
/** A school database or a transaction on it: the queries are the same. */
export type SchoolDb = PgDatabase<NodePgQueryResultHKT, typeof schoolSchema>;
type SchoolPool = NodePgDatabase<typeof schoolSchema> & { $client: Pool };

export const CONTROL_DATABASE_URL =
  config.CONTROL_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/school_os_control";

/**
 * An idle connection that Postgres drops (a restart, a failover) makes the pool emit "error";
 * with no listener that crashes the whole server. Log it instead: the pool reconnects on next use.
 */
function survivesDrops<T extends { $client: Pool }>(db: T): T {
  db.$client.on("error", (error) => log.error("postgres pool error", { error }));
  return db;
}

export const controlDb: ControlDb = survivesDrops(
  drizzle(CONTROL_DATABASE_URL, { schema: controlSchema }),
);

// shortcut: one pool per school (pg's default, 10 connections), kept for the life of the process,
// and a school's host is looked up once; restart after moving a school. Revisit with many schools.
const pools = new Map<string, SchoolPool>();
export function schoolDb(databaseUrl: string): SchoolPool {
  let db = pools.get(databaseUrl);
  if (!db) {
    db = survivesDrops(drizzle(databaseUrl, { schema: schoolSchema }));
    pools.set(databaseUrl, db);
  }
  return db;
}

export type SchoolConnection = { schoolId: string; db: SchoolDb; hostname?: string };
const byHost = new Map<string, SchoolConnection>();

/** The school that requests on this host name belong to, or undefined for an unknown host. */
export async function schoolForHost(hostname: string): Promise<SchoolConnection | undefined> {
  const known = byHost.get(hostname);
  if (known) return known;
  const [row] = await controlDb
    .select()
    .from(controlSchema.school)
    .where(eq(controlSchema.school.hostname, hostname));
  if (!row) return undefined;
  const connection = { schoolId: row.id, db: schoolDb(row.databaseUrl), hostname: row.hostname };
  byHost.set(hostname, connection);
  return connection;
}

/** A school by ID with its host name, for background jobs that have no request. */
export async function schoolById(schoolId: string) {
  const [row] = await controlDb
    .select()
    .from(controlSchema.school)
    .where(eq(controlSchema.school.id, schoolId));
  if (!row) throw new Error(`No school ${schoolId}.`);
  return { schoolId, db: schoolDb(row.databaseUrl), hostname: row.hostname };
}

/** Close every pool, so scripts and tests can exit. */
export async function closeAll() {
  await Promise.all([controlDb, ...pools.values()].map((db) => db.$client.end()));
  pools.clear();
  byHost.clear();
}
