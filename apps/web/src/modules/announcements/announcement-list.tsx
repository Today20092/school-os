import type { Announcement } from "@workspace/contract"
import { MegaphoneIcon, SirenIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import { relativeDay } from "@/lib/format"

/** Newest first. Emergency notices carry an icon and colour, never colour alone. */
export function AnnouncementList({
  items,
  today,
  limit = 3,
}: {
  items: Announcement[]
  today: string
  limit?: number
}) {
  const { t } = useTranslation()
  if (items.length === 0)
    return (
      <p className="text-sm text-muted-foreground">{t("announcements.none")}</p>
    )
  return (
    <ul className="flex flex-col gap-3">
      {items.slice(0, limit).map((a) => {
        const Icon = a.urgent ? SirenIcon : MegaphoneIcon
        return (
          <li key={a.id} className="flex gap-3 rounded-xl border bg-card p-3">
            <Icon
              className={
                a.urgent
                  ? "mt-0.5 size-4 shrink-0 text-destructive"
                  : "mt-0.5 size-4 shrink-0 text-muted-foreground"
              }
              aria-hidden
            />
            <div className="flex min-w-0 flex-col gap-1">
              <p className="font-medium">
                {a.urgent && (
                  <span className="sr-only">{t("announcements.urgent")}: </span>
                )}
                <bdi>{a.title}</bdi>
              </p>
              <p
                dir="auto"
                className="line-clamp-2 text-sm text-muted-foreground"
              >
                {a.body}
              </p>
              <p className="text-xs text-muted-foreground">
                {relativeDay(a.publishedAt, today)}
              </p>
            </div>
          </li>
        )
      })}
    </ul>
  )
}
