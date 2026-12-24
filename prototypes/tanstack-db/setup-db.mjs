// A gradebook of a real class's size, in this trial's own databases: 30 students, and `items` pieces of
// due work in one class. Generated data only. node setup-db.mjs <items>
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
const root = new URL("../../", import.meta.url).pathname;
const { Client } = createRequire(`${root}apps/server/package.json`)("pg");
const url = (name) => `postgres://postgres:postgres@localhost:5432/${name}`;
const admin = new Client({ connectionString: url("postgres") });
await admin.connect();
for (const name of ["school_os_trial454", "school_os_trial454_control"])
  await admin.query(`drop database if exists "${name}" with (force)`);
await admin.end();
if (process.argv[2] === "drop") process.exit();
const seeded = spawnSync(process.execPath, ["src/db/seed.ts"], {
  cwd: `${root}apps/server`,
  stdio: ["ignore", "ignore", "inherit"],
  env: {
    ...process.env,
    NODE_ENV: "development",
    CONTROL_DATABASE_URL: url("school_os_trial454_control"),
    SEED_DATABASE_URL: url("school_os_trial454"),
    SEED_HOSTNAME: "localhost",
    CLOCK_START: "2026-12-09T15:00:00Z",
  },
});
if (seeded.status !== 0) process.exit(1);
const db = new Client({ connectionString: url("school_os_trial454") });
await db.connect();
const { rows: [{ id: section, n }] } = await db.query(
  `select s.id, count(*)::int n from section s
     join section_member t on t.section_id = s.id and t.person_id = 'staff-math' and t.kind = 'teacher'
     join section_member m on m.section_id = s.id and m.kind = 'student'
   group by s.id order by s.id limit 1`,
);
const copies = Math.ceil(30 / n) - 1;
await db.query(
  `insert into person (id, school_id, given_name, family_name, roles, grade_level)
   select p.id || '-copy' || g, p.school_id, p.given_name, 'Copy ' || g, p.roles, p.grade_level
   from person p join section_member m on m.person_id = p.id and m.section_id = $1 and m.kind = 'student',
   generate_series(1, $2::int) g`, [section, copies]);
await db.query(
  `insert into section_member (section_id, person_id, kind, starts_on, ends_on)
   select section_id, person_id || '-copy' || g, kind, starts_on, ends_on
   from section_member, generate_series(1, $2::int) g where kind = 'student' and section_id = $1`, [section, copies]);
const due = (await db.query(
  `select id from line_item where section_id = $1 and due_at < '2026-12-09' and grading_period_id = 'q2' order by due_at`, [section])).rows.map((r) => r.id);
const items = Number(process.argv[2] ?? due.length);
// More work of the same kinds, then every student's result on all of it.
const { rows: columns } = await db.query(
  `select column_name c from information_schema.columns where table_name = 'line_item' and column_name not in ('id', 'title') order by ordinal_position`);
const rest = columns.map(({ c }) => `"${c}"`).join(", ");
for (let i = due.length; i < items; i++)
  await db.query(`insert into line_item (id, title, ${rest}) select id || '-more' || $2::text, title || ' ' || $2::text, ${rest} from line_item where id = $1`, [due[i % due.length], i]);
await db.query(
  `insert into result (id, school_id, line_item_id, student_id, status, score, graded_at)
   select 'trial-' || li.id || '-' || m.person_id, li.school_id, li.id, m.person_id, 'graded', 5 + abs(hashtext(li.id || m.person_id)) % 5, '2026-12-01T10:00:00'
   from line_item li join section_member m on m.section_id = li.section_id and m.kind = 'student'
   where li.section_id = $1 on conflict do nothing`, [section]);
const count = async (sql) => (await db.query(sql, [section])).rows[0].n;
console.log(JSON.stringify({ section,
  students: await count(`select count(*)::int n from section_member where section_id = $1 and kind = 'student'`),
  dueNow: await count(`select count(*)::int n from line_item where section_id = $1 and due_at < '2026-12-09' and grading_period_id = 'q2'`),
  results: await count(`select count(*)::int n from result r join line_item l on l.id = r.line_item_id where l.section_id = $1`) }));
await db.end();
