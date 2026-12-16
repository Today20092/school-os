// Webhooks (#34): the school's events, signed and posted to outside systems.
// Principal only (access.ts). Signatures follow Standard
// Webhooks: HMAC-SHA256 over "id.timestamp.body". The sender refuses the school's own network after
// DNS resolves the name (so a name can't be pointed there later), unless both the endpoint and the
// host (WEBHOOKS_ALLOW_PRIVATE=on) allow it, and refuses link-local addresses (cloud metadata) always.
// It follows no redirects, gives up after
// OUTSIDE_CALL_TIMEOUT_MS and keeps only the start of the answer. The signing secret is sealed, and
// shown once, when it is created.
import { ORPCError } from "@orpc/server";
import {
  type ErrorData,
  isPrivateEndpoint,
  WebhookEvent,
  type WebhookEventType,
} from "@school-os/contract";
import { createHmac, randomBytes } from "node:crypto";
import { lookup } from "node:dns";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { asc, desc, eq, sql } from "drizzle-orm";
import { authed, can, mustExist } from "./access.ts";
import { openSecret, sealSecret } from "./auth.ts";
import { schoolNow } from "./clock.ts";
import { config } from "./config.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";
import { errorKind, log } from "./log.ts";
import { OUTSIDE_CALL_TIMEOUT_MS } from "./notifications.ts";

const os = authed;
const e = t.webhookEndpoint;
const d = t.webhookDelivery;
type EndpointRow = typeof e.$inferSelect;

/** The most of a receiver's answer the log keeps. */
export const RESPONSE_BYTES = 1024;
/** The newest deliveries the list returns. */
const DELIVERY_LIMIT = 200;

const toEndpoint = ({ sealedSecret: _sealed, ...endpoint }: EndpointRow) => endpoint;
const toDelivery = ({ response: _response, ...delivery }: typeof d.$inferSelect) => delivery;

export const isPrivateAddress = (ip: string) =>
  isPrivateEndpoint(`http://${ip.includes(":") ? `[${ip}]` : ip}/`);

/** 169.254.0.0/16 and fe80::/10, also IPv4-mapped: where clouds serve instance metadata. */
const isLinkLocal = (host: string) => /^(::ffff:)?169\.254\.|^::ffff:a9fe:|^fe[89ab]/i.test(host);
const isLinkLocalUrl = (url: string) => {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  return isIP(host) !== 0 && isLinkLocal(host);
};

/** Name lookup that refuses an answer `refused` matches, at the moment the sender connects. */
const refusing =
  (refused: (ip: string) => boolean): LookupFunction =>
  (hostname, options, callback) =>
    lookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error, "");
      const [first] = addresses;
      if (!first || addresses.some((a) => refused(a.address)))
        return callback(
          Object.assign(new Error(`${hostname} is on a private network`), { code: "EPRIVATE" }),
          "",
        );
      if (options.all) callback(null, addresses);
      else callback(null, first.address, first.family);
    });

/** Name lookup that refuses any private answer. */
export const publicOnly = refusing(isPrivateAddress);
const notLinkLocal = refusing(isLinkLocal);

/** The endpoint asked for the school's own network and the host allows it. */
const privateAllowed = (endpoint: { allowPrivate: boolean }) =>
  endpoint.allowPrivate && config.WEBHOOKS_ALLOW_PRIVATE === "on";

/** Posts `body` and resolves with the HTTP status (null when unreached) and the answer's start. */
export function post(
  url: string,
  body: string,
  headers: Record<string, string>,
  allowPrivate: boolean,
) {
  return new Promise<{ code: number | null; response: string }>((resolve) => {
    if (isLinkLocalUrl(url))
      return resolve({ code: null, response: "Refused: a link-local address." });
    if (!allowPrivate && isPrivateEndpoint(url))
      return resolve({ code: null, response: "Refused: an address on a private network." });
    const target = new URL(url);
    const send = target.protocol === "https:" ? httpsRequest : httpRequest;
    const req = send(
      target,
      {
        method: "POST",
        headers: {
          ...headers,
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
        },
        lookup: allowPrivate ? notLinkLocal : publicOnly,
        signal: AbortSignal.timeout(OUTSIDE_CALL_TIMEOUT_MS),
      },
      (res) => {
        let got = "";
        const done = () =>
          resolve({ code: res.statusCode ?? null, response: got.slice(0, RESPONSE_BYTES) });
        res.on("data", (chunk: Buffer) => {
          got += chunk.toString("utf8");
          if (got.length >= RESPONSE_BYTES) res.destroy();
        });
        res.on("end", done);
        res.on("close", done);
        res.on("error", done);
      },
    );
    req.on("error", (error) =>
      resolve({ code: null, response: error.message.slice(0, RESPONSE_BYTES) }),
    );
    req.end(body);
  });
}

/** Standard Webhooks headers; the key is the secret's part after "whsec_". */
export function signedHeaders(secret: string, id: string, timestamp: number, body: string) {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const signature = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
  return {
    "webhook-id": id,
    "webhook-timestamp": String(timestamp),
    "webhook-signature": `v1,${signature}`,
  };
}

