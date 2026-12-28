// A parent says why their child is away, on Home (issue 769).
import { ABSENCE_REASON_MAX, errorKind, type MyAbsence } from "@school-os/contract";
import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@school-os/ui/components/button";
import { ErrorText } from "@school-os/ui/components/error-text";
import { Input } from "@school-os/ui/components/input";
import { personName } from "@school-os/ui/lib/format";
import { useGiveReason, useReasonWords } from "../hooks.ts";

/** Has this parent, or someone they live with, already told the office? */
export const toldOffice = (absence: MyAbsence) =>
  absence.mine !== null || absence.household.length > 0;

/** Brings the form that just opened, or its error, into view above a phone's bottom menu. Focus stays. */
const reveal = (shown: HTMLElement | null) =>
  shown?.scrollIntoView?.({
    block: "nearest",
    behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
  });

/**
 * What the office was told, and the form to tell it. A ready-made reason is sent when it is pressed;
 * it also fills the box, so a send that fails leaves it there to send again.
 */
export function AbsenceReason({
  studentId,
  name,
  absence,
  message,
  ready = false,
}: {
  studentId: string;
  name: string;
  absence: MyAbsence;
  /** A way to the office's own message about today, when there is one. */
  message?: ReactNode;
  /** Shows the reasons at once, until the office is told. */
  ready?: boolean | undefined;
}) {
  const { t } = useTranslation();
  const id = useId();
  const words = useReasonWords();
  const give = useGiveReason();
  const opener = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const { mine, household } = absence;

  const send = (reason: string) => {
    if (give.isPending || !reason.trim()) return;
    setText(reason);
    give.mutate(
      { studentId, date: absence.date, reason: words.stored(reason.trim()) },
      {
        onSuccess: () => {
          setOpen(false);
          opener.current?.focus();
        },
      },
    );
  };
  const asking = ready && !toldOffice(absence);
  const failed = give.isError && errorKind(give.error);
  const unsure = failed === "network" || failed === "server" || failed === "unknown";
  const label = open
    ? t("attendance.give.close")
    : mine !== null
      ? t("attendance.give.change")
      : household.length > 0
        ? t("attendance.give.add")
        : t("home.parent.giveReason");
  return (
    <div className="flex min-w-0 basis-full flex-col gap-3">
      {/* Always here, so a screen reader hears it change. */}
      <output className="flex flex-col text-sm wrap-anywhere text-muted-foreground">
        {mine !== null && (
          <span>
            {t("attendance.give.sent")} <bdi className="text-foreground">{words.shown(mine)}</bdi>
          </span>
        )}
        {household.map((g) => (
          <span key={g.by.id}>
            {t("attendance.give.sentBy", { name: personName(g.by) })}{" "}
            <bdi className="text-foreground">{words.shown(g.reason)}</bdi>
          </span>
        ))}
        {!toldOffice(absence) && <span>{t("home.parent.tellOffice")}</span>}
      </output>
      {!asking && (
        <Button
          ref={opener}
          variant={toldOffice(absence) || open ? "outline" : "default"}
          className="min-h-11 self-start"
          aria-label={`${label}: ${name}`}
          aria-expanded={open}
          aria-controls={`${id}-form`}
          onClick={() => {
            // Opens on what they said, to correct it; closing and opening again keeps what was typed.
            if (!open && !text && mine !== null) setText(words.shown(mine));
            setOpen(!open);
          }}
        >
          {label}
        </Button>
      )}
      {(open || asking) && (
        <form
          // Not when the page opens with it.
          ref={open ? reveal : undefined}
          id={`${id}-form`}
          aria-label={t("attendance.give.form", { name })}
          className="flex scroll-mt-20 scroll-mb-4 flex-col gap-3"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            send(text);
          }}
        >
          <p id={`${id}-help`} className="text-sm">
            {t("attendance.give.help")}
          </p>
          {absence.choices.length > 0 && (
            <fieldset
              aria-label={t("attendance.give.choices")}
              aria-describedby={`${id}-help`}
              className="flex min-w-0 flex-wrap gap-2"
            >
              {absence.choices.map((c) => (
                <Button
                  key={c}
                  type="button"
                  variant="outline"
                  className="h-auto min-h-11 max-w-full py-1 text-start wrap-anywhere whitespace-normal"
                  onClick={() => send(words.shown(c))}
                >
                  <bdi>{words.shown(c)}</bdi>
                </Button>
              ))}
            </fieldset>
          )}
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-box`} className="text-sm font-medium">
              {t(absence.choices.length > 0 ? "attendance.give.other" : "attendance.give.own")}
            </label>
            <div className="flex flex-wrap gap-2">
              <Input
                id={`${id}-box`}
                dir="auto"
                value={text}
                onChange={(e) => setText(e.target.value)}
                maxLength={ABSENCE_REASON_MAX}
                aria-describedby={`${id}-help`}
                className="h-11 min-w-[min(10rem,100%)] flex-1"
                autoComplete="off"
                required
              />
              <Button
                type="submit"
                variant={ready ? "outline" : "default"}
                className="min-h-11"
                aria-disabled={give.isPending}
              >
                {t(give.isPending ? "attendance.give.sending" : "attendance.give.send")}
              </Button>
            </div>
          </div>
          {failed && (
            <ErrorText ref={reveal} className="scroll-mb-4">
              {unsure ? t("attendance.give.unsure") : t(`errors.${failed}`)}
            </ErrorText>
          )}
        </form>
      )}
      {message && <div className="flex flex-wrap">{message}</div>}
    </div>
  );
}
