// The life of a school on this host: install, add, set up, migrate and upgrade it, check its health,
// end every session, prune unlinked files and read its feedback notes.
import { readFile } from "node:fs/promises";
import { eq, inArray, sql } from "drizzle-orm";
import { addStarterRoles } from "../staff-roles.ts";
import { linkedFileKeys } from "../access.ts";
import {
  closeSchoolDb,
  CONTROL_DATABASE_URL,
  controlDb,
  controlSchema,
  schoolDb,
  schoolSchema,
  type SchoolDb,
} from "../db/index.ts";
import {
  dropDatabase,
  ensureDatabase,
  migrateControl,
  migrateSchool,
  readJournal,
  SCHOOL_MIGRATIONS,
} from "../db/migrate.ts";
import { anonymizedFeedback, feedbackList } from "../feedback.ts";
import { incidentList } from "../incidents.ts";
import { jobCounts } from "../jobs.ts";
import { setupSchool, SetupProblems } from "../setup.ts";
import { createStorage } from "../storage.ts";
import * as z from "zod";
import { backup, restoreLocked } from "./backup.ts";
import {
  AdminError,
  connect,
  errorText,
  exclusive,
  journalLength,
  logHostAccess,
  schoolIds,
} from "./context.ts";

export async function install() {
  await migrateControl();
  return { message: "The control database is ready. Add a school with `school-os add-school`." };
}

export async function addSchool(opts: {
  id: string;
  hostname: string;
  name: string;
  databaseUrl: string;
}) {
  const existing = await controlDb
    .select()
    .from(controlSchema.school)
    .where(eq(controlSchema.school.id, opts.id));
  if (existing.length) {
    throw new AdminError("school_exists", `School ${opts.id} already exists.`, "school-os migrate");
  }
  // Requests find their school by URL host name, which URL parsing lowercases: a mixed-case one never matches.
  const hostname = opts.hostname.trim().toLowerCase();
  const created = await ensureDatabase(opts.databaseUrl);
  try {
    await migrateSchool(opts.databaseUrl);
    await schoolDb(opts.databaseUrl)
      .insert(schoolSchema.school)
      .values({
        id: opts.id,
        name: opts.name,
        shortName: opts.name,
        accentHue: 250,
        timeZone: "UTC",
        // The school changes these in its settings.
        scoreScale: [
          { label: "A", min: 90 },
          { label: "B", min: 80 },
          { label: "C", min: 70 },
          { label: "D", min: 60 },
          { label: "F", min: 0 },
        ],
      });
    await addStarterRoles(schoolDb(opts.databaseUrl), opts.id);
    await controlDb
      .insert(controlSchema.school)
      .values({ id: opts.id, hostname, databaseUrl: opts.databaseUrl });
  } catch (error) {
    // A database nobody registered would block a retry and hold an orphan school; drop only ours.
    if (created) {
      await closeSchoolDb(opts.databaseUrl);
      await dropDatabase(opts.databaseUrl);
    }
    throw error;
  }
  return { message: `Added ${opts.id} on ${hostname}.`, school: { id: opts.id } };
}

/** Refuses a school whose schema is newer than this release: an accidental downgrade. */
async function assertNotNewer(db: Pick<SchoolDb, "execute">, schoolId: string, latest: number) {
  const applied = await journalLength(db);
  if (applied > latest) {
    throw new AdminError(
      "newer_schema",
      `${schoolId} has ${applied} migrations applied, but this release knows only ${latest}. It looks like a downgrade. Nothing was changed.`,
      "Run the newer release again, or restore a backup taken with this release.",
    );
  }
  return applied;
}

export const migrate = () =>
  exclusive("migrate", async () => {
    await migrateControl();
    const latest = (await readJournal(SCHOOL_MIGRATIONS)).entries.length;
    const schools = [];
    for (const id of await schoolIds()) {
      const { db, databaseUrl } = await connect(id);
      await assertNotNewer(db, id, latest);
      await migrateSchool(databaseUrl);
      await logHostAccess(db, id, "migrate");
      schools.push({ id });
    }
    return { message: `Migrated ${schools.length} school database(s).`, schools };
  });

type UpgradeOptions = {
  dir: string;
  migrateSchool?: (schoolId: string) => Promise<void>;
  /** This release's school migrations; tests point it at a broken copy. */
  migrationsFolder?: string;
};

/** Backs up every school, migrates, and restores every school if any migration fails. */
export const upgrade = (opts: UpgradeOptions) => exclusive("upgrade", () => upgradeLocked(opts));

