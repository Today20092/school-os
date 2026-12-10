import { useState } from "react";
import { useRouterState } from "@tanstack/react-router";
import { MessageSquareHeartIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button, buttonVariants } from "@school-os/ui/components/button";
import { ErrorText } from "@school-os/ui/components/error-text";
import { Field, FieldDescription, FieldLabel } from "@school-os/ui/components/field";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@school-os/ui/components/sheet";
import { Textarea } from "@school-os/ui/components/textarea";
import { toast } from "@school-os/ui/components/toast";
import { useSendFeedback } from "../core/hooks.ts";

/** The feedback button on every screen until beta ends (docs/features.md). Sends the note and the page it came from. */
export function FeedbackButton() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const page = useRouterState({ select: (s) => s.location.pathname });
  const sending = useSendFeedback();

  function send(event: React.FormEvent) {
    event.preventDefault();
    if (!note.trim() || sending.isPending) return;
    sending.mutate(
      { page, note: note.trim() },
      {
        onSuccess: () => {
          setNote("");
          setOpen(false);
          toast.add({ title: t("feedback.thanks"), description: t("feedback.thanksDetail") });
        },
      },
    );
  }

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger className={buttonVariants({ variant: "ghost", size: "sm" })}>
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
              <FieldLabel htmlFor="feedback-note">{t("feedback.label")}</FieldLabel>
              <Textarea
                id="feedback-note"
                required
                rows={6}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
              <FieldDescription>{t("feedback.pageNote", { page })}</FieldDescription>
            </Field>
          </div>
          <SheetFooter>
            {/* A failed send keeps the note, so nothing typed is lost. */}
            {sending.isError ? <ErrorText>{t("feedback.failed")}</ErrorText> : null}
            <Button type="submit" disabled={sending.isPending}>
              {sending.isPending ? t("feedback.sending") : t("feedback.send")}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
