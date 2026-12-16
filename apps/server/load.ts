// `pnpm load`: the school-day load baseline (issue 443). Seeds the fake school into its own databases on
// the shared PostgreSQL (`pnpm db:up`), tops it up to 290 students, then runs three scenarios, each on a
// freshly started server: a classroom burst, the morning rush and an outage reconnect. Prints p50/p95
// read and write latency, the error rate, the server's peak memory, PostgreSQL's peak memory and the
// most connections the school's database held, and exits 1 when a scenario breaks the 2 GB budget, gets
// an error or saves a resent change twice. See docs/development.md#load-tests.
import { execFile, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { generateDataset, TODAY } from "@school-os/fake-data";
import { Client } from "pg";

const serverDir = fileURLToPath(new URL("./", import.meta.url));
/** One server and its database on a 2 GB machine (issue 443). */
const BUDGET_MIB = 2048;
/** The school's pool size (POOL_LIMITS.max in src/db/index.ts), to show how close the database came. */
const POOL_MAX = 4;
/** Copies of every fake student, so a class holds 30 and the school 250 people (the fake school has 58). */
const COPIES = 4;
const RUSH_PEOPLE = 250;
const RUSH_WINDOW_MS = 30_000;
const BURST_STUDENTS = 30;
/** The container `pnpm db:up` starts; its memory is PostgreSQL's (all databases on it, not only this school). */
const PG_CONTAINER = "school-os-pg";

const base = new URL(
  process.env["CONTROL_DATABASE_URL"] ??
    "postgres://postgres:postgres@localhost:5432/school_os_control",
);
const dbUrl = (name: string) => Object.assign(new URL(base), { pathname: `/${name}` }).href;
const SCHOOL_DB = "school_os_load";
/** The harness's own connections, left out of the school's connection count. */
const HARNESS = "school-os-load";
const env = {
  ...process.env,
  NODE_ENV: "development",
  CONTROL_DATABASE_URL: dbUrl(`${SCHOOL_DB}_control`),
  SEED_DATABASE_URL: dbUrl(SCHOOL_DB),
  SEED_HOSTNAME: "localhost",
  CLOCK_START: "2026-12-09T15:00:00Z",
};

// --- Seed ------------------------------------------------------------------------------------------

const data = generateDataset();
const seeded = spawnSync(process.execPath, ["src/db/seed.ts"], {
  cwd: serverDir,
  env,
  stdio: ["ignore", "ignore", "inherit"],
});
if (seeded.status !== 0) {
  process.stderr.write(
    "load: couldn't seed the fake school. Is PostgreSQL up? Run `pnpm db:up`.\n",
  );
  process.exit(1);
}
const school = new Client({ connectionString: dbUrl(SCHOOL_DB), application_name: HARNESS });
await school.connect();
// Copies of each student, in the same classes, so classes and the school reach real sizes.
await school.query(
  `insert into person (id, school_id, given_name, family_name, roles, grade_level)
   select p.id || '-load' || g, p.school_id, p.given_name, 'Copy ' || g, p.roles, p.grade_level
   from person p, generate_series(1, $1::int) g where 'student' = any(p.roles)`,
  [COPIES],
);
await school.query(
  `insert into section_member (section_id, person_id, kind, starts_on, ends_on)
   select m.section_id, m.person_id || '-load' || g, m.kind, m.starts_on, m.ends_on
   from section_member m, generate_series(1, $1::int) g where m.kind = 'student'`,
  [COPIES],
);
const ids = async (sql: string, params: unknown[] = []) =>
  (await school.query<{ id: string }>(sql, params)).rows.map((r) => r.id);
const students = await ids(
  `select id from person where 'student' = any(roles) and not disabled order by id`,
);
const isStudent = new Set(students);
const addDays = (date: string, days: number) =>
  new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
const staff = data.people
  .filter((p) => p.roles.includes("teacher") || p.roles.includes("admin"))
  .map((p) => p.id);

// --- Measuring --------------------------------------------------------------------------------------

type Sample = { kind: "read" | "write"; path: string; ms: number; status: number };
let samples: Sample[] = [];

/** One oRPC call as the browser makes it: POST /rpc/<path>, timed. */
async function call(
  server: string,
  cookie: string,
  path: string,
  input: unknown,
  { kind = "read", key }: { kind?: Sample["kind"]; key?: string } = {},
) {
  const started = performance.now();
  let status = 0; // 0: no answer at all
  try {
    const res = await fetch(`${server}/rpc/${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie,
        ...(key && { "idempotency-key": key }),
      },
      body: JSON.stringify({ json: input }),
    });
    status = res.status;
    await res.arrayBuffer(); // the whole answer, so the time includes it
  } catch {
    // Counted as an error below.
  }
  samples.push({ kind, path, ms: performance.now() - started, status });
}

async function signIn(server: string, personId: string, measure: boolean) {
  const started = performance.now();
  const res = await fetch(`${server}/auth/dev/sign-in`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ personId }),
  }).catch(() => undefined);
  if (measure)
    samples.push({
      kind: "write",
      path: "sign-in",
      ms: performance.now() - started,
      status: res?.status ?? 0,
    });
  if (!measure && res?.status !== 200) throw new Error(`load: couldn't sign in as ${personId}.`);
  return (res?.headers.getSetCookie() ?? []).map((c) => c.split(";")[0]).join("; ");
}

/** The reads a home screen makes when it opens (modules/home/src/pages). */
const openHome = (server: string, cookie: string, personId: string) =>
  isStudent.has(personId)
    ? Promise.all([
        call(server, cookie, "core/me", undefined),
        call(server, cookie, "assignments/todo", { studentId: personId }),
        call(server, cookie, "gradebook/studentGrades", { studentId: personId }),
        call(server, cookie, "announcements/list", { studentId: personId }),
        call(server, cookie, "calendar/events", {
          from: TODAY,
          to: addDays(TODAY, 21),
          studentId: personId,
        }),
      ])
    : Promise.all([
        call(server, cookie, "core/me", undefined),
        call(server, cookie, "core/sections", {}),
        call(server, cookie, "announcements/list", {}),
        call(server, cookie, "calendar/events", { from: TODAY, to: addDays(TODAY, 14) }),
      ]);

/** Nearest-rank percentile; null when there are no samples. */
function percentile(values: number[], p: number) {
  if (values.length === 0) return null;
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? null;
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer().once("error", reject);
    probe.listen(0, () => {
      const address = probe.address();
      probe.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });

/** "153.2MiB / 7.6GiB" → 153.2 */
const mib = (usage: string) => {
  const [, n = "", unit = ""] = /^([\d.]+)\s*([KMG]i?B|B)/.exec(usage) ?? [];
  const scale: Record<string, number> = { B: 1 / 2 ** 20, KiB: 1 / 1024, MiB: 1, GiB: 1024 };
  return Number(n) * (scale[unit] ?? Number.NaN);
};

/** Samples PostgreSQL's memory and the school's connections until `stop`, keeping the peaks. */
async function watchDatabase() {
  // Its own connection, so polling never overlaps the scenario's own queries on `school`.
  const watcher = new Client({ connectionString: dbUrl(SCHOOL_DB), application_name: HARNESS });
  await watcher.connect();
  const done = new AbortController();
  const peak = { dbMiB: null as number | null, connections: 0 };
  const docker = (async () => {
    while (!done.signal.aborted) {
      const out = await promisify(execFile)("docker", [
        "stats",
        "--no-stream",
        "--format",
        "{{.MemUsage}}",
        PG_CONTAINER,
      ]).catch(() => undefined);
      // No Docker (a PostgreSQL service in CI, say): memory stays unknown.
      if (!out) return;
      const used = mib(out.stdout.trim());
      if (!Number.isNaN(used)) peak.dbMiB = Math.max(peak.dbMiB ?? 0, used);
    }
  })();
  const connections = (async () => {
    while (!done.signal.aborted) {
      const { rows } = await watcher.query<{ n: number }>(
        "select count(*)::int as n from pg_stat_activity where datname = $1 and application_name <> $2",
        [SCHOOL_DB, HARNESS],
      );
      peak.connections = Math.max(peak.connections, rows[0]?.n ?? 0);
      await new Promise((r) => setTimeout(r, 50));
    }
  })();
  return async () => {
    done.abort();
    await Promise.all([docker, connections]);
    await watcher.end();
    return peak;
  };
}

/** Starts the server on a free port; `peakMiB()` asks it for its peak resident memory so far. */
async function startServer() {
  const port = await freePort();
  // Answers the harness with process.resourceUsage().maxRSS (KiB), on every platform.
  const reportPeak = `process.on("message", () => process.send(process.resourceUsage().maxRSS));`;
  const child: ChildProcess = spawn(
    process.execPath,
    [
      `--import=${new URL("../../scripts/exit-with-parent.mjs", import.meta.url).href}`,
      `--import=data:text/javascript,${encodeURIComponent(reportPeak)}`,
      "src/main.ts",
    ],
    {
      cwd: serverDir,
      env: { ...env, PORT: String(port) },
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    },
  );
  const url = `http://localhost:${port}`;
  const deadline = Date.now() + 60_000;
  while ((await fetch(`${url}/health`).catch(() => undefined))?.status !== 200) {
    if (Date.now() > deadline || child.exitCode !== null)
      throw new Error("load: the server didn't start.");
    await new Promise((r) => setTimeout(r, 250));
  }
  const peakMiB = () =>
    new Promise<number>((resolve) => {
      child.once("message", (kib) => resolve(Number(kib) / 1024));
      child.send("peak");
    });
  // Waits for it to exit, so its connections don't count in the next scenario.
  const stop = () =>
    new Promise((resolve) => {
      child.once("exit", resolve);
      child.kill();
    });
  return { url, peakMiB, stop };
}

type Row = {
  scenario: string;
  requests: number;
  readP50: number | null;
  readP95: number | null;
  writeP50: number | null;
  writeP95: number | null;
  errorRate: number;
  serverErrors: number;
  appMiB: number;
  dbMiB: number | null;
  connections: number;
  problems: string[];
};

async function scenario(
  name: string,
  prepare: (server: string) => Promise<(server: string) => Promise<string[]>>,
): Promise<Row> {
  const server = await startServer();
  try {
    const run = await prepare(server.url);
    samples = [];
    const stop = await watchDatabase();
    const problems = await run(server.url);
    const peak = await stop();
    const appMiB = await server.peakMiB();
    const reads = samples.filter((s) => s.kind === "read").map((s) => s.ms);
    const writes = samples.filter((s) => s.kind === "write").map((s) => s.ms);
    const failures = samples.filter((s) => s.status < 200 || s.status > 299);
    const failed = failures.length;
    const serverErrors = failures.filter((s) => s.status >= 500 || s.status === 0).length;
    const byStatus = new Map<string, number>();
    for (const { status, path } of failures) {
      const label = `${status || "no answer"} on ${path}`;
      byStatus.set(label, (byStatus.get(label) ?? 0) + 1);
    }
    if (failed)
      problems.push(
        `${failed} calls failed (${[...byStatus].map(([status, n]) => `${n}× ${status}`).join(", ")})`,
      );
    if (appMiB + (peak.dbMiB ?? 0) > BUDGET_MIB) problems.push(`over the ${BUDGET_MIB} MiB budget`);
    return {
      scenario: name,
      requests: samples.length,
      readP50: percentile(reads, 50),
      readP95: percentile(reads, 95),
      writeP50: percentile(writes, 50),
      writeP95: percentile(writes, 95),
      errorRate: samples.length ? failed / samples.length : 0,
      serverErrors,
      appMiB,
      dbMiB: peak.dbMiB,
      connections: peak.connections,
      problems,
    };
  } finally {
    await server.stop();
  }
}

// --- Scenarios -------------------------------------------------------------------------------------

// Classroom burst: 30 signed-in students open their home screen and the same assignment at once.
const [burstSection = ""] = await ids(
  `select section_id as id from section_member where kind = 'student'
   group by section_id having count(*) >= $1 order by section_id limit 1`,
  [BURST_STUDENTS],
);
const burstAssignment = data.lineItems.find(
  (l) => l.sectionId === burstSection && l.source === "assignments" && l.assignedAt <= TODAY,
);
if (!burstAssignment) throw new Error(`load: no assignment in ${burstSection}.`);
const burstStudents = await ids(
  `select person_id as id from section_member where section_id = $1 and kind = 'student'
   order by person_id limit $2`,
  [burstSection, BURST_STUDENTS],
);

const burst = await scenario("classroom burst", async (server) => {
  const cookies = await Promise.all(burstStudents.map((id) => signIn(server, id, false)));
  return async () => {
    await Promise.all(
      burstStudents.map((id, i) => {
        const cookie = cookies[i] ?? "";
        return Promise.all([
          openHome(server, cookie, id),
          call(server, cookie, "assignments/get", { assignmentId: burstAssignment.id }),
        ]);
      }),
    );
    return [];
  };
});

// Morning rush: 250 staff and students arrive over 30 seconds, each signing in and opening home.
const rushPeople = [...staff, ...students].slice(0, RUSH_PEOPLE);
const rush = await scenario("morning rush", async () => async (server) => {
  await Promise.all(
    rushPeople.map(async (id, i) => {
      await new Promise((r) => setTimeout(r, (i * RUSH_WINDOW_MS) / rushPeople.length));
      const cookie = await signIn(server, id, true);
      // A failed sign-in is counted once, not again as five refused reads.
      if (cookie) await openHome(server, cookie, id);
    }),
  );
  return [];
});

// Outage reconnect: every teacher's device comes back with a queue of attendance, results and a
// message, drains it in order (offline-queue.ts), then resends all of it at once as if every answer
// was lost. Each change carries its idempotency key, so each must be saved once.
const run = Date.now().toString(36);
type Queued = { path: string; input: unknown; key: string };
const teacherQueues = data.people
  .filter((p) => p.roles.includes("teacher"))
  .map((teacher) => {
    const queue: Queued[] = [];
    const add = (path: string, input: unknown) =>
      queue.push({ path, input, key: `load-${run}-${teacher.id}-${queue.length}` });
    // The students on today's register, less the teacher's own children, whom they may not mark.
    const ownChildren = new Set(
      data.guardianships.filter((g) => g.guardianId === teacher.id).map((g) => g.studentId),
    );
    const onRegister = (sectionId: string) =>
      data.enrolments
        .filter(
          (e) =>
            e.sectionId === sectionId &&
            e.startsOn <= TODAY &&
            (!e.endsOn || e.endsOn >= TODAY) &&
            !ownChildren.has(e.studentId),
        )
        .map((e) => e.studentId);
    for (const section of data.sections.filter((s) => s.teacherIds.includes(teacher.id))) {
      const register = onRegister(section.id);
      add("attendance/take", {
        sectionId: section.id,
        date: TODAY,
        entries: register.map((studentId, i) => ({
          studentId,
          status: i % 7 === 0 ? "absent" : "present",
        })),
      });
      const item = data.lineItems.find(
        (l) => l.sectionId === section.id && l.source === "assignments",
      );
      if (item)
        for (const studentId of register)
          add("gradebook/setResult", { lineItemId: item.id, studentId, score: 1 });
    }
    const thread = data.threads.find((t) => t.participantIds.includes(teacher.id));
    if (thread)
      add("messaging/send", { threadId: thread.id, body: `load ${run} from ${teacher.id}` });
    return { teacher: teacher.id, queue };
  })
  .filter((d) => d.queue.length > 0);
const messagesSent = teacherQueues.filter((d) =>
  d.queue.some((q) => q.path === "messaging/send"),
).length;

const outage = await scenario("outage reconnect", async (server) => {
  const devices = await Promise.all(
    teacherQueues.map(async (d) => ({ ...d, cookie: await signIn(server, d.teacher, false) })),
  );
  return async () => {
    const send = (cookie: string, q: Queued) =>
      call(server, cookie, q.path, q.input, { kind: "write", key: q.key });
    await Promise.all(
      devices.map(async (d) => {
        for (const q of d.queue) await send(d.cookie, q);
      }),
    );
    await Promise.all(devices.flatMap((d) => d.queue.map((q) => send(d.cookie, q))));
    const count = async (sql: string, params: unknown[] = []) =>
      (await school.query<{ n: number }>(sql, params)).rows[0]?.n ?? 0;
    const problems: string[] = [];
    const twiceMarked = await count(
      `select count(*)::int as n from (select 1 from attendance_mark where date = $1
       group by student_id, section_id, date having count(*) > 1) d`,
      [TODAY],
    );
    const twiceScored = await count(
      `select count(*)::int as n from (select 1 from result
       group by line_item_id, student_id having count(*) > 1) d`,
    );
    const messages = await count(`select count(*)::int as n from message where body like $1`, [
      `load ${run} %`,
    ]);
    if (twiceMarked) problems.push(`${twiceMarked} students marked twice`);
    if (twiceScored) problems.push(`${twiceScored} results saved twice`);
    if (messages !== messagesSent)
      problems.push(`${messages} messages saved for ${messagesSent} sent`);
    return problems;
  };
});

await school.end();

// --- Report ----------------------------------------------------------------------------------------

const ms = (v: number | null) => (v === null ? "-" : `${Math.round(v)} ms`);
const rows = [burst, rush, outage];
process.stdout.write(
  [
    "| Scenario | Requests | Read p50 / p95 | Write p50 / p95 | Errors | Server peak | PostgreSQL peak | School connections | Result |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows.map((r) =>
      [
        r.scenario,
        r.requests,
        `${ms(r.readP50)} / ${ms(r.readP95)}`,
        `${ms(r.writeP50)} / ${ms(r.writeP95)}`,
        `${(r.errorRate * 100).toFixed(1)}% (${r.serverErrors} 5xx)`,
        `${Math.round(r.appMiB)} MiB`,
        r.dbMiB === null ? "unknown (no Docker)" : `${Math.round(r.dbMiB)} MiB`,
        `${r.connections} of ${POOL_MAX}`,
        r.problems.length ? `FAIL: ${r.problems.join("; ")}` : "pass",
      ]
        .join(" | ")
        .replace(/^/, "| ")
        .concat(" |"),
    ),
  ].join("\n") + "\n",
);
process.exit(rows.some((r) => r.problems.length) ? 1 : 0);
