import * as z from "zod";
import { apiErrors } from "../errors.ts";
import { api, id } from "../procedure.ts";
import { Id, IsoDateTime, SchoolScoped } from "../record.ts";

/** Events other systems can subscribe to (#34). Each is listed in the OpenAPI file's `webhooks`. */
export const WebhookEventType = z.enum([
  "student.enrolled",
  "attendance.recorded",
  "announcement.published",
  "alert.sent",
]);

/** What every webhook body looks like: the event, when, and the record's ids. Never names or grades. */
export const WebhookEvent = z.object({
  type: WebhookEventType,
  timestamp: IsoDateTime,
  data: z.record(z.string(), z.string()),
});

/** Where the school sends events (#34). The secret is shown once, when it is created. */
export const WebhookEndpoint = SchoolScoped.extend({
  url: z.string(),
  events: z.array(WebhookEventType).min(1),
  paused: z.boolean(),
  /** Allowed to reach an address on the school's own network. */
  allowPrivate: z.boolean(),
  /** The last 4 characters, so the admin can tell secrets apart. */
  secretEnd: z.string(),
  createdAt: IsoDateTime,
});

export const WebhookDelivery = SchoolScoped.extend({
  endpointId: Id,
  event: WebhookEventType,
  at: IsoDateTime,
  test: z.boolean(),
  status: z.enum(["delivered", "failed"]),
  /** The receiver's HTTP status, or null when it couldn't be reached. */
  responseCode: z.number().nullable(),
  /** The signed headers that were sent, for checking a receiver. */
  headers: z.record(z.string(), z.string()),
  body: z.string(),
});

export type WebhookEventType = z.infer<typeof WebhookEventType>;
export type WebhookEndpoint = z.infer<typeof WebhookEndpoint>;
export type WebhookDelivery = z.infer<typeof WebhookDelivery>;

export const webhooksProcedures = {
  list: api
    .route({
      method: "GET",
      path: "/webhooks",
      summary: "Endpoints, and deliveries newest first",
    })
    .errors({ FORBIDDEN: {} })
    .output(
      z.object({ endpoints: z.array(WebhookEndpoint), deliveries: z.array(WebhookDelivery) }),
    ),
  create: api
    .route({
      method: "POST",
      path: "/webhooks",
      summary:
        "Add an endpoint. Refuses an address on the school's own network unless allowPrivate is set and the host allows it (WEBHOOKS_ALLOW_PRIVATE=on), and a link-local address always",
    })
    .errors({ FORBIDDEN: {}, BAD_REQUEST: apiErrors.BAD_REQUEST })
    .input(
      z.object({
        url: z.url({ protocol: /^https?$/ }),
        events: z.array(WebhookEventType).min(1),
        allowPrivate: z.boolean().default(false),
      }),
    )
    .output(z.object({ endpoint: WebhookEndpoint, secret: z.string() })),
  setPaused: api
    .route({ method: "PATCH", path: "/webhooks/{id}", summary: "Pause or resume an endpoint" })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(z.object({ id, paused: z.boolean() }))
    .output(WebhookEndpoint),
  delete: api
    .route({ method: "DELETE", path: "/webhooks/{id}", summary: "Remove an endpoint" })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(z.object({ id }))
    .output(z.object({ ok: z.boolean() })),
  test: api
    .route({
      method: "POST",
      path: "/webhooks/{id}/test",
      summary: "Send a signed test event now",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(z.object({ id }))
    .output(WebhookDelivery),
  resend: api
    .route({
      method: "POST",
      path: "/webhook-deliveries/{deliveryId}/resend",
      summary: "Send a logged delivery again, with a fresh timestamp and signature",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(z.object({ deliveryId: id }))
    .output(WebhookDelivery),
};
