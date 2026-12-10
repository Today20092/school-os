// `pnpm db:up`: makes sure the one development PostgreSQL container is running, the same server
// CI uses. Reuse it from every worktree and thread; don't start your own on another port.
import { spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const NAME = "school-os-pg";
const URL = "postgres://postgres:postgres@localhost:5432/school_os_control";

const docker = (...args) => spawnSync("docker", args, { encoding: "utf8" });
const fail = (message) => {
  console.error(`db:up: ${message}`);
  process.exit(1);
};

const info = docker("info", "--format", "{{.ServerVersion}}");
if (info.error || info.status !== 0) {
  fail(
    "Docker is not available. Start Docker Desktop (or the Docker daemon) and run `pnpm db:up` again,\n" +
      "or point CONTROL_DATABASE_URL at any PostgreSQL 16+ server.",
  );
}

const state = docker("inspect", "--format", "{{.State.Running}}", NAME);
const run =
  state.status !== 0
    ? docker(
        "run",
        "-d",
        "--name",
        NAME,
        "-e",
        "POSTGRES_PASSWORD=postgres",
        "-p",
        "5432:5432",
        "postgres:18-alpine",
      )
    : state.stdout.trim() === "true"
      ? null
      : docker("start", NAME);
if (run && run.status !== 0) {
  fail(`could not start ${NAME} (is port 5432 already taken?):\n${run.stderr.trim()}`);
}
console.log(run ? `db:up: started ${NAME}` : `db:up: ${NAME} is already running`);

// -h localhost: during first-run setup the image's temporary server listens only on its socket,
// so this waits for the real one.
for (let tries = 0; ; tries++) {
  if (docker("exec", NAME, "pg_isready", "-q", "-U", "postgres", "-h", "localhost").status === 0) {
    break;
  }
  if (tries >= 60) fail(`${NAME} did not accept connections within 60 seconds.`);
  await sleep(1000);
}

console.log(
  `db:up: ready. The server and tests use this URL by default:\nCONTROL_DATABASE_URL=${URL}`,
);
