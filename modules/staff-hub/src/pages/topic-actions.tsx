import { useId, useState, type ReactNode } from "react";
import { CheckCheckIcon, RotateCcwIcon } from "lucide-react";
import type {
  HubFilter,
  HubMessage,
  HubOrganise,
  HubStateChange,
  HubTopic,
  PersonId,
} from "@school-os/contract";
import { Button } from "@school-os/ui/components/button";
import { DropdownMenuItem } from "@school-os/ui/components/dropdown-menu";
import { Field, FieldLabel } from "@school-os/ui/components/field";
import { Input } from "@school-os/ui/components/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@school-os/ui/components/sheet";
import { Textarea } from "@school-os/ui/components/textarea";
import { toast } from "@school-os/ui/components/toast";
import { cn } from "@school-os/ui/lib/utils";
import {
  useActivity,
  useInbox,
  useOrganise,
  useResolutions,
  useTopicMenu,
  useTopicState,
} from "../hooks.ts";
import {
  Check,
  Choice,
  DateTime,
  Face,
  Failure,
  HistoryNote,
  Loading,
  Modal,
  People,
  touchSizes,
  useHub,
} from "./parts.tsx";
import { MessageMenu, useActionMenu } from "./action-menu.tsx";
import { Media } from "./media.tsx";

type Sources = { messageId: string; excerpt: string }[];

export function DecisionSources({
  receipts,
  jump,
}: {
  receipts: Sources;
  jump: Navigation["jump"];
}) {
  const { t } = useHub();
  if (!receipts.length) return null;
  return (
    <details>
      <summary className="cursor-pointer py-1 font-medium">
        {t("decisionSources", { count: receipts.length })}
      </summary>
      <ul className="max-h-36 overflow-y-auto">
        {receipts.map(({ messageId, excerpt }, i) => (
          <li key={messageId}>
            <Button
              variant="link"
              className="max-w-full justify-start px-0"
              onClick={() => jump(messageId)}
            >
              <bdi className="truncate">
                {t("sourceMessage", { number: i + 1 })} · {excerpt}
              </bdi>
            </Button>
          </li>
        ))}
      </ul>
    </details>
  );
}

function ResolutionHistory({ topicId, jump }: { topicId: string; jump: Navigation["jump"] }) {
  const { t, name, dateOf, time } = useHub();
  const [pages, setPages] = useState<number[]>([]);
  const query = useResolutions(topicId, pages.at(-1));
  if (query.isPending) return <Loading />;
  if (query.error) return <Failure error={query.error} retry={query.refetch} />;
  if (!query.data.items.length && !pages.length) return null;
  const cursor = query.data.items.at(-1)?.id;
  return (
    <details>
      <summary className="cursor-pointer py-1 font-medium">{t("pastDecisions")}</summary>
      <ol className="divide-y text-sm">
        {query.data.items.map((row) => {
          const at = dateOf(row.resolvedAt) + " " + time(row.resolvedAt);
          return (
            <li key={row.id} className="space-y-1 py-2">
              <p>
                {row.resolvedBy
                  ? t("resolvedBy", { person: name(row.resolvedBy), at })
                  : t("autoResolved", { at })}
              </p>
              {row.summary && (
                <p className="wrap-anywhere" dir="auto">
                  {row.summary}
                </p>
              )}
              <DecisionSources receipts={row.receipts} jump={jump} />
              <p className="text-xs text-muted-foreground">
                {t("reopenedBy", {
                  person: name(row.reopenedBy),
                  at: dateOf(row.reopenedAt) + " " + time(row.reopenedAt),
                })}
              </p>
            </li>
          );
        })}
      </ol>
      {!!pages.length && (
        <Button variant="ghost" onClick={() => setPages(pages.slice(0, -1))}>
          {t("newer")}
        </Button>
      )}
      {query.data.more && cursor && (
        <Button variant="outline" onClick={() => setPages([...pages, cursor])}>
          {t("showMore")}
        </Button>
      )}
    </details>
  );
}

