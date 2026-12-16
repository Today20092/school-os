import { describe, expect, it } from "vitest";
import {
  createOfflineQueue,
  type Lock,
  QUEUE_KEY,
  type QueuedChange,
  REFUSED_KEY,
  type Storage,
} from "./offline-queue.ts";

const memory = (): Storage => {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
};
const offline = () => Promise.reject(new TypeError("Failed to fetch"));
/** An error the server answered with, as the oRPC client throws it. */
const answered = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });
/** A queue with teacher-1 signed in. */
const owned = (options: Parameters<typeof createOfflineQueue>[0]) => {
  const queue = createOfflineQueue(options);
  queue.setOwner("teacher-1");
  return queue;
};

describe("offline queue", () => {
  it("keeps a change made offline, even across a refresh, and sends it once the connection returns", async () => {
    const storage = memory();
    const sent: QueuedChange[] = [];
    let online = false;
    const make = () =>
      owned({
        storage,
        send: (item) => (online ? Promise.resolve(void sent.push(item)) : offline()),
      });
    const queue = make();
    await queue.call("attendance.take", { a: 1 });
    await queue.call("attendance.take", { a: 2 });
    expect(queue.pending()).toHaveLength(2);
    const reloaded = make(); // An accidental refresh.
    expect(reloaded.pending()).toHaveLength(2);
    online = true;
    await reloaded.flush();
    expect(reloaded.pending()).toEqual([]);
    expect(sent.map((i) => i.input)).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it("resends with the same idempotency key, so the server saves it once", async () => {
    const keys: string[] = [];
    let fail = true;
    const queue = owned({
      storage: memory(),
      send: (item) => {
        keys.push(item.key);
        return fail ? offline() : Promise.resolve("saved");
      },
    });
    await queue.call("core.setLanguage", { language: "ar" });
    fail = false;
    await queue.flush();
    await queue.flush();
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it("answers at once when online and passes on errors the server sent", async () => {
    const queue = owned({
      storage: memory(),
      send: (item) =>
        item.input === "bad" ? Promise.reject(answered(403)) : Promise.resolve("ok"),
    });
    expect(await queue.call("p", "good")).toBe("ok");
    await expect(queue.call("p", "bad")).rejects.toThrow("HTTP 403");
    expect(queue.pending()).toEqual([]);
  });

  it("tells listeners when unsent changes come and go, and clear wipes them", async () => {
    const queue = owned({ storage: memory(), send: offline });
    const seen: number[] = [];
    queue.subscribe(() => seen.push(queue.pending().length));
    await queue.call("p", 1);
    queue.clear();
    expect(seen).toEqual([1, 0]);
  });

  it.each([409, 429, 502, 503])(
    "keeps a change when the server answers %i, and sends it later",
    async (status) => {
      let failing = true;
      const sent: unknown[] = [];
      const queue = owned({
        storage: memory(),
        send: (item) =>
          failing ? Promise.reject(answered(status)) : Promise.resolve(void sent.push(item.input)),
      });
      expect(await queue.call("attendance.take", "register")).toBeUndefined();
      expect(queue.pending()).toHaveLength(1);
      failing = false;
      await queue.flush();
      expect(sent).toEqual(["register"]);
      expect(queue.pending()).toEqual([]);
    },
  );

  it("also sends a change made while a flush is running", async () => {
    const sent: unknown[] = [];
    let online = false;
    const queue = owned({
      storage: memory(),
      send: async (item) => {
        if (!online) throw new TypeError("Failed to fetch");
        sent.push(item.input);
      },
    });
    await queue.call("p", 1);
    online = true;
    const flushing = queue.flush();
    await queue.call("p", 2); // Queued behind 1 while the flush runs.
    await flushing;
    expect(sent).toEqual([1, 2]);
    expect(queue.pending()).toEqual([]);
  });

  it("never sends one person's changes as another's on a shared device", async () => {
    const storage = memory();
    const sent: string[] = [];
    let online = false;
    const queue = createOfflineQueue({
      storage,
      send: async (item) => {
        if (!online) throw new TypeError("Failed to fetch");
        sent.push(`${item.personId}:${String(item.input)}`);
      },
    });
    queue.setOwner("teacher-a");
    await queue.call("p", "a's register");
    queue.setOwner("teacher-b");
    await queue.call("p", "b's register");
    queue.clear(); // b signs out: a's change stays.
    online = true;
    await queue.flush();
    expect(sent).toEqual([]);
    expect(queue.pending()).toEqual([]);
    queue.setOwner("teacher-a");
    await queue.flush();
    expect(sent).toEqual(["teacher-a:a's register"]);
  });

  it("drops changes queued without a person, and sends a change made before anyone is known at once", async () => {
    const storage = memory();
    // Queued before changes carried a person: nobody may take them over.
    storage.setItem(QUEUE_KEY, JSON.stringify([{ key: "k1", path: "p", input: "old" }]));
    const sent: unknown[] = [];
    const queue = createOfflineQueue({
      storage,
      send: async (item) => void sent.push(item.input),
    });
    await queue.call("p", "early");
    queue.setOwner("teacher-1");
    await queue.flush();
    expect(sent).toEqual(["early"]);
  });

  it("treats 401 as signed out, not offline: the call fails and the change waits for that person", async () => {
    let signedIn = false;
    const sent: unknown[] = [];
    const queue = owned({
      storage: memory(),
      send: (item) =>
        signedIn ? Promise.resolve(void sent.push(item.input)) : Promise.reject(answered(401)),
    });
    await expect(queue.call("attendance.take", "register")).rejects.toThrow("HTTP 401");
    await queue.flush(); // Still signed out: kept, not refused.
    expect(queue.pending()).toHaveLength(1);
    expect(queue.refused()).toEqual([]);
    signedIn = true;
    await queue.flush();
    expect(sent).toEqual(["register"]);
  });

  it("keeps a change the server refuses on resend, across a reload, until dismissed or retried", async () => {
    const storage = memory();
    let answer: () => Promise<unknown> = offline;
    const make = () => owned({ storage, send: () => answer() });
    const queue = make();
    await queue.call("attendance.take", "a");
    await queue.call("messaging.send", "b");
    answer = () => Promise.reject(answered(403));
    await queue.flush();
    expect(queue.pending()).toEqual([]);
    const reloaded = make();
    // Not an oRPC error, so no code to read; errors.test.ts in the contract covers the kinds.
    expect(reloaded.refused().map((r) => [r.change.input, r.kind])).toEqual([
      ["a", "unknown"],
      ["b", "unknown"],
    ]);
    const [first, second] = reloaded.refused();
    reloaded.dismissRefused(first?.change.key ?? "");
    answer = () => Promise.resolve("saved");
    reloaded.retryRefused(second?.change.key ?? "");
    await reloaded.flush();
    expect(reloaded.refused()).toEqual([]);
    expect(reloaded.pending()).toEqual([]);
  });

  it("starts with an empty queue when storage holds garbage", () => {
    const storage = memory();
    storage.setItem(QUEUE_KEY, "{not json");
    storage.setItem(REFUSED_KEY, JSON.stringify({ not: "a list" }));
    const queue = owned({ storage, send: offline });
    expect(queue.pending()).toEqual([]);
    expect(queue.refused()).toEqual([]);
  });

  it("keeps changes in memory when storage is blocked or full", async () => {
    const blocked: Storage = {
      getItem: () => {
        throw new DOMException("blocked", "SecurityError");
      },
      setItem: () => {
        throw new DOMException("full", "QuotaExceededError");
      },
      removeItem: () => {
        throw new DOMException("blocked", "SecurityError");
      },
    };
    const queue = owned({ storage: blocked, send: offline });
    expect(await queue.call("p", 1)).toBeUndefined();
    expect(queue.pending().map((c) => c.input)).toEqual([1]);
  });

  it("keeps every change when two tabs queue at once, and only one tab sends them", async () => {
    const storage = memory();
    const sent: unknown[] = [];
    let online = false;
    // One tab sends at a time, as navigator.locks does across tabs.
    let turn = Promise.resolve();
    const lock: Lock = (run) => (turn = turn.then(run, run));
    const tab = () =>
      owned({
        storage,
        lock,
        send: async (item) => {
          if (!online) throw new TypeError("Failed to fetch");
          await Promise.resolve();
          sent.push(item.input);
        },
      });
    const a = tab();
    const b = tab();
    await a.call("attendance.take", "a1");
    await b.call("gradebook.setResult", "b1");
    await a.call("attendance.take", "a2");
    expect(a.pending().map((c) => c.input)).toEqual(["a1", "b1", "a2"]);
    expect(b.pending().map((c) => c.input)).toEqual(["a1", "b1", "a2"]);
    online = true;
    await Promise.all([a.flush(), b.flush()]);
    expect(sent).toEqual(["a1", "b1", "a2"]);
    expect(b.pending()).toEqual([]);
  });

  it("tells a tab when another tab changes the queue", async () => {
    const storage = memory();
    const a = owned({ storage, send: offline });
    const b = owned({ storage, send: offline });
    const seen: number[] = [];
    b.subscribe(() => seen.push(b.pending().length));
    await a.call("p", 1);
    b.storageChanged(QUEUE_KEY); // The browser's storage event.
    b.storageChanged("something-else");
    expect(seen).toEqual([1]);
  });

  it("ends a flush when a request times out, and the next flush sends the change", async () => {
    let stalled = true;
    const sent: unknown[] = [];
    const queue = owned({
      storage: memory(),
      send: (item) =>
        stalled
          ? Promise.reject(new DOMException("The operation timed out.", "TimeoutError"))
          : Promise.resolve(void sent.push(item.input)),
    });
    expect(await queue.call("p", "x")).toBeUndefined();
    await queue.flush();
    expect(queue.pending()).toHaveLength(1);
    stalled = false;
    await queue.flush();
    expect(sent).toEqual(["x"]);
  });

  it("refreshes screens after a queued change is saved, before it leaves the queue", async () => {
    let online = false;
    const order: string[] = [];
    const queue = owned({
      storage: memory(),
      send: () => (online ? Promise.resolve() : offline()),
      onSent: async () => void order.push(`refresh with ${queue.pending().length} pending`),
    });
    await queue.call("p", 1);
    online = true;
    await queue.flush();
    expect(order).toEqual(["refresh with 1 pending"]);
    expect(queue.pending()).toEqual([]);
  });

  it("refreshes screens once per flush, not once per queued change (issue 528)", async () => {
    let online = false;
    const sent: unknown[] = [];
    const refreshes: number[] = [];
    const refreshed: unknown[] = [];
    const queue = owned({
      storage: memory(),
      send: (item) =>
        online && item.input !== "stuck" ? Promise.resolve(void sent.push(item.input)) : offline(),
      onSent: async (changes) => {
        refreshes.push(queue.pending().length);
        refreshed.push(...changes.map((c) => c.input));
      },
    });
    for (const score of [1, 2, 3, "stuck", 5]) await queue.call("p", score);
    online = true;
    await queue.flush();
    // Sent in order up to the one that still fails, refreshed once while all were still queued.
    expect(sent).toEqual([1, 2, 3]);
    expect(refreshes).toEqual([5]);
    // The one refresh covers exactly the saved changes, so each screen they touch refreshes (issue 445).
    expect(refreshed).toEqual([1, 2, 3]);
    expect(queue.pending().map((c) => c.input)).toEqual(["stuck", 5]);
  });
});
