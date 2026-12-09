import { Link, type LinkProps } from "@tanstack/react-router"
import {
  CircleAlertIcon,
  MailIcon,
  TriangleAlertIcon,
  type LucideIcon,
} from "lucide-react"
import { useTranslation } from "react-i18next"
import { buttonVariants } from "@workspace/ui/components/button"

export type AttentionItem = {
  id: string
  tone: "urgent" | "warning" | "info"
  title: string
  detail?: string
  action?: { label: string; link: LinkProps }
}

const icons: Record<AttentionItem["tone"], LucideIcon> = {
  urgent: CircleAlertIcon,
  warning: TriangleAlertIcon,
  info: MailIcon,
}
const iconTone: Record<AttentionItem["tone"], string> = {
  urgent: "bg-destructive text-destructive-foreground",
  warning: "bg-warning text-warning-foreground",
  info: "bg-info text-info-foreground",
}

/**
 * What needs this person now. It is the loudest part of a home screen and only
 * shows when there is something to do; otherwise one quiet line says so.
 */
export function Attention({ items }: { items: AttentionItem[] }) {
  const { t } = useTranslation()
  if (items.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">{t("home.allCaughtUp")}</p>
    )
  }
  return (
    <ul className="flex flex-col gap-2">
      {items.map((item) => {
        const Icon = icons[item.tone]
        return (
          <li
            key={item.id}
            className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4 data-[tone=urgent]:border-destructive"
            data-tone={item.tone}
          >
            <span
              className={`flex size-9 shrink-0 items-center justify-center rounded-full ${iconTone[item.tone]}`}
            >
              <Icon className="size-5" aria-hidden />
            </span>
            <div className="flex min-w-0 flex-1 flex-col">
              <p className="font-medium">{item.title}</p>
              {item.detail && (
                <p dir="auto" className="text-sm text-muted-foreground">
                  {item.detail}
                </p>
              )}
            </div>
            {item.action && (
              <Link
                {...item.action.link}
                className={buttonVariants({
                  variant: item.tone === "urgent" ? "default" : "outline",
                })}
              >
                {item.action.label}
              </Link>
            )}
          </li>
        )
      })}
    </ul>
  )
}
