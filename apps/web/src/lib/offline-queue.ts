// Changes made without a connection wait here, in browser storage, until it returns (ADR 0003). Each
// carries an idempotency key, so a resend after a lost answer never saves twice, and the person who
// made it, so on a shared device one person's changes are never sent as another's.
//
// Storage is the source of truth, read afresh on every change, so two open tabs add to one queue
// instead of overwriting each other, and only one tab at a time sends it (`lock`).
import { errorKind, ErrorKind, newRequestId } from "@school-os/contract";
import { z } from "zod";

export type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;
/** localStorage, reached on each call: when it is blocked even reaching it throws, and the queue copes. */
export const browserStorage: Storage = {
  getItem: (key) => localStorage.getItem(key),
  setItem: (key, value) => localStorage.setItem(key, value),
  removeItem: (key) => localStorage.removeItem(key),
};

const QueuedChange = z.object({
  key: z.string(),
  path: z.string(),
  input: z.unknown(),
  personId: z.string(),
});
export type QueuedChange = z.infer<typeof QueuedChange>;
const RefusedChange = z.object({ change: QueuedChange, kind: ErrorKind });
/** A queued change the server refused on resend, with why, for a message in the reader's language. */
export type RefusedChange = z.infer<typeof RefusedChange>;

export const QUEUE_KEY = "school-os:queue";
export const REFUSED_KEY = "school-os:refused";

const statusOf = (error: unknown) =>
  typeof error === "object" && error !== null && "status" in error ? error.status : undefined;

/** The server turned the change away because the session ended: keep it for when they sign in again. */
const isUnauthorized = (error: unknown) => statusOf(error) === 401;

/**
 * Keep the change and try again later, unless the server definitely refused it. fetch rejects with a
 * TypeError when the request never arrived, and a timed-out request rejects with a DOMException; 409
 * (the first send is still being saved), 408, 425, 429 and 5xx (a deploy, an outage) all pass. 401
 * is not "offline": the person must sign in again (see `isUnauthorized`). Any other 4xx, such as
 * 400 or 403, means resending can never work.
 */
function worthRetrying(error: unknown, path: string) {
  const status = statusOf(error);
  // Staff Hub handles replays inside its own transaction. A 409 here means that the
  // audience changed, so it needs human review before another send.
  if (status === 409 && path === "staffHub.send") return false;
  if (typeof status !== "number") return true;
  return status >= 500 || [408, 409, 425, 429].includes(status) || status < 400;
}

/** An attendance save, as far as telling whose marks it holds in which register. */
const RegisterSave = z.looseObject({
  sectionId: z.string().optional(),
  groupId: z.string().optional(),
  date: z.string(),
  entries: z.array(
    z.looseObject({
      studentId: z.string(),
      byDefault: z.literal(true).optional(),
      seen: z.array(z.string()).optional(),
    }),
  ),
});
export const isRegister = (path: string) =>
  path === "attendance.take" || path === "attendance.takeGroup";

/**
 * `earlier` without the marks that `later` corrects in the same register, so an absence corrected
 * before it was sent never tells the family (issue 907). The correction stays a save of its own and
 * `earlier` keeps its key: if it did arrive and only its answer was lost, the server refuses the
 * changed resend (`alreadySaved`) and the correction still follows.
 */
function withoutCorrected(earlier: QueuedChange, later: QueuedChange): QueuedChange {
  if (!isRegister(later.path) || earlier.path !== later.path || earlier.personId !== later.personId)
    return earlier;
  const from = RegisterSave.safeParse(earlier.input).data;
  const to = RegisterSave.safeParse(later.input).data;
  if (!from || !to || from.date !== to.date) return earlier;
  if (from.sectionId !== to.sectionId || from.groupId !== to.groupId) return earlier;
  // A default never replaces a mark, so it corrects nothing.
  const corrected = new Set(to.entries.flatMap((e) => (e.byDefault ? [] : [e.studentId])));
  const entries = from.entries.filter((e) => !corrected.has(e.studentId));
  return entries.length === from.entries.length
    ? earlier
    : { ...earlier, input: { ...from, entries } };
}

/** `change` with only the entries `keep` picks; undefined when none is left, or it isn't a register. */
function onlyEntries(
  change: QueuedChange,
  keep: (e: { studentId: string }) => boolean,
): QueuedChange | undefined {
  const input = isRegister(change.path) ? RegisterSave.safeParse(change.input).data : undefined;
  const entries = input?.entries.filter(keep) ?? [];
  return entries.length ? { ...change, input: { ...input, entries } } : undefined;
}
/** A register's answer when someone's newer mark stayed for these students (the contract's `Taken`). */
const Changed = z.object({ changed: z.array(z.string()).optional() });

