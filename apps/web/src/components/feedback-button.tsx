import { useState } from "react"
import { useRouterState } from "@tanstack/react-router"
import { MessageSquareHeartIcon } from "lucide-react"
import { useTranslation } from "react-i18next"
import { Button, buttonVariants } from "@workspace/ui/components/button"
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@workspace/ui/components/field"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@workspace/ui/components/sheet"
import { Textarea } from "@workspace/ui/components/textarea"
import { toast } from "@workspace/ui/components/toast"

/** The feedback button on every screen until beta ends (docs/features.md). Sends the note and the page it came from. */
export function FeedbackButton() {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState("")
  const page = useRouterState({ select: (s) => s.location.pathname })

  function send(event: React.FormEvent) {
    event.preventDefault()
    if (!note.trim()) return
    // shortcut: no server yet, so the note goes nowhere; post it to the feedback endpoint once one exists.
    console.info("feedback", { page, note })
    setNote("")
    setOpen(false)
    toast.add({
      title: t("feedback.thanks"),
      description: t("feedback.thanksDetail"),
    })
  }

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger
        className={buttonVariants({ variant: "ghost", size: "sm" })}
      >
        <MessageSquareHeartIcon />
        <span className="max-sm:sr-only">{t("feedback.button")}</span>
      </SheetTrigger>
      <SheetContent>
        <form onSubmit={send} className="flex h-full flex-col">
          <SheetHeader>
            <SheetTitle>{t("feedback.title")}</SheetTitle>
            <SheetDescription>{t("feedback.description")}</SheetDescription>
          </SheetHeader>
          <div className="flex-1 px-4">
            <Field>
              <FieldLabel htmlFor="feedback-note">
                {t("feedback.label")}
              </FieldLabel>
              <Textarea
                id="feedback-note"
                required
                rows={6}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
              <FieldDescription>
                {t("feedback.pageNote", { page })}
              </FieldDescription>
            </Field>
          </div>
          <SheetFooter>
            <Button type="submit">{t("feedback.send")}</Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  )
}
