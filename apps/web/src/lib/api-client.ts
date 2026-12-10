// The web app's choice of API client (AGENTS.md: apps/web owns it). The only file in apps/web that
// imports oRPC; .oxlintrc.json allows it here.
import { createORPCClient, DynamicLink, ORPCError, type ClientLink } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ApiClient, Contract } from "@school-os/contract";
import { createOfflineQueue, type OfflineQueue, type Storage } from "./offline-queue.ts";

/** True when the server turned a call away because nobody is signed in. */
export const isSignedOut = (error: unknown) =>
  error instanceof ORPCError && error.code === "UNAUTHORIZED";

/** Every procedure's dotted path, such as "core.roster", so a typo in `served` fails `tsc`. */
export type ProcedurePath<T = Contract, P extends string = ""> = {
  [K in keyof T & string]: T[K] extends { "~orpc": unknown }
    ? `${P}${K}`
    : ProcedurePath<T[K], `${P}${K}.`>;
}[keyof T & string];

const child = (node: unknown, key: string): unknown =>
  (typeof node === "object" || typeof node === "function") && node !== null
    ? Reflect.get(node, key)
    : undefined;

/**
 * A client for the school-os server at `url` (its /rpc endpoint). Procedures named in `served` go to
 * the server; the rest go to `fallback` until their module moves over.
 */
export function createServerClient(options: {
  url: string;
  served: readonly ProcedurePath[];
  /** Answers procedures not `served`. Without it (production), every call goes to the server. */
  fallback?: ApiClient | undefined;
  /**
   * The View as person. Before a call, the client signs in as them with the server's development
   * picker (`/auth/dev/sign-in`, development servers only) whenever they change. Without it
   * (production), calls carry the session cookie from the sign-in screen.
   */
  getViewerId?: (() => string) | undefined;
  /** Where unsent changes wait (localStorage in the browser). */
  storage: Storage;
}): { client: ApiClient; queue: OfflineQueue } {
  const served = new Set<string>(options.served);
  const queueable = new Set<string>(QUEUEABLE);
  const rpc = new RPCLink<{ idempotencyKey?: string }>({
    url: options.url,
    headers: ({ context }) =>
      context.idempotencyKey ? { "idempotency-key": context.idempotencyKey } : {},
  });
  const signInUrl = new URL("/auth/dev/sign-in", options.url);
  let signedInAs: Promise<void> | undefined;
  let signedInId: string | undefined;
  const signIn = async (personId: string) => {
    const res = await fetch(signInUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ personId }),
    });
    if (!res.ok) throw new Error(`Couldn't sign in as ${personId} (${res.status}).`);
  };
  const signedInCall = async (
    path: readonly string[],
    input: unknown,
    callOptions: Parameters<typeof rpc.call>[2],
  ) => {
    const personId = options.getViewerId?.();
    if (personId && personId !== signedInId) {
      signedInId = personId;
      signedInAs = signIn(personId).catch((error: unknown) => {
        signedInId = undefined; // The next call tries again.
        throw error;
      });
    }
    // A failed sign-in fails the call instead of sending it as whoever was signed in before.
    await signedInAs;
    return rpc.call(path, input, callOptions);
  };
  const queue = createOfflineQueue({
    storage: options.storage,
    send: ({ key, path, input }) =>
      signedInCall(path.split("."), input, { context: { idempotencyKey: key } }),
  });
  const http: ClientLink<object> = {
    call: (path, input, callOptions) =>
      queueable.has(path.join("."))
        ? queue.call(path.join("."), input)
        : signedInCall(path, input, { ...callOptions, context: {} }),
  };
  const local: ClientLink<object> = {
    call: async (path, input, callOptions) => {
      const procedure = path.reduce<unknown>(child, options.fallback);
      if (typeof procedure !== "function") throw new Error(`No procedure ${path.join(".")}`);
      return Reflect.apply(procedure, undefined, [input, callOptions]) as unknown;
    },
  };
  const client: ApiClient = createORPCClient(
    new DynamicLink((_, path) => (!options.fallback || served.has(path.join(".")) ? http : local)),
  );
  return { client, queue };
}

/**
 * Changes that wait in the offline queue when the server can't be reached (ADR 0003). They take
 * effect once a procedure is also `served`. Keep its server handler safe to resend: the server
 * answers a resent Idempotency-Key from its saved result. A queued call resolves to undefined, so
 * add only procedures whose screens don't read the result; other forms keep their text with useDraft.
 */
export const QUEUEABLE: readonly ProcedurePath[] = [
  "core.setLanguage",
  "attendance.take",
  "gradebook.setResult",
  "assignments.grade",
  "messaging.send",
];