/** Signs and sends one event to an endpoint, and logs the delivery. */
async function deliver(
  db: SchoolDb,
  endpoint: EndpointRow,
  event: WebhookEventType,
  data: Record<string, string>,
  test: boolean,
) {
  const at = await schoolNow(db);
  const body = JSON.stringify({ type: event, timestamp: at, data });
  const id = `msg_${crypto.randomUUID()}`;
  // Real seconds, not the school's pinned clock: receivers check the timestamp against their own.
  const timestamp = Math.floor(Date.now() / 1000);
  const headers = signedHeaders(await openSecret(endpoint.sealedSecret), id, timestamp, body);
  const { code, response } = await post(endpoint.url, body, headers, privateAllowed(endpoint));
  const [row] = await db
    .insert(d)
    .values({
      id,
      schoolId: endpoint.schoolId,
      endpointId: endpoint.id,
      event,
      at,
      test,
      status: code !== null && code >= 200 && code < 300 ? "delivered" : "failed",
      responseCode: code,
      headers,
      body,
      response,
    })
    .returning();
  return toDelivery(mustExist(row));
}

/**
 * Sends an event to every unpaused endpoint subscribed to it, once the change has committed.
 * shortcut: one try, in the request; move it to a pg-boss job with nextRetry() when receivers need retries.
 */
export async function emit(db: SchoolDb, event: WebhookEventType, data: Record<string, string>) {
  const endpoints = await db
    .select()
    .from(e)
    .where(sql`not ${e.paused} and ${e.events} @> ${JSON.stringify([event])}::jsonb`);
  const results = await Promise.allSettled(
    endpoints.map((endpoint) => deliver(db, endpoint, event, data, false)),
  );
  results.forEach((result, i) => {
    if (result.status === "rejected")
      log.error("webhook delivery failed", {
        endpointId: endpoints[i]?.id,
        event,
        error: errorKind(result.reason),
      });
  });
}

async function endpointOf(db: SchoolDb, id: string) {
  const [endpoint] = await db.select().from(e).where(eq(e.id, id));
  if (!endpoint) throw new ORPCError("NOT_FOUND");
  return endpoint;
}

export const webhooks = {
  list: os.webhooks.list.handler(async ({ context }) => {
    const { db } = context;
    can.manageWebhooks(context.viewer);
    const endpoints = await db.select().from(e).orderBy(asc(e.createdAt), asc(e.id));
    // shortcut: older deliveries can't be read here; add paging when a school needs them.
    const deliveries = await db
      .select()
      .from(d)
      .orderBy(desc(d.at), desc(d.id))
      .limit(DELIVERY_LIMIT);
    return { endpoints: endpoints.map(toEndpoint), deliveries: deliveries.map(toDelivery) };
  }),

  create: os.webhooks.create.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    can.manageWebhooks(context.viewer);
    if (isLinkLocalUrl(input.url) || (isPrivateEndpoint(input.url) && !privateAllowed(input)))
      throw new ORPCError("BAD_REQUEST", {
        message: "That address is on the school's own network.",
        data: { reason: "privateEndpoint" } satisfies ErrorData,
      });
    const secret = `whsec_${randomBytes(24).toString("base64")}`;
    const [row] = await db
      .insert(e)
      .values({
        id: `endpoint-${crypto.randomUUID()}`,
        schoolId,
        url: input.url,
        events: input.events,
        paused: false,
        allowPrivate: input.allowPrivate,
        sealedSecret: await sealSecret(secret),
        secretEnd: secret.slice(-4),
        createdAt: await schoolNow(db),
      })
      .returning();
    return { endpoint: toEndpoint(mustExist(row)), secret };
  }),

  setPaused: os.webhooks.setPaused.handler(async ({ context, input }) => {
    can.manageWebhooks(context.viewer);
    const [row] = await context.db
      .update(e)
      .set({ paused: input.paused })
      .where(eq(e.id, input.id))
      .returning();
    if (!row) throw new ORPCError("NOT_FOUND");
    return toEndpoint(row);
  }),

  delete: os.webhooks.delete.handler(async ({ context, input }) => {
    can.manageWebhooks(context.viewer);
    const [row] = await context.db.delete(e).where(eq(e.id, input.id)).returning({ id: e.id });
    if (!row) throw new ORPCError("NOT_FOUND");
    return { ok: true };
  }),

  test: os.webhooks.test.handler(async ({ context, input }) => {
    const { db } = context;
    can.manageWebhooks(context.viewer);
    const endpoint = await endpointOf(db, input.id);
    return deliver(db, endpoint, mustExist(endpoint.events[0]), { test: "true" }, true);
  }),

  resend: os.webhooks.resend.handler(async ({ context, input }) => {
    const { db } = context;
    can.manageWebhooks(context.viewer);
    const [old] = await db.select().from(d).where(eq(d.id, input.deliveryId));
    if (!old) throw new ORPCError("NOT_FOUND");
    const { data } = WebhookEvent.parse(JSON.parse(old.body));
    return deliver(db, await endpointOf(db, old.endpointId), old.event, data, old.test);
  }),
};
