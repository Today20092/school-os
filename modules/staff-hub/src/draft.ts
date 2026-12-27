import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  hubAddress,
  hubSend,
  newRequestId,
  type HubAddress,
  type HubTarget,
  type PersonId,
} from "@school-os/contract";
import { deviceStorage, draftKeys, readDraft, saveDraft } from "@school-os/ui/lib/drafts";
import { z } from "zod";

const Draft = hubSend.omit({ target: true, senderId: true }).extend({
  body: z.string().max(8000),
  title: z.string().max(120),
  audience: z.string(),
});
type Draft = z.infer<typeof Draft>;
const blank = (audience: string): Draft => ({
  body: "",
  files: [],
  mentions: [],
  everyone: false,
  silent: false,
  poll: null,
  scheduledAt: null,
  quote: null,
  title: "",
  clientId: newRequestId(),
  audience,
});
export function draftKey(target: HubAddress): string {
  switch (target.kind) {
    case "channel":
      return "hub:channel:" + target.channelId;
    case "direct":
      return "hub:direct:" + JSON.stringify(target.recipients.toSorted());
    case "topic":
      return "hub:topic:" + target.topicId;
    default:
      return target satisfies never;
  }
}
/** Send only the original's identity and revision. A selection is part of a private draft. */
export function draftAddress(
  target: HubAddress,
  quote: Draft["quote"],
  replyClientId?: string,
): HubAddress {
  if (target.kind !== "topic" || !quote) return hubAddress.parse(target);
  const { messageId, sourceEditedAt } = quote;
  return {
    kind: "topic",
    topicId: target.topicId,
    source: { messageId, sourceEditedAt },
    replyClientId,
  };
}
export function savedAddresses() {
  const storage = deviceStorage();
  return draftKeys(storage, "hub:").flatMap((key) => {
    const [, kind, ...rest] = key.split(":");
    const id = rest.join(":");
    try {
      const parsed = hubAddress.safeParse(
        kind === "direct"
          ? { kind, recipients: JSON.parse(id) }
          : kind === "topic"
            ? { kind, topicId: id }
            : { kind, channelId: id },
      );
      if (parsed.success) {
        const address = parsed.data;
        if (address.kind !== "topic") return [address];
        const text = readDraft(storage, key);
        return [
          text && text.includes('"messageId"')
            ? draftAddress(address, decode(text, "").quote)
            : address,
        ];
      }
    } catch {
      /* Remove an invalid or truncated browser key. */
    }
    saveDraft(storage, key, "");
    return [];
  });
}
export function forgetDraft(target: HubAddress) {
  saveDraft(deviceStorage(), draftKey(target), "");
}

// This switch follows the same account and sign-out boundary as drafts. Keep the flag outside
// the hub: address namespace so it never becomes a recipient in a draft-access check.
const privateKey = "staff-session-only";
export const sessionOnly = () => readDraft(deviceStorage(), privateKey) === "1";
const storageEvent = "staff-hub-storage";
function subscribe(listener: (event: Event) => void) {
  window.addEventListener(storageEvent, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(storageEvent, listener);
    window.removeEventListener("storage", listener);
  };
}
export const useSessionOnly = () => useSyncExternalStore(subscribe, sessionOnly);
export function setSessionOnly(active: boolean) {
  const storage = deviceStorage();
  saveDraft(storage, privateKey, active ? "1" : "");
  if (sessionOnly() !== active) return false;
  if (active) savedAddresses().forEach(forgetDraft);
  window.dispatchEvent(new Event(storageEvent));
  return !active || !savedAddresses().length;
}
const decode = (value: string, audience: string): Draft => {
  if (value) {
    try {
      const parsed = Draft.safeParse(JSON.parse(value));
      if (parsed.success) return parsed.data;
    } catch {
      /* Ignore damaged browser storage. */
    }
  }
  return blank(audience);
};
export function discardReply(topicId: string) {
  saveDraft(deviceStorage(), "hub:topic:" + topicId, "");
}

/** A reply may have changed while the access check was in flight. Only remove
 * the stale quote, and never reuse a pending send's ID for the new draft. */
export function dropDraftQuote(address: HubAddress) {
  if (address.kind !== "topic" || !address.source) return;
  const key = draftKey(address);
  const storage = deviceStorage();
  const current = decode(readDraft(storage, key), "");
  if (
    current.quote?.messageId !== address.source.messageId ||
    current.quote.sourceEditedAt !== address.source.sourceEditedAt
  )
    return;
  const next = { ...current, quote: null, clientId: newRequestId() };
  saveDraft(storage, key, encode(next));
  window.dispatchEvent(new CustomEvent(storageEvent, { detail: current.clientId }));
}

/** A draft on its way to someone else, and where it is still stored. */
export type Moved = { draft: Draft; from: { key: string; clientId: string } };
type Readers = { ids: PersonId[]; canPublish: boolean };
/** Keep what was typed. Drop only what the new readers can't take: a quote from another conversation,
 * and alerts for people who won't see it. A poll keeps its voters, because an empty list means everyone:
 * the composer asks the writer to choose again. */
export function readdressed(draft: Draft, audience: string, readers: Readers): Draft {
  const reads = (id: PersonId) => readers.ids.includes(id);
  return {
    ...draft,
    audience,
    quote: null,
    mentions: draft.mentions.filter(reads),
    everyone: draft.everyone && readers.canPublish,
    clientId: newRequestId(),
  };
}
/** The place it came from may hold something newer, written in another tab. */
function forgetMoved({ key, clientId }: Moved["from"]) {
  const storage = deviceStorage();
  if (decode(readDraft(storage, key), "").clientId === clientId) saveDraft(storage, key, "");
}

