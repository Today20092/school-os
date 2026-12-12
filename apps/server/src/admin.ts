// `school-os`: the admin command line (ADR 0008) for people and agents. Every command returns one
// result object; `--json` prints it, failures print {reason, message, next}. Commands that touch a
// school's data log a `host.accessed` audit entry in that school (ADR 0007).
//
// The commands live in `admin/`: `context.ts` (errors, finding a school, the audit entry, the
// schema lock), `backup.ts` (backup, export, restore), `lifecycle.ts` (install, add, set up,
// migrate, upgrade, doctor and other host operations), `people.ts` (Principal access, disabling
// people) and `cli.ts` (the command table, flags, idempotency keys and exit codes).
import { main } from "./admin/cli.ts";

export { backup, readBackup, restore } from "./admin/backup.ts";
export { main, runIdentity } from "./admin/cli.ts";
export { AdminError, connect } from "./admin/context.ts";
export {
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
} from "./admin/lifecycle.ts";
export { addPrincipal, grantPrincipal, setPersonDisabled } from "./admin/people.ts";

if (import.meta.main) {
  const code = await main(process.argv.slice(2));
  const { closeAll } = await import("./db/index.ts");
  await closeAll();
  process.exit(code);
}
