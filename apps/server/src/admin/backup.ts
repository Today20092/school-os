// Backup, export and restore of a school's data and stored files. A backup is written atomically and
// ends with its checksum; a restore sets the current data aside and puts it back if anything fails.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { eq, sql } from "drizzle-orm";
import { controlDb, controlSchema, schoolDb, type SchoolDb } from "../db/index.ts";
import { migrateSchool, readJournal, SCHOOL_MIGRATIONS } from "../db/migrate.ts";
import { createStorage, type FileStorage } from "../storage.ts";
import * as z from "zod";
import {
  AdminError,
  connect,
  errorText,
  exclusive,
  journalLength,
  logHostAccess,
  schoolIds,
} from "./context.ts";

const backupFields = {
  schoolId: z.string().min(1),
  takenAt: z.iso.datetime(),
  /** Migrations applied when the backup was taken; an upgrade rollback restores to this schema. */
  migrations: z.number().int().nonnegative().optional(),
  /** File-storage keys at backup time; the files stay in storage. */
  files: z.array(z.string()),
  /** Older backups predate numbered staff messages and membership changes. */
  sequences: z.record(z.string(), z.string().regex(/^\d+$/)).optional(),
  tables: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))),
};
const BackupFile2 = z.object({
  format: z.literal(2),
  ...backupFields,
  migrations: z.number().int().nonnegative(),
  /** The school's control-database entry, without its database URL (it holds a password). */
  control: z.object({ hostname: z.string(), sessionsRevokedAt: z.string().nullable() }),
  /** SHA-256 of every byte before `,"sha256"`: a truncated or edited file fails it. */
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
const BackupFile = z.discriminatedUnion("format", [
  // Written before checksums; still restorable.
  z.object({ format: z.literal(1), ...backupFields }),
  BackupFile2,
]);
type BackupFile = z.infer<typeof BackupFile>;
const CHECKSUM_FIELD = ',"sha256":"';
/** Starts the school's rows, after everything else a backup says about itself. */
const TABLES_FIELD = ',"tables":{';
const BackupHead = BackupFile2.omit({ tables: true, sha256: true });

/** Reads and checks a backup file. Throws `bad_backup` for anything that isn't a whole, valid one. */
export async function readBackup(file: string): Promise<BackupFile> {
  const bad = (why: string) =>
    new AdminError(
      "bad_backup",
      `${file} is not a usable school-os backup: ${why}`,
      "school-os backup",
    );
  let text: string;
  let parsed: unknown;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    throw bad(errorText(error));
  }
  try {
    parsed = JSON.parse(text);
  } catch {
    // The parser's own message quotes the file, which holds people's names.
    throw bad("it is not valid JSON (damaged or cut short).");
  }
  const result = BackupFile.safeParse(parsed);
  if (!result.success) throw bad(z.prettifyError(result.error));
  if (result.data.format === 2) {
    const sum = createHash("sha256")
      .update(text.slice(0, text.lastIndexOf(CHECKSUM_FIELD)))
      .digest("hex");
    if (sum !== result.data.sha256) throw bad("its checksum does not match (damaged or edited).");
  }
  return result.data;
}

/**
 * What a backup file says about itself, without its rows: a folder holds weeks of backups, too much to
 * load in full for each new one. Checked by its checksum; undefined for a file `readBackup` has to judge.
 */
export async function readBackupHead(file: string) {
  const hash = createHash("sha256");
  const ending = CHECKSUM_FIELD.length + 64 + '"}'.length;
  let start = Buffer.alloc(0);
  let head: string | undefined;
  // The last bytes read so far: they may be the checksum, which is not part of what it covers.
  let held = Buffer.alloc(0);
  for await (const chunk of createReadStream(file, { highWaterMark: 1 << 20 })) {
    const bytes = Buffer.from(chunk);
    if (head === undefined) {
      start = Buffer.concat([start, bytes]);
      if (!start.toString("latin1", 0, 12).startsWith('{"format":2,')) return undefined;
      const end = start.indexOf(TABLES_FIELD);
      if (end !== -1) head = `${start.toString("utf8", 0, end)}}`;
    }
    held = Buffer.concat([held, bytes]);
    const covered = Math.max(0, held.length - ending);
    hash.update(held.subarray(0, covered));
    held = held.subarray(covered);
  }
  if (head === undefined || held.toString() !== `${CHECKSUM_FIELD}${hash.digest("hex")}"}`)
    return undefined;
  return BackupHead.safeParse(JSON.parse(head)).data;
}

type Row = Record<string, unknown>;
/** Sessions, OAuth tokens, unused sign-in links and push keys: never part of a school's export. */
const SIGN_IN_TABLES = /^(auth_|push_subscription$)/;
const quote = (name: string) => sql.identifier(name);

async function publicTables(db: Pick<SchoolDb, "execute">) {
  const { rows } = await db.execute<{ name: string }>(
    sql`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`,
  );
  return rows.map((r) => r.name);
}

export const EXPORT_ENDING = ".export.json";

export async function backup(opts: {
  school?: string | undefined;
  dir: string;
  reason?: "backup" | "export";
}) {
  await mkdir(opts.dir, { recursive: true });
  const storage = createStorage();
  // An export leaves out sign-ins, so the backup routine must never take one for a backup.
  const ending = opts.reason === "export" ? EXPORT_ENDING : ".json";
  const schools = [];
  for (const id of await schoolIds(opts.school)) {
    const { db, control } = await connect(id);
    await logHostAccess(db, id, opts.reason ?? "backup");
    const takenAt = new Date().toISOString();
    const files = await storage.list(id);
    const kept = await keysInBackups(opts.dir, id);
    // An empty list while earlier backups held files means this process can't see the store (a
    // missing volume or bucket setting), not that the school deleted everything.
    if (!files.length && kept.size)
      throw new AdminError(
        "files_unreachable",
        `Found no stored files for ${id}, but earlier backups list ${kept.size}. Nothing was backed up.`,
        "Check FILE_STORAGE_DIR (and the files volume) or S3_BUCKET for this process. If the school really has no files now, move its old backups out of the folder.",
      );
    await copyFiles(
      storage,
      createStorage({ FILE_STORAGE_DIR: join(opts.dir, "files") }),
      id,
      files,
      new Set([...kept, ...files]),
    );
    const file = resolve(join(opts.dir, `${id}-${takenAt.replaceAll(":", "-")}${ending}`));
    await writeAtomically(file, async (write) => {
      await db.transaction(
        async (tx) => {
          // An admission can consume a number without creating a topic. MAX(opened)
          // would put a restored school behind its most recent new members.
          const { rows } = await tx.execute<{ name: string; value: string }>(
            sql`select sequencename as name, last_value::text as value from pg_sequences
                where schemaname = 'public' and last_value is not null`,
          );
          const sequences = Object.fromEntries(rows.map(({ name, value }) => [name, value]));
          const head = {
            format: 2,
            schoolId: id,
            takenAt,
            migrations: await journalLength(tx),
            sequences,
          };
          await write(`${JSON.stringify(head).slice(0, -1)},"control":${JSON.stringify(control)}`);
          await write(`,"files":${JSON.stringify(files)}${TABLES_FIELD}`);
          // Otherwise PostgreSQL may start a big table in the middle, to share another query's reading.
          await tx.execute(sql`set local synchronize_seqscans = off`);
          let firstTable = true;
          for (const name of await publicTables(tx)) {
            if (opts.reason === "export" && SIGN_IN_TABLES.test(name)) continue;
            await write(`${firstTable ? "" : ","}${JSON.stringify(name)}:[`);
            firstTable = false;
            await streamRows(tx, name, write);
            await write("]");
          }
          await write("}");
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    });
    schools.push({ id, file, files });
  }
  return { message: `Backed up ${schools.length} school(s) to ${opts.dir}.`, schools };
}

const PAGE_ROWS = 1000;

/**
 * Writes a table's rows as JSON, a page at a time in physical order, so neither PostgreSQL nor
 * this process holds the whole table at once. A cursor reads the table once; asking for each page
 * with a query sorted all the rows after it again.
 */
async function streamRows(
  tx: Pick<SchoolDb, "execute">,
  name: string,
  write: (text: string) => Promise<void>,
) {
  await tx.execute(
    sql`declare backup_rows no scroll cursor for select row_to_json(t) as row from ${quote(name)} t`,
  );
  let first = true;
  for (;;) {
    const { rows } = await tx.execute<{ row: Row }>(
      sql`fetch ${sql.raw(String(PAGE_ROWS))} from backup_rows`,
    );
    for (const { row } of rows) {
      await write(`${first ? "" : ","}${JSON.stringify(row)}`);
      first = false;
    }
    if (rows.length < PAGE_ROWS) break;
  }
  await tx.execute(sql`close backup_rows`);
}

/**
 * Writes `file` through a temporary file that is flushed to disk and then renamed, so a crash or a
 * full disk never leaves a half-written backup under the real name. Ends it with its checksum.
 */
async function writeAtomically(
  file: string,
  fill: (write: (text: string) => Promise<void>) => Promise<void>,
) {
  const temp = `${file}.partial`;
  const handle = await open(temp, "w");
  const hash = createHash("sha256");
  let buffer = "";
  const flush = async () => {
    await handle.write(buffer);
    buffer = "";
  };
  try {
    await fill(async (text) => {
      hash.update(text);
      buffer += text;
      if (buffer.length > 1 << 20) await flush();
    });
    buffer += `${CHECKSUM_FIELD}${hash.digest("hex")}"}`;
    await flush();
    await handle.sync();
    await handle.close();
    await rename(temp, file);
  } catch (error) {
    await handle.close().catch(() => {});
    await rm(temp, { force: true });
    throw error;
  }
}

/**
 * Copies the school's stored files into the backup folder (`<dir>/files/<school>/<key>`), only those
 * not there yet: keys never change, so each backup copies just the new uploads. Copies of files the
 * school has since deleted are removed, so the folder holds what the school holds (docs/privacy.md).
 */
async function copyFiles(
  from: FileStorage,
  to: FileStorage,
  schoolId: string,
  keys: string[],
  keep: Set<string>,
) {
  const have = new Set(await to.list(schoolId));
  for (const key of keys) {
    if (have.has(key)) continue;
    const file = await from.get(schoolId, key);
    if (file) await to.restore(schoolId, key, file);
  }
  for (const key of have) if (!keep.has(key)) await to.remove(schoolId, key);
}

/** Every file key the backups still in `dir` list for a school, so restoring any of them finds its files. */
async function keysInBackups(dir: string, schoolId: string) {
  const keys = new Set<string>();
  const names = await readdir(dir).catch(() => []);
  for (const name of names) {
    if (!name.startsWith(`${schoolId}-`) || !name.endsWith(".json")) continue;
    // A damaged file can't be restored anyway; it must not stop today's backup.
    const path = join(dir, name);
    const content = await readBackupHead(path)
      .then(async (head) => head ?? (await readBackup(path)))
      .catch((error: unknown) => {
        console.error(`Skipping ${name}: ${errorText(error)}`);
        return undefined;
      });
    if (content?.schoolId === schoolId) for (const k of content.files) keys.add(k);
  }
  return keys;
}

type RestoreOptions = {
  file: string;
  yes?: boolean | undefined;
  /** Rebuild the schema the backup was taken at, not the current one (upgrade rollback). */
  atBackupVersion?: boolean;
  migrationsFolder?: string | undefined;
};

export async function restore(opts: RestoreOptions) {
  if (!opts.yes) {
    throw new AdminError(
      "confirmation_required",
      "Restore replaces all of the school's data with the backup.",
      `school-os restore --file ${opts.file} --yes`,
    );
  }
  return exclusive("restore", () => restoreLocked(opts));
}

/** A restore by a caller that already holds the schema lock (upgrade's rollback). */
export async function restoreLocked(opts: RestoreOptions) {
  const backupFile = await readBackup(opts.file);
  const latest = (await readJournal(opts.migrationsFolder ?? SCHOOL_MIGRATIONS)).entries.length;
  if ((backupFile.migrations ?? 0) > latest) {
    throw new AdminError(
      "newer_backup",
      `${opts.file} was taken by a newer release (${backupFile.migrations} migrations; this one has ${latest}). Nothing was changed.`,
      "Restore it with the release that took it.",
    );
  }
  const [registered] = await controlDb
    .select({ id: controlSchema.school.id })
    .from(controlSchema.school)
    .where(eq(controlSchema.school.id, backupFile.schoolId));
  if (!registered) {
    // A lost control database: the backup knows the school's host name, so re-register it first.
    const host = backupFile.format === 2 ? backupFile.control.hostname : "<host>";
    throw new AdminError(
      "unknown_school",
      `No school with ID ${backupFile.schoolId} to restore into. Nothing was changed.`,
      `school-os add-school --id ${backupFile.schoolId} --hostname ${host} --name <name>, then restore again.`,
    );
  }
  const { db, databaseUrl, schoolId } = await connect(backupFile.schoolId);
  // Set the current data aside instead of dropping it, so a restore that fails puts it back.
  const aside = (schema: string) => quote(`${schema}_before_restore`);
  const schemas = new Set(
    (
      await db.execute<{ name: string }>(
        sql`select schema_name as name from information_schema.schemata where schema_name in ('drizzle', 'public_before_restore', 'drizzle_before_restore')`,
      )
    ).rows.map((r) => r.name),
  );
  // Data set aside by an interrupted restore may be the only copy of the old data: never drop it.
  const leftOver = ["public_before_restore", "drizzle_before_restore"].filter((n) =>
    schemas.has(n),
  );
  if (leftOver.length) {
    throw new AdminError(
      "interrupted_restore",
      `${schoolId} still has ${leftOver.join(" and ")} from an earlier restore that did not finish. It may hold the only copy of the old data. Nothing was changed.`,
      `Inspect ${leftOver.join(" and ")} in ${schoolId}'s database, then rename or drop it before you restore again.`,
    );
  }
  const hasDrizzle = schemas.has("drizzle");
  await db.execute(sql`alter schema public rename to ${aside("public")}`);
  if (hasDrizzle) await db.execute(sql`alter schema drizzle rename to ${aside("drizzle")}`);
  // Put back stored files the backup lists but storage has lost, from the backup's files folder.
  const missing: string[] = [];
  try {
    await db.execute(sql`create schema public`);
    await rebuild(databaseUrl, backupFile, opts);
    // Before the old data is dropped, so a failure here still puts it back. Restored files are
    // only additions under keys the backup lists.
    const storage = createStorage();
    const copies = createStorage({ FILE_STORAGE_DIR: join(dirname(opts.file), "files") });
    const stored = new Set(await storage.list(schoolId));
    for (const key of backupFile.files) {
      if (stored.has(key)) continue;
      const file = await copies.get(schoolId, key);
      if (file) await storage.restore(schoolId, key, file);
      else missing.push(key);
    }
  } catch (error) {
    try {
      await db.execute(sql`drop schema if exists public cascade`);
      await db.execute(sql`drop schema if exists drizzle cascade`);
      await db.execute(sql`alter schema ${aside("public")} rename to public`);
      if (hasDrizzle) await db.execute(sql`alter schema ${aside("drizzle")} rename to drizzle`);
    } catch (rollbackError) {
      throw new AdminError(
        "rollback_failed",
        `Restore failed (${errorText(error)}), and putting ${schoolId}'s old data back also failed (${errorText(rollbackError)}). The old data is in public_before_restore.`,
        `Rename public_before_restore (and drizzle_before_restore) back to public (and drizzle) in ${schoolId}'s database by hand.`,
      );
    }
    throw new AdminError(
      "restore_failed",
      `Restore failed, and ${schoolId} keeps the data it had before: ${errorText(error)}`,
      "Check the backup file, then run the restore again.",
    );
  }
  await db.execute(sql`drop schema ${aside("public")} cascade`);
  if (hasDrizzle) await db.execute(sql`drop schema ${aside("drizzle")} cascade`);
  await logHostAccess(db, schoolId, "restore");
  return {
    message: `Restored ${schoolId} from ${backupFile.takenAt}.${missing.length ? ` ${missing.length} stored file(s) were not in the backup.` : ""}`,
    school: { id: schoolId },
    missingFiles: missing,
  };
}

/**
 * Builds a backup's school in an empty database: the schema at the current version, then the rows by
 * column name. Columns added since the backup take their defaults, so an older backup restores into a
 * newer server. The weekly restore test runs it on a scratch database.
 */
export async function rebuild(
  databaseUrl: string,
  backupFile: BackupFile,
  opts: Pick<RestoreOptions, "atBackupVersion" | "migrationsFolder"> = {},
) {
  const db = schoolDb(databaseUrl);
  await migrateSchool(databaseUrl, {
    folder: opts.migrationsFolder,
    upTo: opts.atBackupVersion ? backupFile.migrations : undefined,
  });
  await db.transaction(async (tx) => {
    // Rows load in any table order, so drop the foreign keys and add them back afterwards, which
    // checks every row. Unlike pausing them (session_replication_role), this needs only ownership.
    const { rows: keys } = await tx.execute<{ owner: string; name: string; definition: string }>(
      sql`select c.relname as owner, k.conname as name, pg_get_constraintdef(k.oid) as definition
          from pg_constraint k join pg_class c on c.oid = k.conrelid
          where k.contype = 'f' and k.connamespace = 'public'::regnamespace`,
    );
    for (const k of keys)
      await tx.execute(sql`alter table ${quote(k.owner)} drop constraint ${quote(k.name)}`);
    for (const [name, rows] of Object.entries(backupFile.tables)) {
      if (!rows.length) continue;
      const { rows: cols } = await tx.execute<{ name: string }>(
        sql`select column_name as name from information_schema.columns where table_schema = 'public' and table_name = ${name}`,
      );
      const present = new Set(Object.keys(rows[0] ?? {}));
      const list = sql.join(
        cols.filter((c) => present.has(c.name)).map((c) => quote(c.name)),
        sql`, `,
      );
      for (let i = 0; i < rows.length; i += PAGE_ROWS) {
        const page = JSON.stringify(rows.slice(i, i + PAGE_ROWS));
        await tx.execute(
          sql`insert into ${quote(name)} (${list}) select ${list} from json_populate_recordset(null::${quote(name)}, ${page}::json)`,
        );
      }
    }
    // A restored school's memo starts again from the week it is first seen, so nothing from before
    // goes out by itself (issue 858). A backup from before the setting keeps sending off, as the
    // migration does for a school already here. An upgrade's rollback puts back what it just had.
    if (!opts.atBackupVersion) {
      const saved = backupFile.tables["school"]?.[0]?.["memo_settings"];
      const off = saved ? {} : { auto: false };
      // From before adding was open to all staff: a school that chose its people keeps that.
      if (!JSON.stringify(saved ?? null).includes('"allStaff"'))
        await tx.execute(
          sql`update school set memo_settings = memo_settings || jsonb_build_object('allStaff', not exists (select 1 from staff_role where not "full" and 'contributeToMemo' = any(abilities)))`,
        );
      if (!JSON.stringify(saved ?? null).includes('"changeWait"'))
        await tx.execute(
          sql`update school set memo_settings = memo_settings || '{"changeWait":10}'::jsonb`,
        );
      await tx.execute(
        sql`update school set memo_settings = (memo_settings - 'since' - 'from') || ${JSON.stringify(off)}::jsonb`,
      );
    }
    // From before 0076: its backfill ran on empty tables, so it runs again on the rows.
    const results = backupFile.tables["result"] ?? [];
    if (!opts.atBackupVersion && results[0] && !("handed_in_since" in results[0]))
      await tx.execute(
        sql`update result set handed_in_since = true where status = 'missing' and submitted_at > graded_at`,
      );
    // From before 0080: its updates ran on empty tables, so they run again on the rows (issue 789).
    if (!opts.atBackupVersion && !("no_school_contact" in backupFile.tables)) {
      await tx.execute(
        sql`update message_thread set children_known = true where other_student_ids <> '{}'`,
      );
      await tx.execute(
        sql`update staff_role set abilities = array_append(abilities, 'setNoContact')
            where id = 'role-office' and name = 'Office' and 'managePeople' = any(abilities) and not 'setNoContact' = any(abilities)`,
      );
    }
    // From before 0088: a project's next step line is its first step, as the migration makes it (issue 842).
    const projects = backupFile.tables["project"] ?? [];
    if (!opts.atBackupVersion && projects[0] && !("steps" in projects[0]))
      await tx.execute(
        sql`update project set steps = jsonb_build_array(jsonb_build_object('id', gen_random_uuid()::text, 'title', old.next_step, 'done', false))
            from json_to_recordset(${JSON.stringify(projects)}::json) as old(id text, next_step text)
            where project.id = old.id and trim(old.next_step) <> ''`,
      );
    for (const k of keys)
      await tx.execute(
        sql`alter table ${quote(k.owner)} add constraint ${quote(k.name)} ${sql.raw(k.definition)}`,
      );
    // Loading explicit numbers does not advance a PostgreSQL sequence. Only
    // touch sequences in the newly migrated schema, never names from the file.
    if (backupFile.sequences)
      await tx.execute(sql`
        select setval(format('%I.%I', schemaname, sequencename)::regclass, saved.value::bigint)
        from pg_sequences join jsonb_each_text(${JSON.stringify(backupFile.sequences)}::jsonb) saved
          on saved.key = sequencename
        where schemaname = 'public'`);
  });
}
