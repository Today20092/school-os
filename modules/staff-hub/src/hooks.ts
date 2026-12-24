import {
  skipToken,
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
  type Query,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { z } from "zod";
import {
  errorKind,
  hubSend,
  PersonId,
  usesStaffHub,
  type ApiClient,
  type HubAction,
  type HubAddress,
  type HubFilter,
  type HubHistory,
  type HubMessage,
  type HubSend,
  type HubStateChange,
  type HubTarget,
  type HubTopic,
} from "@school-os/contract";
import {
  refresh,
  useApi,
  useFiles,
  useOutbox,
  useRetainedChanges,
  type QueryScope,
} from "@school-os/contract/react";
import {
  draftAddress,
  dropDraftQuote,
  finishStaffDraft,
  forgetDraft,
  savedAddresses,
  sessionOnly,
  setSessionOnly,
  useSessionOnly,
} from "./draft.ts";

const liveReads = [
  "staffHub.directory",
  "staffHub.front",
  "staffHub.inbox",
  "staffHub.activity",
  "staffHub.history",
  "staffHub.resolutions",
  "staffHub.destinations",
  "staffHub.scheduled",
  "staffHub.reports",
] as const;
/** Everything a message or topic write can change. The directory changes only with
 * people, channels, preferences or policy, so a message never reloads it. */
const viewReads = liveReads.filter((scope) => scope !== "staffHub.directory");

type Hub = ReturnType<typeof useApi>["staffHub"];
type Read<K extends keyof ApiClient["staffHub"]> = Awaited<ReturnType<ApiClient["staffHub"][K]>>;
type HistoryData = Read<"history">;
type InboxData = Read<"inbox">;
type ActivityData = Read<"activity">;

/** One cancellable wait per signed-in tab, including when a different module is open.
 * Only the version crosses the wait. Each affected view loads its own authorized page. */
type Update = Extract<Read<"pulse">, { kind: "updated" }>;
export { useSetEnterToSend } from "@school-os/contract/react";

/** Who is signed in. The shell has loaded it before any screen renders. */
export function useMe() {
  const api = useApi();
  return useSuspenseQuery(api.core.me.queryOptions()).data;
}

export const ReadingTopic = createContext<(topicId: string | undefined) => void>(() => undefined);
export const StaffStatus = createContext<Update | undefined>(undefined);

/* The event stream carries versions, scopes and who is typing. Never message text. */
const StreamStatus = z.object({
  kind: z.literal("updated"),
  version: z.string(),
  enabled: z.boolean(),
  unread: z.int(),
  alerts: z.int(),
  reminders: z.int(),
  latest: z
    .object({
      seq: z.int(),
      messageId: z.string(),
      topicId: z.string(),
      kind: z.enum(["mention", "group", "reply", "direct", "follow"]),
    })
    .nullable(),
  reminder: z.object({ at: z.string(), messageId: z.string(), topicId: z.string() }).nullable(),
}) satisfies z.ZodType<Update>;
const StreamChange = z.object({
  scope: z.enum(["topic", "personal", "directory", "policy", "report"]),
  topicId: z.string().nullish(),
  channelId: z.string().nullish(),
  structural: z.boolean().nullish(),
  actorId: z.string().nullish(),
});
const StreamTyping = z.object({ topicId: z.string(), people: z.array(PersonId) });
function parseEvent<T>(schema: z.ZodType<T>, event: Event): T | undefined {
  if (!(event instanceof MessageEvent) || typeof event.data !== "string") return undefined;
  try {
    const parsed = schema.safeParse(JSON.parse(event.data));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
const streamUrl = (watch: string | undefined) =>
  watch ? `/staff-hub/events?watch=${encodeURIComponent(watch)}` : "/staff-hub/events";
const canStream = () => typeof EventSource === "function";

/* Who is typing lives outside React Query, so a typing change re-renders one line, not the page. */
const NOBODY: PersonId[] = [];
const typing = {
  open: false,
  topics: new Map<string, PersonId[]>(),
  listeners: new Set<() => void>(),
};
function setTyping(update: () => void) {
  update();
  typing.listeners.forEach((listener) => listener());
}
function subscribeTyping(listener: () => void) {
  typing.listeners.add(listener);
  return () => {
    typing.listeners.delete(listener);
  };
}
/** People typing in a topic, from the event stream. Without a stream, the history page's list. */
export function useTopicTyping(topicId: string | undefined, fallback: PersonId[]): PersonId[] {
  const live = useSyncExternalStore(subscribeTyping, () =>
    typing.open ? (topicId && typing.topics.get(topicId)) || NOBODY : undefined,
  );
  return live ?? fallback;
}

/** This tab's own personal changes (read, pin, follow, mute) are already on screen. */
const ownWrites = new Map<string, number>();
const ownRecently = (topicId: string) => Date.now() - (ownWrites.get(topicId) ?? 0) < 3000;

/**
 * What a live change may load again: not a load that failed with nothing to show. Starting it again
 * clears its error, so in a busy school "Try again" would keep turning back into "loading". A refusal
 * is asked again, so what comes back when access does still appears. Reconnecting the live stream
 * reloads failed ones too, all but the staff directory; the polling fallback doesn't.
 */
const worthReloading = ({ state }: Query) =>
  state.status !== "error" || state.data !== undefined || refused(state.error);

function refreshHistory(client: QueryClient, hub: Hub, topicId: string | null | undefined) {
  for (const [queryKey, data] of client.getQueriesData<HistoryData>({
    queryKey: hub.history.key(),
  }))
    if (!topicId || !data || data.topic.id === topicId)
      void client.invalidateQueries({ queryKey, exact: true, predicate: worthReloading });
}

/** Recheck destination and source IDs. No draft text, filenames or quotes leave the device. */
async function checkDrafts(
  api: Hub,
  signal: AbortSignal,
  retained?: ReturnType<typeof useRetainedChanges>,
) {
  const local: { address: HubAddress; queuedKey?: string }[] = savedAddresses().map((address) => ({
    address,
  }));
  const queue = retained?.("staffHub.send");
  const invalid = new Map<string, "revoked">();
  for (const { input, key } of queue?.items ?? []) {
    const parsed = hubSend.safeParse(input);
    if (!parsed.success) {
      invalid.set(key, "revoked");
      continue;
    }
    const { target, quote, clientId } = parsed.data;
    local.push({ address: draftAddress(target, quote, clientId), queuedKey: key });
  }
  queue?.clear(invalid);
  const pages = Array.from({ length: Math.ceil(local.length / 250) }, (_, i) =>
    local.slice(i * 250, (i + 1) * 250),
  );
  const results = await Promise.all(
    pages.map(async (page) => {
      const addresses = page.map((item) => item.address);
      const rows = await api.destinations.call({ addresses }, { signal });
      signal.throwIfAborted();
      const visible = new Map(rows.map((r) => [r.index, r]));
      const outcomes = new Map<string, "sent" | "revoked">();
      const accessible = page.flatMap(({ address, queuedKey }, index) => {
        const row = visible.get(index);
        if (queuedKey !== undefined) {
          if (!row || row.quoteChanged)
            outcomes.set(queuedKey, row?.replySent ? "sent" : "revoked");
        } else if (!row) forgetDraft(address);
        else if (row.quoteChanged) dropDraftQuote(address);
        return row ? [{ ...row, address }] : [];
      });
      queue?.clear(outcomes);
      return accessible;
    }),
  );
  return results.flat();
}
/** Unsaved drafts have no entry for the background storage check. */
export function useTemporaryQuoteChanged(target: HubTarget, quote: HubSend["quote"]) {
  const api = useApi().staffHub;
  const address = quote && draftAddress(target, quote);
  return useQuery({
    queryKey: [...api.destinations.key(), "temporary", address],
    enabled: !!address,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      if (!address) return false;
      const [row] = await api.destinations.call({ addresses: [address] }, { signal });
      return !row || !!row.quoteChanged;
    },
  }).data;
}
export function useDraftList() {
  const api = useApi().staffHub;
  return useQuery({
    queryKey: [...api.destinations.key(), "drafts"],
    gcTime: 0,
    queryFn: ({ signal }) => checkDrafts(api, signal),
  });
}

export function useLocalSaving() {
  const retained = useRetainedChanges();
  const temporary = useSessionOnly();
  const apply = (active: boolean) => {
    if (active && retained?.("staffHub.send")?.items.length) return "finishOutbox";
    return setSessionOnly(active) ? null : "cannotChangeStorage";
  };
  return { temporary, apply };
}

type Stream = { status?: Update; down: boolean; revoked: boolean };
const quiet: Stream = { down: false, revoked: false };
const retryLater = () => 5000 + Math.random() * 5000;

/** Server-sent events in a browser; the long-poll where EventSource is missing or the stream is refused. */
export function useStaffLive(enabled: boolean, watch: string | undefined) {
  const root = useApi();
  // root.staffHub is a new object on each read: an effect keyed on it would reopen the stream.
  const api = useMemo(() => root.staffHub, [root]);
  const retained = useRetainedChanges();
  const client = useQueryClient();
  const previous = useRef<Update | undefined>(undefined);
  const [streaming, setStreaming] = useState(canStream);
  const [stream, setStream] = useState<Stream>(quiet);
  const [checks, recheck] = useState(0);
  // Signing out forgets a refusal, so the next person starts on a fresh stream.
  const [wasEnabled, track] = useState(enabled);
  if (wasEnabled !== enabled) {
    track(enabled);
    if (!enabled) {
      setStream(quiet);
      setStreaming(canStream());
    }
  }
  const polling = enabled && !streaming;
  const pulse = useQuery<Update | null>({
    queryKey: [...api.pulse.key(), "live", watch],
    enabled: polling,
    // Polling has its own clock. An import or an offline save refreshing every
    // screen must never wait for this long poll to return.
    staleTime: "static",
    gcTime: 0,
    retry: false,
    placeholderData: (old) => old,
    refetchIntervalInBackground: true,
    // The server holds each call open until something changes, so ask again at once.
    refetchInterval: (q) => (q.state.status === "error" ? 10000 : 50),
    queryFn: async ({ signal }) => {
      const last = previous.current;
      const result = await api.pulse.call(
        { after: last?.version ?? "", wait: !!last, watch },
        { signal },
      );
      signal.throwIfAborted();
      setStream((s) => (s.revoked ? { ...s, revoked: false } : s));
      if (result.kind === "idle") {
        if (result.typing && watch) refreshHistory(client, api, watch);
        return last ?? null;
      }
      previous.current = result;
      if (last && last.version !== result.version) {
        client.removeQueries({ queryKey: api.key(), type: "inactive" });
        void refresh(client, liveReads, worthReloading);
      }
      return result;
    },
  });

  useEffect(() => {
    if (!enabled || !streaming) return undefined;
    const controller = new AbortController();
    const { signal } = controller;
    let source: EventSource | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let badge: ReturnType<typeof setTimeout> | undefined;
    let opened = false;
    let failures = 0;
    const apply = (next: Update) => {
      const last = previous.current;
      previous.current = next;
      // A prefetched page must not outlive a change it has not seen.
      if (last && last.version !== next.version)
        client.removeQueries({ queryKey: api.key(), type: "inactive" });
      setStream((s) => ({ ...s, status: next }));
    };
    const close = () => {
      source?.close();
      source = undefined;
      setTyping(() => {
        typing.open = false;
        typing.topics.clear();
      });
    };
    const later = (ms: number) => {
      clearTimeout(retry);
      retry = setTimeout(connect, ms);
    };
    const revoke = () => {
      clearTimeout(retry);
      close();
      previous.current = undefined;
      setStream({ down: false, revoked: true });
      // The long-poll keeps asking every ten seconds, as before, and lifts this once access returns.
      setStreaming(false);
    };
    const refreshBadge = (delay: number) => {
      clearTimeout(badge);
      badge = setTimeout(() => {
        api.pulse
          .call({ after: previous.current?.version ?? "", wait: false, watch }, { signal })
          .then(
            (result) => {
              if (result.kind === "updated" && !signal.aborted) apply(result);
            },
            () => undefined,
          );
      }, delay);
    };
    const onChange = (event: Event) => {
      const change = parseEvent(StreamChange, event);
      if (!change) return;
      const { scope, topicId, structural } = change;
      switch (scope) {
        case "personal":
          client.removeQueries({ queryKey: api.key(), type: "inactive" });
          void refresh(
            client,
            ["staffHub.front", "staffHub.inbox", "staffHub.scheduled"],
            worthReloading,
          );
          if (topicId && topicId === watch && !ownRecently(topicId))
            refreshHistory(client, api, topicId);
          refreshBadge(0);
          break;
        case "topic": {
          client.removeQueries({ queryKey: api.key(), type: "inactive" });
          void refresh(
            client,
            ["staffHub.front", "staffHub.inbox", "staffHub.activity"],
            worthReloading,
          );
          // A merge or split names the topic that remains: every open history may have moved.
          refreshHistory(client, api, structural ? null : topicId);
          if (structural) void refresh(client, ["staffHub.resolutions"], worthReloading);
          const me = client.getQueryData(root.core.me.queryKey())?.person.id;
          // Spread everyone else's badge check so one post does not hit the server all at once.
          refreshBadge(me && change.actorId === me ? 0 : 30 + Math.random() * 60);
          break;
        }
        case "report":
          void refresh(
            client,
            structural
              ? ["staffHub.reports", "staffHub.history", "staffHub.front", "staffHub.inbox"]
              : ["staffHub.reports"],
            worthReloading,
          );
          break;
        case "directory":
        case "policy":
          client.removeQueries({ queryKey: api.key(), type: "inactive" });
          void refresh(client, liveReads, worthReloading);
          break;
      }
      if (structural || scope === "directory" || scope === "policy") recheck((n) => n + 1);
    };
    const onTyping = (event: Event) => {
      const next = parseEvent(StreamTyping, event);
      if (!next) return;
      setTyping(() => {
        if (next.people.length) typing.topics.set(next.topicId, next.people);
        else typing.topics.delete(next.topicId);
      });
    };
    const onError = () => {
      // The browser reconnects by itself only after a network error. Any HTTP refusal
      // (401, 403, a proxy's 502 or an app page) closes the stream for good.
      const refused = source?.readyState === EventSource.CLOSED;
      close();
      setStream((s) => (s.down ? s : { ...s, down: true }));
      if (!refused) {
        later(retryLater());
        return;
      }
      failures += 1;
      // One call says why: signed out, removed from the hub, or a stream this server does not offer.
      api.pulse.call({ after: "", wait: false, watch }, { signal }).then(
        (result) => {
          if (signal.aborted) return;
          if (result.kind === "updated") apply(result);
          if (!opened && failures >= 2) setStreaming(false);
          else later(Math.min(1000 * 2 ** (failures - 1), 10000));
        },
        (error: unknown) => {
          if (signal.aborted) return;
          const kind = errorKind(error);
          if (kind === "forbidden") revoke();
          // A 401 signs the tab out through the API client. Nothing here asks again.
          else if (kind !== "unauthorized") later(retryLater());
        },
      );
    };
    function connect() {
      clearTimeout(retry);
      if (signal.aborted || source) return;
      const events = new EventSource(streamUrl(watch));
      source = events;
      events.addEventListener("open", () => {
        failures = 0;
        if (opened) {
          // Changes made while the stream was down were never announced.
          client.removeQueries({ queryKey: api.key(), type: "inactive" });
          void refresh(client, viewReads);
          recheck((n) => n + 1);
        }
        opened = true;
        setTyping(() => {
          typing.open = true;
        });
        setStream((s) => (s.down ? { ...s, down: false } : s));
      });
      events.addEventListener("status", (event) => {
        const next = parseEvent(StreamStatus, event);
        if (next) apply(next);
      });
      events.addEventListener("change", onChange);
      events.addEventListener("typing", onTyping);
      events.addEventListener("revoked", revoke);
      events.addEventListener("error", onError);
    }
    const online = () => {
      if (!source) connect();
    };
    window.addEventListener("online", online);
    connect();
    return () => {
      controller.abort();
      clearTimeout(retry);
      clearTimeout(badge);
      window.removeEventListener("online", online);
      close();
    };
  }, [enabled, streaming, watch, api, root, client]);

  const pulseRevoked = polling && pulse.isError && errorKind(pulse.error) === "forbidden";
  const revoked = enabled && (stream.revoked || pulseRevoked);
  const status =
    enabled && !revoked ? (streaming ? stream.status : (pulse.data ?? stream.status)) : undefined;
  const switchedOff = status?.enabled === false;
  const live = !!status;
  // The long-poll checks drafts on each update, the stream on connect and on structural changes.
  const round = streaming ? checks : pulse.data;
  useEffect(() => {
    if (revoked || !enabled || switchedOff) {
      savedAddresses().forEach(forgetDraft);
      const queue = retained?.("staffHub.send");
      queue?.clear(new Map(queue.items.map(({ key }) => [key, "revoked"])));
      return undefined;
    }
    if (!live || round === undefined) return undefined;
    if (!savedAddresses().length && !retained?.("staffHub.send")?.items.length) return undefined;
    const controller = new AbortController();
    // Offline or aborted checks never clear a draft. The next update rechecks access.
    void checkDrafts(api, controller.signal, retained).catch(() => undefined);
    return () => controller.abort();
  }, [round, live, switchedOff, enabled, revoked, api, retained]);
  useEffect(() => {
    if (!revoked && !enabled) previous.current = undefined;
    if (!revoked) return;
    previous.current = undefined;
    client.removeQueries({ queryKey: api.key(), type: "inactive" });
    void refresh(client, ["core.me", ...liveReads]);
  }, [revoked, enabled, client, api]);
  return {
    status,
    reconnecting:
      enabled && !revoked && (streaming ? stream.down : pulse.isError || pulse.isPaused),
  };
}

export function useDirectory() {
  const api = useApi();
  const me = useSuspenseQuery(api.core.me.queryOptions()).data;
  const staff = usesStaffHub(me.person);
  const directory = useQuery({
    ...api.staffHub.directory.queryOptions(),
    enabled: staff,
    staleTime: 0,
    gcTime: 0,
  });
  return { staff, directory };
}

/** Do not start a new network request for every keystroke. */
export function useSettledPhrase(text: string) {
  const [phrase, search] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => search(text), 100);
    return () => clearTimeout(timer);
  }, [text]);
  return phrase;
}
export function useInbox(input: HubFilter, enabled = true) {
  const api = useApi().staffHub;
  return useQuery({
    ...api.inbox.queryOptions({ input }),
    enabled,
    gcTime: 0,
    refetchInterval: (q) => q.state.data?.refreshAfter ?? false,
  });
}
export function useFront() {
  return useQuery({ ...useApi().staffHub.front.queryOptions(), gcTime: 0 });
}
export function useActivity(input: HubFilter, enabled = true) {
  const api = useApi().staffHub;
  return useQuery({
    ...api.activity.queryOptions({ input }),
    enabled,
    gcTime: 0,
    refetchInterval: (q) => q.state.data?.refreshAfter ?? false,
  });
}
export function useResolutions(topicId: string, before: number | undefined) {
  const api = useApi().staffHub;
  return useQuery({ ...api.resolutions.queryOptions({ input: { topicId, before } }), gcTime: 0 });
}
/* Replies this tab is sending. They stay out of the pages the school answers with, so no load, rollback
 * or failed reload can take one off the screen. In memory only, and signing out clears them. */
