import { Link, useNavigate } from "@tanstack/react-router";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowLeftIcon,
  ArrowUpIcon,
  MailIcon,
  StarIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { errorKind, hasRole, type MessageCursor, type ThreadWithPeople } from "@school-os/contract";
import { Button } from "@school-os/ui/components/button";
import { QueryError } from "@school-os/ui/components/query-error";
import { Textarea } from "@school-os/ui/components/textarea";
import { toast } from "@school-os/ui/components/toast";
import { isSendKey } from "@school-os/ui/lib/send-keys";
import { Tooltip, TooltipContent, TooltipTrigger } from "@school-os/ui/components/tooltip";
import { useDraft } from "@school-os/ui/lib/drafts";
import { addDays, clockTime, relativeDay, shortDate, time } from "@school-os/ui/lib/format";
import { cn } from "@school-os/ui/lib/utils";
import { useEarlier, useMe, usePendingReplies, useSend, useUpdateThread } from "../hooks.ts";
import {
  EnterHint,
  focusIfLost,
  useAsFamily,
  useEnterSends,
  useNameList,
  usePersonName,
  useThreadNames,
  useWriterWords,
} from "./parts.tsx";

/**
 * A chat: a top bar, the messages scrolling in the middle, and the reply box held at the bottom.
 * Below md, where the sidebar becomes a slide-out menu, it is pinned to the screen under the app bar
 * (top-14 is the bar's h-14). From md up the sidebar sits beside the page, so it stays in the page.
 */
