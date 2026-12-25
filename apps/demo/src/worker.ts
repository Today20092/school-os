// The demo's server: apps/server on PostgreSQL (PGlite), in a worker of the visitor's own browser.
// One tab runs it. Other tabs pass their calls to that one, and one of them takes over when it closes.
import data from "../.data/data.json";
import postgresUrl from "../.data/postgres.bin?url";
import postgresFilesUrl from "../.data/postgres-files.bin?url";
import schoolUrl from "../.data/school.bin?url";
import { DEMO_START, moveClock } from "./clock.ts";
import type { Answer, Call, FromWorker, ToWorker } from "./protocol.ts";
import { keepCookies } from "./server/cookies.ts";
import { installNodeGlobals } from "./server/globals.ts";
import { forget, load, save } from "./storage.ts";

/** The latest time of day a saved school opens at, so every visit opens on the demo's day. */
const LATEST_START = DEMO_START + 3 * 60 * 60 * 1000;

type BetweenTabs =
  | { kind: "hello" }
  | { kind: "serving"; clockOffset: number }
  | { kind: "call"; call: Call }
  | { kind: "answer"; answer: Answer }
  | { kind: "startOver" }
  | { kind: "reload" };

const tabs = new BroadcastChannel("school-os-demo");
const tellTabs = (message: BetweenTabs) => tabs.postMessage(message);
const tellPage = (message: FromWorker) => globalThis.postMessage(message);

/** This tab's calls still without an answer, sent again if another tab takes over the server. */
const waiting = new Map<string, Call>();
type Serving = {
  clockOffset: number;
  answer: (call: Call) => Promise<void>;
};
let serving: Serving | undefined;
/** The demo couldn't start in this tab, so no other tab would answer for it. */
let failed = false;
/** The saved school is being deleted, so nothing may save it again. */
let over = false;

function startOver() {
  over = true;
  void forget()
    .catch(() => {})
    .then(() => {
      tellTabs({ kind: "reload" });
      tellPage({ kind: "reload" });
    });
}

function deliver(answer: Answer) {
  if (waiting.delete(answer.id)) tellPage({ kind: "answer", answer });
  else tellTabs({ kind: "answer", answer });
}

globalThis.addEventListener("message", ({ data: message }: MessageEvent<ToWorker>) => {
  switch (message.kind) {
    case "call":
      waiting.set(message.call.id, message.call);
      if (serving) void serving.answer(message.call);
      else tellTabs(message);
      return;
    case "startOver":
      if (serving || failed) startOver();
      else tellTabs(message);
      return;
  }
});

tabs.addEventListener("message", ({ data: message }: MessageEvent<BetweenTabs>) => {
  switch (message.kind) {
    case "hello":
      if (serving) tellTabs({ kind: "serving", clockOffset: serving.clockOffset });
      return;
    case "serving":
      tellPage({ kind: "ready", clockOffset: message.clockOffset });
      for (const call of waiting.values()) tellTabs({ kind: "call", call });
      return;
    case "call":
      void serving?.answer(message.call);
      return;
    case "answer":
      if (waiting.delete(message.answer.id)) tellPage(message);
      return;
    case "startOver":
      if (serving) startOver();
      return;
    case "reload":
      tellPage(message);
      return;
  }
});

/** Downloads the gzipped files, telling the page how far it is. */
async function download(urls: string[]) {
  let received = 0;
  return Promise.all(
    urls.map(async (url) => {
      const response = await fetch(url);
      if (!response.ok || !response.body) throw new Error(`Download failed (${response.status}).`);
      const counted = response.body.pipeThrough(
        new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
          transform(chunk, out) {
            received += chunk.length;
            tellPage({
              kind: "progress",
              percent: Math.min(100, Math.round((100 * received) / data.total)),
            });
            out.enqueue(chunk);
          },
        }),
      );
      return new Response(counted.pipeThrough(new DecompressionStream("gzip"))).blob();
    }),
  );
}

async function serve(): Promise<Serving> {
  const saved = await load();
  const [postgres, postgresFiles, fresh] = await download([
    postgresUrl,
    postgresFilesUrl,
    ...(saved ? [] : [schoolUrl]),
  ]);
  const school = saved ? new Blob([saved.school]) : fresh;
  if (!postgres || !postgresFiles || !school) throw new Error("The demo's files are missing.");

  // The clock picks up where the visitor left, so what they did does not lie in the future.
  const clockOffset = Math.min(saved?.now ?? DEMO_START, LATEST_START) - Date.now();
  moveClock(clockOffset);
  installNodeGlobals();
  const { cookies } = keepCookies(saved?.cookies ?? []);
  const { startServer } = await import("./server/start.ts");
  const server = await startServer({
    school,
    postgres: await postgres.arrayBuffer(),
    postgresFiles,
  });

  let position: string | undefined;
  const keep = async () => {
    const taken = await server.snapshot(position);
    if (!taken || over) return;
    ({ position } = taken);
    await save({ school: await taken.file.arrayBuffer(), cookies: cookies(), now: Date.now() });
  };
  let saving = Promise.resolve();
  let next: Promise<void> | undefined;
  /** Saves what has changed. Calls that end during one save share the next. */
  const kept = () => {
    next ??= saving.then(() => {
      next = undefined;
      // A save that fails must not stop the next one; the demo goes on.
      return (saving = keep().catch(() => {}));
    });
    return next;
  };

  // A call can arrive twice: when it was sent, and again when this tab said it is serving.
  const seen = new Set<string>();
  return {
    clockOffset,
    async answer(call) {
      if (seen.has(call.id)) return;
      seen.add(call.id);
      const answer = await server.answer(call);
      // A refresh must keep successful writes. An error must reach the page even if the
      // database connection it was waiting for is still held and the snapshot has to wait too.
      const persisted = kept();
      if (answer.status < 500) await persisted;
      deliver(answer);
    },
  };
}

tellTabs({ kind: "hello" });
// Held for as long as this tab is open, so only one tab ever writes the saved school.
void navigator.locks.request("school-os-demo", async () => {
  try {
    serving = await serve();
  } catch {
    failed = true;
    tellPage({ kind: "failed" });
    return;
  }
  tellPage({ kind: "ready", clockOffset: serving.clockOffset });
  tellTabs({ kind: "serving", clockOffset: serving.clockOffset });
  for (const call of waiting.values()) void serving.answer(call);
  await new Promise(() => {});
});
