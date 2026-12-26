import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { allowPageScripts, app, setNotifications, startDraining } from "./app.ts";
import { signInLinkFor } from "./auth.ts";
import { startClockAt } from "./clock.ts";
import { config, productionProblems } from "./config.ts";
import {
  closeAll,
  CONTROL_DATABASE_URL,
  controlDb,
  controlSchema,
  schoolById,
} from "./db/index.ts";
import { tellHost } from "./feedback.ts";
import { sendGroupMessages } from "./groups.ts";
import { deliverDue } from "./staff-hub/scheduled.ts";
import { indexAttachments } from "./attachment-text.ts";
import { runMemo } from "./memo-schedule.ts";
import { createStorage } from "./storage.ts";
import { startJobs, type Jobs } from "./jobs.ts";
import { purgeOldSurveys } from "./surveys.ts";
import { purgeDeletedEvents } from "./calendar.ts";
import { devPrint, errorKind, log } from "./log.ts";
import {
  type DeliveryJob,
  configuredEmail,
  createNotifications,
  deliveryJobId,
  twilioSms,
  webPush,
} from "./notifications.ts";
import { publicOrigin } from "./origin.ts";

const problems = productionProblems(config);
if (problems.length) {
  log.error("school-os can't start in production with these settings", { problems });
  process.exit(1);
}
// A real school's clock is the real time, whatever CLOCK_START says.
if (config.dev && config.CLOCK_START) startClockAt(config.CLOCK_START);

// Last resort: log the error's kind (never its message) and let Docker restart us.
process.on("uncaughtException", (error) => {
  log.error("uncaught exception", { error: errorKind(error) });
  process.exit(1);
});
process.on("unhandledRejection", (reason) => {
  log.error("unhandled rejection", { error: errorKind(reason) });
  process.exit(1);
});

// Copies by email, push and SMS go out only where they are configured; development prints email.
type HostAlert = { schoolId: string };
let jobs:
  | Jobs<{
      "notice.deliver": (job: DeliveryJob) => Promise<void>;
      "feedback.notify": (job: HostAlert) => Promise<void>;
    }>
  | undefined;
const notifications = createNotifications({
  schoolFor: schoolById,
  enqueue: (batch, startAfter = 0) => {
    if (!jobs) throw new Error("Notices were sent before the job queue started.");
    return jobs.sendMany(
      "notice.deliver",
      batch.map((data) => ({ id: deliveryJobId(data.noticeId, data.waits), data, startAfter })),
    );
  },
  email:
    configuredEmail ??
    (async (mail) => devPrint(`Email to ${mail.to}: ${mail.subject}\n${mail.text}`)),
  push:
    config.VAPID_PUBLIC_KEY && config.VAPID_PRIVATE_KEY
      ? webPush({
          subject: config.VAPID_SUBJECT ?? "mailto:no-reply@localhost",
          publicKey: config.VAPID_PUBLIC_KEY,
          privateKey: config.VAPID_PRIVATE_KEY,
        })
      : undefined,
  sms:
    config.TWILIO_ACCOUNT_SID && config.TWILIO_AUTH_TOKEN && config.TWILIO_FROM
      ? twilioSms({
          sid: config.TWILIO_ACCOUNT_SID,
          token: config.TWILIO_AUTH_TOKEN,
          from: config.TWILIO_FROM,
        })
      : undefined,
  signInLink: async (school, email, path) =>
    signInLinkFor(school, email, publicOrigin((await schoolById(school.schoolId)).hostname), path),
});

setNotifications(notifications, async (schoolId) => {
  if (!jobs) throw new Error("Feedback arrived before the job queue started.");
  await jobs.send("feedback.notify", { schoolId });
});

// Modules add their job handlers here as they arrive.
jobs = await startJobs(CONTROL_DATABASE_URL, {
  "notice.deliver": (job: DeliveryJob) => notifications.deliver(job),
  "feedback.notify": ({ schoolId }: HostAlert) =>
    tellHost(configuredEmail, config.HOST_EMAIL, schoolId),
});

