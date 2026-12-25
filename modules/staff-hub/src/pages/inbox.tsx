import { memo, useMemo, useState } from "react";
import { hubPlain } from "@school-os/contract/staff-text";
import {
  BellOffIcon,
  ChevronRightIcon,
  HashIcon,
  InboxIcon,
  MessageCircleIcon,
  PinIcon,
} from "lucide-react";
import {
  errorKind,
  type HubFilter,
  type HubMessage,
  type HubSend,
  type HubTopic,
} from "@school-os/contract";
import { Button } from "@school-os/ui/components/button";
import { Badge } from "@school-os/ui/components/badge";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@school-os/ui/components/empty";
import { Field, FieldGroup, FieldLabel } from "@school-os/ui/components/field";
import { Input } from "@school-os/ui/components/input";
import { QueryError } from "@school-os/ui/components/query-error";
import { cn } from "@school-os/ui/lib/utils";
import { useActivity, useInbox, usePrefetchTopic, useTopicState } from "../hooks.ts";
import { Composer } from "./composer.tsx";
import type { Go } from "./conversation.tsx";
import { Message } from "./message.tsx";
import { Choice, Face, Failure, Loading, Modal, useHub } from "./parts.tsx";
import { TopicCardMenu } from "./topic-actions.tsx";

const filters = [
  "all",
  "unread",
  "direct",
  "mentions",
  "groups",
  "replies",
  "alerts",
  "saved",
  "followed",
  "reminders",
  "pins",
  "resolved",
] as const;
export function SearchFilters({
  value,
  apply,
  close,
}: {
  value: HubFilter;
  apply: (v: HubFilter) => void;
  close: () => void;
}) {
  const { d, t, name } = useHub();
  const [f, set] = useState(value);
  const files = ["any", "image", "document", "voice", "video", "link", "poll"] as const;
  return (
    <Modal title={t("filters")} description={t("scoped")} close={close}>
      <FieldGroup className="gap-4">
        <Choice
          label={t("inboxFilter")}
          value={f.filter ?? "all"}
          set={(filter) => set({ ...f, filter })}
          options={filters.map((item) => ({ value: item, label: t(item) }))}
        />
        <Choice
          label={t("author")}
          value={f.authorId ?? "all"}
          set={(id) => set({ ...f, authorId: d.people.find((p) => p.id === id)?.id })}
          options={[
            { value: "all", label: t("anyone") },
            ...d.people.map((p) => ({ value: p.id, label: name(p.id) })),
          ]}
        />
        <Choice
          label={t("contains")}
          value={f.file ?? "all"}
          set={(id) => set({ ...f, file: files.find((s) => s === id) })}
          options={[
            { value: "all", label: t("everything") },
            ...files.map((item) => ({ value: item, label: t(item) })),
          ]}
        />
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="hub-from">{t("from")}</FieldLabel>
            <Input
              id="hub-from"
              type="date"
              max={f.until}
              value={f.from ?? ""}
              onChange={(e) => set({ ...f, from: e.target.value || undefined })}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="hub-until">{t("untilDate")}</FieldLabel>
            <Input
              id="hub-until"
              type="date"
              min={f.from}
              value={f.until ?? ""}
              onChange={(e) => set({ ...f, until: e.target.value || undefined })}
            />
          </Field>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => apply({})}>
            {t("reset")}
          </Button>
          <Button disabled={!!f.from && !!f.until && f.until < f.from} onClick={() => apply(f)}>
            {t("apply")}
          </Button>
        </div>
      </FieldGroup>
    </Modal>
  );
}

function Pages<T>({
  end,
  more,
  pages,
  set,
}: {
  end: T | undefined;
  more: boolean;
  pages: T[];
  set: (pages: T[]) => void;
}) {
  const { t } = useHub();
  if (!more && !pages.length) return null;
  return (
    <div className="flex flex-wrap justify-center gap-2 p-3">
      {pages.length > 0 && (
        <Button variant="outline" onClick={() => set(pages.slice(0, -1))}>
          {t("newer")}
        </Button>
      )}
      {more && end && (
        <Button variant="outline" onClick={() => set([...pages, end])}>
          {t("oldest")}
        </Button>
      )}
    </div>
  );
}