type WaitingReply = { row: HubMessage; received: boolean };
const waitingReplies = ["staffHub.waitingReplies"];
function changeWaiting(client: QueryClient, edit: (replies: WaitingReply[]) => WaitingReply[]) {
  client.setQueryData<WaitingReply[]>(waitingReplies, (replies = []) => edit(replies));
}
const hasCopy = (data: HistoryData, row: HubMessage) =>
  data.messages.some((m) => m.clientId === row.clientId);
/** A page with the replies still waiting for their copy on it, after everything the school has. */
function withWaiting(data: HistoryData, replies: WaitingReply[] | undefined): HistoryData {
  const rows = replies?.filter(
    ({ row }) => row.topicId === data.topic.id && !data.newer && !hasCopy(data, row),
  );
  if (!rows?.length) return data;
  // Shares the last real number, so it is never sent as a read marker.
  const seq = data.messages.at(-1)?.seq ?? 0;
  return { ...data, messages: [...data.messages, ...rows.map(({ row }) => ({ ...row, seq }))] };
}
/** The message a first-unread page opened on. Later loads keep that page. */
function anchorOf(input: HubHistory, data: HistoryData) {
  if (!input.firstUnread || !data.newer || !data.focus) return undefined;
  return data.messages.find((item) => item.seq === data.focus)?.id;
}
export const refused = (error: unknown) => ["forbidden", "notFound"].includes(errorKind(error));
export function useHistory(input: HubHistory) {
  const api = useApi().staffHub;
  const client = useQueryClient();
  const queryKey = api.history.queryKey({ input });
  // While paging through a backlog keep the initial unread message as an anchor.
  // Advancing the read marker must not move the next query to a different page.
  const first = useRef<{ cursor: HubHistory; anchor: string } | null>(null);
  // A new change restarts the load, and TanStack's retry count with it. Count failures across
  // restarts, or a busy conversation never says that its reload fails (issue 998).
  const failed = useRef({ cursor: input, times: 0 });
  const retry = client.getDefaultOptions().queries?.retry;
  useEffect(
    () => () => {
      // A hover-loaded page keeps a short gcTime. Leaving the screen still drops it.
      setTimeout(() =>
        client.removeQueries({
          queryKey: api.history.queryKey({ input }),
          exact: true,
          type: "inactive",
        }),
      );
    },
    [client, api, input],
  );
  const waiting = useQuery<WaitingReply[]>({
    queryKey: waitingReplies,
    queryFn: skipToken,
  }).data;
  return useQuery<HistoryData>({
    queryKey,
    gcTime: 0,
    ...(typeof retry === "function" && {
      retry: (_: number, error: Error) => retry(failed.current.times - 1, error),
    }),
    select: useCallback((data: HistoryData) => withWaiting(data, waiting), [waiting]),
    // The stream announces typing. Only the long-poll needs the page to ask again.
    refetchInterval: (query) =>
      !typing.open && query.state.data?.typing.length
        ? Math.min(query.state.data.refreshAfter ?? 5000, 5000)
        : (query.state.data?.refreshAfter ?? false),
    queryFn: async ({ signal }) => {
      if (failed.current.cursor !== input) failed.current = { cursor: input, times: 0 };
      if (first.current?.cursor !== input) {
        // A hover may have loaded the first page already.
        const cached = client.getQueryData<HistoryData>(queryKey);
        const anchor = cached && anchorOf(input, cached);
        first.current = anchor ? { cursor: input, anchor } : null;
      }
      const anchor = first.current?.anchor;
      const received = client
        .getQueryData<WaitingReply[]>(waitingReplies)
        ?.flatMap(({ row, received: known }) => (known ? [row.id] : []));
      const data = await api.history
        .call(anchor ? { anchor } : input, { signal })
        .catch((error: unknown) => {
          // Forget a page the reader lost, so a later error can't bring it back.
          if (refused(error))
            client.getQueryCache().find({ queryKey })?.setState({ data: undefined });
          if (!signal.aborted) failed.current.times += 1;
          throw error;
        });
      failed.current.times = 0;
      const opened = !anchor && anchorOf(input, data);
      if (opened && !signal.aborted) first.current = { cursor: input, anchor: opened };
      // A page asked for after the receipt has the last word. Once it is on screen, stop waiting.
      if (!signal.aborted)
        setTimeout(() =>
          changeWaiting(client, (replies) =>
            replies.filter(
              ({ row }) =>
                row.topicId !== data.topic.id ||
                !(received?.includes(row.id) || hasCopy(data, row)),
            ),
          ),
        );
      return data;
    },
  });
}
/** Load a topic's first page while the pointer rests on it. Never on a shared device. */
export function usePrefetchTopic() {
  const api = useApi().staffHub;
  const client = useQueryClient();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return useMemo(() => {
    const load = (topicId: string) => {
      if (sessionOnly()) return;
      void client.prefetchQuery({
        ...api.history.queryOptions({ input: { topicId, firstUnread: true } }),
        staleTime: 4000,
        // Long enough to reach the screen. Each new version removes it sooner.
        gcTime: 5000,
      });
    };
    return {
      soon: (topicId: string) => {
        clearTimeout(timer.current);
        timer.current = setTimeout(() => load(topicId), 50);
      },
      now: (topicId: string) => {
        clearTimeout(timer.current);
        load(topicId);
      },
      cancel: () => clearTimeout(timer.current),
    };
  }, [api, client]);
}
export function useScheduled(after: { at: string; clientId: string } | undefined) {
  return useQuery({ ...useApi().staffHub.scheduled.queryOptions({ input: { after } }), gcTime: 0 });
}
export function useReports(
  before: { id: string; reportedAt: string; reviewed: boolean } | undefined,
) {
  return useQuery({ ...useApi().staffHub.reports.queryOptions({ input: { before } }), gcTime: 0 });
}
export function useUploads() {
  return useFiles();
}
export function usePending() {
  return useOutbox("staffHub.send").flatMap(({ input, retry, cancel }) => {
    const parsed = hubSend.safeParse(input);
    return parsed.success ? [{ send: parsed.data, retry, cancel }] : [];
  });
}