type TopicForm =
  | "details"
  | "resolve"
  | "rename"
  | "move"
  | "promote"
  | "closeAt"
  | "link"
  | "merge"
  | "invite"
  | "jumpDate";
type Navigation = {
  open: (id: string, nextChannel?: string) => void;
  jump: (id: string) => void;
  day: (date: string) => void;
  back: () => void;
};
type Props = Navigation & {
  topic: HubTopic;
  messages: HubMessage[];
  moveAudiences: string[];
  latestSeq: number;
  firstUnread: () => void;
};

function FileIndex({ topic, jump }: { topic: HubTopic; jump: Navigation["jump"] }) {
  const { t, dateOf, name } = useHub();
  const [file, choose] = useState<NonNullable<HubFilter["file"]> | "pins">("any");
  const [pages, move] = useState<number[]>([]);
  const scope = file === "pins" ? { filter: "pins" as const } : { file };
  const q = useActivity({ topicId: topic.id, ...scope, before: pages.at(-1) });
  const rows = q.isSuccess ? q.data.items : [];
  const end = rows.at(-1)?.message.seq;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Choice
        label={t("viewFiles")}
        value={file}
        set={(kind) => {
          choose(kind);
          move([]);
        }}
        options={(
          ["any", "image", "voice", "video", "document", "link", "poll", "pins"] as const
        ).map((value) => ({ value, label: t(value) }))}
      />
      {q.isPending ? (
        <Loading />
      ) : q.error ? (
        <Failure error={q.error} retry={q.refetch} />
      ) : !rows.length ? (
        <p className="text-muted-foreground">{t("notFound")}</p>
      ) : (
        rows.map(({ message: m }) => {
          const files = m.files.filter((f) => {
            switch (file) {
              case "any":
              case "pins":
                return true;
              case "voice":
                return f.type.startsWith("audio/");
              case "image":
              case "video":
                return f.type.startsWith(file + "/");
              case "document":
                return /^(application|text)\//.test(f.type);
              case "link":
              case "poll":
                return false;
              default:
                return file satisfies never;
            }
          });
          return (
            <div key={m.id} className="flex min-w-0 flex-col gap-1 py-1">
              <Button
                variant="link"
                className="min-w-0 justify-start px-0"
                onClick={() => jump(m.id)}
              >
                <bdi className="truncate">
                  {name(m.authorId)} · {dateOf(m.sentAt)} ·{" "}
                  {files[0]?.name || m.poll?.question || m.body}
                </bdi>
              </Button>
              <Media files={files} />
            </div>
          );
        })
      )}
      <div className="flex gap-2">
        {!!pages.length && (
          <Button variant="outline" onClick={() => move(pages.slice(0, -1))}>
            {t("earlier")}
          </Button>
        )}
        {q.data?.more && end && (
          <Button variant="outline" onClick={() => move([...pages, end])}>
            {t("next")}
          </Button>
        )}
      </div>
    </div>
  );
}