async function upgradeLocked(opts: UpgradeOptions) {
  const folder = opts.migrationsFolder;
  // Every container start runs upgrade: back up only when a school has migrations to apply, so a
  // crash loop can't fill the disk with backups.
  const latest = (await readJournal(folder ?? SCHOOL_MIGRATIONS)).entries.length;
  let pending = false;
  for (const id of await schoolIds())
    if ((await assertNotNewer((await connect(id)).db, id, latest)) !== latest) pending = true;
  if (!pending && !opts.migrateSchool) {
    await migrateControl();
    return { message: "Every school is up to date; nothing to back up or migrate.", schools: [] };
  }
  const before = await backup({ dir: opts.dir });
  const run =
    opts.migrateSchool ??
    (async (id: string) => migrateSchool((await connect(id)).databaseUrl, { folder }));
  // Schools this upgrade reached, the failing one included. The rest never changed, so they keep
  // anything written since the backup.
  const reached: typeof before.schools = [];
  try {
    await migrateControl();
    for (const school of before.schools) {
      reached.push(school);
      await run(school.id);
      await logHostAccess((await connect(school.id)).db, school.id, "upgrade");
    }
  } catch (error) {
    // Restores to each backup's own migration, so a broken new migration never runs again here.
    const unrestored: string[] = [];
    for (const s of reached) {
      try {
        await restoreLocked({ file: s.file, atBackupVersion: true, migrationsFolder: folder });
      } catch (restoreError) {
        unrestored.push(`${s.id} (${s.file}): ${errorText(restoreError)}`);
      }
    }
    if (unrestored.length) {
      throw new AdminError(
        "rollback_failed",
        `Upgrade failed (${errorText(error)}), and these schools could not be restored: ${unrestored.join("; ")}`,
        "Restore each one by hand: school-os restore --file <its backup> --yes",
      );
    }
    throw new AdminError(
      "upgrade_failed",
      `Upgrade failed and the ${reached.length} school(s) it reached were restored from backup: ${errorText(error)}`,
      "Fix the cause, then run school-os upgrade again.",
    );
  }
  return { message: `Upgraded ${before.schools.length} school(s).`, schools: before.schools };
}

export async function revokeSessions(opts: { school?: string | undefined }) {
  const ids = await schoolIds(opts.school);
  const schools = await controlDb
    .update(controlSchema.school)
    .set({ sessionsRevokedAt: sql`now()` })
    .where(inArray(controlSchema.school.id, ids))
    .returning({
      id: controlSchema.school.id,
      sessionsRevokedAt: controlSchema.school.sessionsRevokedAt,
    });
  for (const { id } of schools) {
    const { db } = await connect(id);
    await db.transaction(async (tx) => {
      // Calendar feed links read without sign-in, so they go too; people make new ones.
      await tx.delete(schoolSchema.calendarFeed);
      // Unused email links (and Google sign-ins in flight) would otherwise mint a fresh session.
      await tx.delete(schoolSchema.authVerification);
      await tx.delete(schoolSchema.authSession);
      await logHostAccess(tx, id, "revoke-sessions");
    });
  }
  return {
    message: `Revoked all sessions, sign-in links, keys and calendar feed links in ${schools.length} school(s).`,
    schools,
  };
}

/**
 * Deletes stored files no record links (abandoned uploads, replaced attachments) once they are older
 * than the grace window, which leaves time for a form someone is still filling in (issue 216).
 */
export async function pruneFiles(opts: { school?: string | undefined; graceHours: number }) {
  if (!Number.isFinite(opts.graceHours) || opts.graceHours < 1)
    throw new AdminError(
      "missing_option",
      "--grace-hours must be a number of hours, at least 1.",
      "school-os prune-files --grace-hours 24",
    );
  const storage = createStorage();
  const cutoff = new Date(Date.now() - opts.graceHours * 3600_000);
  const schools = [];
  for (const id of await schoolIds(opts.school)) {
    const { db } = await connect(id);
    const linked = await linkedFileKeys(db);
    const removed = (await storage.list(id, cutoff)).filter((key) => !linked.has(key));
    for (const key of removed) await storage.remove(id, key);
    schools.push({ id, removed });
  }
  const total = schools.reduce((n, s) => n + s.removed.length, 0);
  return { message: `Deleted ${total} unlinked file(s) in ${schools.length} school(s).`, schools };
}

/** Applies a setup file (setup.ts). A file with any problem writes nothing and lists every problem. */
export async function setup(opts: { school: string; file: string }) {
  const { db, schoolId } = await connect(opts.school);
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(opts.file, "utf8"));
  } catch (e) {
    throw new AdminError(
      "bad_file",
      `Can't read ${opts.file} as JSON: ${String(e)}`,
      "Check the file.",
    );
  }
  try {
    const report = await setupSchool(db, schoolId, raw);
    await logHostAccess(db, schoolId, "setup");
    return { message: `Set up ${schoolId} from ${opts.file}.`, report };
  } catch (e) {
    if (e instanceof SetupProblems)
      throw new AdminError(
        "bad_setup",
        e.message,
        "Fix the file and run setup again; nothing was saved.",
      );
    throw e;
  }
}

