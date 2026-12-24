// TanStack DB's own offline outbox (@tanstack/offline-transactions 1.2.1) against what ADR 0003 needs.
import { createCollection, localOnlyCollectionOptions } from "@tanstack/react-db";
import { startOfflineExecutor, type StorageAdapter } from "@tanstack/offline-transactions";
import { expect, it } from "vitest";

type Score = { id: string; score: number };
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const disk = (): StorageAdapter & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return {
    data,
    get: async (k) => data.get(k) ?? null,
    set: async (k, v) => void data.set(k, v),
    delete: async (k) => void data.delete(k),
    keys: async () => [...data.keys()],
    clear: async () => data.clear(),
  };
};

/** One open tab: its own memory, on a shared disk and server. */
function tab(
  storage: StorageAdapter,
  send: (score: Score, key: string) => Promise<void>,
  shouldRetry?: (e: Error) => boolean | undefined,
) {
  const pending = createCollection(
    localOnlyCollectionOptions<Score, string>({ id: "pending", getKey: (s) => s.id }),
  );
  const executor = startOfflineExecutor({
    collections: { pending },
    storage,
    jitter: false,
    // Node has no navigator.onLine, which the library reads as offline.
    onlineDetector: {
      isOnline: () => true,
      subscribe: () => () => {},
      notifyOnline: () => {},
      dispose: () => {},
    },
    ...(shouldRetry && { shouldRetry }),
    mutationFns: {
      setResult: async ({ transaction, idempotencyKey }) => {
        for (const m of transaction.mutations)
          await send(m.modified as unknown as Score, idempotencyKey);
      },
    },
  });
  const type = (row: Score) => {
    const tx = executor.createOfflineTransaction({
      mutationFnName: "setResult",
      autoCommit: false,
    });
    tx.mutate(
      () =>
        void (pending.has(row.id)
          ? pending.update(row.id, (d) => void (d.score = row.score))
          : pending.insert(row)),
    );
    let outcome = "waiting";
    void tx.commit().then(
      () => (outcome = "saved"),
      (e: unknown) => (outcome = `rejected: ${String(e)}`),
    );
    return () => outcome;
  };
  return { executor, pending, type };
}
const offline = async () => {
  throw new TypeError("Failed to fetch");
};

it("a reload while offline, then sent once", async () => {
  const storage = disk();
  const first = tab(storage, offline);
  await first.executor.waitForInit();
  first.type({ id: "a", score: 5 });
  await wait();
  first.executor.dispose();
  await wait();
  const sent: string[] = [];
  const next = tab(
    storage,
    async (s, key) => void sent.push(`${s.id}=${s.score} ${key.length > 10}`),
  );
  await next.executor.waitForInit();
  await wait(3000);
  console.log("RESULT reload then online: sent", sent, "left on disk", storage.data.size);
  next.executor.dispose();
});

it("an ended session (401) with the default policy", async () => {
  const storage = disk();
  const t = tab(storage, async () => {
    throw Object.assign(new Error("Request failed with status 401"), { status: 401 });
  });
  await t.executor.waitForInit();
  const outcome = t.type({ id: "a", score: 5 });
  await wait(200);
  console.log("RESULT 401:", outcome(), "on disk", storage.data.size, "shown", t.pending.size);
  t.executor.dispose();
});

it("an ended session (401) when the app says to retry", async () => {
  const storage = disk();
  let signedIn = false;
  const sent: string[] = [];
  const t = tab(
    storage,
    async (s) => {
      if (!signedIn) throw Object.assign(new Error("Unauthorized"), { status: 401 });
      sent.push(s.id);
    },
    () => true,
  );
  await t.executor.waitForInit();
  const outcome = t.type({ id: "a", score: 5 });
  await wait(200);
  signedIn = true;
  await wait(2500);
  console.log("RESULT 401 retried:", outcome(), "sent", sent, "on disk", storage.data.size);
  t.executor.dispose();
});

it("another person signs in on the same device", async () => {
  const storage = disk();
  const first = tab(storage, offline);
  await first.executor.waitForInit();
  first.type({ id: "typed-by-A", score: 5 });
  await wait();
  first.executor.dispose();
  await wait();
  const sentAsB: string[] = [];
  const second = tab(storage, async (s) => void sentAsB.push(s.id));
  await second.executor.waitForInit();
  await wait(3000);
  console.log("RESULT person B's session sent:", sentAsB, "B sees", second.pending.size);
  second.executor.dispose();
});

it("two tabs: the second one offline, then the first one closes", async () => {
  const storage = disk();
  const one = tab(storage, offline);
  await one.executor.waitForInit();
  await wait();
  const two = tab(storage, offline);
  await two.executor.waitForInit();
  console.log(
    "RESULT tab 1 keeps scores:",
    one.executor.isOfflineEnabled,
    "tab 2 keeps scores:",
    two.executor.isOfflineEnabled,
  );
  const outcome = two.type({ id: "typed-in-tab-2", score: 9 });
  await wait(200);
  console.log(
    "RESULT typed offline in tab 2:",
    outcome(),
    "on disk",
    storage.data.size,
    "shown",
    two.pending.size,
  );
  one.executor.dispose();
  await wait(500);
  console.log("RESULT tab 1 closed; tab 2 keeps scores now:", two.executor.isOfflineEnabled);
  two.executor.dispose();
});

it("what is on disk, and clearing it", async () => {
  const storage = disk();
  const t = tab(storage, offline);
  await t.executor.waitForInit();
  t.type({ id: "line-item:student-7", score: 5 });
  await wait();
  console.log("RESULT on disk:", [...storage.data.values()][0]?.slice(0, 420));
  await t.executor.clearOutbox();
  await wait();
  console.log("RESULT after clearOutbox: disk", storage.data.size, "memory", t.pending.size);
  t.executor.dispose();
  expect(storage.data.size).toBe(0);
});