/** A reason is present only for an audited, read-only view by Principal or Office. */
export function Conversation({
  thread,
  reason,
  anchor,
}: {
  thread: ThreadWithPeople;
  reason?: string;
  anchor?: string | undefined;
}) {
  const overseen = !!reason;
  const [pages, setPages] = useState<MessageCursor[]>([]);
  const earlier = useEarlier(thread.id, reason);
  const showPage = (next: MessageCursor[]) => {
    const before = next.at(-1);
    if (before) earlier.mutate(before);
    else earlier.reset();
    setPages(next);
  };
  const page = pages.length ? earlier.data : thread;
  const oldest = page?.messages[0];
  const { t } = useTranslation();
  const me = useMe();
  const meId = me.person.id;
  const name = usePersonName();
  const navigate = useNavigate();
  const [body, setBody] = useDraft(`message:${thread.id}`);
  const enterSends = useEnterSends();
  const update = useUpdateThread();
  const { mutate } = update;
  const send = useSend({
    // Refused: the reply goes back in the box, above anything typed since, to send again.
    onError: (failed) => {
      setBody((saved) => (saved ? `${failed}\n${saved}` : failed));
      toast.add({ title: t("messages.notSent"), type: "error" });
    },
  });
  const waiting = usePendingReplies(thread.id);
  const scroller = useRef<HTMLOListElement>(null);
  const back = () => void navigate({ to: "/inbox" });
  const notUpdated = () => toast.add({ title: t("messages.notUpdated"), type: "error" });
  // Who a reply reaches now, not everyone who ever wrote here (issue 972).
  const others = thread.participants.filter(
    (p) => p.id !== meId && thread.participantIds.includes(p.id),
  );
  // Staff learn that a reply doesn't reach someone, never why: they may have left (issue 789).
  const nameList = useNameList();
  const staff = hasRole(me.person, "teacher") || hasRole(me.person, "admin");
  const asFamily = useAsFamily()(thread);
  const gone = thread.participants.filter(
    (p) => p.id !== meId && !thread.participantIds.includes(p.id),
  );
  const unreachable = staff && !overseen && gone.length > 0 && (
    <p className="border-t px-3 pt-2 text-sm text-muted-foreground last:pb-2">
      {t("messages.unreachable", { names: nameList(gone) })}
    </p>
  );
  const nameOf = (id: string) => {
    const p = thread.participants.find((x) => x.id === id);
    return p ? name(p) : "";
  };
  const writerWords = useWriterWords();
  const { lead, role, everyone } = useThreadNames()(thread);
  const dayLabel = (day: string) =>
    day === me.today || day === addDays(me.today, -1) ? relativeDay(day, me.today) : shortDate(day);

  // Opening a conversation reads it, as in any inbox.
  useEffect(() => {
    if (thread.unread && !overseen && !anchor) mutate({ threadId: thread.id, unread: false });
  }, [thread.unread, thread.id, mutate, overseen, anchor]);

  // The newest message sits just above the reply box, on opening and after each send.
  const count = page?.messages.length;
  const newest = page?.messages.at(-1)?.id;
  const pending = waiting.length;
  useEffect(() => {
    const el = scroller.current;
    if (el && (count || pending) && newest) {
      // At large text the block around the list scrolls, header and all.
      for (const box of [el, el.parentElement]) if (box) box.scrollTop = box.scrollHeight;
    }
  }, [count, newest, pending]);

  return (
    <article
      aria-labelledby="thread-title"
      className="@container flex flex-col overflow-hidden bg-card max-md:fixed max-md:inset-x-0 max-md:top-14 max-md:bottom-[var(--phone-bar,0px)] md:h-[calc(100dvh-12rem)] md:min-h-96 md:rounded-xl md:border"
    >
      {/* Large text on a phone: the header can't stay put and be read, so it scrolls with the messages. */}
      <div className="flex min-h-0 flex-1 flex-col large-text:@max-[15em]:overflow-y-auto">
        <header className="flex items-center gap-1 border-b px-2 py-2 large-text:@max-[15em]:flex-wrap lg:px-4 lg:py-3">
          <Link
            to="/inbox"
            aria-label={t("messages.back")}
            className="grid size-9 shrink-0 place-items-center rounded-lg outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring lg:hidden"
          >
            <ArrowLeftIcon aria-hidden="true" className="size-5 rtl:rotate-180" />
          </Link>
          <div className="flex min-w-0 flex-1 flex-col large-text:@max-[15em]:order-last large-text:@max-[15em]:basis-full large-text:@max-[15em]:*:whitespace-normal large-text:@max-[15em]:*:break-words">
            <h2 id="thread-title" dir="auto" className="font-heading font-bold break-words">
              {lead}
            </h2>
            <p className="line-clamp-2 text-sm text-muted-foreground">
              <bdi>{thread.subject}</bdi>
              {role && ` · ${role}`}
              {everyone && (
                <>
                  {" · "}
                  <bdi>{everyone}</bdi>
                </>
              )}
              {thread.sectionName && ` · ${thread.sectionName}`}
            </p>
          </div>
          {/* Same-size icon buttons, so they line up; each names itself on hover and focus. */}
          {!overseen && (
            <>
              <IconAction
                label={thread.starred ? t("messages.unstar") : t("messages.star")}
                pressed={thread.starred}
                onClick={() =>
                  update.mutate(
                    { threadId: thread.id, starred: !thread.starred },
                    { onError: notUpdated },
                  )
                }
              >
                <StarIcon aria-hidden="true" className={cn(thread.starred && "fill-current")} />
              </IconAction>
              <IconAction
                label={t("messages.markUnread")}
                onClick={() =>
                  update.mutate(
                    { threadId: thread.id, unread: true },
                    { onSuccess: back, onError: notUpdated },
                  )
                }
              >
                <MailIcon aria-hidden="true" />
              </IconAction>
              <IconAction
                label={thread.archived ? t("messages.unarchive") : t("messages.archive")}
                onClick={() =>
                  update.mutate(
                    { threadId: thread.id, archived: !thread.archived },
                    { onSuccess: back, onError: notUpdated },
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

        <ol
          ref={scroller}
          className="flex flex-1 flex-col overflow-y-auto px-4 py-3 large-text:@max-[15em]:flex-none large-text:@max-[15em]:overflow-visible"
        >
          {page?.hasOlder && oldest && (
            <li className="flex justify-center py-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => showPage([...pages, { id: oldest.id, sentAt: oldest.sentAt }])}
              >
                {t("messages.older")}
              </Button>
            </li>
          )}
          {earlier.isPending && (
            <li>
              <output>{t("messages.loadingPage")}</output>
            </li>
          )}
          {earlier.isError && (
            <li>
              <QueryError kind={errorKind(earlier.error)} onRetry={() => showPage(pages)} />
            </li>
          )}
          {page?.messages.map((m, i) => {
            const mine = m.authorId === meId;
            const prev = page.messages[i - 1];
            const day = m.sentAt.slice(0, 10);
            const newDay = prev?.sentAt.slice(0, 10) !== day;
            // A name only where the speaker changes; my own messages need none.
            const showName = !mine && (newDay || prev?.authorId !== m.authorId);
            const who = showName && writerWords(thread, m.authorId);
            return (
              <li
                key={m.id}
                aria-current={m.id === anchor ? "true" : undefined}
                className="flex flex-col rounded-lg aria-current:ring-2 aria-current:ring-ring"
              >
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
                      <bdi>{nameOf(m.authorId)}</bdi>
                      {who && ` · ${who}`}
                    </span>
                  )}
                  <p
                    dir="auto"
                    className={cn(
                      "max-w-[85%] rounded-2xl px-4 py-2 whitespace-pre-wrap",
                      mine
                        ? "bg-own-message text-own-message-foreground"
                        : "bg-muted text-foreground",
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
          {pages.length > 0 && (
            <li className="flex flex-wrap justify-center gap-2 py-2">
              <Button
                size="sm"
                variant="outline"
                disabled={earlier.isPending}
                onClick={() => showPage(pages.slice(0, -1))}
              >
                {t("messages.newer")}
              </Button>
              {pages.length > 1 && (
                <Button size="sm" variant="outline" onClick={() => showPage([])}>
                  {t("messages.latest")}
                </Button>
              )}
            </li>
          )}
          {waiting.map((reply, i) => (
            <li key={i} className="mt-2 flex flex-col items-end gap-0.5">
              <p
                dir="auto"
                className="max-w-[85%] rounded-2xl bg-own-message px-4 py-2 whitespace-pre-wrap text-own-message-foreground"
              >
                <span className="sr-only">{t("messages.you")}: </span>
                {reply}
              </p>
              <span className="px-1 text-xs text-muted-foreground">
                {/* Every reply waits here while it sends; only offline is it really waiting. */}
                {navigator.onLine ? t("messages.sending") : t("messages.waiting")}
              </span>
            </li>
          ))}
        </ol>
      </div>

      {unreachable}
      {!anchor && !overseen && <NoReplyNeeded thread={thread} />}
      {anchor ? (
        <Button
          variant="outline"
          onClick={() => void navigate({ to: "/inbox", search: { c: thread.id } })}
        >
          {t("messages.latest")}
        </Button>
      ) : overseen ? (
        <p className="border-t p-3 text-sm text-muted-foreground">
          {t("messages.oversee.readOnly")}
        </p>
      ) : unreachable && others.length === 0 ? null : (
        <form
          ref={measureReply}
          className="flex flex-col gap-1 border-t p-2 lg:p-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!body.trim()) return;
            showPage([]);
            send.mutate({ threadId: thread.id, body });
            setBody("");
          }}
        >
          <div className="flex items-end gap-2">
            <label htmlFor="reply" className="sr-only">
              {t("messages.reply")}
            </label>
            <Textarea
              id="reply"
              dir="auto"
              rows={1}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              onKeyDown={(e) => {
                if (!isSendKey(e, enterSends)) return;
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }}
              aria-describedby={asFamily ? "reply-hint reply-times" : "reply-hint"}
              placeholder={t("messages.replyPlaceholder")}
              className="max-h-40 min-h-10 flex-1 resize-none rounded-2xl"
            />
            {/* Send shows once there is something to send, so it never sits there looking broken. */}
            {body.trim() && (
              <Button
                type="submit"
                size="icon-lg"
                className="rounded-full"
                aria-label={t("messages.send")}
              >
                <ArrowUpIcon aria-hidden="true" />
              </Button>
            )}
          </div>
          <EnterHint id="reply-hint" />
          {/* The school's hours, never one person's own quiet hours (issue 759). */}
          {asFamily && (
            <p id="reply-times" className="px-1 text-xs text-muted-foreground">
              {me.school.schoolHours
                ? t("messages.replyTimes", {
                    from: clockTime(me.school.schoolHours.from),
                    to: clockTime(me.school.schoolHours.to),
                  })
                : t("messages.replyTimesUnset")}
            </p>
          )}
        </form>
      )}
    </article>
  );
}

/**
 * For the staff member in it, above the reply box while the family waits: marks the newest message as
 * needing no reply (issue 760). Focus follows the button they press, which leaves, to the one it becomes.
 */
function NoReplyNeeded({ thread }: { thread: ThreadWithPeople }) {
  const { t } = useTranslation();
  const update = useUpdateThread();
  const [marked, setMarked] = useState<string>();
  const [restored, setRestored] = useState<string>();
  const newest = thread.messages.at(-1)?.id;
  if (!newest) return null;
  const save = (noReplyTo: string | null, onSuccess: () => void) =>
    update.mutate(
      { threadId: thread.id, noReplyTo },
      {
        onSuccess,
        onError: () => toast.add({ title: t("messages.notUpdated"), type: "error" }),
      },
    );
  return (
    <>
      {thread.needsReply && (
        <div className="border-t px-3 py-1.5">
          <Button
            ref={restored === newest ? focusIfLost : undefined}
            variant="outline"
            className="min-h-11 sm:min-h-8"
            loading={update.isPending}
            onClick={() => save(newest, () => setMarked(newest))}
          >
            {t("messages.noReplyNeeded")}
          </Button>
        </div>
      )}
      <output className="flex flex-wrap items-center gap-x-2 border-t px-3 py-1.5 text-sm empty:hidden">
        {!thread.needsReply && marked === newest && (
          <>
            {t("messages.noReplyMarked")}
            <Button
              ref={focusIfLost}
              variant="link"
              className="min-h-11 px-1 sm:min-h-8"
              loading={update.isPending}
              onClick={() => save(null, () => setRestored(newest))}
            >
              {t("messages.undo")}
            </Button>
          </>
        )}
      </output>
    </>
  );
}

/** Tells the toasts how tall the reply box is, so they sit above it however long the reply is. */
function measureReply(form: HTMLFormElement) {
  const root = document.documentElement;
  const observer = new ResizeObserver(
    () => root.style.setProperty("--reply-box", `${form.offsetHeight}px`), // design-system-allow: a measured height, not a theme value
  );
  observer.observe(form);
  return () => {
    observer.disconnect();
    root.style.removeProperty("--reply-box");
  };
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
