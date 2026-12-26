import { Link } from "@tanstack/react-router";
import { errorKind, hasRole, holds, messageFolders, type SectionId } from "@school-os/contract";
import { InboxIcon, PencilIcon, SearchIcon, StarIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { InboxThread } from "@school-os/contract";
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
import { messageIcon } from "@school-os/ui/lib/icons";
import { cn } from "@school-os/ui/lib/utils";
import { useMe, useRecipients, useThread, useThreads } from "../hooks.ts";
import { Compose, GroupCompose } from "./compose.tsx";
import { Conversation } from "./conversation.tsx";
import { Oversee } from "./oversee.tsx";
import {
  BackLink,
  LabeledSelect,
  PersonAvatar,
  useDates,
  usePersonName,
  useWriterWords,
} from "./parts.tsx";

/**
 * Conversations between families and staff, only those the viewer is in (docs/privacy.md).
 * The list sits on the start side, the open thread or a new message on the end side; phones show one.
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
  const meId = me.person.id;
  const [folder, setFolder] = useState<(typeof messageFolders)[number]>("inbox");
  const [choice, setSectionId] = useState<SectionId>();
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
  const threads = useThreads({ phrase, folder, sectionId });
  const classes = threads.data?.pages[0]?.classes ?? current;
  const showClassFilter = !hasRole(me.person, "parent") && classes && classes.length > 1;
  const selected = useThread(compose ? undefined : threadId, anchor);
  const recipients = useRecipients();
  const shown = threads.isSuccess
    ? [
        ...new Map(
          threads.data.pages.flatMap((page) => page.items).map((item) => [item.id, item]),
        ).values(),
      ]
    : [];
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
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[2fr_3fr] lg:items-start">
        <section
          aria-label={t("messages.list")}
          className={cn("flex min-w-0 flex-col gap-3", detailOpen && "max-lg:hidden")}
        >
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
              type="search"
              maxLength={200}
              aria-label={t("messages.search")}
              placeholder={t("messages.search")}
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </InputGroup>

          {threads.isPending ? (
            <div
              aria-busy="true"
              aria-label={t("messages.loading")}
              className="flex flex-col gap-2"
            >
              {[1, 2, 3, 4].map((n) => (
                <Skeleton key={n} className="h-20 rounded-xl" />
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
              {[
                { key: "starred", items: shown.filter((th) => th.starred) },
                { key: "rest", items: shown.filter((th) => !th.starred) },
              ]
                .filter((g) => g.items.length > 0)
                .map((g, _, groups) => (
                  <div key={g.key} className="flex flex-col gap-2">
                    {/* Headings only when there are two groups to tell apart. */}
                    {groups.length > 1 && (
                      <h3 className="flex items-center gap-1.5 px-1 text-sm font-medium text-muted-foreground">
                        {g.key === "starred" && (
                          <StarIcon aria-hidden="true" className="size-3.5 fill-current" />
                        )}
                        {g.key === "starred" ? t("messages.starred") : t("messages.everythingElse")}
                      </h3>
                    )}
                    <ul className="@container flex flex-col divide-y overflow-hidden rounded-xl border bg-card">
                      {g.items.map((th) => (
                        <ThreadRow
                          key={th.id}
                          thread={th}
                          meId={meId}
                          selected={th.id === threadId}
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

        <div className={cn("min-w-0 lg:sticky lg:top-20", !detailOpen && "max-lg:hidden")}>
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
          ) : (
            <Empty className="hidden rounded-xl border border-dashed lg:flex">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <messageIcon.message aria-hidden="true" />
                </EmptyMedia>
                <EmptyTitle>{t("messages.pick")}</EmptyTitle>
                <EmptyDescription>
                  {canWrite ? t("messages.pickOrWrite") : t("messages.pickHint")}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </div>
      </div>
    </Page>
  );
}

function ThreadRow({
  thread: th,
  meId,
  selected,
}: {
  thread: InboxThread;
  meId: string;
  selected: boolean;
}) {
  const { t } = useTranslation();
  const name = usePersonName();
  const dates = useDates();
  const writerWords = useWriterWords();
  // Who a reply reaches now, not everyone who ever wrote here (issue 972).
  const others = th.participants.filter((p) => p.id !== meId && th.participantIds.includes(p.id));
  const last = th.messages.at(-1);
  const who = writerWords(
    th,
    others.map((p) => p.id),
  );
  return (
    <li>
      <Link
        to="/inbox"
        search={{ c: th.id }}
        aria-current={selected ? "true" : undefined}
        className="flex gap-3 p-3 outline-none large-text:@max-[12em]:flex-wrap hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring focus-visible:ring-inset aria-[current]:bg-accent"
      >
        <PersonAvatar person={others[0]} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5 large-text:break-words large-text:@max-[12em]:basis-full">
          <div className="flex items-baseline gap-2 large-text:@max-[12em]:flex-wrap">
            <span
              className={cn(
                "min-w-0 flex-1 truncate large-text:@max-[12em]:basis-full large-text:@max-[12em]:whitespace-normal",
                th.unread && "font-semibold",
              )}
            >
              {others.length ? others.map(name).join(", ") : t("messages.onlyYou")}
            </span>
            {last && (
              <time dateTime={last.sentAt} className="shrink-0 text-xs text-muted-foreground">
                {dates.short(last.sentAt)}
              </time>
            )}
          </div>
          {who && (
            <span className="truncate text-xs text-muted-foreground large-text:@max-[12em]:whitespace-normal">
              {who}
            </span>
          )}
          <span
            dir="auto"
            className={cn(
              "truncate text-sm large-text:@max-[12em]:whitespace-normal",
              th.unread ? "font-semibold" : "font-medium",
            )}
          >
            {th.unread && <span className="sr-only">{t("messages.unread")}: </span>}
            {th.subject}
          </span>
          {last && (
            <span className="truncate text-sm text-muted-foreground">
              {last.authorId === meId && `${t("messages.youPrefix")} `}
              <bdi dir="auto">{last.body}</bdi>
            </span>
          )}
          {(th.sectionName || th.starred || th.messageCount > 1) && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              {th.sectionName && <span className="font-medium">{th.sectionName}</span>}
              {th.starred && (
                <StarIcon aria-label={t("messages.starred")} className="size-3.5 fill-current" />
              )}
              {th.messageCount > 1 && (
                <span>{t("messages.count", { count: th.messageCount })}</span>
              )}
            </div>
          )}
        </div>
        {th.unread && (
          <span
            aria-hidden="true"
            className="mt-1.5 size-2.5 shrink-0 rounded-full bg-muted-foreground"
          />
        )}
      </Link>
    </li>
  );
}
