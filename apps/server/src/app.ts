// The HTTP server: the contract over oRPC's RPC protocol at /rpc (the web app) and as REST at /api
// (OpenAPI clients and the contract tests). Each request is served from its school's database.
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { RPCHandler } from "@orpc/server/fetch";
import { createHash } from "node:crypto";
import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { bodyLimit } from "hono/body-limit";
import { authFor, signedInPerson } from "./auth.ts";
import { logServerErrors } from "./server-errors.ts";
import { config } from "./config.ts";
import { can } from "./access.ts";
import { assignments } from "./assignments.ts";
import { attendance } from "./attendance.ts";
import { exports } from "./exports.ts";
import { feedback } from "./feedback.ts";
import { imports } from "./imports.ts";
import { gradebook } from "./gradebook.ts";
import {
  announcements,
  calendar,
  feedForToken,
  messaging,
  publicFeedIfOn,
} from "./communication.ts";
import { core, type Context } from "./core.ts";
import type { NewNotice, Notifications } from "./notifications.ts";

import { and, eq, lt, sql } from "drizzle-orm";
import type { PersonId } from "@school-os/contract";
import { schoolForHost, schoolSchema, type SchoolDb } from "./db/index.ts";
import { ALLOWED_TYPES, createStorage, type FileStorage, MAX_FILE_BYTES } from "./storage.ts";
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
};

let notifications: Notifications | undefined;
/** Lets procedures send notices; main.ts passes the configured notifications. */
export const setNotifications = (n: Notifications) => {
  notifications = n;
};

export const app = new Hono();

// Before every route, so API, sign-in and file responses carry them too. Uploaded files are served
// as attachments from this origin only, so the cross-origin resource policy stays off for the web app.
app.use("*", secureHeaders({ crossOriginResourcePolicy: false }));

app.get("/health", (c) => c.text("ok"));
// Before anyone signs in, the sign-in screen asks which ways in this server offers.
app.get("/sign-in-methods", (c) =>
  c.json({ google: !!(config.GOOGLE_CLIENT_ID && config.GOOGLE_CLIENT_SECRET) }),
);

// Refuse oversized bodies before reading them, so one request can't exhaust the process's memory.
const tooLarge = bodyLimit({
  maxSize: 1024 * 1024,
  onError: (c) => c.json({ message: "That request is too large." }, 413),
});
app.use("/auth/*", tooLarge);
app.use("/rpc/*", tooLarge);
app.use("/api/*", tooLarge);
app.use(
  "/files",
  bodyLimit({
    // Room for the multipart headers around the largest file storage accepts.
    maxSize: MAX_FILE_BYTES + 64 * 1024,
    onError: (c) =>
      c.json({ message: "That file is too large or of a type the school doesn't accept." }, 413),
  }),
);
// Calendar feeds (#36): calendar apps can't sign in, so the secret token in the link is the key.
app.get("/calendar/public.ics", async (c) => {
  const school = await schoolForHost(new URL(c.req.url).hostname);
  if (!school) return c.json({ message: "No school on this host." }, 404);
  const feed = await publicFeedIfOn(school.db);
  if (!feed) return c.json({ message: "The public feed is off." }, 404);
  return icsResponse(feed);
});
app.get("/calendar/feed/:file", async (c) => {
  const school = await schoolForHost(new URL(c.req.url).hostname);
  const feed = school && (await feedForToken(school.db, c.req.param("file").replace(/\.ics$/, "")));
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

app.on(["GET", "POST"], "/auth/*", async (c) => {
  const school = await schoolForHost(new URL(c.req.url).hostname);
  if (!school) return c.json({ message: "No school on this host." }, 404);
  return authFor(school).handler(c.req.raw);
});

// Files (issue 123): signed-in people of the school upload and download through one storage adapter.
// A file downloads only through a record that links it (access.ts: can.readFile).
let files: FileStorage | undefined;
const storage = () => (files ??= createStorage());

async function signedIn(req: Request) {
  const school = await schoolForHost(new URL(req.url).hostname);
  if (!school) return { error: 404 as const };
  const personId = await signedInPerson(school, req.headers);
  if (!personId) return { error: 401 as const };
  return { school, personId };
}

app.post("/files", async (c) => {
  const { school, error } = await signedIn(c.req.raw);
  if (!school)
    return c.json({ message: error === 404 ? "No school on this host." : "Sign in first." }, error);
  const file = (await c.req.formData()).get("file");
  if (!(file instanceof File)) return c.json({ message: "Send the file in a `file` field." }, 400);
  const upload = {
    name: file.name,
    type: file.type,
    body: new Uint8Array(await file.arrayBuffer()),
  };
  // Size and type are checked here; storage repeats the check for other callers.
  if (upload.body.byteLength > MAX_FILE_BYTES || !ALLOWED_TYPES.has(upload.type))
    return c.json(
      { message: "That file is too large or of a type the school doesn't accept." },
      400,
    );
  return c.json(await storage().put(school.schoolId, upload), 201);
});

app.get("/files/:key", async (c) => {
  const { school, personId, error } = await signedIn(c.req.raw);
  if (!school)
    return c.json({ message: error === 404 ? "No school on this host." : "Sign in first." }, error);
  // Unlinked or not yours: the same answer as a missing file, so keys can't be probed.
  const [person] = await school.db
    .select()
    .from(schoolSchema.person)
    .where(eq(schoolSchema.person.id, personId));
  if (!person || !(await can.readFile(school.db, person, c.req.param("key"))))
    return c.json({ message: "No such file." }, 404);
  const file = await storage().get(school.schoolId, c.req.param("key"));
  if (!file) return c.json({ message: "No such file." }, 404);
  return new Response(new Blob([new Uint8Array(file.body)]), {
    headers: {
      "content-type": file.type,
      "content-disposition": "attachment",
      "x-content-type-options": "nosniff",
    },
  });
});

function mount(prefix: `/${string}`, handler: RPCHandler<Context> | OpenAPIHandler<Context>) {
  app.use(`${prefix}/*`, async (c, next) => {
    const school = await schoolForHost(new URL(c.req.url).hostname);
    if (!school) return c.json({ message: "No school on this host." }, 404);
    const sender = notifications;
    // Notices wait until the request's writes commit: none for a change that rolls back, and no
    // row lock held while email and push go out.
    const notices: NewNotice[] = [];
    const context: Context = {
      ...school,
      viewerId: await signedInPerson(school, c.req.raw.headers),
      origin: publicOrigin(school.hostname ?? new URL(c.req.url).hostname, c.req.url),
      notify: sender && (async (notice) => void notices.push(notice)),
    };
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
          return run.matched ? run.response : c.json({ message: "No such procedure." }, 404);
        },
      );
    }
    if (response.ok) for (const notice of notices) await sender?.send(school, notice);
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
