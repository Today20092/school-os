import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import { QueryClient } from "@tanstack/react-query";
import { expect, it } from "vitest";
import { FRESH_FOR, refresh, setFreshness } from "./freshness.ts";
import type { ApiClient } from "./index.ts";

// Keys as the app makes them; the client is never called.
const api = createTanstackQueryUtils(
  createORPCClient<ApiClient>(new RPCLink({ url: "http://localhost/rpc" })),
);
const keys = {
  home: api.home.teacher.queryKey(),
  sections: api.core.sections.queryKey({ input: {} }),
  attendance: api.attendance.sectionToday.queryKey({ input: { sectionId: "s1" } }),
  messages: api.messaging.threads.queryKey(),
};

it("gives home screens, settled and changing data their own freshness (issue 445)", () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { staleTime: FRESH_FOR.changing } },
  });
  setFreshness(queryClient);
  const staleTime = (key: readonly unknown[]) =>
    queryClient.defaultQueryOptions({ queryKey: key }).staleTime;
  expect(staleTime(keys.home)).toBe(FRESH_FOR.live);
  expect(staleTime(keys.sections)).toBe(FRESH_FOR.settled);
  expect(staleTime(keys.attendance)).toBe(FRESH_FOR.changing);
});

it("refreshes only the queries under the changed scopes", async () => {
  const queryClient = new QueryClient();
  for (const key of Object.values(keys)) queryClient.setQueryData([...key], 1);
  await refresh(queryClient, ["attendance", "home"]);
  const stale = Object.entries(keys)
    .filter(([, key]) => queryClient.getQueryState(key)?.isInvalidated)
    .map(([name]) => name);
  expect(stale).toEqual(["home", "attendance"]);
});
