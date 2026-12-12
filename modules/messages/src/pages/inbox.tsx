import { Link } from "@tanstack/react-router";
import { errorKind, hasRole, holds } from "@school-os/contract";
import { InboxIcon, PencilIcon, SearchIcon, StarIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ThreadWithPeople } from "@school-os/contract";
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
import { FOLDERS, filterThreads, threadClasses, type Folder } from "../filter.ts";
import { useMe, useRecipients, useThreads } from "../hooks.ts";
import { Compose } from "./compose.tsx";
import { Conversation } from "./conversation.tsx";
import { Oversee } from "./oversee.tsx";
import { BackLink, LabeledSelect, PersonAvatar, useDates, usePersonName } from "./parts.tsx";

/**
 * Conversations between families and staff, only those the viewer is in (docs/privacy.md).
 * The list sits on the start side, the open thread or a new message on the end side; phones show one.
 */
export function InboxPage({
  threadId,
  compose = false,
}: {
  threadId?: string | undefined;
  compose?: boolean | undefined;
}) {
  const { t } = useTranslation();
  const me = useMe();
  const meId = me.person.id;
  const [folder, setFolder] = useState<Folder>("inbox");
  const [sectionId, setSectionId] = useState("");
  const [q, setQ] = useState("");
  const threads = useThreads();
  const recipients = useRecipients();
  const all = threads.data ?? [];
  const shown = filterThreads(all, { folder, sectionId: sectionId || undefined, q, meId });
  const classes = threadClasses(all);
  // Parents have a few threads, so the class filter would only add noise.
  const showClassFilter = !hasRole(me.person, "parent") && classes.length > 1;
  const canWrite = (recipients.data?.length ?? 0) > 0;
  // Principal and Office may open others' threads with a reason; the server checks it again.
  const canOversee = holds(me.person, "overseeMessages");
  const open = all.find((th) => th.id === threadId);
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
            <Button render={<Link to="/inbox" search={{ compose: true }} />}>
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
                value={sectionId}
                onChange={setSectionId}
                options={[
                  { value: "", label: t("messages.allClasses") },
                  ...classes.map((c) => ({ value: c.id, label: c.name })),
                ]}
              />
            )}
            <LabeledSelect
              label={t("messages.show")}
              value={folder}
              onChange={(v) => setFolder(FOLDERS.find((f) => f === v) ?? "inbox")}
              options={FOLDERS.map((f) => ({ value: f, label: t(`messages.folders.${f}`) }))}
            />
          </div>
          <InputGroup>
            <InputGroupAddon>
              <SearchIcon aria-hidden="true" />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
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
                    <ul className="flex flex-col divide-y overflow-hidden rounded-xl border bg-card">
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
        </section>

        <div className={cn("min-w-0 lg:sticky lg:top-20", !detailOpen && "max-lg:hidden")}>
          {compose ? (
            <Compose classes={recipients.data ?? []} />
          ) : open ? (
            <Conversation key={open.id} thread={open} />
          ) : threadId && threads.data && canOversee ? (
            <Oversee key={threadId} threadId={threadId} />
          ) : threadId && threads.data ? (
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
  thread: ThreadWithPeople;
  meId: string;
  selected: boolean;
}) {
  const { t } = useTranslation();
  const name = usePersonName();
  const dates = useDates();
  const others = th.participants.filter((p) => p.id !== meId);
  const last = th.messages.at(-1);
  return (
    <li>
      <Link
        to="/inbox"
        search={{ c: th.id }}
        aria-current={selected ? "true" : undefined}
        className="flex gap-3 p-3 outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring focus-visible:ring-inset aria-[current]:bg-accent"
      >
        <PersonAvatar person={others[0]} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex items-baseline gap-2">
            <span className={cn("min-w-0 flex-1 truncate", th.unread && "font-semibold")}>
              {others.length ? others.map(name).join(", ") : t("messages.onlyYou")}
            </span>
            {last && (
              <time dateTime={last.sentAt} className="shrink-0 text-xs text-muted-foreground">
                {dates.short(last.sentAt)}
              </time>
            )}
          </div>
          <span
            dir="auto"
            className={cn("truncate text-sm", th.unread ? "font-semibold" : "font-medium")}
          >
            {th.unread && <span className="sr-only">{t("messages.unread")}: </span>}
            {th.subject}
          </span>
          {last && (
            <span className="truncate text-sm text-muted-foreground">
              {last.authorId === meId && `${t("messages.youPrefix")} `}
              <bdi>{last.body}</bdi>
            </span>
          )}
          {(th.sectionName || th.starred || th.messages.length > 1) && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              {th.sectionName && <span className="font-medium">{th.sectionName}</span>}
              {th.starred && (
                <StarIcon aria-label={t("messages.starred")} className="size-3.5 fill-current" />
              )}
              {th.messages.length > 1 && (
                <span>{t("messages.count", { count: th.messages.length })}</span>
              )}
            </div>
          )}
        </div>
        {th.unread && (
          <span
            aria-hidden="true"
            className="mt-1.5 size-2.5 shrink-0 rounded-full bg-foreground"
          />
        )}
      </Link>
    </li>
  );
}
