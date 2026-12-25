// The places of Staff Hub (issue 748): the front page, and the list beside whatever is open.
import { useCallback, useState, type ReactNode } from "react";
import { ChevronRightIcon, HashIcon, PlusIcon } from "lucide-react";
import { errorKind, type PersonId } from "@school-os/contract";
import { Badge } from "@school-os/ui/components/badge";
import { Button } from "@school-os/ui/components/button";
import { QueryError } from "@school-os/ui/components/query-error";
import { cn } from "@school-os/ui/lib/utils";
import { useFront, useInbox, useTopicState } from "../hooks.ts";
import { Face, Failure, Loading, useHub } from "./parts.tsx";
import { TopicCardMenu } from "./topic-actions.tsx";

type Go = {
  /** Open one exact message or conversation, unfolding its channel. */
  open: (to: { channel?: string | undefined; topic?: string; message?: string }) => void;
  channel: (id: string) => void;
  front: () => void;
  all: () => void;
  browse: () => void;
  write: () => void;
};

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-1">
      <h2 className="px-2 text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

/** How much of "Needs you" shows at a time. */
const PAGE = 40;

const row = "h-auto min-h-11 w-full justify-start gap-2.5 px-2 py-2 text-start font-normal";

const arrow = (
  <ChevronRightIcon aria-hidden className="shrink-0 text-muted-foreground rtl:rotate-180" />
);

function Count({ n }: { n: number }) {
  const { t } = useHub();
  return n ? (
    // relative keeps the screen-reader text inside a scrolling list.
    <Badge variant="secondary" className="relative ms-auto shrink-0">
      <span aria-hidden>{n}</span>
      <span className="sr-only">{t("newCount", { count: n })}</span>
    </Badge>
  ) : null;
}

/** Channels the viewer is in, each with its unread count. */
function useChannels() {
  const { d } = useHub();
  const front = useFront();
  const unread = new Map(front.data?.channels.map((c) => [c.channelId, c.unread]));
  return d.channels
    .filter((c) => c.joined)
    .map((c) => ({ id: c.id, unread: unread.get(c.id) ?? 0 }));
}

/** Direct conversations, newest first. */
function usePeople() {
  return useInbox({ filter: "direct" });
}