function TopicDialog({
  topic: h,
  messages,
  moveAudiences,
  kind,
  close,
  open,
  jump,
  day,
}: {
  topic: HubTopic;
  messages: HubMessage[];
  moveAudiences: string[];
  kind: TopicForm;
  close: () => void;
} & Omit<Navigation, "back">) {
  const { t, d, channels, channelName, reach, title, name, dateOf, time } = useHub();
  const c = h.channelId ? channels.get(h.channelId) : undefined;
  const members = h.participants.length ? h.participants : (c?.members ?? []);
  const [text, set] = useState(kind === "rename" ? h.title : "");
  const [summary, summarize] = useState("");
  const [receipts, select] = useState<{ messageId: string; editedAt: string | null }[]>([]);
  const [other, choose] = useState("");
  const [at, schedule] = useState(h.closesAt);
  const [extra, invite] = useState<PersonId[]>([]);
  const [confirmed, confirm] = useState(false);
  const [search, find] = useState("");
  const move = kind === "move" || kind === "promote";
  const relate = kind === "merge" || kind === "link";
  const selecting = move || relate;
  const list = useInbox({ channelId: c?.id, phrase: search }, relate);
  const action = useOrganise();
  const allowed = d.channels.filter((candidate) => moveAudiences.includes(candidate.audience));
  const destination = allowed.find((row) => row.id === other);
  const targets = (list.isSuccess ? list.data.topics : []).filter(
    (row) =>
      row.id !== h.id &&
      row.canManage &&
      !row.locked &&
      (kind !== "merge" || (row.canModerate && row.canReply && row.audience === h.audience)),
  );
  const options = move
    ? allowed.map((row) => ({ value: row.id, label: channelName(row.id) }))
    : targets.map((row) => ({ value: row.id, label: title(row) }));
  const ok = (cmd: HubOrganise) =>
    action.mutate(
      { topicId: h.id, action: cmd },
      {
        onSuccess: (r) => {
          close();
          if (cmd.kind === "move" || cmd.kind === "promote") open(r.topicId, cmd.channelId);
          else if (r.topicId !== h.id) open(r.topicId);
        },
      },
    );
  const submit = () => {
    switch (kind) {
      case "jumpDate":
        day(text);
        close();
        return;
      case "resolve":
        return ok({ kind, summary, receipts });
      case "rename":
        return ok({ kind, title: text });
      case "closeAt":
        return ok({ kind, closesAt: at });
      case "invite":
        return ok({ kind, participants: extra, audience: h.audience, discloseHistory: true });
      case "link":
        return ok({ kind, other });
      case "merge":
        return ok({ kind, into: other });
      case "move":
        if (destination) ok({ kind, channelId: other, audience: destination.audience });
        return;
      case "promote":
        if (destination)
          ok({ kind, channelId: other, audience: destination.audience, title: text });
        return;
      case "details":
        return;
      default:
        return kind satisfies never;
    }
  };
  if (kind === "details")
    return (
      <Sheet open onOpenChange={(on) => !on && close()}>
        {/* Not the search box: a phone would raise its keyboard over the panel. */}
        <SheetContent
          initialFocus="content"
          className={cn(
            "gap-0 overflow-y-auto overscroll-contain data-[side=right]:w-full",
            touchSizes,
          )}
        >
          <SheetHeader className="pe-12">
            <SheetTitle className="wrap-anywhere">{title(h)}</SheetTitle>
            <SheetDescription>{c ? channelName(c.id) : t("privateChat")}</SheetDescription>
          </SheetHeader>
          <div className="flex flex-col gap-4 px-4 pb-6">
            {c?.purpose && <p dir="auto">{c.purpose}</p>}
            <People ids={members} label={reach(members.length)} />
            <FileIndex
              topic={h}
              jump={(id) => {
                close();
                jump(id);
              }}
            />
            {h.closesAt && !h.resolvedAt && (
              <p>{t("closeScheduled", { at: dateOf(h.closesAt) + " " + time(h.closesAt) })}</p>
            )}
            {c && (
              <ResolutionHistory
                topicId={h.id}
                jump={(id) => {
                  close();
                  jump(id);
                }}
              />
            )}
            {h.related.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <span>{t("related")}</span>
                {h.related.map((r) => (
                  <Button
                    key={r.id}
                    variant="link"
                    onClick={() => {
                      close();
                      open(r.id);
                    }}
                  >
                    {r.title}
                  </Button>
                ))}
              </div>
            )}
            {c ? <HistoryNote channel={c} /> : <p>{t("privateNote")}</p>}
            <p className="text-sm text-muted-foreground">{t("infoPrivacy")}</p>
          </div>
        </SheetContent>
      </Sheet>
    );
  const requireText = kind === "rename" || kind === "promote" || kind === "jumpDate";
  const disabled =
    action.isPending ||
    (requireText && !text.trim()) ||
    (selecting && !options.some((o) => o.value === other)) ||
    (kind === "invite" && (!extra.length || !confirmed)) ||
    (kind === "closeAt" && !!at && at <= d.now);
  return (
    <Modal title={t(kind === "link" ? "linkTopic" : kind)} close={close}>
      {kind === "resolve" && (
        <>
          <p>{t("resolveHelp")}</p>
          <Field>
            <FieldLabel htmlFor="hub-summary">{t("summary")}</FieldLabel>
            <Textarea
              id="hub-summary"
              dir="auto"
              value={summary}
              maxLength={500}
              onChange={(e) => summarize(e.target.value)}
            />
          </Field>
          <fieldset className="min-w-0 space-y-2">
            <legend className="text-sm font-medium">{t("selectSources")}</legend>
            <div className="max-h-52 space-y-2 overflow-y-auto px-1 py-1 wrap-anywhere">
              {messages
                .filter((m) => !m.deleted && !m.forwardedBy)
                .map((m) => {
                  const checked = receipts.some((r) => r.messageId === m.id);
                  const preview = m.body || m.poll?.question || m.files[0]?.name || "";
                  return (
                    <Check
                      key={m.id}
                      label={name(m.authorId) + " · " + preview.slice(0, 120)}
                      checked={checked}
                      disabled={!checked && receipts.length >= 10}
                      set={(on) =>
                        select(
                          on
                            ? [...receipts, { messageId: m.id, editedAt: m.editedAt }]
                            : receipts.filter((r) => r.messageId !== m.id),
                        )
                      }
                    />
                  );
                })}
            </div>
          </fieldset>
        </>
      )}
      {requireText && (
        <Field>
          <FieldLabel htmlFor="hub-title">
            {kind === "jumpDate" ? t("jumpDate") : t("title")}
          </FieldLabel>
          <Input
            id="hub-title"
            type={kind === "jumpDate" ? "date" : "text"}
            dir="auto"
            value={text}
            maxLength={120}
            onChange={(e) => set(e.target.value)}
          />
        </Field>
      )}
      {kind === "closeAt" && <DateTime label={t("closeTime")} iso={at} set={schedule} />}
      {move && <p>{t("smallerOnly")}</p>}
      {relate && (
        <Input
          type="search"
          maxLength={150}
          value={search}
          aria-label={t("search")}
          placeholder={t("search")}
          onChange={(e) => find(e.target.value)}
        />
      )}
      {relate && list.isPending && <Loading />}
      {selecting &&
        (!relate || list.isSuccess) &&
        (options.length ? (
          <Choice
            label={move ? t("channel") : t("topic")}
            options={[{ value: "", label: t("choose") }, ...options]}
            value={other}
            set={choose}
          />
        ) : (
          <p>{t("noDestination")}</p>
        ))}
      {destination && (
        <>
          <HistoryNote channel={destination} />
          <People ids={destination.members} label={reach(destination.members.length)} />
        </>
      )}
      {kind === "invite" && (
        <>
          <p>{t("expandHistory")}</p>
          <p className="text-muted-foreground">{members.map(name).join(" · ")}</p>
          <People
            ids={d.people.filter((p) => !members.includes(p.id) && p.acceptDirect).map((p) => p.id)}
            chosen={extra}
            set={(ids) => {
              invite(ids);
              confirm(false);
            }}
            limit={31 - members.length}
          />
          <Check label={t("allowHistory")} checked={confirmed} set={confirm} />
        </>
      )}
      <Failure error={action.error} />
      <Failure error={list.error} retry={list.refetch} />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={close}>
          {t("cancel")}
        </Button>
        <Button disabled={disabled} onClick={submit}>
          {kind === "resolve" ? t("resolve") : kind === "jumpDate" ? t("jump") : t("save")}
        </Button>
      </div>
    </Modal>
  );
}