/** The server has this key with other marks: the save arrived before `withoutCorrected` changed it. */
const alreadySaved = (error: unknown, path: string) =>
  isRegister(path) &&
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === "IDEMPOTENCY_KEY_REUSED";

/** Runs `run` once no other tab is sending, so two tabs never send the same change at once. */
export type Lock = (run: () => Promise<void>) => Promise<void>;
const browserLock: Lock = async (run) => {
  if (typeof navigator === "undefined" || !navigator.locks) {
    await run();
    return;
  }
  // Waits its turn rather than skipping: the tab holding the lock may be about to give up offline.
  await navigator.locks.request("school-os:queue-flush", run);
};

/**
 * A list kept in storage under `key`. Reads parse it once per stored value, so the same array comes
 * back until it changes (useSyncExternalStore needs that). Corrupt data reads as empty, and if
 * storage is blocked or full the list lives in memory for this tab instead of throwing. Storage then
 * still gets each change that fits, so a reload never brings back an item sent or corrected since.
 */
function storedList<T>(storage: Storage, key: string, schema: z.ZodType<T>) {
  let memory: readonly T[] | undefined; // Set while storage lacks part of the list.
  let lastRaw: string | null | undefined;
  let last: readonly T[] = [];
  const parse = (raw: string | null): readonly T[] => {
    let parsed: unknown = [];
    try {
      parsed = JSON.parse(raw ?? "[]");
    } catch {
      // Corrupt: start empty rather than stop the app from starting.
    }
    const list = z.array(z.unknown()).catch([]).parse(parsed);
    return list.flatMap((item) => {
      const result = schema.safeParse(item);
      return result.success ? [result.data] : [];
    });
  };
  const stored = (): readonly T[] => {
    let current: string | null = null;
    try {
      current = storage.getItem(key);
    } catch {
      // Blocked: nothing is stored.
    }
    if (current === lastRaw) return last;
    lastRaw = current;
    last = parse(current);
    return last;
  };
  const get = () => memory ?? stored();
  /** In memory `change` runs on both copies, so it must give the same result each time. */
  const update = (change: (list: readonly T[]) => readonly T[]) => {
    const next = change(get());
    const before = stored();
    const toStore = change(before);
    try {
      const text = JSON.stringify(toStore);
      if (text === JSON.stringify(before)) {
        // Nothing to write.
      } else if (toStore.length) storage.setItem(key, text);
      else storage.removeItem(key);
      if (memory) memory = next;
    } catch {
      memory = next;
    }
    // Everything unstored has gone: back to storage, which other tabs share.
    if (memory?.length === 0) memory = undefined;
  };
  return { get, stored, parse, update };
}

