// The HTTP server: the contract over oRPC's RPC protocol at /rpc (the web app) and as REST at /api
// (OpenAPI clients and the contract tests). Each request is served from its school's database.
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { RPCHandler } from "@orpc/server/fetch";
import { createHash } from "node:crypto";
import { Hono, type Context as HonoContext, type MiddlewareHandler } from "hono";
import { createMiddleware } from "hono/factory";
import { clientIp, crossOrigin, inlineScriptHashes, rateLimit } from "./request-guards.ts";
import { secureHeaders } from "hono/secure-headers";
import { bodyLimit } from "hono/body-limit";
import { authFor, connectClassroom, googleToken, signedInPerson } from "./auth.ts";
import { incidents, saveIncident } from "./incidents.ts";
import { logServerErrors, type ServerFault } from "./server-errors.ts";
import { config } from "./config.ts";
import { can, withAccess } from "./access.ts";
import { schoolToday } from "./clock.ts";
import { assignments } from "./assignments.ts";
import { attendance } from "./attendance.ts";
import { exports } from "./exports.ts";
import { feedback } from "./feedback.ts";
import { imports } from "./imports.ts";
import { gradebook } from "./gradebook.ts";
import { announcements } from "./announcements.ts";
import { calendar, feedForToken, publicFeedIfOn } from "./calendar.ts";
import { messaging } from "./messaging.ts";
import { discussions } from "./discussions.ts";
import { quizzes } from "./quizzes.ts";
import { conferences } from "./conferences.ts";
import { projects } from "./projects.ts";
import { alerts } from "./alerts.ts";
import { webhooks } from "./webhooks.ts";
import { rubrics } from "./rubrics.ts";
import { units } from "./units.ts";
import { home } from "./home.ts";
import { core, type Context } from "./core.ts";
import type { NewNotice, Notifications } from "./notifications.ts";

import { and, eq, lt, sql } from "drizzle-orm";
import { MAX_IMPORT_BYTES, type PersonId, SafePath } from "@school-os/contract";
import {
  controlDb,
  schoolForHost,
  schoolSchema,
  type SchoolConnection,
  type SchoolDb,
} from "./db/index.ts";
import { errorKind, log } from "./log.ts";
import {
  ALLOWED_TYPES,
  createStorage,
  FileRejected,
  type FileStorage,
  MAX_FILE_BYTES,
} from "./storage.ts";
import { publicOrigin } from "./origin.ts";

/** The procedures served so far. Other modules join in their own pull requests (issue 108). */
export const router = {
  core,
  announcements,
  calendar,
  messaging,
  assignments,
  attendance,
  gradebook,
  imports,
  exports,
  feedback,
  incidents,
  units,
  rubrics,
  discussions,
  quizzes,
  conferences,
  projects,
  alerts,
  webhooks,
  home,
};

let notifications: Notifications | undefined;
let hostAlert: ((schoolId: string) => Promise<unknown>) | undefined;
/** Lets procedures send notices and tell the host about feedback; main.ts passes both. */
export const setNotifications = (
  n: Notifications,
  tellHost?: (schoolId: string) => Promise<unknown>,
) => {
  notifications = n;
  hostAlert = tellHost;
};

type Env = { Variables: { school: SchoolConnection } };
export const app = new Hono<Env>();

/** Finds the school a request's host name belongs to, for every route that needs one. */
const withSchool = createMiddleware<Env>(async (c, next) => {
  const school = await schoolForHost(new URL(c.req.url).hostname);
  if (!school) return c.json({ message: "No school on this host." }, 404);
  c.set("school", school);
  return next();
});

let pageScripts: string[] = [];
/** main.ts passes the built index.html, so the CSP lets its inline theme script run and no other. */
export const allowPageScripts = (html: string) => {
  pageScripts = inlineScriptHashes(html);
};

