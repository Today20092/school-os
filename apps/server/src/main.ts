import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { app, setNotifications } from "./app.ts";
import { signInLinkFor } from "./auth.ts";
import { config, missingForProduction } from "./config.ts";
import { CONTROL_DATABASE_URL, schoolById } from "./db/index.ts";
import { startJobs, type Jobs } from "./jobs.ts";
import { devPrint, log } from "./log.ts";
import {
  type DeliveryJob,
  configuredEmail,
  createNotifications,
  twilioSms,
  webPush,
} from "./notifications.ts";
import { publicOrigin } from "./origin.ts";

const missing = missingForProduction(config);
if (missing.length) {
  throw new Error(
    `Set ${missing.join(" and ")} before starting in production (or NODE_ENV=development).`,
  );
}

// Copies by email, push and SMS go out only where they are configured; development prints email.
let jobs: Jobs<{ "notice.deliver": (job: DeliveryJob) => Promise<void> }> | undefined;
const notifications = createNotifications({
  schoolFor: schoolById,
  enqueue: (job) => {
    if (!jobs) throw new Error("Notices were sent before the job queue started.");
    return jobs.send("notice.deliver", job);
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
  signInLink: async (school, email) =>
    signInLinkFor(school, email, publicOrigin((await schoolById(school.schoolId)).hostname)),
});

setNotifications(notifications);

// Modules add their job handlers here as they arrive.
jobs = await startJobs(CONTROL_DATABASE_URL, {
  "notice.deliver": (job: DeliveryJob) => notifications.deliver(job),
});
// The built web app (the Docker image sets WEB_ROOT). Hashed assets cache for a year; every other
// path that isn't a file gets index.html, so deep links load the app.
if (config.WEB_ROOT) {
  const root = config.WEB_ROOT;
  app.use(
    "/assets/*",
    serveStatic({
      root,
      onFound: (_path, c) => c.header("cache-control", "public, max-age=31536000, immutable"),
    }),
  );
  app.use("*", serveStatic({ root }));
  app.get("*", (c, next) =>
    /^\/(rpc|api|auth|files|calendar)\//.test(c.req.path)
      ? next()
      : serveStatic({
          root,
          path: "index.html",
          onFound: (_path, ctx) => ctx.header("cache-control", "no-cache"),
        })(c, next),
  );
}

const server = serve({ fetch: app.fetch, port: config.PORT, hostname: "0.0.0.0" }, () =>
  log.info("school-os server started", { port: config.PORT }),
);
// docker stop sends SIGTERM: finish requests and running jobs, then exit.
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.once(signal, () => {
    // Uploads in progress finish first; docker stop gives up after 10 seconds anyway.
    server.close(() => void (jobs?.stop() ?? Promise.resolve()).finally(() => process.exit(0)));
  });
