import { useEffect, useState } from "react";
import { FeedbackCategory, Language } from "@school-os/contract";
import { useRouterState } from "@tanstack/react-router";
import { MessageSquareHeartIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button, buttonVariants } from "@school-os/ui/components/button";
import { ErrorText } from "@school-os/ui/components/error-text";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@school-os/ui/components/field";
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
import { ToggleGroup, ToggleGroupItem } from "@school-os/ui/components/toggle-group";
import { useSendFeedback } from "../core/hooks.ts";
import { APP_VERSION, onOpenFeedback } from "../lib/error-report.ts";
import { CopyErrorDetails } from "./copy-error-details.tsx";

/** Keeps the slashes of an address in place inside an Arabic sentence. */
const ltr = (text: string) => `\u2066${text}\u2069`;

/** The width in the same steps as the layout: the sidebar shows from 768px. */
const viewport = () =>
  innerWidth < 768 ? "phone" : innerWidth < 1024 ? "tablet" : ("desktop" as const);

/** The feedback button on every screen until beta ends (docs/features.md). Sends the note and the page it came from. */
export function FeedbackButton() {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [category, setCategory] = useState<FeedbackCategory>();
  const [errorRef, setErrorRef] = useState<string>();
  const page = useRouterState({ select: (s) => s.location.pathname });
  const sending = useSendFeedback();

  // An error screen or toast opens the sheet with its own category and code. A typed note stays.
  useEffect(
    () =>
      onOpenFeedback((prefill) => {
        setCategory(prefill.category);
        setErrorRef(prefill.errorRef);
        setOpen(true);
      }),
    [],
  );

  // Without a word, "something broke" on this page still helps; an idea needs telling.
  const noteNeeded = category === undefined || category === "idea";

  function send(event: React.FormEvent) {
    event.preventDefault();
    if ((noteNeeded && !note.trim()) || sending.isPending) return;
    sending.mutate(
      {
        page,
        note: note.trim(),
        category,
        errorRef,
        appVersion: APP_VERSION,
        language: Language.safeParse(i18n.language).data,
        viewport: viewport(),
      },
      {
        onSuccess: () => {
          setNote("");
          setCategory(undefined);
          setErrorRef(undefined);
          setOpen(false);
          toast.add({ title: t("feedback.thanks"), description: t("feedback.thanksDetail") });
        },
      },
    );
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        // The note stays for next time; the error it was about doesn't.
        if (!next) {
          setCategory(undefined);
          setErrorRef(undefined);
        }
      }}
    >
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
          <FieldGroup className="flex-1 overflow-y-auto px-4">
            <Field>
              <FieldLabel id="feedback-category">{t("feedback.categoryLabel")}</FieldLabel>
              <ToggleGroup
                aria-labelledby="feedback-category"
                value={category ? [category] : []}
                onValueChange={(v) => setCategory(FeedbackCategory.options.find((c) => c === v[0]))}
                variant="outline"
                className="flex w-full flex-wrap"
              >
                {FeedbackCategory.options.map((c) => (
                  <ToggleGroupItem key={c} value={c}>
                    {t(`feedback.category.${c}`)}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </Field>
            <Field>
              <FieldLabel htmlFor="feedback-note">
                {t(noteNeeded ? "feedback.label" : "feedback.labelOptional")}
              </FieldLabel>
              <Textarea
                id="feedback-note"
                required={noteNeeded}
                rows={6}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
              <FieldDescription>
                {errorRef
                  ? t("feedback.pageAndCodeNote", { page: ltr(page), errorRef })
                  : t("feedback.pageNote", { page: ltr(page) })}
              </FieldDescription>
            </Field>
          </FieldGroup>
          <SheetFooter>
            {/* A failed send keeps the note, so nothing typed is lost. */}
            {sending.isError ? (
              <>
                <ErrorText>{t("feedback.failed")}</ErrorText>
                <CopyErrorDetails errorRef={errorRef} />
              </>
            ) : null}
            <Button type="submit" disabled={sending.isPending}>
              {sending.isPending ? t("feedback.sending") : t("feedback.send")}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