// Before every route, so API, sign-in and file responses carry them too. Resources load from this
// origin only (Cross-Origin-Resource-Policy: same-origin, the default).
app.use("*", secureHeaders());
app.use("*", async (c, next) => {
  await next();
  c.header(
    "content-security-policy",
    [
      "default-src 'self'",
      `script-src 'self' ${pageScripts.join(" ")}`.trim(),
      // The UI library sets style attributes and injects style tags.
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join("; "),
  );
  c.header(
    "permissions-policy",
    "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()",
  );
});

// Student records and submissions must not stay in a shared lab browser's cache.
const noStore = createMiddleware(async (c, next) => {
  await next();
  c.header("cache-control", "private, no-store");
});
for (const path of ["/rpc/*", "/api/*", "/auth/*", "/classroom/*", "/files", "/files/*"])
  app.use(path, noStore);

// A page on another origin, a sibling subdomain included, can't make changes with a visitor's
// cookies (SameSite=Lax lets those through for same-site requests).
const sameOrigin = createMiddleware(async (c, next) => {
  if (
    !["GET", "HEAD", "OPTIONS"].includes(c.req.method) &&
    crossOrigin(c.req.raw.headers, c.req.url, config.dev)
  )
    return c.json({ message: "Requests from other sites are refused." }, 403);
  return next();
});
for (const path of ["/rpc/*", "/api/*", "/files"]) app.use(path, sameOrigin);

/** Calls per minute to /rpc and /api for one person, or one address when signed out. */
export const RPC_CALLS_PER_MINUTE = 600;
/** Calendar feed fetches per minute from one address. Calendar apps poll every few hours. */
export const FEED_FETCHES_PER_MINUTE = 60;
/** Uploads per hour for one person: room for a few submissions with ten attachments each. */
export const UPLOADS_PER_HOUR = 60;
const rpcCalls = rateLimit(RPC_CALLS_PER_MINUTE, 60_000);
const feedFetches = rateLimit(FEED_FETCHES_PER_MINUTE, 60_000);
const uploads = rateLimit(UPLOADS_PER_HOUR, 60 * 60_000);
const tooMany = (c: HonoContext) =>
  c.json({ message: "Too many requests. Try again in a minute." }, 429);

let draining = false;
/** main.ts calls this on SIGTERM, so health checks fail and Caddy stops sending new requests. */
export const startDraining = () => {
  draining = true;
};

// Docker's health check and compose's service_healthy: ready only while the control database answers.
app.get("/health", async (c) => {
  if (draining) return c.text("shutting down", 503);
  try {
    await controlDb.execute(sql`select 1`);
    return c.text("ok");
  } catch (error) {
    log.error("health check: control database unreachable", { error });
    return c.text("control database unreachable", 503);
  }
});
// Before anyone signs in, the sign-in screen asks which ways in this server offers.
app.get("/sign-in-methods", (c) =>
  c.json({ google: !!(config.GOOGLE_CLIENT_ID && config.GOOGLE_CLIENT_SECRET) }),
);

// Refuse oversized bodies before reading them, so one request can't exhaust the process's memory.
const tooLarge = bodyLimit({
  maxSize: 1024 * 1024,
  onError: (c) => c.json({ message: "That request is too large." }, 413),
});
// An import carries a CSV of up to 20 MB of UTF-8 (MAX_IMPORT_BYTES); JSON escaping can double the
// quotes and backslashes in it, plus room for the decisions.
const importTooLarge = bodyLimit({
  maxSize: 2 * MAX_IMPORT_BYTES + 1024 * 1024,
  onError: (c) => c.json({ message: "That file is too large to import." }, 413),
});
const isImport = (path: string) => /^\/(rpc|api)\/imports(\/|$)/.test(path);
const limited: MiddlewareHandler = (c, next) =>
  (isImport(c.req.path) ? importTooLarge : tooLarge)(c, next);
app.use("/auth/*", tooLarge);
app.use("/rpc/*", limited);
app.use("/api/*", limited);
// Uploads: refuse a declared oversize body at once. Not bodyLimit, which buffers a body sent without
// a length; storage counts the bytes as they stream instead.
app.use("/files", async (c, next) => {
  if (Number(c.req.header("content-length") ?? 0) > MAX_FILE_BYTES)
    return c.json(
      { message: "That file is too large or of a type the school doesn't accept." },
      413,
    );
  return next();
});
app.use("/calendar/*", withSchool);
app.use("/auth/*", withSchool);
app.use("/classroom/*", withSchool);
app.use("/files", withSchool);
app.use("/files/*", withSchool);
// Calendar feeds (#36): calendar apps can't sign in, so the secret token in the link is the key.
app.get("/calendar/public.ics", async (c) => {
  const feed = await publicFeedIfOn(c.var.school.db);
  if (!feed) return c.json({ message: "The public feed is off." }, 404);
  return icsResponse(feed);
});
app.get("/calendar/feed/:file", async (c) => {
  // Before the lookup, which counts each fetch with a write.
  if (!feedFetches(clientIp(c.req.raw.headers))) return tooMany(c);
  const feed = await feedForToken(c.var.school.db, c.req.param("file").replace(/\.ics$/, ""));
  if (!feed) return c.json({ message: "No such feed." }, 404);
  return icsResponse(feed);
});
const icsResponse = ({ filename, ics }: { filename: string; ics: string }) =>
  new Response(ics, {
    headers: {
      "content-type": "text/calendar; charset=utf-8",
      "content-disposition": `inline; filename="${filename}"`,
      "cache-control": "private, no-store",
    },
  });

app.on(["GET", "POST"], "/auth/*", (c) => authFor(c.var.school).handler(c.req.raw));

// Google's consent for the Classroom import (#22), then back to the screen that asked.
app.get("/classroom/connect", async (c) => {
  if (!(await signedInPerson(c.var.school, c.req.raw.headers)))
    return c.json({ message: "Sign in first." }, 401);
  const returnTo = SafePath.safeParse(c.req.query("returnTo") ?? "/import");
  if (!returnTo.success) return c.body(null, 400);
  return connectClassroom(c.var.school, c.req.raw.headers, returnTo.data);
});

// Files (issue 123): signed-in people of the school upload and download through one storage adapter.
// A file downloads only through a record that links it (access.ts: can.readFile).
let files: FileStorage | undefined;
const storage = () => (files ??= createStorage());

app.post("/files", async (c) => {
  const { school } = c.var;
  const personId = await signedInPerson(school, c.req.raw.headers);
  if (!personId) return c.json({ message: "Sign in first." }, 401);
  const [person] = await school.db
    .select()
    .from(schoolSchema.person)
    .where(eq(schoolSchema.person.id, personId));
  if (!person || !can.uploadFile(person))
    return c.json({ message: "Your role doesn't upload files." }, 403);
  // Counted per school and person, so a loop of uploads can't fill the host's disk.
  if (!uploads(`${school.schoolId} ${personId}`)) return tooMany(c);
  // The request body is the file itself, streamed to storage; storage checks its real type and size.
  const type = c.req.header("content-type")?.split(";")[0]?.trim() ?? "";
  const body = c.req.raw.body;
  const refused = () =>
    c.json({ message: "That file is too large or of a type the school doesn't accept." }, 400);
  if (!body || !ALLOWED_TYPES.has(type)) return refused();
  try {
    return c.json(await storage().put(school.schoolId, { type, body }), 201);
  } catch (error) {
    if (error instanceof FileRejected) return refused();
    throw error;
  }
});

app.get("/files/:key", async (c) => {
  const { school } = c.var;
  const personId = await signedInPerson(school, c.req.raw.headers);
  if (!personId) return c.json({ message: "Sign in first." }, 401);
  // Unlinked or not yours: the same answer as a missing file, so keys can't be probed.
  const [person] = await withAccess(
    school.db,
    await school.db.select().from(schoolSchema.person).where(eq(schoolSchema.person.id, personId)),
  );
  if (
    !person ||
    !(await can.readFile(
      { db: school.db, viewer: person, today: await schoolToday(school.db) },
      c.req.param("key"),
    ))
  )
    return c.json({ message: "No such file." }, 404);
  const file = await storage().get(school.schoolId, c.req.param("key"));
  if (!file) return c.json({ message: "No such file." }, 404);
  return new Response(file.body, {
    headers: {
      "content-type": file.type,
      "content-length": String(file.size),
      "content-disposition": "attachment",
      "x-content-type-options": "nosniff",
    },
  });
});

function mount(prefix: `/${string}`, handler: RPCHandler<Context> | OpenAPIHandler<Context>) {
  app.use(`${prefix}/*`, withSchool, async (c, next) => {
    const { school } = c.var;
    const sender = notifications;
    const alert = hostAlert;
    // Notices wait until the request's writes commit: none for a change that rolls back, and no
    // row lock held while they are queued.
    const notices: NewNotice[] = [];
    const stored: string[] = [];
    let storedInTransaction = false;
    let tellHost = false;
    // Saved after the request, outside its transaction: a failed change rolls back, its incident stays.
    const faults: ServerFault[] = [];
    const context: Context = {
      ...school,
      viewerId: await signedInPerson(school, c.req.raw.headers),
      origin: publicOrigin(school.hostname ?? new URL(c.req.url).hostname, c.req.url),
      notify: sender && (async (notice) => void notices.push(notice)),
      tellHost: alert && (async () => void (tellHost = true)),
      recordFault: (fault) => faults.push(fault),
      googleToken: () => googleToken(school, c.req.raw.headers),
    };
    const caller = context.viewerId
      ? `${school.schoolId} ${context.viewerId}`
      : clientIp(c.req.raw.headers);
    // Off on a development server, like Better Auth's own limit: the parallel browser checks act as
    // one fake person from many tabs at once. Tests (NODE_ENV=test) still check it.
    if (config.NODE_ENV !== "development" && !rpcCalls(caller)) return tooMany(c);
    const key = c.req.header("idempotency-key");
    let response: Response;
    if (!key || !context.viewerId || c.req.method !== "POST") {
      const handled = await handler.handle(c.req.raw, { prefix, context });
      if (!handled.matched) return next();
      response = c.newResponse(handled.response.body, handled.response);
    } else {
      // A key counts once per person and procedure, so reusing one elsewhere never replays this answer.
      response = await once(
        school.db,
        context.viewerId,
        `${new URL(c.req.url).pathname} ${key}`,
        // A clone, so the handler can still read the body.
        createHash("sha256")
          .update(await c.req.raw.clone().text())
          .digest("hex"),
        async (tx) => {
          const run = await handler.handle(c.req.raw, { prefix, context: { ...context, db: tx } });
          if (!run.matched) return c.json({ message: "No such procedure." }, 404);
          // The outbox: notices commit with the change, so a crash before they are queued, or a
          // resend that replays the saved answer, still leaves them for the recovery sweep.
          if (run.response.ok && sender) {
            for (const notice of notices)
              stored.push(...(await sender.store({ ...school, db: tx }, notice)));
            storedInTransaction = true;
          }
          return run.response;
        },
      );
    }
    for (const fault of faults) {
      try {
        await saveIncident(school.db, {
          ...fault,
          schoolId: school.schoolId,
          source: "server",
          route: new URL(c.req.url).pathname,
        });
      } catch (error) {
        // The log line already has the code, so a database that is down loses only the row.
        log.error("saving an incident failed", { ref: fault.ref, error: errorKind(error) });
      }
    }
    if (!response.ok) return response;
    // A queue that is down must not fail a change that committed: the sweep queues them later.
    try {
      if (sender) {
        if (!storedInTransaction)
          for (const notice of notices) stored.push(...(await sender.store(school, notice)));
        await sender.enqueue(school, stored);
      }
      if (tellHost) await alert?.(school.schoolId);
    } catch (error) {
      log.error("queuing after a change failed", {
        schoolId: school.schoolId,
        error: errorKind(error),
      });
    }
    return response;
  });
}

/** How long a saved answer is kept for resends (docs/privacy.md, Retention). */
export const IDEMPOTENCY_KEPT_FOR = "30 days";

class Undo {
  response: Response;
  constructor(response: Response) {
    this.response = response;
  }
}

/**
 * Runs a change sent with an Idempotency-Key once per person and key (ADR 0003). The change and its
 * saved answer commit in one transaction; a resend waits for it and gets the first answer, and a
 * failed change rolls back with its claim so a retry runs it again.
 */
async function once(
  db: SchoolDb,
  personId: PersonId,
  key: string,
  requestHash: string,
  run: (tx: SchoolDb) => Promise<Response>,
) {
  const r = schoolSchema.idempotentRequest;
  const mine = and(eq(r.personId, personId), eq(r.key, key));
  await db.delete(r).where(lt(r.at, sql`now() - ${IDEMPOTENCY_KEPT_FOR}::interval`));
  try {
    return await db.transaction(async (tx) => {
      const claimed = await tx
        .insert(r)
        .values({ personId, key, requestHash })
        .onConflictDoNothing()
        .returning({ key: r.key });
      if (claimed.length === 0) {
        const [saved] = await tx.select().from(r).where(mine);
        if (saved?.requestHash != null && saved.requestHash !== requestHash)
          return Response.json(
            { message: "This Idempotency-Key was used for a different request." },
            { status: 422 },
          );
        if (saved?.status == null)
          return Response.json({ message: "This change is still being saved." }, { status: 409 });
        return new Response(saved.body, {
          status: saved.status,
          headers: { "content-type": "application/json" },
        });
      }
      const response = await run(tx);
      if (!response.ok) throw new Undo(response);
      const body = await response.text();
      await tx.update(r).set({ status: response.status, body }).where(mine);
      return new Response(body, { status: response.status, headers: response.headers });
    });
  } catch (error) {
    if (error instanceof Undo) return error.response;
    throw error;
  }
}

mount("/rpc", new RPCHandler(router, { clientInterceptors: [logServerErrors] }));
mount("/api", new OpenAPIHandler(router, { clientInterceptors: [logServerErrors] }));
