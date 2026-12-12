// The command table, help text, argument parsing, idempotency keys and exit codes of `school-os`.
// Every command returns one result object; `--json` prints it, failures print {reason, message, next}.
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { eq } from "drizzle-orm";
import { CONTROL_DATABASE_URL, controlDb, controlSchema } from "../db/index.ts";
import * as z from "zod";
import { backup, restore } from "./backup.ts";
import { AdminError, errorText } from "./context.ts";
import {
  addSchool,
  doctor,
  install,
  listFeedback,
  listIncidents,
  migrate,
  pruneFiles,
  revokeSessions,
  setup,
  upgrade,
} from "./lifecycle.ts";
import { addPrincipal, grantPrincipal, setPersonDisabled } from "./people.ts";

type Values = Record<string, string | boolean | undefined>;
const str = (v: Values, flag: string) => (typeof v[flag] === "string" ? v[flag] : undefined);
function need(v: Values, flag: string) {
  const value = str(v, flag);
  if (!value) throw new AdminError("missing_option", `--${flag} is required.`, "school-os --help");
  return value;
}

/** Every command: its usage line, what it does, one runnable example, and how it runs. */
const COMMANDS: Record<
  string,
  { usage: string; summary: string; example: string; run: (v: Values) => Promise<Result> }
