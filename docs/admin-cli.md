# The admin command line

`school-os` installs, migrates, backs up, restores and upgrades a school-os server ([ADR 0008](adr/0008-install-and-admin-command-line.md)). It is built for people and agents alike. In this repo, run it as `pnpm school-os <command>`. It reads `CONTROL_DATABASE_URL`, and for backup manifests the same file-storage settings as the server (`S3_BUCKET` or `FILE_STORAGE_DIR`).

| Command | What it does |
| --- | --- |
| `install` | Creates the control database if it is missing, and migrates it. |
| `doctor` | Checks the control database, each school database (reachable, every migration applied) and each school's file store. Fails with the first fix as `next`. Writes nothing. |
| `add-school --id oak --hostname oak.example.org --name "Oak School" [--database-url …]` | Creates the school's own database ([ADR 0004](adr/0004-one-database-per-school.md)), migrates it, and registers it. The database defaults to `school_os_<id>` on the control database's server. |
| `add-principal --school oak --email head@oak.example.org --given-name Sara --family-name Haddad` | Adds a new school's first person, a Principal who signs in with that email and imports everyone else. If someone already has the email, gives them Principal access instead. Logged like `grant-principal`. |
| `setup --school oak --file setup.json` | Sets the school's time zone, grading periods, staff, classes, teachers, grade categories and enrolments from one JSON file ([format](setup-file.md)). Checks the whole file first: with any problem it saves nothing and lists every problem. Only adds: re-running a file changes nothing, and nobody loses a role. Logged. |
| `feedback --school oak` | Lists the school's feedback-button notes, newest first, with who sent each and the page (without its query string). Logged. The Principal can also read them through the API (`feedback.list`). |
| `migrate` | Migrates the control database and every school database. |
| `backup [--school oak] [--dir backups]` | Writes one JSON file per school: every table's rows plus the list of its stored files. Copies new stored files to `<dir>/files/<school>/` and drops copies of files the school has deleted. |
| `export --school oak [--dir exports]` | Writes one school's data in the backup format, for the school to keep or take elsewhere. Logged as `export`. |
| `restore --file backups/oak-….json --yes` | Replaces that school's data with the backup, and puts back any listed stored file that storage has lost (from `files/` next to the backup). Without `--yes` it refuses. If the restore fails partway, the school keeps the data it had. |
| `upgrade [--dir backups]` | Backs up every school, then migrates them one by one. If a migration fails, it stops and restores only the schools it reached, so the others keep anything written since the backup. The rollback rebuilds each school at the migration its backup was taken at, so the failed migration doesn't run again. |
| `revoke-sessions [--school oak]` | Incident step 1 ([privacy rules](privacy.md#breach-response-plan)): every session and key issued before now stops working, and every private calendar feed link is deleted (people make new ones). |
| `admin grant-principal --school oak --person p-1 --reason "ticket 42"` | Gives a locked-out person Principal access. |

- **`--json`** on every command prints one JSON document. A failure prints `{"reason", "message", "next"}`: a stable code, a plain sentence, and the command that fixes it.
- **`--help`** after any command prints its usage and one runnable example, from the same table the command runs from.
- **`--idempotency-key <key>`**: a retry with the same key and arguments prints the first run's result and changes nothing. Keys live in the control database (`admin_run`).
- **`--wait`** is accepted on every command; every command already finishes before it returns.
- **Exit codes:** `0` done, `1` failed (see `reason`), `2` bad usage.
- **Logged:** `migrate`, `backup`, `export`, `restore`, `upgrade`, `revoke-sessions`, `add-principal`, `setup`, `feedback` and `grant-principal` write a `host.accessed` entry to each school's audit log, with the command as the reason. `add-principal` and `grant-principal` also write `permissions.changed`.
- **Stop the server before `restore` or `upgrade`.** A rollback restores from the backup, so writes made during the upgrade would be lost.
- **Restore needs a PostgreSQL superuser** (it loads rows with foreign-key checks off). It checks this before it changes anything. Backups restore into the current schema by column name, so an older backup restores into a newer server.
- Not built yet: plan-then-apply previews and continuous S3 backups.
