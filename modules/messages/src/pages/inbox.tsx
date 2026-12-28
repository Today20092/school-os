import { Link } from "@tanstack/react-router";
import {
  errorKind,
  hasRole,
  holds,
  messageFolders,
  type PersonId,
  type SectionId,
  type ThreadWithPeople,
} from "@school-os/contract";
import { InboxIcon, PencilIcon, SearchIcon, StarIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@school-os/ui/components/badge";
import { Button } from "@school-os/ui/components/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@school-os/ui/components/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@school-os/ui/components/input-group";
import { Page, PageHeader } from "@school-os/ui/components/page";
import { QueryError } from "@school-os/ui/components/query-error";
import { Skeleton } from "@school-os/ui/components/skeleton";
import { toast } from "@school-os/ui/components/toast";
import { ToggleGroup, ToggleGroupItem } from "@school-os/ui/components/toggle-group";
import { firstName } from "@school-os/ui/lib/format";
import { cn } from "@school-os/ui/lib/utils";
import { useMe, useRecipients, useThread, useThreads, useUpdateThread } from "../hooks.ts";
import { Compose, GroupCompose } from "./compose.tsx";
import { Conversation } from "./conversation.tsx";
import { Oversee } from "./oversee.tsx";
import {
  BackLink,
  focusIfLost,
  LabeledSelect,
  PersonAvatar,
  useDates,
  useThreadNames,
} from "./parts.tsx";

/**
 * Conversations between families and staff, only those the viewer is in (docs/privacy.md).
 * The list has the page to itself until a thread or a new message opens beside it; phones show one.
 */
export function InboxPage({
  threadId,
  anchor,
  compose = false,
  family,
  groupId,
}: {
  threadId?: string | undefined;
  anchor?: string | undefined;
  compose?: boolean | undefined;
  /** Who a new message starts with, when one of the recipients. */
  family?: { section: string; student: string } | undefined;
  /** A new message to this group's families. */
  groupId?: string | undefined;
}) {
  const { t } = useTranslation();
  const me = useMe();
  const staff = hasRole(me.person, "teacher") || hasRole(me.person, "admin");
  const [folder, setFolder] = useState<(typeof messageFolders)[number]>("inbox");
  const [choice, setSectionId] = useState<SectionId>();
  // A parent of several children (issue 760). Staff filter by class.
  const children = hasRole(me.person, "parent") && me.students.length > 1 ? me.students : [];
  const [child, setChild] = useState<PersonId>();
  const studentId = children.find((c) => c.id === child)?.id;
  const [q, setQ] = useState("");
  const [phrase, search] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => search(q.trim()), 200);
    return () => clearTimeout(timer);
  }, [q]);
  // The shell already observes this page. Keep the class picker mounted as searches load.
  const current = useThreads().data?.pages[0]?.classes;
  const sectionId =
    current && (current.length < 2 || !current.some((c) => c.id === choice)) ? undefined : choice;
  const threads = useThreads({ phrase, folder, sectionId, studentId });
  const classes = threads.data?.pages[0]?.classes ?? current;
  const showClassFilter = (staff || !hasRole(me.person, "parent")) && classes && classes.length > 1;
  const selected = useThread(compose ? undefined : threadId, anchor);
  const recipients = useRecipients();
  const shown = threads.isSuccess
    ? [
        ...new Map(
          threads.data.pages.flatMap((page) => page.items).map((item) => [item.id, item]),
        ).values(),
      ]
    : [];
  // They come first, so the rows are the count, unless more follow. A message can arrive between the
  // server's count and its rows.
  const loaded = shown.filter((th) => th.needsReply).length;
  const waiting =
    threads.hasNextPage && shown.at(-1)?.needsReply
      ? Math.max(loaded, threads.data?.pages[0]?.needsReply ?? 0)
      : loaded;
  const filtered = !!phrase || !!sectionId || !!studentId || folder !== "inbox";
  // "No reply needed" leaves with its row, so the focus goes to Undo, and from Undo to the row again.
  const noReply = useUpdateThread();
  const [undo, setUndo] = useState<{ threadId: string; messageId: string; name: string }>();
  const [restored, setRestored] = useState<string>();
  const searchBox = useRef<HTMLInputElement>(null);
  const rowOf = (id: string | undefined) => shown.find((th) => th.id === id);
  // Undone elsewhere, or a newer message from either side: this Undo is old news.
  const marked = rowOf(undo?.threadId);
  if (undo && marked && (marked.needsReply || marked.messages.at(-1)?.id !== undo.messageId))
    setUndo(undefined);
  // Only a row that waits again takes the focus, and only now, never later while someone types.
  if (restored && !rowOf(restored)?.needsReply) setRestored(undefined);
  const markNoReply = (id: string, noReplyTo: string | null, onSuccess: () => void) =>
    noReply.mutate(
      { threadId: id, noReplyTo },
      {
        onSuccess,
        onError: () => toast.add({ title: t("messages.notUpdated"), type: "error" }),
      },
    );
  const canWrite = (recipients.data?.length ?? 0) > 0;
  // Principal and Office may open others' threads with a reason; the server checks it again.
  const canOversee = holds(me.person, "overseeMessages");
  const absent = selected.isError && errorKind(selected.error) === "notFound";
  // Data stays through a failed refresh, with any reply being typed; a refusal forgets it.
  const open = selected.data;
  // Another's thread only ever answers "not found", and each refetch is pending again or may fail:
  // once asked for a reason, keep asking, or showing what it opened.
  const [overseen, setOverseen] = useState<string>();
  if (absent && canOversee && overseen !== threadId) setOverseen(threadId);
  const detailOpen = compose || !!threadId;
  // Below md (no sidebar beside the page) an open chat fills the screen, like any messaging app.
  const chatOpen = !compose && !!open;

  return (
    <Page>
      <PageHeader
        className={cn(chatOpen && "max-md:hidden")}
        title={t("messages.title")}
        actions={
          canWrite && (
            // While a new message is being written, it must not float over that form on a phone.
            <Button
              className={cn(compose && "max-md:hidden")}
              data-no-dock={compose || chatOpen || undefined}
              render={<Link to="/inbox" search={{ compose: true }} />}
            >
              <PencilIcon data-icon="inline-start" aria-hidden="true" />
              {t("messages.compose")}
            </Button>
          )
        }
      />
      <div
        className={cn(
          "grid grid-cols-1 gap-6",
          detailOpen && "lg:grid-cols-[2fr_3fr] lg:items-start",
        )}
      >
        <section
          aria-label={t("messages.list")}
          className={cn("flex min-w-0 flex-col gap-3", detailOpen && "max-lg:hidden")}
        >
          {children.length > 0 && (
            <ToggleGroup
              aria-label={t("messages.child")}
              value={[studentId ?? "all"]}
              onValueChange={([id]) => id && setChild(children.find((c) => c.id === id)?.id)}
              variant="outline"
              className="flex-wrap"
            >
              {[
                { id: "all", name: t("messages.allChildren") },
                ...children.map((c) => ({ id: c.id, name: firstName(c) })),
              ].map(({ id, name }) => (
                <ToggleGroupItem key={id} value={id} className="h-auto min-h-11 px-3 sm:min-h-8">
                  <bdi>{name}</bdi>
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          )}
          <div className={cn("grid gap-3", showClassFilter && "grid-cols-2")}>
            {showClassFilter && (
              <LabeledSelect
                label={t("messages.class")}
                value={sectionId ?? ""}
                onChange={(id) => setSectionId(classes.find((c) => c.id === id)?.id)}
                options={[
                  { value: "", label: t("messages.allClasses") },
                  ...classes.map((c) => ({ value: c.id, label: c.name })),
                ]}
              />
            )}
            <LabeledSelect
              label={t("messages.show")}
              value={folder}
              onChange={(v) => setFolder(messageFolders.find((f) => f === v) ?? "inbox")}
              options={messageFolders.map((f) => ({ value: f, label: t(`messages.folders.${f}`) }))}
            />
          </div>
          <InputGroup>
            <InputGroupAddon>
              <SearchIcon aria-hidden="true" />
            </InputGroupAddon>
            <InputGroupInput
              ref={searchBox}
              type="search"
              maxLength={200}
              aria-label={t("messages.search")}
              placeholder={t("messages.search")}
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </InputGroup>

          <output className="flex flex-wrap items-center gap-x-2 px-1 text-sm empty:hidden">
            {undo && (
              <>
                {t("messages.noReplyDone", { name: undo.name })}
                <Button
                  key={undo.messageId}
                  ref={focusIfLost}
                  variant="link"
                  className="min-h-11 px-1 sm:min-h-8"
                  onClick={() => {
                    // A search or a filter may leave the row out: then the focus goes to the search.
                    const listed = !!rowOf(undo.threadId);
                    if (!listed) searchBox.current?.focus();
                    markNoReply(undo.threadId, null, () => {
                      if (listed) setRestored(undo.threadId);
                      setUndo(undefined);
                    });
                  }}
                >
                  {t("messages.undo")}
                </Button>
              </>
            )}
          </output>

          {threads.isPending ? (
            <div
              aria-busy="true"
              aria-label={t("messages.loading")}
              className="flex flex-col gap-2"
            >
              {[1, 2, 3, 4].map((n) => (
                <Skeleton key={n} className="h-17 rounded-xl" />
              ))}
            </div>
          ) : threads.isError ? (
            <QueryError kind={errorKind(threads.error)} onRetry={threads.refetch} />
          ) : shown.length === 0 ? (
            <Empty className="rounded-xl border">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <InboxIcon aria-hidden="true" />
                </EmptyMedia>
                <EmptyTitle>{t("messages.none")}</EmptyTitle>
                <EmptyDescription>
                  {q ? t("messages.noMatch") : t("messages.emptyFolder")}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <div className="flex flex-col gap-4">
              {staff && !filtered && waiting === 0 && (
                <p className="px-1 text-sm text-muted-foreground">{t("messages.nobodyWaiting")}</p>
              )}
              {[
                { key: "needsReply", items: shown.filter((th) => th.needsReply) },
                { key: "starred", items: shown.filter((th) => !th.needsReply && th.starred) },
                { key: "rest", items: shown.filter((th) => !th.needsReply && !th.starred) },
              ]
                .filter((g) => g.items.length > 0)
                .map((g, _, groups) => (
                  <div key={g.key} className="flex flex-col gap-2">
                    {/* Headings only when there are groups to tell apart, and always for who is waiting. */}
                    {(groups.length > 1 || g.key === "needsReply") && (
                      <h3
                        id={`threads-${g.key}`}
                        className="flex items-center gap-1.5 px-1 text-sm font-medium text-muted-foreground"
                      >
                        {g.key === "starred" && (
                          <StarIcon aria-hidden="true" className="size-3.5 fill-current" />
                        )}
                        {g.key === "needsReply"
                          ? t("messages.needsReply")
                          : g.key === "starred"
                            ? t("messages.starred")
                            : t("messages.everythingElse")}
                        {g.key === "needsReply" && (
                          <Badge variant="secondary" className="tabular-nums">
                            {waiting}
                          </Badge>
                        )}
                      </h3>
                    )}
                    <ul
                      aria-labelledby={
                        groups.length > 1 || g.key === "needsReply" ? `threads-${g.key}` : undefined
                      }
                      className="@container flex flex-col divide-y overflow-hidden rounded-xl border bg-card"
                    >
                      {g.items.map((th) => (
                        <ThreadRow
                          key={th.id}
                          thread={th}
                          selected={th.id === threadId}
                          focused={th.id === restored}
                          onFocused={() => setRestored(undefined)}
                          onNoReply={(messageId, name) =>
                            markNoReply(th.id, messageId, () =>
                              setUndo({ threadId: th.id, messageId, name }),
                            )
                          }
                        />
                      ))}
                    </ul>
                  </div>
                ))}
            </div>
          )}
          {threads.hasNextPage && (
            <Button
              variant="outline"
              className="w-full"
              disabled={threads.isFetchingNextPage}
              onClick={() => void threads.fetchNextPage()}
            >
              {t("messages.olderConversations")}
            </Button>
          )}
          <Link
            to="/quiet-hours"
            className="flex min-h-6 w-fit items-center px-1 text-sm text-primary underline"
          >
            {t("messages.quietHours")}
          </Link>
        </section>

        <div className="min-w-0 empty:hidden lg:sticky lg:top-20">
          {compose && groupId ? (
            <GroupCompose groupId={groupId} />
          ) : compose ? (
            recipients.data ? (
              <Compose classes={recipients.data} family={family} />
            ) : recipients.isError ? (
              <>
                <BackLink />
                <QueryError kind={errorKind(recipients.error)} onRetry={recipients.refetch} />
              </>
            ) : (
              <Skeleton className="h-48 rounded-xl" />
            )
          ) : open ? (
            <Conversation key={open.id + ":" + (anchor ?? "")} thread={open} anchor={anchor} />
          ) : threadId && canOversee && overseen === threadId ? (
            <Oversee key={threadId} threadId={threadId} />
          ) : threadId && selected.isPending ? (
            <Skeleton className="h-48 rounded-xl" />
          ) : threadId && selected.isError && !absent ? (
            <>
              <BackLink />
              <QueryError kind={errorKind(selected.error)} onRetry={selected.refetch} />
            </>
          ) : threadId && absent ? (
            <div className="flex flex-col gap-3 rounded-xl border bg-card p-4">
              <BackLink />
              <p role="alert">{t("messages.notFound")}</p>
            </div>
          ) : null}
        </div>
      </div>
    </Page>
  );
}

function ThreadRow({
  thread: th,
  selected,
  focused,
  onFocused,
  onNoReply,
}: {
  thread: ThreadWithPeople;
  selected: boolean;
  /** Takes the focus once, then says so. */
  focused: boolean;
  onFocused: () => void;
  onNoReply: (messageId: string, name: string) => void;
}) {
  const { t } = useTranslation();
  const me = useMe();
  const dates = useDates();
  const { lead, role, who, writer } = useThreadNames()(th);
  const last = th.messages.at(-1);
  // On hover and focus, and always where nothing hovers. Its label is also laid out, unseen, at the end of
  // the second line, so the message is cut short beside the button and never runs under it.
  const label = "ps-1.5 text-[0.8rem] font-medium whitespace-nowrap";
  // Each text is cut short at its own end: in one line an English subject on an Arabic page would lose
  // its beginning. What follows a name or a subject takes only the room that is left.
  const line =
    "flex min-w-0 flex-1 items-baseline gap-1 truncate large-text:@max-[12em]:inline large-text:@max-[12em]:whitespace-normal";
  const clip = "min-w-0 overflow-hidden text-ellipsis";
  const rest =
    "flex min-w-0 flex-1 basis-0 items-baseline gap-1 overflow-hidden text-muted-foreground large-text:@max-[12em]:inline";
  return (
    <li className="group/row relative">
      <Link
        ref={
          focused
            ? (link: HTMLAnchorElement | null) => {
                if (!link) return;
                focusIfLost(link);
                onFocused();
              }
            : undefined
        }
        to="/inbox"
        search={{ c: th.id }}
        aria-current={selected ? "true" : undefined}
        className="flex items-center gap-3 p-3 outline-none large-text:@max-[12em]:flex-wrap hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring focus-visible:ring-inset aria-[current]:bg-accent"
      >
        <PersonAvatar
          person={th.about?.children[0] ?? th.participants.find((p) => p.id !== me.person.id)}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-sm large-text:break-words large-text:@max-[12em]:basis-full">
          <div className="flex items-baseline gap-2 large-text:@max-[12em]:flex-wrap">
            <span className={cn(line, "large-text:@max-[12em]:basis-full")}>
              <span dir="auto" className={cn(clip, "text-base", th.unread && "font-semibold")}>
                {lead}
              </span>
              {[role, who].map(
                (text, n) =>
                  text && (
                    <span key={n} className={cn(rest, n === 0 && "shrink-0 flex-none")}>
                      {" "}
                      <span className="shrink-0">·</span>{" "}
                      <span dir="auto" className={clip}>
                        {text}
                      </span>
                    </span>
                  ),
              )}
            </span>
            {th.starred && (
              <StarIcon
                aria-label={t("messages.starred")}
                className="size-3.5 shrink-0 self-center fill-current text-muted-foreground"
              />
            )}
            {last && (
              <time dateTime={last.sentAt} className="shrink-0 text-xs text-muted-foreground">
                {dates.short(last.sentAt)}
              </time>
            )}
          </div>
          <div className="flex items-baseline">
            <span className={cn(line, "text-muted-foreground")}>
              {th.sectionName && (
                <>
                  <span dir="auto" className={cn(clip, "max-w-1/2 shrink-0")}>
                    {th.sectionName}
                  </span>{" "}
                  <span>·</span>{" "}
                </>
              )}
              {th.unread && <span className="sr-only">{t("messages.unread")}: </span>}
              <span
                dir="auto"
                className={cn(clip, "text-foreground", th.unread && "font-semibold")}
              >
                {th.subject}
              </span>
              {last && (
                <span className={rest}>
                  {" "}
                  <span className="shrink-0">·</span>{" "}
                  {(last.authorId === me.person.id || writer) && (
                    <span className="shrink-0">
                      {writer ? <bdi>{writer}:</bdi> : t("messages.youPrefix")}{" "}
                    </span>
                  )}
                  <span dir="auto" className={clip}>
                    {last.body}
                  </span>
                </span>
              )}
            </span>
            {th.needsReply && (
              <span
                aria-hidden="true"
                className={cn(
                  label,
                  "invisible hidden shrink-0 group-focus-within/row:inline group-hover/row:inline large-text:hidden! [@media(hover:none)]:inline",
                )}
              >
                {t("messages.noReplyNeeded")}
              </span>
            )}
          </div>
        </div>
      </Link>
      {th.needsReply && last && (
        <Button
          variant="ghost"
          size="sm"
          className={cn(
            label,
            "absolute end-1 bottom-2 pe-2 large-text:static large-text:ms-auto large-text:flex [@media(hover:hover)]:not-group-focus-within/row:not-group-hover/row:opacity-0 [@media(hover:none)]:bottom-0 [@media(hover:none)]:h-11",
          )}
          aria-label={t("messages.noReplyTo", { name: lead })}
          onClick={() => onNoReply(last.id, lead)}
        >
          {t("messages.noReplyNeeded")}
        </Button>
      )}
    </li>
  );
}
