import { describe, expect, it } from "vitest"

import { contract } from "./contract"
import { generateOpenApi } from "./openapi"
import { WebhookEventType } from "./schemas"

const procedures = Object.entries(contract).flatMap(([module, procs]) =>
  Object.keys(procs).map((name) => `${module}.${name}`)
)

describe("generateOpenApi", () => {
  it("describes every procedure in the contract as OpenAPI 3.1", async () => {
    const spec = await generateOpenApi("0.0.0")
    expect(spec.openapi).toMatch(/^3\.1\./)
    const operations = Object.values(spec.paths ?? {}).flatMap((p) =>
      Object.values(p as Record<string, { operationId?: string }>)
    )
    expect(operations.map((o) => o.operationId).sort()).toEqual(
      procedures.sort()
    )
  })

  it("documents request and response schemas", async () => {
    const spec = await generateOpenApi("0.0.0")
    const send = Object.values(spec.paths!["/messaging/send"]!)[0] as {
      requestBody?: unknown
      responses: Record<string, unknown>
    }
    expect(send.requestBody).toBeDefined()
    expect(send.responses["200"]).toBeDefined()
  })

  it("lists every public webhook event with the signature headers (#34)", async () => {
    const spec = await generateOpenApi("0.0.0")
    expect(Object.keys(spec.webhooks ?? {}).sort()).toEqual(
      [...WebhookEventType.options].sort()
    )
    const post = (
      spec.webhooks!["alert.sent"] as {
        post: { parameters: { name: string }[] }
      }
    ).post
    expect(post.parameters.map((p) => p.name)).toContain("webhook-signature")
  })
})