export function useRecords(enabled: boolean) {
  return useQuery({ ...useApi().core.sections.queryOptions({ input: {} }), enabled });
}

/* Optimistic changes patch the pages on screen at once, and the server's answer replaces them. */
type Snapshot = [QueryKey, unknown][];
function snapshot(client: QueryClient, keys: QueryKey[]): Snapshot {
  return keys.flatMap((queryKey) => client.getQueriesData({ queryKey }));
}
type Undo = { queryKey: QueryKey; before: object; after: object };
/** Each page an unconfirmed change made, with the page it was made from. */
const madeFrom = new WeakMap<object, object>();
function optimistic(client: QueryClient, keys: QueryKey[], patch: () => void): Undo[] {
  const old = keys.flatMap((queryKey) => client.getQueriesData<object>({ queryKey }));
  patch();
  return old.flatMap(([queryKey, before]) => {
    const after = client.getQueryData<object>(queryKey);
    if (!before || !after || before === after) return [];
    madeFrom.set(after, before);
    return [{ queryKey, before, after }];
  });
}
/** Take a failed change back, with any made on top of it, unless the school has answered with a newer page. */
function restore(client: QueryClient, saved: Undo[]) {
  for (const { queryKey, before, after } of saved) {
    const query = client.getQueryCache().find<object>({ queryKey });
    let page = query?.state.data;
    while (page && page !== after) page = madeFrom.get(page);
    // Not setQueryData: it stores a copy, which an earlier change could no longer recognise as its own.
    if (page) query?.setState({ data: before });
  }
}
/** Stop a load already on its way from overwriting the change. Pages still loading keep loading. */
const settle = (client: QueryClient, keys: QueryKey[]) =>
  Promise.all(
    keys.map((queryKey) =>
      client.cancelQueries({ queryKey, predicate: (q) => q.state.data !== undefined }),
    ),
  );