> = {
  install: {
    usage: "",
    summary: "Create and migrate the control database.",
    example: "school-os install",
    run: () => install(),
  },
  doctor: {
    usage: "",
    summary: "Check every database and file store, and say what to do if one is unhealthy.",
    example: "school-os doctor --json",
    run: () => doctor(),
  },
  "add-school": {
    usage: "--id --hostname --name [--database-url]",
    summary: "Create, migrate and register a school database.",
    example: 'school-os add-school --id oak --hostname oak.example.org --name "Oak School"',
    run: (v) => {
      const id = need(v, "id");
      return addSchool({
        id,
        hostname: need(v, "hostname"),
        name: need(v, "name"),
        databaseUrl: str(v, "database-url") ?? defaultDatabaseUrl(id),
      });
    },
  },
  migrate: {
    usage: "",
    summary: "Migrate every school database.",
    example: "school-os migrate --json",
    run: () => migrate(),
  },
  backup: {
    usage: "[--school] [--dir backups]",
    summary: "Dump each school's data and file manifest to JSON.",
    example: "school-os backup --school oak --dir backups",
    run: (v) => backup({ school: str(v, "school"), dir: str(v, "dir") ?? "backups" }),
  },
  export: {
    usage: "--school [--dir exports]",
    summary: "Write a copy of one school's data for the school to keep or move elsewhere.",
    example: "school-os export --school oak --dir exports",
    run: (v) =>
      backup({ school: need(v, "school"), dir: str(v, "dir") ?? "exports", reason: "export" }),
  },
  restore: {
    usage: "--file --yes",
    summary: "Replace a school's data with a backup.",
    example: "school-os restore --file backups/oak-2026-01-01T00-00-00.000Z.json --yes",
    run: (v) => restore({ file: need(v, "file"), yes: v["yes"] === true }),
  },
  upgrade: {
    usage: "[--dir backups]",
    summary: "Back up, migrate, and roll back on failure.",
    example: "school-os upgrade --json",
    run: (v) => upgrade({ dir: str(v, "dir") ?? "backups" }),
  },
  "revoke-sessions": {
    usage: "[--school]",
    summary: "Invalidate every session, key and calendar feed link (incident).",
    example: "school-os revoke-sessions --json",
    run: (v) => revokeSessions({ school: str(v, "school") }),
  },
  "prune-files": {
    usage: "[--school] [--grace-hours 24]",
    summary: "Delete stored files no record links, once older than the grace window.",
    example: "school-os prune-files --grace-hours 24 --json",
    run: (v) =>
      pruneFiles({ school: str(v, "school"), graceHours: Number(str(v, "grace-hours") ?? "24") }),
  },
  "add-principal": {
    usage: "--school --email --given-name --family-name",
    summary: "Add a school's first Principal, who signs in with this email.",
    example:
      "school-os add-principal --school oak --email head@oak.example.org --given-name Sara --family-name Haddad",
    run: (v) =>
      addPrincipal({
        school: need(v, "school"),
        email: need(v, "email"),
        givenName: need(v, "given-name"),
        familyName: need(v, "family-name"),
      }),
  },
  setup: {
    usage: "--school --file",
    summary:
      "Set a school's time zone, grading periods, staff, classes and enrolments from a JSON file.",
    example: "school-os setup --school oak --file setup.json",
    run: (v) => setup({ school: need(v, "school"), file: need(v, "file") }),
  },
  feedback: {
    usage: "--school [--anonymized]",
    summary:
      "List a school's feedback-button notes, newest first; --anonymized cuts who sent them and every name (logged).",
    example: "school-os feedback --school oak --anonymized --json",
    run: (v) => listFeedback({ school: need(v, "school"), anonymized: v["anonymized"] === true }),
  },
  incidents: {
    usage: "--school [--ref] [--limit 50]",
    summary: "List a school's unexpected errors, newest first, or the one with a code (logged).",
    example: "school-os incidents --school oak --ref ERR-7K2M9X --json",
    run: (v) =>
      listIncidents({ school: need(v, "school"), ref: str(v, "ref"), limit: str(v, "limit") }),
  },
  "admin grant-principal": {
    usage: "--school --person --reason",
    summary: "Give a locked-out person Principal access (logged).",
    example: 'school-os admin grant-principal --school oak --person p-1 --reason "ticket 42"',
    run: (v) =>
      grantPrincipal({
        school: need(v, "school"),
        person: need(v, "person"),
        reason: need(v, "reason"),
      }),
  },
  "admin disable-person": {
    usage: "--school --person --reason",
    summary: "Lock out a person who left: no sign-in, sessions end, records stay (logged).",
    example: 'school-os admin disable-person --school oak --person p-1 --reason "left in June"',
    run: (v) =>
      setPersonDisabled({
        school: need(v, "school"),
        person: need(v, "person"),
        reason: need(v, "reason"),
        disabled: true,
      }),
  },
  "admin enable-person": {
    usage: "--school --person --reason",
    summary: "Let a disabled person sign in again (logged).",
    example: 'school-os admin enable-person --school oak --person p-1 --reason "returned"',
    run: (v) =>
      setPersonDisabled({
        school: need(v, "school"),
        person: need(v, "person"),
        reason: need(v, "reason"),
        disabled: false,
      }),
  },
};

const commandHelp = (name: string, c: (typeof COMMANDS)[string]) => {
  return `  ${`${name} ${c.usage}`.trim()}\n      ${c.summary}\n      ${c.example}`;
};

const USAGE = `school-os <command> [options] [--json] [--idempotency-key <key>] [--wait]

${Object.entries(COMMANDS)
  .map(([name, c]) => commandHelp(name, c))
  .join("\n")}

Every command finishes before it returns, so --wait is accepted and changes nothing.
--idempotency-key: a retry with the same key prints the first run's result and runs nothing.
Exit codes: 0 done, 1 failed (see reason), 2 bad usage.`;

/** A school's own database on the control database's server, named after its ID. */
function defaultDatabaseUrl(id: string) {
  const url = new URL(CONTROL_DATABASE_URL);
  url.pathname = `/school_os_${id.replaceAll("-", "_")}`;
  return url.toString();
}

const StoredResult = z.looseObject({ message: z.string() });
type Result = z.infer<typeof StoredResult>;

/** Runs `run` once per key: a retry returns the stored result (ADR 0008). */
const OUTPUT_FLAGS = new Set(["json", "wait", "help", "idempotency-key"]);
const SECRET_OPTIONS = new Set(["database-url"]);

