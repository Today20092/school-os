# Deploying school-os

A school-os install is one Docker image and one Compose file ([ADR 0008](adr/0008-install-and-admin-command-line.md)): the app, PostgreSQL, Caddy for HTTPS, and a daily backup job. One install can serve several schools, each on its own host name with its own database ([ADR 0004](adr/0004-one-database-per-school.md)).

Status: **beta**. Read [Known gaps](#known-gaps) before you put a school on it.

## What you need

- A Linux server with Docker and the Compose plugin: 2 GB of memory and 20 GB of disk is enough for one school. `compose.yaml` caps each service's memory, CPU and processes to fit that size, rotates container logs at 3 files of 10 MB, and runs every container with a read-only root filesystem and no extra privileges. On a larger server, raise the limits under each service's `deploy.resources`.
- A host name for each school (for example `school.example.org`), with DNS pointing at the server.
- Ports 80 and 443 open to the internet, so Caddy can get certificates.
- For staff sign-in: a Google OAuth client. An SMTP account: the server won't start without one, because it sends parents their sign-in links by email.

## First install

1. Copy the repository (or just `Dockerfile`, `compose.yaml`, `Caddyfile` and `.env.example` plus the source) to the server.
2. Make the settings file and fill it in:

   ```sh
   cp .env.example .env
   openssl rand -hex 32   # use for POSTGRES_PASSWORD
   openssl rand -hex 32   # use for BETTER_AUTH_SECRET
   ```

   Set `SCHOOL_HOSTNAMES` to the school's host name. Each setting is explained in `.env.example`.
3. Build and start:

   ```sh
   docker compose up -d --build
   docker compose logs -f app   # wait for "school-os server on http://localhost:3000"
   ```

   The app creates its control database on first start.
4. Add the school and its first Principal:

   ```sh
   docker compose exec app school-os add-school --id oak --hostname school.example.org --name "Oak School"
   docker compose exec app school-os add-principal --school oak --email head@example.org --given-name Sara --family-name Haddad
   docker compose exec app school-os doctor
   ```

5. Open `https://school.example.org`. The Principal signs in with Google or an email link, then imports students and families on the **Import** screen (the CSV template is there).
6. Set the school's year with a setup file: its time zone, grading periods, staff, classes, each class's teachers and grade categories, and who is enrolled. The format is in [the setup file](setup-file.md). Students must already be imported; setup matches them by name and grade.

   ```sh
   docker compose exec -T app sh -c 'cat > /tmp/setup.json' < setup.json
   docker compose exec app school-os setup --school oak --file /tmp/setup.json
   ```

   A file with any problem saves nothing and lists every problem. Running the same file again changes nothing, so fix it and re-run.

Nobody can create their own account. A sign-in works only when its email belongs to a person already in that school.

## Sign-in setup

- **Google** (staff on Google Workspace): in Google Cloud Console, create an OAuth client of type *Web application*. Add `https://<host name>/auth/callback/google` as an authorised redirect URI for every school host name. Put the ID and secret in `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
- **Google Classroom import** (optional, #22): lets a teacher import their own Classroom class (work and grades) into a section they teach, and the principal into any section. It is off unless `GOOGLE_CLASSROOM_IMPORT=on`, and needs the Google sign-in client above. In the same Google Cloud project, enable the **Google Classroom API** and add these read-only scopes to the OAuth consent screen: `classroom.courses.readonly`, `classroom.rosters.readonly`, `classroom.profile.emails` and `classroom.coursework.students.readonly`. A teacher connects once from the import screen (Google asks them to agree); school-os stores the token with their sign-in account and asks for offline access, so it can refresh it. If Google refuses a refresh, the screen asks the teacher to connect again. Classroom scopes are sensitive: an Internal client (only the school's Workspace accounts) needs no Google verification; an External one does.
- **Email link** (parents without Google): set `SMTP_URL` and `MAIL_FROM`. Both are required: in production the server refuses to start without `SMTP_URL`, rather than print sign-in links to its log.
- **Feedback** (optional): set `HOST_EMAIL` to get a short email each time someone uses the feedback button. The email names the school only; read the notes with `school-os feedback`.
- The development "View as" picker is never available on a production server.

## Day to day

| Task | Command |
| --- | --- |
| Health check | `docker compose exec app school-os doctor` |
| Logs | `docker compose logs -f app` |
| Back up now | `docker compose exec app school-os backup --dir /backups` |
| List backups | `docker compose exec app ls -l /backups` |
| Restore a school (stops the server first) | `docker compose stop app && docker compose run --rm app school-os restore --file /backups/<file>.json --yes && docker compose start app` |
| Export a school's data | `docker compose exec app school-os export --school oak --dir /backups` |
| Sign everyone out (incident) | `docker compose exec app school-os revoke-sessions` |
| Read feedback-button notes | `docker compose exec app school-os feedback --school oak` |

All commands are in [the admin command line](admin-cli.md).

## Upgrading

```sh
git pull
docker compose up -d --build
```

On a start where a school has new migrations, the app first backs up each school, runs them, and restores every school from that backup if one fails. A start with nothing to migrate backs nothing up, so a crash loop can't fill the disk. If the app doesn't come back, check `docker compose logs app`; the error names the next step.

## Backups

- The `backup` service writes each school's rows to the `backups` volume once a day and deletes copies older than `BACKUP_KEEP_DAYS` (14 by default). It checks every hour, so a restart backs up at once when the newest backup is over a day old, and a failed backup retries within the hour. It deletes old copies only after a backup succeeds. A failure prints a line starting `ERROR school-os backup failed` to `docker compose logs backup`; check for it. An app start writes a backup too when it has migrations to run.
- Each backup file is written to a temporary `.partial` file and renamed when complete, and ends with a SHA-256 checksum. A restore refuses a file that is damaged, edited or cut short. Each file also records the school's host name, so a lost control database can be rebuilt with `add-school`.
- Each backup also copies the school's uploaded files to `/backups/files/<school>/`, only the new ones each time. A copy is removed only when no kept backup lists its file, so restoring any backup from the last `BACKUP_KEEP_DAYS` finds its files. A restore puts back any listed file that storage has lost.
- If a backup finds no stored files while earlier backups list some, it stops with `files_unreachable` and changes nothing: the process can't see the files (check the `files` volume or `S3_BUCKET`).
- The backups live on the same server. Copy the `backups` volume somewhere else daily: a host or VPS snapshot schedule does this, or copy `/var/lib/docker/volumes/school-os_backups`.
- Test a restore before the school relies on it.

## Adding another school

Add its host name to `SCHOOL_HOSTNAMES` (comma-separated), run `docker compose up -d` so Caddy picks it up, then run `add-school` and `add-principal` for it.

Webhooks never reach the host's own network unless `WEBHOOKS_ALLOW_PRIVATE=on`: then a principal may tick "This address is on the school's own network" for a system on it. Leave it off when the host runs more than one school, or anything a principal shouldn't reach. Link-local addresses (`169.254.0.0/16`, `fe80::/10`, where clouds serve instance metadata) are refused either way.

## Known gaps

- Emergency alerts, webhooks, discussions and projects aren't on the server yet. In a production build they leave the menu, and their addresses show "Not available yet".
- Setup only adds. To end an enrolment or remove a teacher from a class, there is no command yet.
- Backups are daily, not continuous, and stay on the server unless you copy them off.
- One app container. It serves a school of a few hundred people; it isn't set up to run several copies behind a load balancer.
- The Arabic interface text is machine-drafted and needs a fluent review before families see it.