function NeedsYou({ open }: { open: Go["open"] }) {
  const { t, name, channelName, when } = useHub();
  const front = useFront();
  const state = useTopicState();
  const [undo, offer] = useState<{
    topicId: string;
    through: number;
    seq: number;
    name: string;
  } | null>(null);
  const [restored, restore] = useState<string | null>(null);
  const [shown, show] = useState(PAGE);
  // The pressed button leaves the screen, so focus goes to Undo, and from Undo to the row again.
  const focus = useCallback((button: HTMLButtonElement | null) => button?.focus(), []);
  if (front.error)
    return <QueryError kind={errorKind(front.error)} onRetry={() => void front.refetch()} />;
  if (!front.data) return <Loading />;
  // Say it happened only once the school has it.
  const dismiss = (topicId: string, through: number, done: () => void) =>
    state.mutate({ topicId, action: { kind: "noReply", through } }, { onSuccess: done });
  return (
    <Section title={t("needsYou")}>
      <output className="flex flex-wrap items-center gap-x-2 px-2 text-sm empty:hidden">
        {undo && (
          <>
            {t("noReplyDone", { name: undo.name })}
            <Button
              key={`${undo.topicId}:${undo.seq}`}
              ref={focus}
              variant="link"
              className="h-auto min-h-11 px-1 sm:min-h-8"
              onClick={() =>
                dismiss(undo.topicId, undo.through, () => {
                  restore(undo.topicId);
                  offer(null);
                })
              }
            >
              {t("undo")}
            </Button>
          </>
        )}
      </output>
      <Failure error={state.error} />
      {!front.data.items.length ? (
        <p className="px-2 py-2 text-sm text-muted-foreground">{t("nothingWaiting")}</p>
      ) : (
        <ul className="divide-y rounded-xl border">
          {front.data.items.slice(0, shown).map((item) => {
            const who = name(item.authorId);
            const place = item.channelId ? channelName(item.channelId) : "";
            const why =
              item.kind === "direct"
                ? t("whyDirect")
                : item.kind === "reply"
                  ? t("whyReply", { place })
                  : place
                    ? t("whyMention", { place })
                    : t("whyMentioned");
            return (
              <li key={item.topicId} className="flex flex-wrap items-center gap-x-2 pe-2">
                <TopicCardMenu
                  topicId={item.topicId}
                  label={who}
                  open={(topic) => open({ topic })}
                  className="flex-1 basis-64"
                >
                  <Button
                    ref={item.topicId === restored ? focus : undefined}
                    variant="ghost"
                    className={cn(row, "min-w-0 flex-1 basis-64 whitespace-normal")}
                    onClick={() =>
                      open({ channel: item.channelId ?? undefined, message: item.messageId })
                    }
                  >
                    <Face id={item.authorId} />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="flex items-baseline justify-between gap-2">
                        <span
                          dir="auto"
                          className="truncate font-semibold [text-align:-webkit-match-parent]"
                        >
                          {who}
                        </span>
                        <time className="text-xs text-muted-foreground" dateTime={item.sentAt}>
                          {when(item.sentAt)}
                        </time>
                      </span>
                      <span className="truncate text-xs text-muted-foreground">{why}</span>
                      <span
                        dir="auto"
                        className="truncate text-sm [text-align:-webkit-match-parent]"
                      >
                        {item.excerpt || t("file")}
                      </span>
                    </span>
                    {arrow}
                  </Button>
                </TopicCardMenu>
                {item.kind !== "reply" && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="ms-auto min-h-11 sm:min-h-8"
                    aria-label={t("noReplyTo", { name: who })}
                    onClick={() => {
                      restore(null);
                      dismiss(item.topicId, item.seq, () =>
                        offer({
                          topicId: item.topicId,
                          through: item.doneSeq,
                          seq: item.seq,
                          name: who,
                        }),
                      );
                    }}
                  >
                    {t("noReplyNeeded")}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {front.data.items.length > shown && (
        <Button
          variant="link"
          className="min-h-11 self-start px-2"
          onClick={() => {
            // The button may leave the screen, so focus moves to the first row it brought in.
            restore(front.data.items[shown]?.topicId ?? null);
            show(shown + PAGE);
          }}
        >
          {t("showMore")}
        </Button>
      )}
    </Section>
  );
}

/** The first screen: what needs you, then where to go. */
export function Front({ go }: { go: Go }) {
  const { t, d, name, channelName, title } = useHub();
  const channels = useChannels();
  const people = usePeople();
  const front = useFront();
  const waiting = new Set(front.data?.items.map((i) => i.topicId));
  const others = people.data?.topics.filter((p) => !waiting.has(p.id));
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-3 py-4 sm:px-5">
      <p className="px-2 text-sm text-muted-foreground">{t("staffOnlyNote")}</p>
      <NeedsYou open={go.open} />
      <Section title={t("channels")}>
        <ul className="divide-y rounded-xl border">
          {channels.map((c) => (
            <li key={c.id}>
              <Button variant="ghost" className={row} onClick={() => go.channel(c.id)}>
                <HashIcon aria-hidden />
                <bdi className={cn("min-w-0 truncate", c.unread && "font-semibold")}>
                  {channelName(c.id)}
                </bdi>
                <Count n={c.unread} />
                <span className={c.unread ? "flex" : "ms-auto flex"}>{arrow}</span>
              </Button>
            </li>
          ))}
        </ul>
        <Button variant="link" className="min-h-11 self-start px-2" onClick={go.browse}>
          {t("browseChannels")}
        </Button>
      </Section>
      <Section title={t("people")}>
        {people.error ? (
          <QueryError kind={errorKind(people.error)} onRetry={() => void people.refetch()} />
        ) : !others ? (
          <Loading />
        ) : others.length === 0 ? (
          // Only the newest are loaded: with older ones beyond them, "all" would not be true.
          people.data?.more ? null : (
            <p className="px-2 py-2 text-sm text-muted-foreground">
              {t(people.data?.topics.length ? "peopleAllWaiting" : "noPrivateChats")}
            </p>
          )
        ) : (
          <ul className="divide-y rounded-xl border">
            {others.map((p) => {
              const other = p.participants.find((id: PersonId) => id !== d.viewerId);
              const latest = p.latest;
              return (
                <li key={p.id}>
                  <TopicCardMenu
                    topic={p}
                    topicId={p.id}
                    label={title(p)}
                    open={(topic) => go.open({ topic })}
                  >
                    <Button
                      variant="ghost"
                      className={cn(row, "min-w-0 flex-1")}
                      onClick={() => go.open({ topic: p.id })}
                    >
                      {other && <Face id={other} />}
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span
                          dir="auto"
                          className={cn(
                            "truncate [text-align:-webkit-match-parent]",
                            p.unread && "font-semibold",
                          )}
                        >
                          {title(p)}
                        </span>
                        {latest && d.preferences.previews && (
                          <span
                            dir="auto"
                            className="truncate text-xs text-muted-foreground [text-align:-webkit-match-parent]"
                          >
                            {latest.authorId === d.viewerId ? t("you") : name(latest.authorId)}

                            {": "}
                            <bdi>{latest.deleted ? t("deleted") : latest.body || t("file")}</bdi>
                          </span>
                        )}
                      </span>
                      <Count n={p.muted ? 0 : p.unread} />
                      {arrow}
                    </Button>
                  </TopicCardMenu>
                </li>
              );
            })}
          </ul>
        )}
        {d.preferences.acceptDirect ? (
          <Button variant="link" className="min-h-11 self-start px-2" onClick={go.write}>
            {t("writeColleague")}
          </Button>
        ) : (
          <p className="px-2 text-sm text-muted-foreground">{t("directOff")}</p>
        )}
      </Section>
      <Button variant="link" className="min-h-11 self-center" onClick={go.all}>
        {t("seeAll")}
      </Button>
    </div>
  );
}

function Unfolded({
  channel,
  topic,
  open,
}: {
  channel: string;
  topic: string | undefined;
  open: Go["open"];
}) {
  const { t, title, channelName } = useHub();
  const inbox = useInbox({ channelId: channel, filter: "all" });
  if (inbox.error)
    return <QueryError kind={errorKind(inbox.error)} onRetry={() => void inbox.refetch()} />;
  if (!inbox.data) return <Loading />;
  return (
    <ul
      aria-label={t("openIn", { name: channelName(channel) })}
      className="ms-4 flex flex-col border-s ps-2"
    >
      {inbox.data.topics.map((h) => (
        <li key={h.id}>
          <TopicCardMenu
            topic={h}
            topicId={h.id}
            label={title(h)}
            open={(id) => open({ channel, topic: id })}
          >
            <Button
              variant={h.id === topic ? "secondary" : "ghost"}
              className={cn(row, "min-h-9 min-w-0 flex-1")}
              aria-current={h.id === topic ? "page" : undefined}
              onClick={() => open({ channel, topic: h.id })}
            >
              <bdi className={cn("min-w-0 truncate", h.unread && "font-semibold")}>{title(h)}</bdi>
              <Count n={h.muted ? 0 : h.unread} />
            </Button>
          </TopicCardMenu>
        </li>
      ))}
    </ul>
  );
}

/** The open conversation's channel: who is in it, and a way to start something there. */
function ChannelTools({
  id,
  members,
  compose,
}: {
  id: string;
  members: (id: string) => void;
  compose: (id: string) => void;
}) {
  const { t, channels } = useHub();
  const c = channels.get(id);
  if (!c) return null;
  return (
    <div className="ms-4 flex flex-wrap items-center gap-1 ps-2">
      <Button variant="link" className="min-h-9 px-1" onClick={() => members(id)}>
        {t("channelMembers", { n: c.members.length })}
      </Button>
      {c.canStart && (
        <Button variant="outline" size="sm" onClick={() => compose(id)}>
          <PlusIcon aria-hidden />
          {t("newTopic")}
        </Button>
      )}
    </div>
  );
}

/** Beside an open place or conversation, on wide screens. */
export function Places({
  go,
  channel,
  topic,
  all,
  reading,
  members,
  compose,
}: {
  /** A conversation is open, so its channel's tools are not in the middle of the screen. */
  reading: boolean;
  members: (id: string) => void;
  compose: (id: string) => void;
  go: Go;
  channel: string | undefined;
  topic: string | undefined;
  all: boolean;
}) {
  const { t, d, channelName, title } = useHub();
  const channels = useChannels();
  const people = usePeople();
  const front = useFront();
  return (
    <nav
      aria-label={t("places")}
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll area must be reachable by keyboard when its buttons are inert behind a dialog
      tabIndex={0}
      className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-2 py-3 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
    >
      <div>
        <Button variant="ghost" className={row} onClick={go.front}>
          {t("needsYou")}
          <Count n={front.data?.items.length ?? 0} />
        </Button>
        {/* Counts that are missing must not look like nothing is waiting. */}
        {front.error && (
          <QueryError
            className="px-2 py-1"
            kind={errorKind(front.error)}
            onRetry={() => void front.refetch()}
          />
        )}
        <Button
          variant={all ? "secondary" : "ghost"}
          className={row}
          aria-current={all ? "page" : undefined}
          onClick={go.all}
        >
          {t("allConversations")}
        </Button>
      </div>
      <Section title={t("channels")}>
        {channels.map((c) => (
          <div key={c.id}>
            <Button
              variant={c.id === channel && !topic ? "secondary" : "ghost"}
              className={row}
              aria-expanded={c.id === channel}
              aria-current={c.id === channel && !topic ? "page" : undefined}
              onClick={() => go.channel(c.id)}
            >
              <HashIcon aria-hidden />
              <bdi className={cn("min-w-0 truncate", c.unread && "font-semibold")}>
                {channelName(c.id)}
              </bdi>
              <Count n={c.unread} />
            </Button>
            {c.id === channel && (
              <>
                {reading && <ChannelTools id={c.id} members={members} compose={compose} />}
                <Unfolded channel={c.id} topic={topic} open={go.open} />
              </>
            )}
          </div>
        ))}
        <Button variant="link" className="min-h-11 self-start px-2" onClick={go.browse}>
          {t("browseChannels")}
        </Button>
      </Section>
      {people.error ? (
        <QueryError kind={errorKind(people.error)} onRetry={() => void people.refetch()} />
      ) : !people.data ? (
        <Loading />
      ) : people.data.topics.length === 0 ? null : (
        <Section title={t("people")}>
          {people.data.topics.map((p) => {
            const other = p.participants.find((id: PersonId) => id !== d.viewerId);
            return (
              <TopicCardMenu
                key={p.id}
                topic={p}
                topicId={p.id}
                label={title(p)}
                open={(id) => go.open({ topic: id })}
              >
                <Button
                  variant={p.id === topic ? "secondary" : "ghost"}
                  className={cn(row, "min-w-0 flex-1")}
                  aria-current={p.id === topic ? "page" : undefined}
                  onClick={() => go.open({ topic: p.id })}
                >
                  {other && <Face id={other} />}
                  <bdi className={cn("min-w-0 truncate", p.unread && "font-semibold")}>
                    {title(p)}
                  </bdi>
                  <Count n={p.muted ? 0 : p.unread} />
                </Button>
              </TopicCardMenu>
            );
          })}
        </Section>
      )}
    </nav>
  );
}