export function TopicActions({ topic: h, latestSeq, firstUnread, ...nav }: Props) {
  const { t, d, channels, reach } = useHub();
  const members = h.participants.length
    ? h.participants
    : (channels.get(h.channelId ?? "")?.members ?? []);
  const others = members.filter((id) => id !== d.viewerId);
  const details = `${reach(members.length)}. ${t("topicDetails")}`;
  const [modal, show] = useState<TopicForm | null>(null);
  const [manual, link] = useState("");
  const update = useTopicState();
  const organise = useOrganise();
  const state = (action: HubStateChange) =>
    update.mutate(
      { topicId: h.id, action },
      {
        onSuccess: () => {
          if (action.kind === "unread") nav.back();
        },
      },
    );
  const act = (action: HubOrganise) => organise.mutate({ topicId: h.id, action });
  const canManage = h.canManage && !h.locked,
    channel = !!h.channelId;
  const copy = async () => {
    const url = new URL("/staff-hub", window.location.origin);
    url.searchParams.set("topic", h.id);
    try {
      await navigator.clipboard.writeText(url.href);
      toast.add({ title: t("copied") });
    } catch {
      link(url.href);
    }
  };
  return (
    <>
      <Button
        variant="ghost"
        className="min-h-11 shrink-0 gap-1.5 px-1.5"
        title={details}
        onClick={() => show("details")}
      >
        <span className="sr-only">{details}</span>
        <span className="flex" aria-hidden>
          {(others.length ? others : members).slice(0, 3).map((id, i) => (
            <Face
              key={id}
              id={id}
              className={cn(
                "size-7 ring-2 ring-background",
                i > 0 && "-ms-2",
                i > 1 && "max-sm:hidden",
              )}
            />
          ))}
        </span>
        {/* In a chat between two, the other person's face says it all. */}
        {(channel || members.length > 2) && (
          <span className="tabular-nums" aria-hidden>
            {members.length}
          </span>
        )}
      </Button>
      {channel &&
        canManage &&
        (h.resolvedAt ? (
          <Button
            size="sm"
            variant="outline"
            title={t("reopen")}
            aria-label={t("reopen")}
            onClick={() => act({ kind: "reopen" })}
          >
            <RotateCcwIcon aria-hidden />
            <span className="hidden lg:inline">{t("reopen")}</span>
          </Button>
        ) : (
          <Button
            size="sm"
            variant="outline"
            title={t("resolve")}
            aria-label={t("resolve")}
            onClick={() => show("resolve")}
          >
            <CheckCheckIcon aria-hidden />
            <span className="hidden lg:inline">{t("resolve")}</span>
          </Button>
        ))}
      <MessageMenu
        label={t("menu")}
        actions={[
          { label: t("jumpDate"), run: () => show("jumpDate") },
          h.unread > 0 && { label: t("firstUnread"), run: firstUnread },
          h.unread > 0 &&
            latestSeq > 0 && {
              label: t("markRead"),
              run: () => state({ kind: "read", through: latestSeq }),
            },
          { label: t("markUnread"), run: () => state({ kind: "unread" }) },
          {
            label: h.personalPin ? t("unpinMe") : t("pinMe"),
            run: () => state({ kind: "pin", active: !h.personalPin }),
          },
          {
            label: h.following ? t("unfollow") : t("follow"),
            run: () => state({ kind: "follow", active: !h.following }),
          },
          {
            label: h.muted ? t("unmute") : t("mute"),
            run: () => state({ kind: "mute", active: !h.muted }),
          },
          { label: t("copyTopic"), run: () => void copy() },
          canManage && channel && { label: t("rename"), run: () => show("rename") },
          canManage &&
            channel &&
            !h.resolvedAt && { label: t("closeAt"), run: () => show("closeAt") },
          canManage && channel && { label: t("linkTopic"), run: () => show("link") },
          canManage &&
            h.canModerate && {
              label: h.pinned ? t("unpin") : t("pin"),
              run: () => act({ kind: "pin", pinned: !h.pinned }),
            },
          canManage && h.canModerate && { label: t("move"), run: () => show("move") },
          canManage &&
            h.canModerate &&
            !h.resolvedAt && { label: t("merge"), run: () => show("merge") },
          h.canModerate && {
            label: h.locked ? t("unlock") : t("lock"),
            run: () => act({ kind: "lock", locked: !h.locked }),
          },
          canManage && !channel && { label: t("invite"), run: () => show("invite") },
          canManage && !channel && { label: t("promote"), run: () => show("promote") },
        ]}
      />
      {modal && <TopicDialog {...nav} topic={h} kind={modal} close={() => show(null)} />}
      {manual && (
        <Modal title={t("copyManually")} close={() => link("")}>
          <Input
            aria-label={t("copyTopic")}
            value={manual}
            readOnly
            onFocus={(e) => e.target.select()}
          />
        </Modal>
      )}
      {(organise.error || update.error) && (
        <Modal
          title={t("manageTopic")}
          close={() => {
            organise.reset();
            update.reset();
          }}
        >
          <Failure error={organise.error ?? update.error} />
        </Modal>
      )}
    </>
  );
}