// The outbox sweep: queues notices a crash or a queue outage left stored but unqueued, at start
// and every five minutes. It also deletes surveys and deleted events past their retention period.
const RECOVER_EVERY_MS = 5 * 60_000;
const fileStorage = createStorage();
async function sweepSchool(id: string) {
  const school = await schoolById(id);
  const queued = await notifications.recover(school);
  if (queued) log.warn("recovered unqueued notices", { schoolId: id, queued });
  const purged = await purgeOldSurveys(school.db);
  if (purged) log.info("deleted old surveys", { schoolId: id, purged });
  await purgeDeletedEvents(school.db);
  await indexAttachments(fileStorage, school);
}
async function recoverNotices() {
  for (const { id } of await controlDb
    .select({ id: controlSchema.school.id })
    .from(controlSchema.school)) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one school at a time, so recovery doesn't open every pool at once
      await sweepSchool(id);
    } catch (error) {
      log.error("school sweep failed", { schoolId: id, error: errorKind(error) });
    }
  }
}
const sweep = () =>
  void recoverNotices().catch((error: unknown) =>
    log.error("notice recovery failed", { error: errorKind(error) }),
  );
sweep();
setInterval(sweep, RECOVER_EVERY_MS).unref();

// A due send is claimed in the school database. Limit concurrent pools on multi-school hosts.
async function deliverStaffMessages() {
  for (const { id } of await controlDb
    .select({ id: controlSchema.school.id })
    .from(controlSchema.school)) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- open only one school's pool at a time
      await deliverDue(await schoolById(id));
    } catch (error) {
      log.error("scheduled message delivery failed", { schoolId: id, error: errorKind(error) });
    }
    try {
      // The weekly memo goes out on the minute it is due, so it shares this short sweep.
      // oxlint-disable-next-line no-await-in-loop -- as above
      await runMemo(await schoolById(id), notifications);
    } catch (error) {
      log.error("weekly memo sweep failed", { schoolId: id, error: errorKind(error) });
    }
    try {
      // A new group member's family hears a couple of minutes after they were added.
      // oxlint-disable-next-line no-await-in-loop -- as above
      await sendGroupMessages(await schoolById(id), notifications);
    } catch (error) {
      log.error("group message sweep failed", { schoolId: id, error: errorKind(error) });
    }
  }
}
const sweepStaff = () =>
  void deliverStaffMessages().catch((error: unknown) =>
    log.error("scheduled message sweep failed", { error: errorKind(error) }),
  );
sweepStaff();
const staffTimer = setInterval(sweepStaff, 30_000);
staffTimer.unref();
// The built web app (the Docker image sets WEB_ROOT). Hashed assets cache for a year; every other
// path that isn't a file gets index.html, so deep links load the app.
if (config.WEB_ROOT) {
  const root = config.WEB_ROOT;
  allowPageScripts(readFileSync(join(root, "index.html"), "utf8"));
  app.use(
    "/assets/*",
    serveStatic({
      root,
      onFound: (_path, c) => c.header("cache-control", "public, max-age=31536000, immutable"),
    }),
  );
  app.use("*", serveStatic({ root }));
  app.get("*", (c, next) =>
    /^\/((rpc|api|auth|files|calendar)\/|staff-hub\/events$)/.test(c.req.path)
      ? next()
      : serveStatic({
          root,
          path: "index.html",
          onFound: (_path, ctx) => ctx.header("cache-control", "no-cache"),
        })(c, next),
  );
}

const server = serve(
  {
    fetch: app.fetch,
    port: config.PORT,
    hostname: "0.0.0.0",
    // A client gets 20 s to send its headers and two minutes for the whole request, room for the
    // largest file upload on a slow connection.
    serverOptions: { headersTimeout: 20_000, requestTimeout: 120_000 },
  },
  () => log.info("school-os server started", { port: config.PORT }),
);
// docker stop sends SIGTERM: fail health checks, finish requests and running jobs, close the
// database pools, then exit. compose.yaml gives 30 seconds before SIGKILL; we give up at 25.
const SHUTDOWN_DEADLINE_MS = 25_000;
let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  clearInterval(staffTimer);
  log.info("school-os server stopping", { signal });
  startDraining();
  setTimeout(() => {
    log.error("shutdown took too long; exiting");
    process.exit(1);
  }, SHUTDOWN_DEADLINE_MS).unref();
  const closed = new Promise<void>((resolve) => server.close(() => resolve()));
  // Caddy keeps keep-alive connections open; close each one as soon as it has no request in flight.
  if ("closeIdleConnections" in server) {
    server.closeIdleConnections();
    setInterval(() => server.closeIdleConnections(), 250).unref();
  }
  await Promise.all([closed, jobs?.stop()]);
  await closeAll();
  log.info("school-os server stopped");
  process.exit(0);
}
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.on(signal, () => void shutdown(signal));
