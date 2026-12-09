import { useEffect, useState } from "react"
import type { ThreadWithPeople } from "@workspace/contract"
import { createFileRoute, Link } from "@tanstack/react-router"
import { ArrowLeftIcon } from "lucide-react"
import { useTranslation } from "react-i18next"
import * as z from "zod"
import { Button } from "@workspace/ui/components/button"
import { Page, PageHeader } from "@workspace/ui/components/page"
import { Textarea } from "@workspace/ui/components/textarea"
import { toast } from "@workspace/ui/components/toast"

import { personName, shortDate, time } from "@/lib/format"
import { isUnread } from "@/lib/threads"
import { ListSkeleton } from "@/modules/core/list-skeleton"
import { useMarkRead, useMe, useSendMessage, useThreads } from "@/modules/hooks"

export const Route = createFileRoute("/messages")({
  validateSearch: z.object({ thread: z.string().optional() }),
  component: Messages,
})

/**
 * Conversations between families and staff. The office can see family–teacher
 * conversations (docs/roadmap.md), so there is one record of what the school said.
 * On phones the list and the open conversation take turns; on wide screens they sit side by side.
 */
function Messages() {
  const { t } = useTranslation()
  const me = useMe()
  const { thread: openId } = Route.useSearch()
  const threads = useThreads()
  const open = threads.data?.find((th) => th.id === openId)

  return (
    <Page>
      <PageHeader title={t("messages.title")} />
      {!threads.data ? (
        <ListSkeleton rows={4} />
      ) : threads.data.length === 0 ? (
        <p className="text-muted-foreground">{t("messages.none")}</p>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[2fr_3fr]">
          <ul
            className={`flex flex-col divide-y rounded-xl border bg-card ${open ? "max-lg:hidden" : ""}`}
          >
            {threads.data.map((th) => {
              const unread = isUnread(th, me.person.id)
              const others = th.participants.filter(
                (p) => p.id !== me.person.id
              )
              return (
                <li key={th.id}>
                  <Link
                    to="/messages"
                    search={{ thread: th.id }}
                    aria-current={th.id === openId ? "true" : undefined}
                    className="flex flex-col gap-0.5 p-3 outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring aria-[current]:bg-muted"
                  >
                    <span className="flex items-center gap-2">
                      {unread && (
                        <span
                          className="size-2 shrink-0 rounded-full bg-primary"
                          aria-label={t("messages.unread")}
                        />
                      )}
                      <span
                        dir="auto"
                        className={`min-w-0 flex-1 truncate ${unread ? "font-semibold" : "font-medium"}`}
                      >
                        {th.subject}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {shortDate(th.messages.at(-1)!.sentAt)}
                      </span>
                    </span>
                    <span className="truncate text-sm text-muted-foreground">
                      {others.map(personName).join(", ")}
                    </span>
                  </Link>
                </li>
              )
            })}
          </ul>
          {open ? (
            <Conversation key={open.id} thread={open} />
          ) : (
            <p className="hidden items-center justify-center rounded-xl border border-dashed p-8 text-muted-foreground lg:flex">
              {t("messages.pick")}
            </p>
          )}
        </div>
      )}
    </Page>
  )
}

function Conversation({ thread }: { thread: ThreadWithPeople }) {
  const { t } = useTranslation()
  const me = useMe()
  const [body, setBody] = useState("")
  const markRead = useMarkRead()
  const send = useSendMessage({
    onSuccess: () => setBody(""),
    onError: () => toast.add({ title: t("messages.notSent"), type: "error" }),
  })
  const nameOf = (id: string) => {
    const p = thread.participants.find((x) => x.id === id)
    return p ? personName(p) : ""
  }

  const unread = isUnread(thread, me.person.id)
  useEffect(() => {
    if (unread) markRead.mutate({ threadId: thread.id })
    // Mark read once when opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thread.id])

  return (
    <section
      aria-labelledby="thread-title"
      className="flex flex-col gap-4 rounded-xl border bg-card p-4"
    >
      <div className="flex items-center gap-2">
        <Link
          to="/messages"
          className="rounded-md p-1 hover:bg-muted lg:hidden"
          aria-label={t("messages.back")}
        >
          <ArrowLeftIcon className="size-5 rtl:rotate-180" />
        </Link>
        <h2
          id="thread-title"
          dir="auto"
          className="font-heading text-lg font-semibold"
        >
          {thread.subject}
        </h2>
      </div>
      <ol className="flex flex-col gap-3">
        {thread.messages.map((m) => {
          const mine = m.authorId === me.person.id
          return (
            <li
              key={m.id}
              className={`flex flex-col gap-1 ${mine ? "items-end" : "items-start"}`}
            >
              <span className="text-xs text-muted-foreground">
                {mine ? t("messages.you") : nameOf(m.authorId)} ·{" "}
                {shortDate(m.sentAt)} {time(m.sentAt)}
              </span>
              <p
                dir="auto"
                className={`max-w-[85%] rounded-2xl px-4 py-2 ${mine ? "bg-primary text-primary-foreground" : "bg-muted text-foreground"}`}
              >
                {m.body}
              </p>
            </li>
          )
        })}
      </ol>
      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (body.trim()) send.mutate({ threadId: thread.id, body })
        }}
      >
        <label htmlFor="reply" className="sr-only">
          {t("messages.reply")}
        </label>
        <Textarea
          id="reply"
          rows={3}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder={t("messages.replyPlaceholder")}
        />
        <Button
          type="submit"
          className="self-end"
          disabled={send.isPending || !body.trim()}
        >
          {t("messages.send")}
        </Button>
      </form>
    </section>
  )
}
