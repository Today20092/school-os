// DB's own offline outbox in a page, on real IndexedDB and Web Locks. outbox.mjs drives it.
import { createCollection, localOnlyCollectionOptions } from "@tanstack/react-db";
import { startOfflineExecutor } from "@tanstack/offline-transactions";

type Score = { id: string; score: number };
const pending = createCollection(
  localOnlyCollectionOptions<Score, string>({ id: "pending", getKey: (s) => s.id }),
);
const executor = startOfflineExecutor({
  collections: { pending },
  jitter: false,
  mutationFns: {
    setResult: async ({ transaction, idempotencyKey }) => {
      for (const m of transaction.mutations) {
        const res = await fetch("/save", {
          method: "POST",
          headers: { "idempotency-key": idempotencyKey },
          body: JSON.stringify(m.modified),
        });
        if (!res.ok) throw new Error(`status ${res.status}`);
      }
    },
  },
});
const stored = () =>
  new Promise<string[]>((resolve, reject) => {
    const open = indexedDB.open("offline-transactions");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const names = [...open.result.objectStoreNames];
      if (!names[0]) return resolve([]);
      const all = open.result.transaction(names[0]).objectStore(names[0]).getAll();
      all.onsuccess = () => {
        open.result.close();
        resolve(all.result.map((row: unknown) => JSON.stringify(row)));
      };
    };
  });
Object.assign(window, {
  outbox: {
    ready: () => executor.waitForInit(),
    keeps: () => executor.isOfflineEnabled,
    type: (row: Score) => {
      const tx = executor.createOfflineTransaction({
        mutationFnName: "setResult",
        autoCommit: false,
      });
      tx.mutate(() => void pending.insert(row));
      tx.commit().catch(() => undefined);
    },
    shown: () => [...pending.keys()],
    clear: () => executor.clearOutbox(),
    stored,
    databases: async () => (await indexedDB.databases()).map((d) => d.name),
  },
});