/**
 * What a retry must repeat to reuse its idempotency key: the command and its options, without the
 * output flags, and with secrets (a database password) stored only as a hash.
 */
export function runIdentity(command: string, values: Record<string, unknown>) {
  const options = Object.entries(values)
    .filter(([name, value]) => value !== undefined && !OUTPUT_FLAGS.has(name))
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) => {
      const shown = SECRET_OPTIONS.has(name)
        ? `sha256:${createHash("sha256").update(String(value)).digest("hex")}`
        : String(value);
      return `--${name}=${shown}`;
    });
  return [command, ...options].join(" ");
}

/** The placeholder result of a run that claimed its key and has not finished. */
const IN_PROGRESS = { inProgress: true };

async function once(key: string | undefined, command: string, run: () => Promise<Result>) {
  if (!key) return run();
  const table = controlSchema.adminRun;
  // Claim the key first, so two runs started together can't both run the command.
  const [claimed] = await controlDb
    .insert(table)
    .values({ key, command, result: IN_PROGRESS })
    .onConflictDoNothing()
    .returning({ key: table.key });
  if (!claimed) {
    const [done] = await controlDb.select().from(table).where(eq(table.key, key));
    if (done && done.command !== command) {
      throw new AdminError(
        "idempotency_key_reused",
        `Key ${key} was already used for \`${done.command}\`.`,
        "Use a new --idempotency-key for a different command.",
      );
    }
    const stored = StoredResult.safeParse(done?.result);
    if (!stored.success) {
      throw new AdminError(
        "idempotency_key_in_progress",
        `A run with key ${key} has not finished yet.`,
        "Wait for it, then retry with the same key. If that run crashed, use a new key.",
      );
    }
    return stored.data;
  }
  let result: Result;
  try {
    result = await run();
  } catch (error) {
    // A failed run stored nothing before either: free the key so a retry runs again.
    await controlDb.delete(table).where(eq(table.key, key));
    throw error;
  }
  await controlDb.update(table).set({ result }).where(eq(table.key, key));
  return result;
}

/** Runs one command line and returns the exit code. */
export async function main(argv: string[], print: (line: string) => void = console.log) {
  let json = argv.includes("--json");
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        json: { type: "boolean" },
        yes: { type: "boolean" },
        help: { type: "boolean" },
        wait: { type: "boolean" },
        anonymized: { type: "boolean" },
        "idempotency-key": { type: "string" },
        school: { type: "string" },
        dir: { type: "string" },
        file: { type: "string" },
        id: { type: "string" },
        hostname: { type: "string" },
        name: { type: "string" },
        "database-url": { type: "string" },
        person: { type: "string" },
        email: { type: "string" },
        "given-name": { type: "string" },
        "family-name": { type: "string" },
        reason: { type: "string" },
        ref: { type: "string" },
        limit: { type: "string" },
        "grace-hours": { type: "string" },
      },
    });
    json = values.json ?? false;
    const command = positionals.join(" ");
    if (!command) {
      print(USAGE);
      return values.help ? 0 : 2;
    }
    const cmd = COMMANDS[command];
    if (!cmd) {
      throw new AdminError("unknown_command", `Unknown command: ${command}.`, "school-os --help");
    }
    if (values.help) {
      print(commandHelp(command, cmd));
      return 0;
    }
    const { message, ...data } = await once(
      values["idempotency-key"],
      runIdentity(command, values),
      () => cmd.run(values),
    );
    print(json ? JSON.stringify(data) : message);
    return 0;
  } catch (error) {
    const e =
      error instanceof AdminError
        ? error
        : new AdminError("failed", errorText(error), "school-os --help");
    print(
      json
        ? JSON.stringify({ reason: e.reason, message: e.message, next: e.next })
        : `${e.message}\nNext: ${e.next}`,
    );
    return e.reason === "missing_option" || e.reason === "unknown_command" ? 2 : 1;
  }
}
