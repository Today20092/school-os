import { Link, type LinkProps } from "@tanstack/react-router";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { buttonVariants } from "@school-os/ui/components/button";
import { IconTile } from "@school-os/ui/components/icon-tile";
import { messageIcon, statusIcon } from "@school-os/ui/lib/icons";

export type AttentionItem = {
  id: string;
  tone: "urgent" | "warning" | "info" | "done";
  title: string;
  detail?: string | undefined;
  action?: { label: string; link: LinkProps };
  /** What can be done right in the row, below its text. */
  body?: ReactNode;
};

// Info items are unread messages, so they take the message shape.
const icons: Record<AttentionItem["tone"], LucideIcon> = {
  urgent: statusIcon.destructive,
  warning: statusIcon.warning,
  info: messageIcon.message,
  done: statusIcon.done,
};
const tileTone = {
  urgent: "destructive",
  warning: "warning",
  info: "quiet",
  done: "quiet",
} as const;

/**
 * What needs this person now. It is the loudest part of a home screen and only
 * shows when there is something to do; otherwise one quiet line says so.
 */
export function Attention({ items }: { items: AttentionItem[] }) {
  const { t } = useTranslation();
  if (items.length === 0) {
    return <p className="text-sm text-muted-foreground">{t("home.allCaughtUp")}</p>;
  }
  return (
    <ul className="flex flex-col gap-2">
      {items.map((item) => {
        return (
          <li
            key={item.id}
            className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4 data-[tone=urgent]:border-destructive"
            data-tone={item.tone}
          >
            <IconTile icon={icons[item.tone]} tone={tileTone[item.tone]} />
            <div className="flex min-w-0 flex-1 flex-col large-text:min-w-[min(8rem,100%)]">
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
            {item.body}
          </li>
        );
      })}
    </ul>
  );
}