function EmptyList({ filter }: { filter: HubFilter }) {
  const { t } = useHub();
  const filtered =
    !!filter.phrase || !!filter.file || !!filter.authorId || !!filter.from || !!filter.until;
  return (
    <Empty className="px-4 py-10">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <InboxIcon aria-hidden />
        </EmptyMedia>
        <EmptyTitle>
          {filtered
            ? t("noResultsFound")
            : filter.filter === "unread" || filter.filter === "alerts"
              ? t("noNew")
              : t("noTopics")}
        </EmptyTitle>
        <EmptyDescription>
          {filtered
            ? t("widen")
            : filter.filter === "alerts"
              ? t("noAlerts")
              : filter.filter === "direct"
                ? t("noDirect")
                : t("startHere")}
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

type Prefetch = ReturnType<typeof usePrefetchTopic>;
/** Memoised: a list reload redraws only the rows whose topic changed. */
const TopicRow = memo(function TopicRow({
  h,
  current,
  open,
  prefetch,
}: {
  h: HubTopic;
  current: boolean;
  open: Go["open"];
  prefetch: Prefetch;
}) {
  const { t, d, name, channelName, title, when } = useHub();
  const latest = h.latest;
  // A conversation between people shows the other one; in a channel, whoever wrote last.
  const user = h.channelId ? latest?.authorId : h.participants.find((id) => id !== d.viewerId);
  const channel = h.channelId ? channelName(h.channelId) : t("privateChat");
  const body = latest?.body;
  const text = useMemo(() => (body ? hubPlain(body) : ""), [body]);
  const preview = latest?.deleted
    ? t("deleted")
    : text || latest?.poll?.question || latest?.files[0]?.name;
  return (
    <li className="[contain-intrinsic-size:auto_68px] [content-visibility:auto] [overflow-clip-margin:4px] not-supports-[overflow-clip-margin:4px]:[content-visibility:visible]">
      <TopicCardMenu topic={h} topicId={h.id} label={title(h)} open={open}>
        <Button
          variant="ghost"
          className={cn(
            // Inset: a full-width row in a scrolling list has no room for an outer ring.
            "h-auto min-w-0 flex-1 items-start justify-start gap-2.5 rounded-none px-4 py-3 text-start font-normal focus-visible:ring-inset",
            current && "bg-accent",
            d.preferences.density === "compact" && "py-2",
          )}
          aria-current={current ? "page" : undefined}
          onClick={() => open(h.id)}
          onPointerEnter={current ? undefined : () => prefetch.soon(h.id)}
          onPointerLeave={prefetch.cancel}
          onPointerDown={current ? undefined : () => prefetch.now(h.id)}
          onFocus={current ? undefined : () => prefetch.soon(h.id)}
        >
          {user ? (
            <Face id={user} />
          ) : (
            <span className="grid size-9 shrink-0 place-items-center rounded-full bg-muted">
              <HashIcon aria-hidden />
            </span>
          )}
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="flex min-w-0 items-center gap-1.5">
              <bdi
                className={cn(
                  "min-w-0 flex-1 truncate text-sm",
                  h.unread ? "font-semibold" : "font-medium",
                )}
              >
                {title(h)}
              </bdi>
              {(h.personalPin || h.pinned) && (
                <PinIcon aria-label={t("pinned")} className="size-3.5 text-muted-foreground" />
              )}
              {h.muted && (
                <BellOffIcon aria-label={t("muted")} className="size-3.5 text-muted-foreground" />
              )}
              {latest && (
                <time
                  className="text-xs text-muted-foreground tabular-nums"
                  dateTime={latest.sentAt}
                >
                  {when(latest.sentAt)}
                </time>
              )}
            </span>
            <span className="flex min-w-0 items-center justify-between gap-2">
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                {h.resolvedAt && t("resolved") + " · "}
                <bdi>{channel}</bdi>
                {latest &&
                  " · " + (latest.authorId === d.viewerId ? t("you") : name(latest.authorId))}
              </span>
              {h.unread > 0 && (
                <Badge aria-label={t("readCount", { n: h.unread })}>{h.unread}</Badge>
              )}
            </span>
            {d.preferences.previews && preview && (
              <bdi className="block truncate text-sm text-muted-foreground">
                {h.summary || preview}
              </bdi>
            )}
          </span>
          <ChevronRightIcon
            aria-hidden
            className="mt-0.5 hidden text-muted-foreground rtl:rotate-180"
          />
        </Button>
      </TopicCardMenu>
    </li>
  );
});

export function Topics({
  filter,
  current,
  open,
  heading,
}: {
  filter: HubFilter;
  current: string | undefined;
  open: Go["open"];
  /** A second list under its own heading: nothing at all while it is empty. */
  heading?: string;
}) {
  const { t } = useHub();
  const [pages, set] = useState<Pick<HubFilter, "before" | "beforePinned">[]>([]);
  const q = useInbox({ ...filter, ...pages.at(-1) });
  const prefetch = usePrefetchTopic();
  if (q.error) return <QueryError className="p-4" kind={errorKind(q.error)} onRetry={q.refetch} />;
  if (!q.data) return heading ? null : <Loading />;
  const rows = q.data.topics;
  if (heading && !rows.length && !pages.length) return null;
  const last = rows.at(-1);
  const cursor = last?.latest
    ? { before: last.latest.seq, beforePinned: last.personalPin || last.pinned }
    : undefined;
  return (
    <>
      {heading && <h3 className="px-4 pt-5 pb-1 text-sm font-semibold">{heading}</h3>}
      {!rows.length ? (
        <EmptyList filter={filter} />
      ) : (
        <ul className="min-w-0 divide-y" aria-label={heading ?? t("conversations")}>
          {rows.map((h) => (
            <TopicRow key={h.id} h={h} current={current === h.id} open={open} prefetch={prefetch} />
          ))}
        </ul>
      )}
      <Pages end={cursor} more={q.data.more} pages={pages} set={set} />
    </>
  );
}

export function Activity({
  filter,
  open,
  jump,
  chat,
  active,
}: Go & { filter: HubFilter; active: boolean }) {
  const { t, d, title, channels, channelName, dateOf } = useHub();
  const [pages, set] = useState<number[]>([]);
  const q = useActivity({ ...filter, before: pages.at(-1) }, active);
  const [reply, write] = useState<{ id: string; quote: HubSend["quote"] } | null>(null);
  const state = useTopicState();
  if (!active) return null;
  if (q.error && !q.data)
    return <QueryError className="p-4" kind={errorKind(q.error)} onRetry={q.refetch} />;
  if (!q.data) return <Loading />;
  const rows = q.data.items;
  const inline = (m: HubMessage, quote: HubSend["quote"]) => write({ id: m.id, quote });
  return (
    <div className="mx-auto min-w-0 max-w-3xl">
      {!rows.length ? (
        <EmptyList filter={filter} />
      ) : (
        <ol className="divide-y" aria-label={t("activity")}>
          {rows.map((row) => {
            const m = row.message,
              c = row.channelId ? channels.get(row.channelId) : undefined;
            const opened = reply?.id === m.id;
            return (
              <li key={m.id} className="min-w-0 py-3">
                <TopicCardMenu
                  topicId={m.topicId}
                  label={title(row)}
                  open={open}
                  className="text-xs text-muted-foreground"
                >
                  <Button
                    variant="link"
                    className="h-7 min-w-0 shrink justify-start px-0"
                    onClick={() => jump(m.id)}
                  >
                    {c ? <HashIcon aria-hidden /> : <MessageCircleIcon aria-hidden />}
                    <span className="min-w-0 truncate">
                      {c && (
                        <>
                          <bdi>{channelName(c.id)}</bdi> ·{" "}
                        </>
                      )}
                      <bdi>{title(row)}</bdi>
                    </span>
                  </Button>
                  <span className="ms-auto shrink-0">{dateOf(m.sentAt)}</span>
                </TopicCardMenu>
                {row.decision && (
                  <p className="my-1 border-s-2 ps-2 text-sm wrap-anywhere">
                    <span className="font-medium">{t("resolutionSummary")} </span>
                    <bdi>{row.decision}</bdi>
                  </p>
                )}
                <Message
                  message={m}
                  chat={chat}
                  open={open}
                  jump={jump}
                  quote={row.canReply ? (selection) => inline(m, selection) : undefined}
                  inlineReply={
                    row.canReply ? () => (opened ? write(null) : inline(m, null)) : undefined
                  }
                />
                {active && opened && row.canReply && (
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center justify-between gap-2 text-sm">
                      <span className="min-w-0 truncate font-medium">
                        {t("replying", { name: title(row) })}
                      </span>
                      <Button size="sm" variant="ghost" onClick={() => write(null)}>
                        {t("cancel")}
                      </Button>
                    </div>
                    <Composer
                      key={m.topicId}
                      target={{ kind: "topic", topicId: m.topicId, audience: row.audience }}
                      participants={row.participants.length ? row.participants : (c?.members ?? [])}
                      channel={c}
                      label={title(row)}
                      quote={
                        !m.deleted && reply.quote?.sourceEditedAt === m.editedAt
                          ? reply.quote
                          : null
                      }
                      onQuoted={() => write((prev) => prev && { ...prev, quote: null })}
                      onSent={() => write(null)}
                    />
                  </div>
                )}
                {["unread", "mentions", "alerts"].includes(filter.filter ?? "") &&
                  m.authorId !== d.viewerId && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        state.mutate({
                          topicId: m.topicId,
                          action: { kind: "read", through: m.seq },
                        })
                      }
                    >
                      {t("markRead")}
                    </Button>
                  )}
              </li>
            );
          })}
        </ol>
      )}
      <Failure error={state.error} />
      <Pages end={rows.at(-1)?.message.seq} more={q.data.more} pages={pages} set={set} />
    </div>
  );
}