/** The feedback-button notes for host triage (issue 132). Reading them is host access, so it is logged. */
export async function listFeedback(opts: { school: string; anonymized: boolean }) {
  const { db, schoolId } = await connect(opts.school);
  const notes = opts.anonymized ? await anonymizedFeedback(db) : await feedbackList(db);
  await logHostAccess(db, schoolId, "feedback");
  return {
    message: notes.length
      ? notes
          .map((n) =>
            [
              n.at,
              ...("personName" in n ? [n.personName] : []),
              n.page,
              n.category,
              n.status,
              ...(n.errorRef ? [n.errorRef] : []),
            ]
              .join("  ")
              .concat(`\n  ${n.note}`),
          )
          .join("\n")
      : `No feedback for ${schoolId} yet.`,
    notes,
  };
}

/** Unexpected errors for host triage (issue 375), newest first. Reading them is host access, so it is logged. */
export async function listIncidents(opts: {
  school: string;
  ref: string | undefined;
  limit: string | undefined;
}) {
  const limit = Number(opts.limit ?? 50);
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
    throw new AdminError(
      "bad_limit",
      `--limit must be a whole number from 1 to 1000, not ${opts.limit}.`,
      "Leave --limit out to list the newest 50.",
    );
  const { db, schoolId } = await connect(opts.school);
  const incidents = await incidentList(db, { ref: opts.ref, limit });
  await logHostAccess(db, schoolId, "incidents");
  return {
    message: incidents.length
      ? incidents
          .map((i) =>
            [
              `${i.at}  ${i.ref}  ${i.source}  ${i.procedure ?? i.route}  ${i.errorName}${i.errorCode ? ` (${i.errorCode})` : ""}`,
              ...i.frames.map((frame) => `  ${frame}`),
            ].join("\n"),
          )
          .join("\n")
      : opts.ref
        ? `No incident ${opts.ref} at ${schoolId}.`
        : `No incidents for ${schoolId}.`,
    incidents,
  };
}

/** Is everything healthy, and what to do if not (ADR 0008). Read-only: it writes no audit entry. */
export async function doctor() {
  const checks: { name: string; ok: boolean; detail: string; next?: string }[] = [];
  const check = async (name: string, next: string, run: () => Promise<string>) => {
    try {
      checks.push({ name, ok: true, detail: await run() });
    } catch (error) {
      checks.push({ name, ok: false, detail: errorText(error), next });
    }
  };
  const latest = (await readJournal(SCHOOL_MIGRATIONS)).entries.length;
  let ids: string[] = [];
  await check(
    "control database",
    "Set CONTROL_DATABASE_URL, then run school-os install",
    async () => {
      ids = await schoolIds();
      return `${ids.length} school(s) registered`;
    },
  );
  const storage = createStorage();
  for (const id of ids) {
    await check(`school ${id}`, "school-os migrate", async () => {
      const applied = await journalLength((await connect(id)).db);
      if (applied !== latest) throw new Error(`${applied} of ${latest} migrations applied`);
      return "reachable and up to date";
    });
    await check(`files ${id}`, "Check S3_BUCKET or FILE_STORAGE_DIR", async () => {
      return `${(await storage.list(id)).length} file(s)`;
    });
  }
  // Counts only: failed and dead-letter jobs don't fail the check, they show what to look into.
  await check("background jobs", "Check the server log for pg-boss errors", async () => {
    // The server sets up the queue when it first starts; until then there is nothing to count.
    const { rows } = await controlDb.execute(
      sql`select to_regclass('pgboss.queue') is not null as installed`,
    );
    if (!z.array(z.object({ installed: z.boolean() })).parse(rows)[0]?.installed)
      return "no job queue yet";
    const counts = await jobCounts(CONTROL_DATABASE_URL);
    if (counts.length === 0) return "no queues yet";
    return counts
      .map(
        (q) =>
          `${q.queue}: ${q.queued} queued, ${q.active} running, ${q.failed} failed, ${q.deadLetters} dead letters`,
      )
      .join("; ");
  });
  const failed = checks.filter((c) => !c.ok);
  if (failed.length) {
    throw new AdminError(
      "unhealthy",
      failed.map((c) => `${c.name}: ${c.detail}`).join("\n"),
      failed[0]?.next ?? "school-os doctor",
    );
  }
  return { message: checks.map((c) => `ok  ${c.name}: ${c.detail}`).join("\n"), checks };
}