export function createOfflineQueue(options: {
  storage: Storage;
  send: (change: QueuedChange) => Promise<unknown>;
  /**
   * Once per flush that saved or refused changes, before saved ones leave the queue, and when
   * another tab took attendance out of it: refresh what screens show.
   */
  onSent?: ((changes: readonly QueuedChange[]) => Promise<unknown>) | undefined;
  lock?: Lock | undefined;
}) {
  const { storage, send, onSent, lock = browserLock } = options;
  const queue = storedList(storage, QUEUE_KEY, QueuedChange);
  const refusals = storedList(storage, REFUSED_KEY, RefusedChange);
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  // Who is signed in, from the server. Until it is known nothing is queued; others' changes wait for
  // them to sign in again.
  let owner: string | undefined;
  const ownedBy = <T>(list: readonly T[], personOf: (item: T) => string) => {
    const mine = list.filter((item) => personOf(item) === owner);
    return mine.length === list.length ? list : mine;
  };
  // Memoised on the stored arrays and owner, so screens get the same array until something changes.
  const memo = <T>(read: () => readonly T[], personOf: (item: T) => string) => {
    let from: readonly T[] | undefined;
    let fromOwner: string | undefined;
    let result: readonly T[] = [];
    return () => {
      const list = read();
      if (list !== from || owner !== fromOwner) {
        from = list;
        fromOwner = owner;
        result = owner === undefined ? [] : ownedBy(list, personOf);
      }
      return result;
    };
  };
  const mine = memo(queue.get, (c) => c.personId);
  const mineRefused = memo(refusals.get, (r) => r.change.personId);
  const drop = (key: string) => {
    queue.update((list) => list.filter((c) => c.key !== key));
    notify();
  };
  const refuse = (change: QueuedChange, error: unknown) => {
    // Revocation invalidates quotes, filenames and the body too. Keep only the failure notice.
    const inaccessible =
      change.path === "staffHub.send" && (statusOf(error) === 403 || statusOf(error) === 404);
    refusals.update((list) => [
      ...list,
      { change: inaccessible ? { ...change, input: null } : change, kind: errorKind(error) },
    ]);
  };

  /**
   * For a register save that arrived though its answer was lost: asks which of its marks are someone
   * else's now. Having `seen` nothing, it replaces no mark, so a correction made since stays. Marks
   * sent without `seen` always replace, so they aren't asked about.
   */
  const marksDifferingNow = async (change: QueuedChange) => {
    const input = RegisterSave.safeParse(change.input).data;
    const entries = input?.entries.flatMap((e) => (e.seen ? [{ ...e, seen: [] }] : []));
    if (!entries?.length) return undefined;
    try {
      return await send({ ...change, key: newRequestId(), input: { ...input, entries } });
    } catch (error) {
      if (worthRetrying(error, change.path) || isUnauthorized(error)) throw error;
      return undefined; // Only the question was refused: the marks are in.
    }
  };

  /** Tells the person which of their marks are someone else's now; the rest of the save is in. */
  const reportChanged = (change: QueuedChange, answer: unknown) => {
    const ids = new Set(Changed.safeParse(answer).data?.changed);
    // As it is now: a mark may have been corrected in flight.
    const current = mine().find((c) => c.key === change.key) ?? change;
    const left = onlyEntries(current, (e) => ids.has(e.studentId));
    // Sent again after the page closed too early, it gets the same answer: one notice is enough.
    if (left && !refusals.get().some((r) => r.change.key === left.key))
      refusals.update((list) => [...list, { change: left, kind: "recordChanged" }]);
  };

  /**
   * Takes corrected marks out of what waits here, each list oldest first: marks corrected by a later
   * save, or by `newer`, which isn't in the queue yet. A refused save can be sent again, so it loses
   * them too.
   */
  const dropCorrected = (...newer: QueuedChange[]) => {
    queue.update((list) =>
      list.map((c, i) => [...list.slice(i + 1), ...newer].reduce(withoutCorrected, c)),
    );
    refusals.update((list) =>
      list.flatMap((r, i) => {
        const change = [...list.slice(i + 1).map((l) => l.change), ...queue.get(), ...newer].reduce(
          withoutCorrected,
          r.change,
        );
        // Every mark in it has been made again, so there is nothing left to say.
        return change === r.change || onlyEntries(change, () => true) ? [{ ...r, change }] : [];
      }),
    );
  };

  const sendAll = async () => {
    // An older version of the app may have stored an absence and its correction side by side.
    dropCorrected();
    // Saved changes stay queued until one refresh after the whole flush, so screens never show the
    // server's value without them, and 30 queued scores mean one refresh, not 30 (issue 528).
    const saved = new Set<string>();
    const sent: QueuedChange[] = [];
    const next = () => mine().find((c) => !saved.has(c.key));
    try {
      // Reads the queue afresh each time, so a change added during the flush (here or in another
      // tab) is sent too.
      for (let change = next(); change; change = next()) {
        try {
          const answer = await send(change).catch((error: unknown) => {
            if (!alreadySaved(error, change.path)) throw error;
            return marksDifferingNow(change);
          });
          reportChanged(change, answer);
          saved.add(change.key);
          sent.push(change);
        } catch (error) {
          if (worthRetrying(error, change.path) || isUnauthorized(error)) return;
          // The screen said it was saved, so the refusal must not vanish silently, and screens
          // that showed it as saved refresh to the server's copy (issue 452).
          // A logout, cancellation or access check may have removed the payload in flight.
          const current = mine().find((item) => item.key === change.key);
          if (!current) continue;
          refuse(current, error); // As it is now: a mark may have been corrected in flight.
          drop(change.key);
          sent.push(change);
        }
      }
    } finally {
      if (sent.length) {
        await onSent?.(sent).catch(() => undefined);
        queue.update((list) => list.filter((c) => !saved.has(c.key)));
        notify();
      }
    }
  };
  let flushing: Promise<void> | undefined;
  let again: Promise<void> | undefined;
  // A flush asked for while one runs (the connection came back as the last attempt failed) runs once
  // more after it, instead of sharing a result that may have given up. `.finally` runs after the
  // assignment, even when there is nothing to send and sendAll ends at once.
  const flush = (): Promise<void> => {
    if (flushing) {
      return (again ??= flushing.then(() => {
        again = undefined;
        return flush();
      }));
    }
    return (flushing = lock(sendAll).finally(() => {
      flushing = undefined;
    }));
  };

  return {
    /**
     * Sends a change now. If it can't be saved yet it stays queued and resolves to undefined; a
     * definite refusal from the server still rejects, and so does an ended session (the change stays
     * queued for when that person signs in again).
     */
    async call(path: string, input: unknown): Promise<unknown> {
      // Nobody known yet to keep it for: send it, and let a failure show.
      if (owner === undefined) return send({ key: newRequestId(), path, input, personId: "" });
      const change: QueuedChange = { key: newRequestId(), path, input, personId: owner };
      const waiting = mine().length > 0;
      // The corrected mark goes first, by itself: full storage may have no room for the correction.
      dropCorrected(change);
      queue.update((list) => [...list, change]);
      notify();
      // Keep order: a change made behind unsent ones waits its turn.
      if (waiting) return void flush();
      try {
        const result = await send(change);
        drop(change.key);
        return result;
      } catch (error) {
        if (isUnauthorized(error)) throw error;
        // Already saved: another flush sent it first, without a mark corrected meanwhile.
        if (worthRetrying(error, path) || alreadySaved(error, path)) return undefined;
        drop(change.key);
        throw error;
      }
    },
    flush,
    // Cancel future attempts only. A request already accepted by the school cannot be recalled.
    cancel(key: string) {
      if (mine().some((c) => c.key === key)) drop(key);
    },
    /** Check one page of destinations at a time. Re-read the keys after the check in case
     * another tab sent a reply, and write each list once for the entire page. */
    retained(path: string) {
      const person = owner;
      const current = () =>
        [...mine(), ...mineRefused().map((r) => r.change)].filter(
          (c) => c.path === path && c.input !== null,
        );
      return {
        items: current(),
        clear(outcomes: ReadonlyMap<string, "sent" | "revoked">) {
          if (!outcomes.size || owner !== person) return;
          const affected = current().filter((c) => outcomes.has(c.key));
          if (!affected.length) return;
          const keys = new Set(affected.map((c) => c.key));
          const keep = (c: QueuedChange) =>
            c.personId !== person || c.path !== path || !keys.has(c.key);
          refusals.update((list) => [
            ...list.filter((r) => keep(r.change)),
            ...affected
              .filter((c) => outcomes.get(c.key) === "revoked")
              .map((c) => ({ change: { ...c, input: null }, kind: "forbidden" as const })),
          ]);
          queue.update((list) => list.filter(keep));
          notify();
        },
      };
    },
    /** Sets who is signed in; only their changes are sent or shown. Flush to send them. */
    setOwner(personId: string) {
      if (personId === owner) return;
      owner = personId;
      notify();
    },
    /** The signed-in person's unsent changes, oldest first. The same array until it changes. */
    pending: (): readonly QueuedChange[] => mine(),
    /** Whether every unsent change is in storage; one that isn't is lost when this page closes. */
    kept: () => mine().every((c) => queue.stored().some((s) => s.key === c.key)),
    /** The signed-in person's changes the server refused on resend. The same array until it changes. */
    refused: (): readonly RefusedChange[] => mineRefused(),
    /** Dismiss only the notices the current person saw, including a group of cleared replies. */
    dismissRefused(keys: readonly string[]) {
      const selected = new Set(keys);
      refusals.update((list) =>
        list.filter((r) => r.change.personId !== owner || !selected.has(r.change.key)),
      );
      notify();
    },
    /** Queues a refused change again under a new key (the server may remember the old one's refusal). */
    retryRefused(key: string) {
      const refusal = mineRefused().find((r) => r.change.key === key);
      if (!refusal || refusal.change.input === null) return;
      refusals.update((list) => list.filter((r) => r.change.key !== key));
      const resend = { ...refusal.change, key: newRequestId() };
      queue.update((list) => [...list, resend]);
      notify();
      void flush();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Another tab changed storage: show its changes here too. */
    storageChanged({
      key,
      oldValue,
      newValue,
    }: Pick<StorageEvent, "key" | "oldValue" | "newValue">) {
      if (key === QUEUE_KEY) {
        const left = new Set(queue.parse(newValue).map((c) => c.key));
        // Sent or refused there: only the server knows which, so registers here reload (PR 922).
        // That starts before screens hear the marks no longer wait, or their rows would go blank.
        const gone = queue
          .parse(oldValue)
          .filter((c) => c.personId === owner && isRegister(c.path) && !left.has(c.key));
        if (gone.length) void onSent?.(gone).catch(() => undefined);
      }
      if (key === null || key === QUEUE_KEY || key === REFUSED_KEY) notify();
    },
    /** Signing out wipes the signed-in person's unsent and refused changes from the device; others' stay. */
    clear() {
      queue.update((list) => list.filter((c) => c.personId !== owner));
      refusals.update((list) => list.filter((r) => r.change.personId !== owner));
      owner = undefined;
      notify();
    },
  };
}

export type OfflineQueue = ReturnType<typeof createOfflineQueue>;
