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
  it("clears a confirmed delivery without reporting a failure, even as a retry fails", async () => {
    const storage = memory();
    let retry = false;
    const queue = owned({
      storage,
      lock: (run) => run(),
      send: () => (retry ? Promise.reject(answered(404)) : offline()),
    });
    await queue.call("staffHub.send", "accepted reply");
    const pending = queue.retained("staffHub.send");
    const delivered = new Map([[pending.items[0]!.key, "sent" as const]]);
    queue.setOwner("teacher-2");
    pending.clear(delivered);
    queue.setOwner("teacher-1");
    expect(queue.pending()).toHaveLength(1);
    retry = true;
    const flushing = queue.flush();
    pending.clear(delivered);
    await flushing;
    expect(queue.pending()).toHaveLength(0);
    expect(queue.refused()).toHaveLength(0);
    expect(storage.getItem(QUEUE_KEY)).toBeNull();
    expect(storage.getItem(REFUSED_KEY)).toBeNull();
  });

  it("erases inaccessible staff content from pending and refused changes, even during a retry", async () => {
    const storage = memory();
    let online = false;
    const queue = owned({
      storage,
      lock: (run) => run(),
      send: (change) =>
        online && change.path === "staffHub.send" ? Promise.reject(answered(409)) : offline(),
    });
    await queue.call("staffHub.send", "private conflict");
    online = true;
    await queue.flush();
    online = false;
    await queue.call("staffHub.send", "private pending");
    await queue.call("attendance.take", "register");
    await queue.flush();
    const retained = queue.retained("staffHub.send");
    expect(retained.items).toHaveLength(2);
    const removals = new Map(retained.items.map(({ key }) => [key, "revoked" as const]));
    queue.setOwner("teacher-2");
    retained.clear(removals);
    queue.setOwner("teacher-1");
    expect(queue.retained("staffHub.send").items).toHaveLength(2);
    online = true;
    const flushing = queue.flush();
    retained.clear(removals);
    await flushing;
    expect(queue.refused().map((r) => [r.kind, r.change.input])).toEqual([
      ["forbidden", null],
      ["forbidden", null],
    ]);
    expect(queue.pending().map((c) => c.input)).toEqual(["register"]);
    expect(storage.getItem(QUEUE_KEY)).not.toContain("private");
    expect(storage.getItem(REFUSED_KEY)).not.toContain("private");
  });

  it("clears a full receipt page in one update without touching other changes", () => {
    const storage = memory();
    const item = { path: "staffHub.send", personId: "teacher-1", input: "withdrawn quote" };
    const others = [
      { ...item, key: "other teacher", personId: "teacher-2" },
      { ...item, key: "other screen", path: "attendance.take" },
    ];
    const items = Array.from({ length: 250 }, (_, index) => ({ ...item, key: String(index) }));
    storage.setItem(QUEUE_KEY, JSON.stringify([...others, ...items]));
    const queue = owned({ storage, send: offline });
    const page = queue.retained(item.path);
    expect(page.items).toHaveLength(250);
    // A second tab cancels one send and starts another while the school checks access.
    const keep = [...others, { ...item, key: "newer reply" }];
    storage.setItem(QUEUE_KEY, JSON.stringify([...keep, ...items.slice(1)]));
    let changes = 0;
    queue.subscribe(() => changes++);
    const results = new Map(
      page.items.map(({ key }) => [
        key,
        Number(key) < 100 ? ("revoked" as const) : ("sent" as const),
      ]),
    );
    page.clear(results);
    page.clear(results);
    expect(changes).toBe(1);
    expect(queue.refused()).toHaveLength(99);
    expect(queue.refused().every((r) => r.change.input === null)).toBe(true);
    expect(queue.pending()).toEqual(keep.filter((c) => c.personId === "teacher-1"));
    const notices = queue.refused().map((r) => r.change.key);
    queue.setOwner("teacher-2");
    queue.dismissRefused(notices);
    expect(queue.pending()).toEqual(keep.filter((c) => c.personId === "teacher-2"));
    expect(queue.refused()).toHaveLength(0);
    queue.setOwner("teacher-1");
    expect(queue.refused()).toHaveLength(99);
    queue.dismissRefused(notices);
    expect(queue.refused()).toHaveLength(0);
  });

  it.each([403, 404])(
    "wipes a queued reply after the destination revokes access (%s)",
    async (status) => {
      let online = false;
      const queue = owned({
        storage: memory(),
        send: () => (online ? Promise.reject(answered(status)) : offline()),
      });
      await queue.call("staffHub.send", {
        clientId: "lost",
        body: "Private",
        quote: { passage: "Private" },
      });
      online = true;
      await queue.flush();
      expect(queue.pending()).toEqual([]);
      const notice = queue.refused()[0]!;
      expect(notice.change.input).toBeNull();
      queue.retryRefused(notice.change.key);
      expect(queue.pending()).toEqual([]);
      queue.dismissRefused([notice.change.key]);
      expect(queue.refused()).toEqual([]);
    },
  );
  it("cancels only the signer's pending staff sends and stops after an audience conflict", async () => {
    let online = false;
    const queue = owned({
      storage: memory(),
      send: () => (online ? Promise.reject(answered(409)) : offline()),
    });
    await queue.call("staffHub.send", { clientId: "first" });
    const key = queue.pending()[0]!.key;
    queue.setOwner("teacher-2");
    queue.cancel(key);
    queue.setOwner("teacher-1");
    expect(queue.pending()).toHaveLength(1);
    queue.cancel(key);
    expect(queue.pending()).toHaveLength(0);
    await queue.call("staffHub.send", { clientId: "second" });
    online = true;
    await queue.flush();
    expect(queue.pending()).toHaveLength(0);
    expect(queue.refused()[0]?.change.input).toEqual({ clientId: "second" });
  });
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

  describe("a mark corrected before its save was sent (issue 907)", () => {
    const save = (marks: Record<string, string>, register: object = { sectionId: "math" }) => ({
      ...register,
      date: "2026-12-09",
      entries: Object.entries(marks).map(([studentId, status]) => ({ studentId, status })),
    });

    it("leaves the earlier save, whose other marks and the correction still go out", async () => {
      const sent: unknown[] = [];
      let online = false;
      const queue = owned({
        storage: memory(),
        send: (item) => (online ? Promise.resolve(void sent.push(item.input)) : offline()),
      });
      await queue.call("attendance.take", save({ a: "absent", b: "absent" }));
      await queue.call("attendance.take", save({ a: "present" }));
      online = true;
      await queue.flush();
      expect(sent).toEqual([save({ b: "absent" }), save({ a: "present" })]);
    });

    it("stays in another class, group, day or person's save, and gives no way to a default", async () => {
      const queue = owned({ storage: memory(), send: offline });
      const absent = save({ a: "absent" });
      await queue.call("attendance.take", absent);
      await queue.call("attendance.take", save({ a: "present" }, { sectionId: "art" }));
      await queue.call("attendance.takeGroup", save({ a: "absent" }, { groupId: "chess" }));
      await queue.call("attendance.takeGroup", save({ a: "present" }, { groupId: "math" }));
      await queue.call("attendance.take", { ...save({ a: "present" }), date: "2026-12-10" });
      await queue.call("attendance.take", {
        ...absent,
        entries: [{ studentId: "a", status: "present", byDefault: true }],
      });
      queue.setOwner("teacher-2");
      await queue.call("attendance.take", save({ a: "present" }));
      queue.setOwner("teacher-1");
      expect(queue.pending()).toHaveLength(6);
      expect(queue.pending()[0]?.input).toEqual(absent);
      expect(queue.pending()[2]?.input).toEqual(save({ a: "absent" }, { groupId: "chess" }));
    });

    it("isn't brought back by a save that is refused in flight, or was before", async () => {
      let answer: () => Promise<unknown> = offline;
      const queue = owned({ storage: memory(), send: () => answer() });
      await queue.call("attendance.take", save({ a: "absent", b: "absent", c: "absent" }));
      let refuse: (error: Error) => void = () => {};
      answer = () => new Promise((_, reject) => (refuse = reject));
      const flushing = queue.flush();
      await Promise.resolve();
      await queue.call("attendance.take", save({ a: "present" }));
      answer = offline;
      refuse(answered(403));
      await flushing;
      expect(queue.refused()[0]?.change.input).toEqual(save({ b: "absent", c: "absent" }));
      await queue.call("attendance.take", save({ b: "present" }));
      expect(queue.refused()[0]?.change.input).toEqual(save({ c: "absent" }));
    });

    it("counts a first send that a trimmed resend overtook as saved, not failed", async () => {
      const reused = Object.assign(answered(422), { code: "IDEMPOTENCY_KEY_REUSED" });
      const queue = owned({ storage: memory(), send: () => Promise.reject(reused) });
      expect(await queue.call("attendance.take", save({ a: "absent" }))).toBeUndefined();
      await queue.flush();
      expect([queue.pending(), queue.refused()]).toEqual([[], []]);
      // Any other 422 is a refusal.
      const refused = owned({ storage: memory(), send: () => Promise.reject(answered(422)) });
      await expect(refused.call("attendance.take", save({ a: "absent" }))).rejects.toThrow("422");
    });

    it("asks which marks of a save that did arrive differ now, and never calls that save refused", async () => {
      const seen = (list: string[]) => ({
        ...save({}),
        entries: [{ studentId: "a", status: "absent", seen: list }],
      });
      const reused = Object.assign(answered(422), { code: "IDEMPOTENCY_KEY_REUSED" });
      const inputs: unknown[] = [];
      let second = () => offline();
      const queue = owned({
        storage: memory(),
        send: ({ input }) => {
          inputs.push(input);
          return inputs.length % 2 ? Promise.reject(reused) : second();
        },
      });
      await queue.call("attendance.take", seen(["present"]));
      inputs.length = 0;
      await queue.flush();
      expect(inputs).toEqual([seen(["present"]), seen([])]);
      expect(queue.pending()).toHaveLength(1); // Not answered: asked again later.
      second = () => Promise.reject(answered(403));
      await queue.flush();
      expect([queue.pending(), queue.refused()]).toEqual([[], []]);
    });

    it("isn't sent from a queue that an older version stored with both saves", async () => {
      const storage = memory();
      const byDefault = { studentId: "c", status: "present", byDefault: true };
      const first = save({ a: "absent", b: "absent" });
      const stored = (key: string, input: object, path = "attendance.take") => ({
        key,
        path,
        personId: "teacher-1",
        input,
      });
      storage.setItem(
        QUEUE_KEY,
        JSON.stringify([
          stored("1", { ...first, entries: [...first.entries, byDefault] }),
          stored("2", { text: "hello" }, "messaging.send"),
          stored("3", save({ a: "present" })),
        ]),
      );
      storage.setItem(
        REFUSED_KEY,
        JSON.stringify([
          { change: stored("0", save({ a: "absent", d: "absent" })), kind: "server" },
        ]),
      );
      const sent: [string, unknown][] = [];
      const queue = owned({ storage, send: async (c) => void sent.push([c.key, c.input]) });
      await queue.flush();
      expect(sent).toEqual([
        ["1", { ...first, entries: [{ studentId: "b", status: "absent" }, byDefault] }],
        ["2", { text: "hello" }],
        ["3", save({ a: "present" })],
      ]);
      expect(queue.refused()[0]?.change.input).toEqual(save({ d: "absent" }));
    });

    it("leaves storage even when that is too full for the correction", async () => {
      const storage = memory();
      let room = Infinity;
      const full: Storage = {
        ...storage,
        setItem: (k, v) => {
          if (v.length > room) throw new DOMException("full", "QuotaExceededError");
          storage.setItem(k, v);
        },
      };
      const sent: unknown[] = [];
      let online = false;
      const make = () =>
        owned({
          storage: full,
          send: (item) => (online ? Promise.resolve(void sent.push(item.input)) : offline()),
        });
      const queue = make();
      await queue.call("attendance.take", save({ a: "absent", b: "absent" }));
      expect(queue.kept()).toBe(true);
      room = storage.getItem(QUEUE_KEY)!.length;
      await queue.call("attendance.take", save({ a: "present" }));
      expect([queue.pending().length, queue.kept()]).toEqual([2, false]);
      // A second correction, made while the first is only in memory, leaves storage too.
      await queue.call("attendance.take", save({ b: "present" }));
      await queue.flush(); // Still offline.
      online = true;
      // The page was closed and opened again: no absence comes back.
      await make().flush();
      expect(sent).toEqual([save({})]);
      // Had it stayed open, both corrections would go out, and storage is used again after.
      await queue.flush();
      expect(sent.slice(1)).toEqual([save({}), save({ a: "present" }), save({ b: "present" })]);
      expect([queue.pending(), queue.kept(), storage.getItem(QUEUE_KEY)]).toEqual([[], true, null]);
    });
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
    const refreshed: unknown[] = [];
    const make = () =>
      owned({
        storage,
        send: () => answer(),
        onSent: async (changes) => void refreshed.push(changes.map((c) => c.input)),
      });
    const queue = make();
    await queue.call("attendance.take", "a");
    await queue.call("messaging.send", "b");
    answer = () => Promise.reject(answered(403));
    await queue.flush();
    expect(queue.pending()).toEqual([]);
    // Screens showed them as saved (issue 452): they refresh to the server's copy.
    expect(refreshed).toEqual([["a", "b"]]);
    const reloaded = make();
    // Not an oRPC error, so no code to read; errors.test.ts in the contract covers the kinds.
    expect(reloaded.refused().map((r) => [r.change.input, r.kind])).toEqual([
      ["a", "unknown"],
      ["b", "unknown"],
    ]);
    const [first, second] = reloaded.refused();
    reloaded.dismissRefused([first?.change.key ?? ""]);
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
    // The browser's storage event.
    b.storageChanged({ key: QUEUE_KEY, oldValue: null, newValue: storage.getItem(QUEUE_KEY) });
    b.storageChanged({ key: "something-else", oldValue: null, newValue: null });
    expect(seen).toEqual([1]);
  });

  it("refreshes before it stops showing this person's attendance that another tab took out", () => {
    const events: unknown[] = [];
    const queue = owned({
      storage: memory(),
      send: offline,
      onSent: async (changes) => void events.push(changes.map((c) => c.key)),
    });
    queue.subscribe(() => events.push("notified"));
    const change = (key: string, path: string, personId = "teacher-1") => ({
      key,
      path,
      personId,
      input: {},
    });
    const kept = change("kept", "attendance.take");
    const all = [
      change("section", "attendance.take"),
      change("group", "attendance.takeGroup"),
      change("score", "gradebook.setResult"),
      change("other", "attendance.take", "teacher-2"),
      kept,
    ];
    const [oldValue, newValue] = [JSON.stringify(all), JSON.stringify([kept])];
    queue.storageChanged({ key: QUEUE_KEY, oldValue, newValue });
    // Added, not taken out.
    queue.storageChanged({ key: QUEUE_KEY, oldValue: newValue, newValue: oldValue });
    expect(events).toEqual([["section", "group"], "notified", "notified"]);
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