function patchMessage(
  client: QueryClient,
  api: Hub,
  id: string,
  edit: (m: HubMessage) => HubMessage,
) {
  client.setQueriesData<HistoryData>({ queryKey: api.history.key() }, (data) =>
    data?.messages.some((m) => m.id === id)
      ? { ...data, messages: data.messages.map((m) => (m.id === id ? edit(m) : m)) }
      : data,
  );
  client.setQueriesData<ActivityData>({ queryKey: api.activity.key() }, (data) =>
    data?.items.some((item) => item.message.id === id)
      ? {
          ...data,
          items: data.items.map((item) =>
            item.message.id === id ? { ...item, message: edit(item.message) } : item,
          ),
        }
      : data,
  );
}
function patchTopic(client: QueryClient, api: Hub, id: string, edit: (t: HubTopic) => HubTopic) {
  client.setQueriesData<HistoryData>({ queryKey: api.history.key() }, (data) =>
    data?.topic.id === id ? { ...data, topic: edit(data.topic) } : data,
  );
  client.setQueriesData<InboxData>({ queryKey: api.inbox.key() }, (data) =>
    data?.topics.some((t) => t.id === id)
      ? { ...data, topics: data.topics.map((t) => (t.id === id ? edit(t) : t)) }
      : data,
  );
}
function acted(m: HubMessage, action: HubAction, me: PersonId | undefined): HubMessage {
  switch (action.kind) {
    case "react": {
      const { emoji, active } = action;
      const current = m.reactions.find((r) => r.emoji === emoji);
      if ((current?.mine ?? false) === active) return m;
      const reactions = current
        ? m.reactions
            .map((r) =>
              r.emoji === emoji ? { ...r, count: r.count + (active ? 1 : -1), mine: active } : r,
            )
            .filter((r) => r.count > 0)
        : [...m.reactions, { emoji, count: 1, mine: true }];
      return { ...m, reactions };
    }
    case "save":
      return { ...m, saved: action.saved };
    case "pin":
      return { ...m, pinned: action.pinned };
    case "vote": {
      const poll = m.poll;
      if (!poll) return m;
      const chosen = action.choices;
      const tallies =
        poll.tallies &&
        poll.tallies.map((tally, i) => {
          const was = poll.mine.includes(i);
          const is = chosen.includes(i);
          if (was === is) return tally;
          return {
            total: tally.total + (is ? 1 : -1),
            voters:
              poll.anonymous || !me
                ? tally.voters
                : is
                  ? [...tally.voters, me]
                  : tally.voters.filter((id) => id !== me),
          };
        });
      return { ...m, poll: { ...poll, mine: chosen, tallies } };
    }
    case "remind":
    case "edit":
    case "delete":
    case "report":
    case "suggest":
    case "closePoll":
      return m;
    default:
      return action satisfies never;
  }
}
function stated(t: HubTopic, action: HubStateChange): HubTopic {
  switch (action.kind) {
    case "pin":
      return { ...t, personalPin: action.active };
    case "follow":
      return { ...t, following: action.active };
    case "mute":
      return { ...t, muted: action.active };
    case "read": {
      const readSeq = Math.max(t.readSeq, action.through);
      return { ...t, readSeq, unread: t.latest && readSeq >= t.latest.seq ? 0 : t.unread };
    }
    case "unread":
      return { ...t, unread: Math.max(t.unread, 1) };
    case "noReply":
    case "typing":
      return t;
    default:
      return action satisfies never;
  }
}
/** A reply shown in its conversation before the school confirms it. It has no actions yet. */
function pendingMessage(input: HubSend, topicId: string, data: HistoryData): HubMessage {
  const quoted = input.quote && data.messages.find((m) => m.id === input.quote?.messageId);
  return {
    id: "pending:" + input.clientId,
    clientId: input.clientId,
    seq: 0,
    topicId,
    authorId: input.senderId,
    body: input.body,
    sentAt: new Date().toISOString(),
    files: input.files,
    mentions: input.mentions,
    everyone: input.everyone,
    quote: input.quote && quoted ? { ...input.quote, authorId: quoted.authorId } : null,
    forwardedBy: null,
    originalId: null,
    editedAt: null,
    deleted: false,
    reactions: [],
    saved: false,
    reminder: null,
    pinned: false,
    poll: null,
    canReact: false,
    canEdit: false,
    canDelete: false,
  };
}

