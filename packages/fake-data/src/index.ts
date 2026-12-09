import type { ContractRouterClient } from "@orpc/contract"
import { createRouterClient } from "@orpc/server"
import type { Contract } from "@workspace/contract"

import { generateDataset } from "./generate"
import { router } from "./server"

export { DEMO, TODAY, generateDataset } from "./generate"
export { letterFor, weightedPercent } from "./grading"
export { router } from "./server"

/**
 * A client that answers the API contract in the browser with a fake school.
 * `getViewerId` is read on every call, so the "view as" switch takes effect at once.
 */
export function createFakeClient(
  getViewerId: () => string,
  options: { latencyMs?: number } = {}
) {
  const db = generateDataset()
  const latency = options.latencyMs ?? 150
  return createRouterClient(router, {
    context: () => ({ db, viewerId: getViewerId() }),
    interceptors: [
      async ({ next }) => {
        // Fake network delay, so loading states show during development.
        if (latency > 0) await new Promise((r) => setTimeout(r, latency))
        return next()
      },
    ],
  }) as ContractRouterClient<Contract>
}
