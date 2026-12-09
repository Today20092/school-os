import { createTanstackQueryUtils } from "@orpc/tanstack-query"
import { QueryClient } from "@tanstack/react-query"
import { DEMO, createFakeClient } from "@workspace/fake-data"

// shortcut: screens talk to the fake server in the browser (ADR 0002); swap in an RPCLink client once a real server exists (#6).

const KEY = "view-as"

export function getViewerId(): string {
  try {
    return localStorage.getItem(KEY) ?? DEMO.parent
  } catch {
    return DEMO.parent
  }
}

export const client = createFakeClient(getViewerId)
export const orpc = createTanstackQueryUtils(client)
export const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000 } },
})

/** Development only: sign in as another fake person. */
export function setViewerId(id: string) {
  try {
    localStorage.setItem(KEY, id)
  } catch {
    // Not saved; the switch lasts until reload.
  }
  // resetQueries, not clear: clear drops the cache without telling mounted screens, so they kept the old person.
  void queryClient.resetQueries()
}
