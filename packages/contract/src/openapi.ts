import { OpenAPIGenerator } from "@orpc/openapi"
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4"

import * as z from "zod"

import { contract } from "./contract"
import { WebhookEvent, WebhookEventType } from "./schemas"

/**
 * The public API description, generated from the same contract the screens use
 * (#33, ADR 0002). oRPC 1.x writes OpenAPI 3.1, which the #33 note recommends
 * until n8n, Zapier and code generators read 3.2.
 * shortcut: routes use oRPC's default POST /<module>/<procedure> paths; give each
 * one `.route({ method, path })` under /api/v1 when the real server serves REST (#33).
 */
export async function generateOpenApi(version: string) {
  const spec = await new OpenAPIGenerator({
    schemaConverters: [new ZodToJsonSchemaConverter()],
  }).generate(contract, {
    info: { title: "school-os API", version },
  })
  // The events a school can send (#34), each a signed POST (Standard Webhooks).
  const body = z.toJSONSchema(WebhookEvent) // JSON Schema 2020-12, as OpenAPI 3.1 expects
  spec.webhooks = Object.fromEntries(
    WebhookEventType.options.map((type) => [
      type,
      {
        post: {
          operationId: `webhook.${type}`,
          summary: `Sent when ${type.replace(".", " is ")}`,
          parameters: [
            "webhook-id",
            "webhook-timestamp",
            "webhook-signature",
          ].map((name) => ({
            name,
            in: "header" as const,
            required: true,
            schema: { type: "string" },
          })),
          requestBody: {
            required: true,
            content: { "application/json": { schema: body } },
          },
          responses: {
            "2XX": { description: "Received. Anything else is retried." },
          },
        },
      },
    ])
  ) as typeof spec.webhooks
  return spec
}