function encode(next: Draft) {
  return next.body ||
    next.title ||
    next.quote ||
    next.files.length ||
    next.poll ||
    next.mentions.length ||
    next.everyone ||
    next.scheduledAt
    ? JSON.stringify(next)
    : "";
}

/** An accepted send can outlive its composer, including a retry after a reload.
 * A teacher may already have started the next reply at that address. */
export function finishStaffDraft(input: unknown, savedKey?: string) {
  const parsed = hubSend.safeParse(input);
  if (!parsed.success) return;
  const { target, clientId } = parsed.data;
  const key = savedKey ?? draftKey(target);
  const storage = deviceStorage();
  const value = readDraft(storage, key);
  if (value && decode(value, "").clientId === clientId) saveDraft(storage, key, "");
  window.dispatchEvent(new CustomEvent(storageEvent, { detail: clientId }));
}

/** Mount once for a particular destination. Compare with the last save before writing in case
 * another tab is also editing. Keep the original audience until a change is confirmed. */
export function useComposerDraft(
  target: HubTarget,
  readers: Readers,
  requestedTopic?: string,
  moved?: Moved,
) {
  const temporary = useSessionOnly();
  const audience = target.kind === "direct" ? "" : target.audience;
  // A merge can leave two drafts for one conversation. Keep each at its own
  // address until sent. Only a link resolved by history can reopen the old one.
  const [key] = useState(() => {
    if (
      !temporary &&
      requestedTopic &&
      target.kind === "topic" &&
      requestedTopic !== target.topicId
    ) {
      const old = draftKey({ kind: "topic", topicId: requestedTopic });
      if (readDraft(deviceStorage(), old)) return old;
    }
    return draftKey(target);
  });
  const [reviewed, review] = useState<string>();
  const merged = target.kind === "topic" && draftKey(target) !== key && reviewed !== target.topicId;
  const [initial] = useState(() => (temporary ? "" : readDraft(deviceStorage(), key)));
  const arrives = !!moved && moved.from.key !== key;
  const [from, arrive] = useState(arrives ? moved.from : undefined);
  // Something else is saved here: an older draft, or one changed in another tab on the way back.
  // The writer picks one, and neither is lost before that.
  const [clash] = useState(
    !!moved && !!initial && (arrives || decode(initial, "").clientId !== moved.from.clientId),
  );
  const written = useRef(clash ? "" : initial);
  const [draft, set] = useState(() =>
    arrives
      ? readdressed(moved.draft, audience, readers)
      : (moved?.draft ?? decode(initial, audience)),
  );
  const latest = useRef(draft);
  const [arrived] = useState(draft.clientId);
  const [conflict, flag] = useState(clash);
  const [volatile, warn] = useState(false);
  const restore = useCallback(() => {
    written.current = sessionOnly() ? "" : readDraft(deviceStorage(), key);
    latest.current = decode(written.current, audience);
    set(latest.current);
    flag(false);
    warn(false);
  }, [key, audience]);
  useEffect(
    () =>
      subscribe((event) => {
        if (event instanceof CustomEvent && event.detail === latest.current.clientId) {
          restore();
          return;
        }
        if (sessionOnly()) {
          written.current = "";
          flag(false);
          warn(false);
          return;
        }
        flag(written.current !== readDraft(deviceStorage(), key));
      }),
    [key, restore],
  );
  function save(next: Draft, force = false) {
    latest.current = next;
    set(next);
    if (sessionOnly()) return;
    const storage = deviceStorage();
    if (!force && written.current !== readDraft(storage, key)) {
      flag(true);
      return;
    }
    const text = encode(next);
    saveDraft(storage, key, text);
    written.current = readDraft(storage, key);
    warn(text !== written.current);
    flag(false);
    if (from && text === written.current) {
      forgetMoved(from);
      arrive(undefined);
    }
  }
  const settle = useEffectEvent(() => {
    if (moved && !conflict) save(latest.current);
  });
  useEffect(() => settle(), []);
  const change = (update: Partial<Draft> | ((v: Draft) => Partial<Draft>)) => {
    const current = latest.current;
    save({
      ...current,
      ...(typeof update === "function" ? update(current) : update),
      clientId: newRequestId(),
    });
  };
  const choose = (local: boolean) => {
    if (local) save(latest.current, true);
    else {
      arrive(undefined);
      restore();
    }
  };
  return {
    draft,
    key,
    merged,
    change,
    conflict,
    /** The other draft was already here, not written in another tab. */
    waiting: conflict && !!from,
    choose,
    /** What was typed, to take to someone else. Nothing typed leaves the next draft alone. */
    carry: (): Moved | undefined => {
      if (!encode(draft)) return undefined;
      // It never settled here, so it goes on as it came: still right for the place that has it.
      if (from && moved)
        return draft.clientId === arrived
          ? moved
          : { draft: { ...draft, audience: moved.draft.audience }, from };
      return { draft, from: { key, clientId: draft.clientId } };
    },
    volatile,
    temporary,
    changed: merged || draft.audience !== audience,
    confirm: () => {
      if (target.kind === "topic") review(target.topicId);
      change({ audience });
    },
  };
}
