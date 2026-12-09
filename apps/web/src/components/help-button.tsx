import { useEffect, useState } from "react"
import { useRouterState } from "@tanstack/react-router"
import { CircleHelpIcon, ExternalLinkIcon } from "lucide-react"
import { useTranslation } from "react-i18next"
import { buttonVariants } from "@workspace/ui/components/button"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@workspace/ui/components/sheet"

import { type Block, type Inline, parseHelp } from "@/lib/help-markdown"
import { helpSlugFor } from "@/modules/registry"

// The help pages ship with the app, so help works offline and before the help site exists (#29).
const pages = import.meta.glob("../../../help/src/content/docs/*.md", {
  query: "?raw",
  import: "default",
}) as Record<string, () => Promise<string>>

// Set where the help site is published, for example https://help.example.org; unset hides the link.
const helpSite = (import.meta.env.VITE_HELP_URL as string | undefined)?.replace(
  /\/$/,
  ""
)

/** "?" in the header: how to do what this screen is for. */
export function HelpButton() {
  const { t, i18n } = useTranslation()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const slug = helpSlugFor(pathname)
  const [open, setOpen] = useState(false)
  const [loaded, setLoaded] = useState<{ slug: string; blocks: Block[] }>()
  const blocks = loaded?.slug === slug ? loaded.blocks : undefined

  useEffect(() => {
    if (!open) return
    const load = Object.entries(pages).find(([path]) =>
      path.endsWith(`/${slug}.md`)
    )?.[1]
    let live = true
    load?.().then((md) => live && setLoaded({ slug, blocks: parseHelp(md) }))
    return () => {
      live = false
    }
  }, [open, slug])

  const [title, ...body] = blocks ?? []
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger
        className={buttonVariants({ variant: "ghost", size: "sm" })}
      >
        <CircleHelpIcon />
        <span className="max-sm:sr-only">{t("help.button")}</span>
      </SheetTrigger>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>
            {title?.type === "heading" ? (
              <span lang="en" dir="ltr">
                <Text text={title.text} />
              </span>
            ) : (
              t("help.button")
            )}
          </SheetTitle>
          {i18n.language !== "en" && (
            <SheetDescription>{t("help.englishOnly")}</SheetDescription>
          )}
        </SheetHeader>
        <div
          lang="en"
          dir="ltr"
          className="flex flex-col gap-3 overflow-y-auto px-4 pb-6 text-sm leading-relaxed"
        >
          {!blocks && (
            <p className="text-muted-foreground">{t("help.loading")}</p>
          )}
          {body.map((b, i) => (
            <HelpBlock key={i} block={b} />
          ))}
          {helpSite && blocks && (
            <a
              href={`${helpSite}/${i18n.language === "en" ? "" : `${i18n.language}/`}${slug === "index" ? "" : `${slug}/`}`}
              target="_blank"
              rel="noreferrer"
              lang={i18n.language}
              dir={i18n.dir()}
              className="inline-flex items-center gap-1 self-start font-medium text-primary underline underline-offset-4"
            >
              {t("help.fullPage")}
              <ExternalLinkIcon aria-hidden className="size-4" />
            </a>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}

function Text({ text }: { text: Inline }) {
  return text.map((part, i) =>
    part.bold ? (
      <strong key={i}>{part.text}</strong>
    ) : (
      <span key={i}>{part.text}</span>
    )
  )
}

function HelpBlock({ block }: { block: Block }) {
  if (block.type === "heading")
    return (
      <h3 className="font-heading font-semibold">
        <Text text={block.text} />
      </h3>
    )
  if (block.type === "paragraph")
    return (
      <p>
        <Text text={block.text} />
      </p>
    )
  const List = block.ordered ? "ol" : "ul"
  return (
    <List
      className={`flex flex-col gap-2 ps-5 ${block.ordered ? "list-decimal" : "list-disc"}`}
    >
      {block.items.map((item, i) => (
        <li key={i}>
          <Text text={item.text} />
          {item.children.length > 0 && (
            <ul className="mt-1 flex list-disc flex-col gap-1 ps-5">
              {item.children.map((c, j) => (
                <li key={j}>
                  <Text text={c} />
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </List>
  )
}
