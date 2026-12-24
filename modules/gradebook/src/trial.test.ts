// What TanStack DB does with the cases issue 454 asks about, on the versions this prototype pins.
import { createCollection, createLiveQueryCollection } from "@tanstack/react-db";
import { queryCollectionOptions } from "@tanstack/query-db-collection";
import { QueryClient } from "@tanstack/react-query";
import { expect, it } from "vitest";

type Row = { id: string; score: number };
const settle = () => new Promise((r) => setTimeout(r, 20));

function setup() {
  const server = new Map<string, number>([
    ["a", 0],
    ["b", 0],
  ]);
  let gate: Promise<void> | undefined;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const scores = createCollection(
    queryCollectionOptions({
      queryClient,
      queryKey: ["book"],
      queryFn: async () => {
        const rows = [...server].map(([id, score]): Row => ({ id, score }));
        await gate;
        return { rows };
      },
      select: (d) => d.rows,
      getKey: (r) => r.id,
      onUpdate: async ({ transaction, collection }) => {
        for (const { modified } of transaction.mutations) {
          server.set(modified.id, modified.score);
          await collection.utils.writeUpsert(modified);
        }
      },
    }),
  );
  const holdReads = () => {
    let resolve = () => {};
    const promise = new Promise<void>((r) => {
      resolve = r;
    });
    gate = promise;
    return () => {
      gate = undefined;
      resolve();
    };
  };
  return { server, queryClient, scores, holdReads };
}

it("shows another teacher's newer score after a refetch, with a score typed elsewhere meanwhile", async () => {
  const { server, queryClient, scores, holdReads } = setup();
  scores.subscribeChanges(() => {});
  await scores.preload();
  // I score A; it is saved.
  await scores.update("a", (d) => void (d.score = 1)).when("settled");
  // Another teacher changes A. My refetch reads it, and I score B before the answer is in.
  server.set("a", 2);
  const release = holdReads();
  const refetch = queryClient.invalidateQueries({ queryKey: ["book"] });
  await settle();
  await scores.update("b", (d) => void (d.score = 7)).when("settled");
  release();
  await refetch;
  await settle();
  console.log(
    "A after refetch:",
    scores.get("a")?.score,
    "cache:",
    JSON.stringify(queryClient.getQueryData(["book"])),
  );
  await queryClient.invalidateQueries({ queryKey: ["book"] });
  await settle();
  console.log("A after a second refetch:", scores.get("a")?.score);
});

it("the same with bare direct writes, as in TanStack/db#2521", async () => {
  const { server, queryClient, scores, holdReads } = setup();
  scores.subscribeChanges(() => {});
  await scores.preload();
  await scores.utils.writeUpsert({ id: "a", score: 1 });
  server.set("a", 2);
  const release = holdReads();
  const refetch = queryClient.invalidateQueries({ queryKey: ["book"] });
  await settle();
  await scores.utils.writeUpsert({ id: "b", score: 7 });
  release();
  await refetch;
  await settle();
  console.log("#2521 A after refetch:", scores.get("a")?.score);
  await queryClient.invalidateQueries({ queryKey: ["book"] });
  await settle();
  console.log("#2521 A after a second refetch:", scores.get("a")?.score);
});

it.each(["clear", "resetQueries", "removeQueries"] as const)(
  "what %s leaves in the collection, mounted and after unmount",
  async (method) => {
    const { queryClient, scores, holdReads } = setup();
    const live = createLiveQueryCollection({ query: (q) => q.from({ s: scores }), gcTime: 1 });
    const sub = live.subscribeChanges(() => {});
    await live.preload();
    const before = [scores.size, live.size];
    holdReads(); // whatever it asks for next never arrives
    void Promise.resolve(queryClient[method]()).catch(() => undefined);
    await settle();
    console.log(
      method,
      "before",
      before,
      "mounted:",
      scores.size,
      "live:",
      live.size,
      "cache:",
      JSON.stringify(queryClient.getQueryData(["book"])),
    );
    sub.unsubscribe();
    await new Promise((r) => setTimeout(r, 200));
    console.log(method, "unmounted:", scores.size, scores.status, "live:", live.status);
    console.log(method, "cleanup:", await scores.cleanup().then(() => "ok", String), scores.size);
  },
);

it("cleanup() while a live query is mounted", async () => {
  const { scores } = setup();
  const live = createLiveQueryCollection({ query: (q) => q.from({ s: scores }) });
  live.subscribeChanges(() => {});
  await live.preload();
  console.log("cleanup, mounted:", await scores.cleanup().then(() => "ok", String), scores.size);
  console.log(
    "cleanup with dependents:",
    await scores.cleanup({ dependents: true }).then(() => "ok", String),
    scores.size,
    live.size,
  );
});

it("what an ended session (every read refused) leaves in the collection", async () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let signedIn = true;
  const scores = createCollection(
    queryCollectionOptions({
      queryClient,
      queryKey: ["book"],
      queryFn: async (): Promise<Row[]> => {
        if (!signedIn) throw Object.assign(new Error("signed out"), { status: 401 });
        return [{ id: "a", score: 5 }];
      },
      getKey: (r) => r.id,
    }),
  );
  const sub = scores.subscribeChanges(() => {});
  await scores.preload();
  signedIn = false;
  await queryClient.resetQueries().catch(() => undefined);
  await settle();
  console.log(
    "ended session, mounted:",
    scores.size,
    scores.status,
    "cache:",
    queryClient.getQueryData(["book"]),
  );
  sub.unsubscribe();
  await settle();
  console.log("ended session, unmounted 20 ms:", scores.size, scores.status);
  await scores.cleanup();
  console.log("after cleanup():", scores.size, scores.status);
  expect(true).toBe(true);
});
