import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ArrowDownIcon, ArrowLeftIcon, CheckCheckIcon, LockIcon, XIcon } from "lucide-react";
import {
  errorKind,
  MAX_FORWARDED_MESSAGES,
  type HubHistory,
  type HubMessage,
  type HubSend,
  type PersonId,
} from "@school-os/contract";
import { Button } from "@school-os/ui/components/button";
import { QueryError } from "@school-os/ui/components/query-error";
import { cn } from "@school-os/ui/lib/utils";
import { discardReply } from "../draft.ts";
import {
  ReadingTopic,
  refused,
  useHistory,
  type AtEnd,
  useTopicState,
  useTopicTyping,
} from "../hooks.ts";
import { Composer } from "./composer.tsx";
import { Forward, Message } from "./message.tsx";
import { Failure, Loading, useHub } from "./parts.tsx";
import { DecisionSources, TopicActions } from "./topic-actions.tsx";

export type Go = {
  open: (topicId: string, nextChannel?: string) => void;
  jump: (id: string, from?: string, passage?: string) => void;
  chat: (id: PersonId) => void;
};
/** Messages this close together, by one person, share one name and time. */
const GROUP_MS = 10 * 60_000;
type HistoryPage = NonNullable<ReturnType<typeof useHistory>["data"]>;
const noMessages: HubMessage[] = [];
type Props = Go & {
  topicId: string | undefined;
  messageId: string | undefined;
  passage: string | undefined;
  back: () => void;
  /** Lets the places list unfold the channel of a conversation opened from a link. */
  channelShown: (channelId: string | undefined) => void;
};

/** Where the address puts the reader. A load of the place before keeps its own `tailRef`. */
function arrive({ messageId, topicId }: Props): {
  place: string | undefined;
  cursor: HubHistory;
  tailRef: AtEnd;
} {
  return {
    place: messageId ?? topicId,
    cursor: messageId ? { anchor: messageId } : { topicId, firstUnread: true },
    tailRef: { current: true },
  };
}
const takeFocus = (el: HTMLElement | null) => el?.focus();

export function Conversation(props: Props) {
  const { t } = useHub();
  const { messageId, topicId } = props;
  const [{ place, cursor, tailRef }, navigate] = useState(() => arrive(props));
  /**
   * The last page that loaded stays while the next one of its conversation loads or fails, so the
   * unsent reply does too: on a shared device it is nowhere else (issue 997). `draft` is the topic the
   * reply is for. `hidden`: the next page was refused, so nothing shows until the school answers again.
   * `cursor`: where it last answered or refused.
   */
  const [shown, show] = useState<{
    data: HistoryPage;
    draft: string;
    hidden: boolean;
    cursor: HubHistory;
  } | null>(null);
  const query = useHistory(cursor, tailRef);
  const go = (next: HubHistory) => {
    tailRef.current = false;
    navigate({ place, tailRef, cursor: { ...next } });
  };
  const gone = query.error && refused(query.error);
  const { data } = query;
  if (place !== (messageId ?? topicId)) {
    navigate(arrive(props));
    // A linked message may be in this conversation; only its page can tell.
    if (!messageId && topicId !== shown?.draft) show(null);
  } else if (data && (data !== shown?.data || shown.hidden)) {
    const { id } = data.topic;
    const draft = messageId ? (shown?.data.topic.id === id ? shown.draft : id) : (topicId ?? id);
    show({ data, draft, hidden: false, cursor });
  } else if (!data && gone && shown && !(shown.hidden && shown.cursor === cursor)) {
    // One link that never opened can be refused by itself. Any other refusal means access is lost.
    const link = cursor.anchor && !shown.hidden && shown.cursor !== cursor;
    show(link ? { ...shown, hidden: true, cursor } : null);
  }
  // An unavailable message says nothing about a topic supplied alongside it
  // in the URL. The live destination check handles access loss for saved drafts.
  const draftTopic = cursor.anchor ? undefined : cursor.topicId;
  useEffect(() => {
    if (gone && draftTopic) discardReply(draftTopic);
  }, [gone, draftTopic]);
  return (
    <>
      {/* On a phone the app's bars are away, so Back is here from the start, loading or not. */}
      {(!shown || shown.hidden) && (
        <section className="flex min-w-0 flex-col items-start gap-3 p-5">
          <Button ref={shown ? takeFocus : undefined} variant="outline" onClick={props.back}>
            <ArrowLeftIcon className="rtl:rotate-180" aria-hidden />
            {t("back")}
          </Button>
          {!query.error ? (
            <div className="w-full">
              <Loading />
            </div>
          ) : gone ? (
            <p role="alert">{t("missing")}</p>
          ) : (
            <QueryError kind={errorKind(query.error)} onRetry={query.refetch} />
          )}
        </section>
      )}
      {shown && (
        <Discussion
          key={shown.draft}
          {...props}
          {...shown}
          loading={!data}
          loadError={query.error}
          reload={query.refetch}
          cursor={cursor}
          go={go}
          tailRef={tailRef}
        />
      )}
    </>
  );
}