/** The same commands are available beside conversation links and on activity cards. */
export function TopicCardMenu({
  topic,
  topicId,
  label,
  open,
  children,
  className,
}: {
  topic?: HubTopic | undefined;
  topicId: string;
  label: string;
  open: Navigation["open"];
  children: ReactNode;
  className?: string;
}) {
  const { t } = useHub();
  const menu = useActionMenu();
  const description = useId();
  const [opened, setOpened] = useState(false);
  const [modal, show] = useState<"resolve" | "rename" | null>(null);
  const details = useTopicMenu(topicId, (opened && !topic) || modal === "resolve");
  const page = details.isSuccess ? details.data : undefined;
  const h = page?.topic ?? topic;
  const state = useTopicState();
  const organise = useOrganise();
  const change = (action: HubStateChange) => {
    if (h) state.mutate({ topicId: h.id, action });
  };
  const manage = !!h?.canManage && !!h.channelId && !h.locked;
  const newest = h?.latest?.seq ?? page?.messages.at(-1)?.seq ?? 0;
  const resolving = modal === "resolve";
  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- The wrapper delegates context shortcuts from the conversation link and visible menu button.
    <div
      className={cn("relative flex min-w-0 items-center gap-1", className)}
      onContextMenu={menu.onContextMenu}
      onKeyDown={menu.onKeyDown}
    >
      {children}
      <span id={description} className="sr-only">
        {label}
      </span>
      <MessageMenu
        menu={menu}
        label={t("actionsForTopic")}
        describedBy={description}
        onOpenChange={setOpened}
        top={
          // Keep the first item mounted so keyboard focus survives loading the conversation.
          <DropdownMenuItem
            disabled={!h && !details.isError}
            closeOnSelect={!!h}
            onSelect={() => {
              if (h) change({ kind: "pin", active: !h.personalPin });
              else void details.refetch();
            }}
          >
            {t(h ? (h.personalPin ? "unpinMe" : "pinMe") : details.isError ? "retry" : "loading")}
          </DropdownMenuItem>
        }
        actions={
          h
            ? [
                manage && {
                  label: t(h.resolvedAt ? "reopen" : "resolve"),
                  run: () =>
                    h.resolvedAt
                      ? organise.mutate({ topicId: h.id, action: { kind: "reopen" } })
                      : show("resolve"),
                },
                {
                  label: t(h.muted ? "unmute" : "mute"),
                  run: () => change({ kind: "mute", active: !h.muted }),
                },
                h.unread > 0 &&
                  newest > 0 && {
                    label: t("markRead"),
                    run: () => change({ kind: "read", through: newest }),
                  },
                { label: t("markUnread"), run: () => change({ kind: "unread" }) },
                manage && { label: t("rename"), run: () => show("rename") },
              ]
            : []
        }
      />
      {modal && h && (!resolving || page) && (
        <TopicDialog
          topic={h}
          kind={modal}
          messages={page?.messages ?? []}
          moveAudiences={[]}
          close={() => show(null)}
          open={open}
          jump={() => open(h.id)}
          day={() => open(h.id)}
        />
      )}
      {resolving && !page && (
        <Modal title={t("resolve")} close={() => show(null)}>
          {details.isError ? <Failure error={details.error} /> : <Loading />}
        </Modal>
      )}
      {(state.error || organise.error) && (
        <Modal
          title={t("manageTopic")}
          close={() => {
            state.reset();
            organise.reset();
          }}
        >
          <Failure error={state.error ?? organise.error} />
        </Modal>
      )}
    </div>
  );
}
