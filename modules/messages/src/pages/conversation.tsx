import { Link, useNavigate } from "@tanstack/react-router";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowLeftIcon,
  ArrowUpIcon,
  MailIcon,
  StarIcon,
} from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { ThreadWithPeople } from "@school-os/contract";
import { Button } from "@school-os/ui/components/button";
import { Textarea } from "@school-os/ui/components/textarea";
import { toast } from "@school-os/ui/components/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "@school-os/ui/components/tooltip";
import { useDraft } from "@school-os/ui/lib/drafts";
import { addDays, relativeDay, shortDate, time } from "@school-os/ui/lib/format";
import { cn } from "@school-os/ui/lib/utils";
import { useMe, useSend, useUpdateThread } from "../hooks.ts";
import { usePersonName } from "./parts.tsx";

/**
 * A chat: a top bar, the messages scrolling in the middle, and the reply box held at the bottom.
 * Below md, where the sidebar becomes a slide-out menu, it is pinned to the screen under the app bar
 * (top-14 is the bar's h-14). From md up the sidebar sits beside the page, so it stays in the page.
 */
/** One conversation. `overseen`: Principal or Office reading a thread they are not in, read only. */
export function Conversation({
  thread,
  overseen = false,
}: {
  thread: ThreadWithPeople;
  overseen?: boolean;
}) {
  const { t } = useTranslation();
  const me = useMe();
  const meId = me.person.id;
  const name = usePersonName();
  const navigate = useNavigate();
  const [body, setBody] = useDraft(`message:${thread.id}`);
  const update = useUpdateThread();
  const { mutate } = update;
  const send = useSend();
  const scroller = useRef<HTMLOListElement>(null);
  const back = () => void navigate({ to: "/inbox" });
  const others = thread.participants.filter((p) => p.id !== meId);
  const nameOf = (id: string) => {
    const p = thread.participants.find((x) => x.id === id);
    return p ? name(p) : "";
  };
  const dayLabel = (day: string) =>
    day === me.today || day === addDays(me.today, -1) ? relativeDay(day, me.today) : shortDate(day);

  // Opening a conversation reads it, as in any inbox.
  useEffect(() => {
    if (thread.unread && !overseen) mutate({ threadId: thread.id, unread: false });
  }, [thread.unread, thread.id, mutate, overseen]);

  // The newest message sits just above the reply box, on opening and after each send.
  const count = thread.messages.length;
  useEffect(() => {
    const el = scroller.current;
    if (el && count) el.scrollTop = el.scrollHeight;
  }, [count]);

  return (
    <article
      aria-labelledby="thread-title"
      className="flex flex-col overflow-hidden bg-card max-md:fixed max-md:inset-x-0 max-md:top-14 max-md:bottom-0 md:h-[calc(100dvh-12rem)] md:min-h-96 md:rounded-xl md:border"
    >
      <header className="flex items-center gap-1 border-b px-2 py-2 lg:px-4 lg:py-3">
        <Link
          to="/inbox"
          aria-label={t("messages.back")}
          className="grid size-9 shrink-0 place-items-center rounded-lg outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring lg:hidden"
        >
          <ArrowLeftIcon aria-hidden="true" className="size-5 rtl:rotate-180" />
        </Link>
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 id="thread-title" dir="auto" className="truncate font-heading font-semibold">
            {thread.subject}
          </h2>
          <p className="truncate text-sm text-muted-foreground">
            {thread.sectionName && `${thread.sectionName} · `}
            {others.length ? others.map(name).join(", ") : t("messages.onlyYou")}
          </p>
        </div>
        {/* Same-size icon buttons, so they line up; each names itself on hover and focus. */}
        {!overseen && (
          <>
            <IconAction
              label={thread.starred ? t("messages.unstar") : t("messages.star")}
              pressed={thread.starred}
              onClick={() => update.mutate({ threadId: thread.id, starred: !thread.starred })}
            >
              <StarIcon aria-hidden="true" className={cn(thread.starred && "fill-current")} />
            </IconAction>
            <IconAction
              label={t("messages.markUnread")}
              onClick={() =>
                update.mutate({ threadId: thread.id, unread: true }, { onSuccess: back })
              }
            >
              <MailIcon aria-hidden="true" />
            </IconAction>
            <IconAction
              label={thread.archived ? t("messages.unarchive") : t("messages.archive")}
              onClick={() =>
                update.mutate(
                  { threadId: thread.id, archived: !thread.archived },
                  { onSuccess: back },
                )
              }
            >
              {thread.archived ? (
                <ArchiveRestoreIcon aria-hidden="true" />
              ) : (
                <ArchiveIcon aria-hidden="true" />
              )}
            </IconAction>
          </>
        )}
      </header>

      <ol ref={scroller} className="flex flex-1 flex-col overflow-y-auto px-4 py-3">
        {thread.messages.map((m, i) => {
          const mine = m.authorId === meId;
          const prev = thread.messages[i - 1];
          const day = m.sentAt.slice(0, 10);
          const newDay = prev?.sentAt.slice(0, 10) !== day;
          // A name only where the speaker changes; my own messages need none.
          const showName = !mine && (newDay || prev?.authorId !== m.authorId);
          return (
            <li key={m.id} className="flex flex-col">
              {newDay && (
                <p className="my-3 self-center rounded-full bg-muted px-3 py-0.5 text-xs font-medium text-muted-foreground first-letter:uppercase">
                  {dayLabel(day)}
                </p>
              )}
              <div
                className={cn(
                  "flex flex-col gap-0.5",
                  mine ? "items-end" : "items-start",
                  !newDay && "mt-2",
                )}
              >
                {showName && (
                  <span className="px-1 text-xs font-medium text-muted-foreground">
                    {nameOf(m.authorId)}
                  </span>
                )}
                <p
                  dir="auto"
                  className={cn(
                    "max-w-[85%] rounded-2xl px-4 py-2 whitespace-pre-wrap",
                    mine ? "bg-primary text-primary-foreground" : "bg-muted text-foreground",
                  )}
                >
                  {mine && <span className="sr-only">{t("messages.you")}: </span>}
                  {m.body}
                </p>
                <time dateTime={m.sentAt} className="px-1 text-xs text-muted-foreground">
                  {time(m.sentAt)}
                </time>
              </div>
            </li>
          );
        })}
      </ol>

      {overseen ? (
        <p className="border-t p-3 text-sm text-muted-foreground">
          {t("messages.oversee.readOnly")}
        </p>
      ) : (
        <form
          className="flex items-end gap-2 border-t p-2 lg:p-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!body.trim()) return;
            send.mutate(
              { threadId: thread.id, body },
              {
                onSuccess: () => setBody(""),
                onError: () => toast.add({ title: t("messages.notSent"), type: "error" }),
              },
            );
          }}
        >
          <label htmlFor="reply" className="sr-only">
            {t("messages.reply")}
          </label>
          <Textarea
            id="reply"
            dir="auto"
            rows={1}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder={t("messages.replyPlaceholder")}
            className="max-h-40 min-h-10 flex-1 resize-none rounded-2xl"
          />
          {/* Send shows once there is something to send, so it never sits there looking broken. */}
          {body.trim() && (
            <Button
              type="submit"
              size="icon-lg"
              className="rounded-full"
              aria-label={send.isPending ? t("messages.sending") : t("messages.send")}
              disabled={send.isPending}
            >
              <ArrowUpIcon aria-hidden="true" />
            </Button>
          )}
        </form>
      )}
    </article>
  );
}

/** An icon-only button whose name shows on hover and focus and is read by screen readers. */
function IconAction({
  label,
  pressed,
  onClick,
  children,
}: {
  label: string;
  pressed?: boolean | undefined;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            aria-label={label}
            {...(pressed !== undefined && { "aria-pressed": pressed })}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