/** Its own leaf: a typing change redraws this line, never the messages or the composer. */
function TypingIndicator({ topicId, fallback }: { topicId: string; fallback: PersonId[] }) {
  const { t, name } = useHub();
  const people = useTopicTyping(topicId, fallback);
  if (!people.length) return null;
  return (
    <output className="text-xs text-muted-foreground">
      {t("noteTyping", { people: people.map(name).join(" · ") })}
    </output>
  );
}

function Discussion({
  data,
  draft,
  hidden,
  loading,
  loadError,
  reload,
  cursor,
  go,
  tailRef,
  open,
  chat,
  back,
  jump,
  topicId,
  messageId,
  passage,
  channelShown,
}: Props & {
  data: HistoryPage;
  draft: string;
  hidden: boolean;
  /** `data` is the page before: its messages are away, and the rest stays. */
  loading: boolean;
  loadError: unknown;
  reload: () => unknown;
  cursor: HubHistory;
  go: (next: HubHistory) => void;
  tailRef: AtEnd;
}) {
  const { d, t, channels, channelName, dateOf, time, title, name } = useHub();
  const { topic: h, older, newer, focus, opened } = data;
  const messages = loading ? noMessages : data.messages;
  const reportReading = useContext(ReadingTopic);
  useEffect(() => {
    reportReading(h.id);
    return () => reportReading(undefined);
  }, [reportReading, h.id]);
  const c = h.channelId ? channels.get(h.channelId) : undefined;
  useEffect(() => channelShown(c?.id), [channelShown, c?.id]);
  const participants = h.participants.length ? h.participants : (c?.members ?? []);
  const pane = useRef<HTMLElement>(null);
  const paneHeight = useRef(0);
  const drawn = useRef<{ cursor: HubHistory; opened: number | undefined } | null>(null);
  const [atEnd, setAtEnd] = useState(true);
  const [quote, setQuote] = useState<HubSend["quote"]>(null);
  // A lock or live edit may have arrived with the click. Only hand the
  // composer a selection from the revision still on the page.
  const selection =
    quote &&
    messages.some(
      (m) => m.id === quote.messageId && !m.deleted && m.editedAt === quote.sourceEditedAt,
    )
      ? quote
      : null;
  const [editing, edit] = useState<string | null>(null);
  const [selected, pick] = useState<string[]>([]);
  const [forwarding, forward] = useState(false);
  const { mutate: mark, error: readError } = useTopicState();
  const place = messageId ?? topicId;
  const [{ firstUnread, ...page }, turn] = useState({ firstUnread: h.readSeq, loading, place });
  // Another page starts afresh. The header and the reply stay.
  if (page.loading !== loading || page.place !== place) {
    turn({ firstUnread: h.readSeq, loading, place });
    setAtEnd(true);
    edit(null);
    pick([]);
    forward(false);
  }
  // The pressed button often goes with its page, so the messages take the focus.
  const focusPane = useCallback(() => pane.current?.focus({ preventScroll: true }), [pane]);
  useEffect(() => (hidden ? focusPane : undefined), [hidden, focusPane]);
  const follow = useCallback<Go["jump"]>(
    (id, ...from) => {
      if (id !== messageId) focusPane();
      jump(id, ...from);
    },
    [jump, messageId, focusPane],
  );
  const here = useRef(cursor);
  useLayoutEffect(() => {
    here.current = cursor;
  }, [cursor]);
  const first = messages[0];
  const last = messages.at(-1);
  const unread = messages.find((row) => row.seq > firstUnread && row.authorId !== d.viewerId);
  const latest = () => {
    if (messageId) {
      open(draft);
      return;
    }
    if (cursor.before || cursor.after || cursor.day || (cursor.firstUnread && (newer || loading))) {
      go({ topicId: h.id });
      return;
    }
    // Its page is open already, but didn't load or no longer has the newest message.
    if (newer || loading) {
      tailRef.current = "latest";
      void reload();
      return;
    }
    const el = pane.current;
    if (el) el.scrollTop = el.scrollHeight;
  };

  useLayoutEffect(() => {
    const el = pane.current;
    if (!el || !messages.length) return;
    const waits = tailRef.current === "latest" && newer;
    if (drawn.current?.cursor !== cursor || drawn.current.opened !== opened) {
      const row = focus ? el.querySelector<HTMLElement>(`[data-seq="${focus}"]`) : null;
      if (row)
        el.scrollTop +=
          row.getBoundingClientRect().top - el.getBoundingClientRect().top - el.clientHeight / 4;
      else el.scrollTop = cursor.after && !opened ? 0 : el.scrollHeight;
      drawn.current = { cursor, opened };
    } else if (tailRef.current && !newer) el.scrollTop = el.scrollHeight;
    if (!waits) tailRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    // Every message, not only the last: a reaction makes an earlier one taller, and following it later
    // would move the buttons under a finger (issue 980).
  }, [focus, messages, newer, cursor, opened, tailRef]);

  // A longer draft, an error line or a phone's keyboard shortens the pane, which would hide the newest reply.
  useEffect(() => {
    const el = pane.current;
    if (!el || typeof ResizeObserver !== "function") return undefined;
    const observer = new ResizeObserver(() => {
      paneHeight.current = el.clientHeight;
      if (tailRef.current === true) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [tailRef]);

  // A page fetch is not a read receipt. Advance only to the last row actually visible
  // in a foreground tab, including when the person stops partway through an older page.
  // An observer watches the empty edge under each message, so scrolling forces no layout reads.
  useEffect(() => {
    const el = pane.current;
    if (!el || !h.unread || !last?.seq || last.seq <= h.readSeq) return undefined;
    if (typeof IntersectionObserver !== "function") return undefined;
    let sent = h.readSeq;
    let timer: ReturnType<typeof setTimeout>;
    const visible = new Set<number>();
    const read = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (document.visibilityState !== "visible" || !el.clientHeight) return;
        const through = Math.max(sent, ...visible);
        if (through <= sent) return;
        sent = through;
        mark({ topicId: h.id, action: { kind: "read", through } });
      }, 450);
    };
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!(entry.target instanceof HTMLElement)) continue;
          const seq = Number(entry.target.dataset["edge"]);
          if (entry.isIntersecting) visible.add(seq);
          else visible.delete(seq);
        }
        read();
      },
      { root: el, rootMargin: "0px 0px 2px 0px" },
    );
    for (const edge of el.querySelectorAll("[data-edge]")) observer.observe(edge);
    document.addEventListener("visibilitychange", read);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener("visibilitychange", read);
    };
  }, [h.id, h.unread, h.readSeq, mark, last?.seq]);

  const nav = { open, back, jump: follow, day: (day: string) => go({ day, topicId: h.id }) };
  const spacing = d.preferences.density === "compact" ? "px-3" : "px-4 sm:px-6";
  const canEdit = messages.findLast((m) => m.canEdit);
  const select = useCallback(
    (m: HubMessage) =>
      pick((ids) => (ids.includes(m.id) ? ids.filter((id) => id !== m.id) : [...ids, m.id])),
    [pick],
  );
  const endEdit = useCallback(() => edit(null), [edit]);
  const canPick = selected.length < MAX_FORWARDED_MESSAGES;
  // The date heading above the first message of each day, worked out once per page.
  const days = useMemo(() => {
    const headings = new Map<string, string>();
    let before = "";
    for (const m of messages) {
      const date = dateOf(m.sentAt);
      if (date !== before) headings.set(m.id, date);
      before = date;
    }
    return headings;
  }, [messages, dateOf]);
  const when = h.resolvedAt ? dateOf(h.resolvedAt) + " " + time(h.resolvedAt) : "";
  return (
    <section
      className="flex h-full min-h-0 min-w-0 flex-col bg-background"
      aria-label={title(h)}
      hidden={hidden}
    >
      <div className="flex min-w-0 items-center gap-1 border-b px-2 py-2.5 sm:px-4">
        <Button size="icon" variant="ghost" aria-label={t("back")} title={t("back")} onClick={back}>
          <ArrowLeftIcon aria-hidden className="rtl:rotate-180" />
        </Button>
        <div className="min-w-0 flex-1 pe-1">
          {/* The title keeps its own direction, so a long one loses its end and never its start. */}
          <h2 className="flex font-semibold" title={title(h)}>
            <bdi className="truncate">{title(h)}</bdi>
          </h2>
          <p className="flex text-xs text-muted-foreground">
            <bdi className="truncate">{c ? channelName(c.id) : t("privateChat")}</bdi>
          </p>
        </div>
        <TopicActions
          topic={h}
          messages={data.messages}
          moveAudiences={data.moveAudiences}
          {...nav}
          latestSeq={data.messages.at(-1)?.seq ?? 0}
          firstUnread={() => go({ topicId: h.id, firstUnread: true })}
        />
      </div>
      {(h.resolvedAt || h.locked) && (
        <div className={cn("flex flex-col gap-1 bg-muted py-2 text-sm", spacing)}>
          {h.locked && (
            <p className="flex items-center gap-2">
              <LockIcon aria-hidden className="size-4" />
              {t("locked")}
            </p>
          )}
          {h.resolvedAt && (
            <p className="flex items-center gap-2">
              <CheckCheckIcon aria-hidden className="size-4 shrink-0" />
              {h.resolvedBy
                ? t("resolvedBy", { person: name(h.resolvedBy), at: when })
                : t("autoResolved", { at: when })}
            </p>
          )}
          {h.summary && (
            <p className="line-clamp-3 wrap-anywhere" dir="auto">
              {h.summary}
            </p>
          )}
          <DecisionSources receipts={data.receipts} jump={follow} />
        </div>
      )}
      <section
        aria-label={t("history")}
        ref={pane}
        tabIndex={-1}
        className={cn(
          // Relative, so the screen-reader-only text in it scrolls with it and never lengthens the page.
          "relative min-h-16 flex-1 overflow-y-auto overscroll-contain py-3 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [@media(max-height:400px)]:min-h-10",
          spacing,
        )}
        onScroll={(e) => {
          const el = e.currentTarget;
          // The browser moved it for a new height, not the person; the observer above follows.
          if (tailRef.current && el.clientHeight !== paneHeight.current) return;
          tailRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          setAtEnd(tailRef.current);
        }}
      >
        {loading &&
          (loadError ? (
            <QueryError
              kind={errorKind(loadError)}
              onRetry={() => {
                focusPane();
                return reload();
              }}
            />
          ) : (
            <Loading />
          ))}
        {older && first && (
          <div className="mb-2 flex justify-center">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                focusPane();
                go({ topicId: h.id, before: first.seq });
              }}
            >
              {t("oldest")}
            </Button>
          </div>
        )}
        {messages.map((m, i) => {
          const day = days.get(m.id);
          const picked = selected.includes(m.id);
          const prev = messages[i - 1];
          const startsRun =
            !!day ||
            unread?.id === m.id ||
            prev?.authorId !== m.authorId ||
            Date.parse(m.sentAt) - Date.parse(prev.sentAt) > GROUP_MS;
          return (
            <div
              // The school's copy of a sent reply keeps its row, so an open photo or playing video stays.
              key={m.clientId ?? m.id}
              data-seq={m.seq}
              data-message={m.id}
              aria-current={messageId === m.id ? "true" : undefined}
              className={cn(
                // Off-screen messages skip layout and paint until they scroll near. Paint containment clips
                // focus rings at the edge: widen the clip, or skip the saving where that is unsupported.
                "min-w-0 [contain-intrinsic-size:auto_72px] [content-visibility:auto] [overflow-clip-margin:4px] not-supports-[overflow-clip-margin:4px]:[content-visibility:visible]",
                // The newest are always measured, so the end of the conversation is where it really is.
                i >= messages.length - 30 && "[content-visibility:visible]",
                messageId === m.id && "rounded-lg ring-2 ring-ring",
              )}
            >
              {day && (
                <p className="my-2 text-center text-xs font-medium text-muted-foreground">{day}</p>
              )}
              {unread?.id === m.id && (
                <p className="my-1 flex items-center gap-3 text-xs font-medium text-primary before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
                  {t("newMessages")}
                </p>
              )}
              <Message
                message={m}
                topic={h}
                first={startsRun}
                open={open}
                jump={follow}
                passage={messageId === m.id ? passage : undefined}
                chat={chat}
                selected={picked}
                select={canPick || picked ? select : undefined}
                editLast={editing === m.id}
                endEdit={endEdit}
                quote={h.canReply ? setQuote : undefined}
              />
              <span aria-hidden data-edge={m.seq} className="block h-0" />
            </div>
          );
        })}
        {newer && last && (
          <div className="mt-2 flex justify-center">
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                focusPane();
                go({ topicId: h.id, after: last.seq });
              }}
            >
              {t("newer")}
            </Button>
          </div>
        )}
        {!loading && <TypingIndicator topicId={h.id} fallback={data.typing} />}
      </section>
      {!loading && !!loadError && (
        <QueryError className={cn("py-1", spacing)} kind={errorKind(loadError)} onRetry={reload} />
      )}
      <Failure error={readError} />
      {(!atEnd || newer || messageId || loading) && (
        <div className="flex justify-center gap-2 py-1">
          {messageId && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                focusPane();
                back();
              }}
            >
              {t("returnQuote")}
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              focusPane();
              latest();
            }}
          >
            <ArrowDownIcon aria-hidden />
            {t("latest")}
          </Button>
        </div>
      )}
      {!!selected.length && (
        <div className="flex items-center gap-2 border-t p-2 text-sm">
          <Button size="icon" variant="ghost" aria-label={t("cancel")} onClick={() => pick([])}>
            <XIcon aria-hidden />
          </Button>
          <output>
            {t(selected.length === MAX_FORWARDED_MESSAGES ? "forwardLimit" : "selectedCount", {
              total: selected.length,
            })}
          </output>
          <Button onClick={() => forward(true)}>{t("forward")}</Button>
        </div>
      )}
      {forwarding && (
        <Forward
          source={h}
          ids={selected}
          close={() => {
            forward(false);
            pick([]);
          }}
        />
      )}
      {h.canReply ? (
        <div className="relative max-h-[50%] shrink-0 overflow-y-auto overscroll-contain px-2 pt-1 pb-2 sm:px-4 sm:pb-4 [@media(max-height:680px)]:max-h-[60%]">
          <Composer
            requestedTopic={draft}
            target={{ kind: "topic", topicId: h.id, audience: h.audience }}
            participants={participants}
            channel={c}
            label={title(h)}
            quote={selection}
            onQuoted={() => setQuote(null)}
            onSent={() => {
              // Reading another page since: the receipt leaves them there.
              if (here.current !== cursor) return false;
              if (draft !== h.id) open(h.id);
              else latest();
              return true;
            }}
            onEditLast={() => {
              if (canEdit) edit(canEdit.id);
            }}
          />
        </div>
      ) : (
        !h.locked &&
        !h.resolvedAt && (
          <p className="border-t p-4 text-sm text-muted-foreground">{t("readOnly")}</p>
        )
      )}
    </section>
  );
}