// A write refreshes the active views as soon as it returns, even if the event connection is down.
function useWrite(scopes: readonly QueryScope[] = viewReads) {
  const root = useApi();
  const api = root.staffHub;
  const client = useQueryClient();
  return {
    api,
    client,
    me: () => client.getQueryData(root.core.me.queryKey())?.person.id,
    onSuccess: () => {
      void refresh(client, scopes);
    },
  };
}
export function useSend(savedKey: string) {
  const { api, client } = useWrite();
  const history = api.history.key();
  const inbox = api.inbox.key();
  type Pending = { id: string; inbox: Snapshot } | undefined;
  // Put the old preview back only where nothing newer has replaced it.
  const resetPreview = (pending: Pending) => {
    for (const [key, old] of pending?.inbox ?? [])
      if (client.getQueryData<InboxData>(key)?.topics.some((t) => t.latest?.id === pending?.id))
        client.setQueryData(key, old);
  };
  const withdraw = (pending: Pending) => {
    changeWaiting(client, (replies) => replies.filter(({ row }) => row.id !== pending?.id));
    resetPreview(pending);
  };
  return useMutation(
    api.send.mutationOptions({
      onMutate: async (variables) => {
        const parsed = hubSend.safeParse(variables);
        if (!parsed.success) return undefined;
        const input = parsed.data;
        const { target } = input;
        // Offline, scheduled and poll sends wait in the outbox instead.
        if (target.kind !== "topic" || input.scheduledAt || input.poll || !navigator.onLine)
          return undefined;
        await settle(client, [inbox]);
        const saved = snapshot(client, [inbox]);
        const page = client
          .getQueriesData<HistoryData>({ queryKey: history })
          .find(([, data]) => data?.topic.id === target.topicId && !data.newer)?.[1];
        // A retry after a lost receipt: the school's copy is already on this page.
        if (!page || page.messages.some((m) => m.clientId === input.clientId)) return undefined;
        const latest = pendingMessage(input, target.topicId, page);
        changeWaiting(client, (replies) => [
          ...replies.filter(({ row }) => row.id !== latest.id),
          { row: latest, received: false },
        ]);
        optimistic(client, [history, inbox], () =>
          patchTopic(client, api, target.topicId, (t) => ({ ...t, latest })),
        );
        return { id: latest.id, inbox: saved };
      },
      onSuccess: (receipt, submitted, pending) => {
        finishStaffDraft(submitted, savedKey);
        // A queued send resolves without a receipt. It shows in the outbox, not the conversation.
        if (!receipt) withdraw(pending);
        changeWaiting(client, (replies) =>
          replies.map((reply) =>
            reply.row.id === pending?.id ? { ...reply, received: true } : reply,
          ),
        );
        void refresh(client, changedBySend).finally(() => resetPreview(pending));
      },
      onError: (error, _, pending) => {
        withdraw(pending);
        if (["conflict", "forbidden", "notFound", "topicMerged"].includes(errorKind(error)))
          void refresh(client, viewReads);
        // The optimistic preview may have held back a list that was loading.
        else if (pending) void refresh(client, changedBySend);
      },
    }),
  );
}
const sendInFlight = z.object({ clientId: z.string() });
/** Whether this reply still waits for the school's receipt. Until then nothing may call it sent. */
export function useSending(m: HubMessage) {
  const mutationKey = useApi().staffHub.send.mutationKey();
  const waiting = useMutationState({
    filters: {
      mutationKey,
      status: "pending",
      predicate: ({ state }) =>
        sendInFlight.safeParse(state.variables).data?.clientId === m.clientId,
    },
    select: () => true,
  });
  // The school's own copy is proof it arrived, even while a lost receipt is asked for again.
  return m.id.startsWith("pending:") && waiting.length > 0;
}
const changedBySend = [
  "staffHub.history",
  "staffHub.front",
  "staffHub.inbox",
  "staffHub.activity",
  "staffHub.scheduled",
] as const;
export function useOrganise() {
  // A topic promoted to a channel changes the directory.
  const { api, onSuccess } = useWrite(liveReads);
  return useMutation(api.organise.mutationOptions({ onSuccess }));
}
const instantActs = new Set<HubAction["kind"]>(["react", "save", "pin", "vote"]);
const messageViews = [
  "staffHub.history",
  "staffHub.front",
  "staffHub.inbox",
  "staffHub.activity",
] as const;
export function useAct() {
  const { api, client, me, onSuccess } = useWrite();
  const pages = [api.history.key(), api.activity.key()];
  return useMutation(
    api.act.mutationOptions({
      onMutate: async ({ messageId, action }) => {
        if (!instantActs.has(action.kind)) return undefined;
        await settle(client, pages);
        const viewer = me();
        return optimistic(client, pages, () =>
          patchMessage(client, api, messageId, (m) => acted(m, action, viewer)),
        );
      },
      onSuccess: (_, { action }) => {
        void refresh(client, instantActs.has(action.kind) ? messageViews : viewReads);
      },
      onError: (_, __, saved) => {
        if (!saved) return;
        restore(client, saved);
        onSuccess();
      },
    }),
  );
}
export function useForward() {
  const { api, onSuccess } = useWrite();
  return useMutation(api.forward.mutationOptions({ onSuccess }));
}
export function useTopicState() {
  const { api, client } = useWrite();
  const pages = [api.history.key(), api.inbox.key()];
  return useMutation(
    api.state.mutationOptions({
      onMutate: ({ topicId, action }) => {
        if (action.kind === "typing") return undefined;
        ownWrites.set(topicId, Date.now());
        // No cancel here: a read marker must never stop a page bringing in new messages.
        return optimistic(client, pages, () =>
          patchTopic(client, api, topicId, (t) => stated(t, action)),
        );
      },
      onSuccess: (_, { action }) => {
        if (action.kind === "typing") return;
        // A read marker is already on this page. Only the lists and badges move.
        const read = action.kind === "read";
        void refresh(
          client,
          read ? ["staffHub.front", "staffHub.inbox", "staffHub.activity"] : viewReads,
          // The page sends it by itself, so it is no more the person asking again than a live change.
          read ? worthReloading : undefined,
        );
      },
      onError: (_, { action }, saved) => {
        if (!saved) return;
        restore(client, saved);
        void refresh(client, viewReads, action.kind === "read" ? worthReloading : undefined);
      },
    }),
  );
}
export function usePreferences() {
  const { api, onSuccess } = useWrite(liveReads);
  return useMutation(api.preferences.mutationOptions({ onSuccess }));
}
export function usePolicy() {
  const { api, onSuccess } = useWrite(liveReads);
  return useMutation(api.policy.mutationOptions({ onSuccess }));
}
export function useChannel() {
  const { api, onSuccess } = useWrite(liveReads);
  return useMutation(api.channel.mutationOptions({ onSuccess }));
}
export function useInspect() {
  const { api } = useWrite();
  return useMutation(api.inspect.mutationOptions());
}
export function useReview() {
  const { api, onSuccess } = useWrite();
  return useMutation(api.review.mutationOptions({ onSuccess }));
}
export function useReschedule() {
  const { api, onSuccess } = useWrite();
  return useMutation(api.reschedule.mutationOptions({ onSuccess }));
}
