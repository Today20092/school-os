import { CalendarIcon, PencilIcon, Undo2Icon } from "lucide-react";
import { useId, useRef, useState, type FormEvent, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";
import {
  errorKind,
  LastDay,
  LeavingReason,
  type LeavingBooking,
  type LeavingPreview,
  type LeavingResult,
  type StudentDetail,
} from "@school-os/contract";
import { Button } from "@school-os/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@school-os/ui/components/dialog";
import { ErrorText } from "@school-os/ui/components/error-text";
import { Input } from "@school-os/ui/components/input";
import { Label } from "@school-os/ui/components/label";
import { ToggleGroup, ToggleGroupItem } from "@school-os/ui/components/toggle-group";
import { firstName, longDate, mediumDate, personName, time } from "@school-os/ui/lib/format";

import { useLeavingPreview, useMe, useSetLeaving, useUndoLeaving } from "../hooks.ts";

type Done = { text: string; lines: string[]; saveId?: string | undefined };

/** "Friday, December 18", with the year when it isn't this one. */
export const day = (iso: string, today: string) =>
  iso.slice(0, 4) === today.slice(0, 4) ? longDate(iso) : mediumDate(iso);

export function useBookingText() {
  const { t } = useTranslation();
  const today = useMe().today;
  return (b: LeavingBooking) =>
    b.kind === "conference"
      ? t("students.leaving.conference", {
          teacher: personName(b.teacher),
          day: day(b.startsAt.slice(0, 10), today),
          time: time(b.startsAt),
        })
      : t("students.leaving.lunch", { meal: b.meal, day: day(b.date, today) });
}

/**
 * A student's last day (issue 948): what is set, the way to set, move or clear it, and Undo. The
 * office's page only; the server refuses everyone else.
 */
export function Leaving({ student: s, children }: { student: StudentDetail; children: ReactNode }) {
  const { t, i18n } = useTranslation();
  const today = useMe().today;
  const booking = useBookingText();
  const set = useSetLeaving();
  const undo = useUndoLeaving();
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<Done>();
  const opener = useRef<HTMLButtonElement>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  const status = useRef<HTMLOutputElement>(null);
  const saved = useRef(false);
  const name = firstName(s);
  const last = s.leaving?.lastDay;
  const left = last !== undefined && last < today;
  const list = (items: string[]) => new Intl.ListFormat(i18n.language).format(items);
  const busy = set.isPending || undo.isPending;
  // While the pop-up is open, it says what went wrong itself.
  const failed = open ? null : (set.error ?? undo.error);
  const seen = { lastDay: last ?? null, reason: s.leaving?.reason ?? null };
  /** A failure of an earlier try is not this one's. */
  const show = (next: boolean) => {
    set.reset();
    undo.reset();
    setOpen(next);
  };

  /** Focus on what a change did, scrolled into view: it sits at the top of the page. */
  const showResult = () => {
    const el = undoRef.current ?? status.current;
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "center" });
  };
  /** What a change did, said once above the student, with Undo. */
  const report = (text: string, result: LeavingResult) => {
    setDone({
      text,
      saveId: result.saveId,
      lines: [
        ...result.cancelled.map((b) => t("students.leaving.cancelled", { booking: booking(b) })),
        ...result.restored.map((b) => t("students.leaving.restored", { booking: booking(b) })),
        ...result.lost.map((b) => t("students.leaving.lost", { booking: booking(b) })),
      ],
    });
    // The pressed button may be gone from the page now.
    requestAnimationFrame(showResult);
  };
  const clear = () => {
    set.reset();
    undo.reset();
    set.mutate(
      { studentId: s.id, lastDay: null, seen },
      {
        onSuccess: (result) =>
          report(
            t(
              !left
                ? "students.leaving.staying"
                : s.locked
                  ? "students.leaving.clearedLocked"
                  : "students.leaving.cameBackDone",
              { name },
            ),
            result,
          ),
      },
    );
  };

  return (
    <>
      <div className="flex flex-col gap-3 empty:hidden">
        {done && (
          <div className="rounded-xl border bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <output ref={status} tabIndex={-1} className="font-medium outline-none">
                {done.text}
              </output>
              {done.saveId && (
                <Button
                  ref={undoRef}
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    // An earlier failure is not this one's.
                    set.reset();
                    undo.mutate(
                      { studentId: s.id, saveId: done.saveId ?? "" },
                      { onSuccess: (result) => report(t("students.leaving.undone"), result) },
                    );
                  }}
                >
                  <Undo2Icon data-icon="inline-start" aria-hidden="true" />
                  {t("students.leaving.undo")}
                </Button>
              )}
            </div>
            {done.lines.length > 0 && (
              <ul className="mt-2 list-disc ps-5 text-sm">
                {done.lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
          </div>
        )}
        {failed && (
          <ErrorText>
            {t(
              errorKind(failed) === "conflict"
                ? "students.leaving.changed"
                : "students.leaving.failed",
            )}
          </ErrorText>
        )}
        {(last || s.left) && (
          <div className="flex flex-col gap-2 rounded-xl border bg-card p-4">
            <p className="font-medium">
              {!last
                ? t("students.hasLeftNoDate")
                : left
                  ? t("students.hasLeft", { date: mediumDate(last) })
                  : last === today
                    ? t("students.leaving.lastDayToday")
                    : t("students.willLeave", { date: day(last, today) })}
            </p>
            {last && (
              <p className="text-sm text-muted-foreground">
                {[
                  s.leaving?.reason && t(`students.leaving.reasons.${s.leaving.reason}`),
                  // A locked account is off the lists already, whatever the date.
                  t(
                    left
                      ? "students.leaving.keptNote"
                      : s.locked
                        ? "students.leaving.lockedNote"
                        : "students.leaving.untilThen",
                  ),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            )}
            {s.locked && (
              <p className="text-sm text-muted-foreground">{t("students.leaving.locked")}</p>
            )}
            {last && (
              <div className="flex flex-wrap gap-2">
                {left ? (
                  <Button variant="outline" disabled={busy} onClick={clear}>
                    <Undo2Icon data-icon="inline-start" aria-hidden="true" />
                    {t("students.leaving.cameBack")}
                  </Button>
                ) : (
                  <>
                    <Button ref={opener} variant="outline" onClick={() => show(true)}>
                      <PencilIcon data-icon="inline-start" aria-hidden="true" />
                      {t("students.leaving.change")}
                    </Button>
                    <Button variant="ghost" disabled={busy} onClick={clear}>
                      {t("students.leaving.notLeaving")}
                    </Button>
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </div>
      {children}
      {!last && (
        <Button
          ref={opener}
          variant="ghost"
          className="h-auto min-h-11 self-start whitespace-normal text-start sm:min-h-8"
          onClick={() => show(true)}
        >
          <CalendarIcon data-icon="inline-start" aria-hidden="true" />
          {t("students.leaving.open", { name })}
        </Button>
      )}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!set.isPending) show(next);
        }}
      >
        {open && (
          <LeavingDialog
            student={s}
            list={list}
            saving={set.isPending}
            error={set.error}
            // Back to the button that opened it; after a save, to Undo.
            finalFocus={() => {
              if (!saved.current) return opener.current;
              // After the pop-up has let go of the page's scrolling.
              setTimeout(showResult, 150);
              return undoRef.current;
            }}
            onSave={(lastDay, reason) => {
              saved.current = false;
              undo.reset();
              set.mutate(
                { studentId: s.id, lastDay, reason, seen },
                {
                  onSuccess: (result) => {
                    saved.current = true;
                    setOpen(false);
                    report(t("students.leaving.saved", { name }), result);
                  },
                },
              );
            }}
          />
        )}
      </Dialog>
    </>
  );
}

/** A day the server takes. */
export const validLastDay = (d: string) => LastDay.safeParse(d).success;

/** The last day and why, for one student or several. */
export function LeavingFields({
  lastDay,
  onLastDay,
  reason,
  onReason,
  dateRef,
}: {
  lastDay: string;
  onLastDay: (lastDay: string) => void;
  reason: LeavingReason | null;
  onReason: (reason: LeavingReason | null) => void;
  dateRef?: Ref<HTMLInputElement>;
}) {
  const { t } = useTranslation();
  const dateId = useId();
  const whyId = useId();
  const errorId = useId();
  const [typed, setTyped] = useState(false);
  // While a year is being typed it reads 0002, 0020, 0202: say nothing until it has four digits.
  const wrong = !validLastDay(lastDay) && (typed || lastDay === "" || lastDay >= "1000");
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={dateId}>{t("students.leaving.date")}</Label>
        <Input
          ref={dateRef}
          id={dateId}
          type="date"
          required
          min="2000-01-01"
          max="2100-12-31"
          value={lastDay}
          aria-invalid={wrong || undefined}
          aria-describedby={wrong ? errorId : undefined}
          onChange={(e) => onLastDay(e.target.value)}
          onBlur={() => setTyped(true)}
        />
        {wrong && <ErrorText id={errorId}>{t("students.leaving.badDate")}</ErrorText>}
      </div>
      <div className="flex flex-col gap-1.5">
        <span id={whyId} className="text-sm font-medium">
          {t("students.leaving.why")}
        </span>
        <ToggleGroup
          aria-labelledby={whyId}
          value={reason ? [reason] : []}
          onValueChange={(v: string[]) => onReason(LeavingReason.safeParse(v[0]).data ?? null)}
          variant="outline"
          className="flex-wrap"
        >
          {LeavingReason.options.map((r) => (
            <ToggleGroupItem key={r} value={r}>
              {t(`students.leaving.reasons.${r}`)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
    </>
  );
}

function LeavingDialog({
  student: s,
  list,
  saving,
  error,
  finalFocus,
  onSave,
}: {
  student: StudentDetail;
  list: (items: string[]) => string;
  saving: boolean;
  error: unknown;
  finalFocus: () => HTMLButtonElement | null;
  onSave: (lastDay: string, reason: LeavingReason | null) => void;
}) {
  const { t } = useTranslation();
  const today = useMe().today;
  const [lastDay, setLastDay] = useState(s.leaving?.lastDay ?? today);
  const [reason, setReason] = useState(s.leaving?.reason ?? null);
  const [opened] = useState({ lastDay: s.leaving?.lastDay, reason: s.leaving?.reason });
  const dateRef = useRef<HTMLInputElement>(null);
  const valid = validLastDay(lastDay);
  // Someone else changed it while this was open; saving now replaces what is shown here.
  const moved =
    !saving && (opened.lastDay !== s.leaving?.lastDay || opened.reason !== s.leaving?.reason);
  const preview = useLeavingPreview(s.id, valid ? lastDay : undefined);
  const name = firstName(s);
  // Never what was true for another date.
  const shown = valid && !preview.isPlaceholderData ? preview.data : undefined;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (shown && !saving) onSave(lastDay, reason);
  };
  return (
    <DialogContent
      className="sm:max-w-lg"
      initialFocus={() => dateRef.current}
      finalFocus={finalFocus}
    >
      <DialogHeader>
        <DialogTitle className="pe-8">{t("students.leaving.title", { name })}</DialogTitle>
      </DialogHeader>
      <form className="flex flex-col gap-4" onSubmit={submit}>
        <LeavingFields
          lastDay={lastDay}
          onLastDay={setLastDay}
          reason={reason}
          onReason={setReason}
          dateRef={dateRef}
        />
        <section aria-live="polite" aria-busy={valid && !shown} className="flex flex-col gap-1.5">
          {valid && <h3 className="text-sm font-medium">{t("students.leaving.happens")}</h3>}
          {!valid ? null : shown ? (
            <Happens
              preview={shown}
              name={name}
              lastDay={lastDay}
              locked={s.locked === true}
              list={list}
            />
          ) : preview.isError ? (
            <ErrorText>{t("students.leaving.noPreview")}</ErrorText>
          ) : (
            <p className="text-muted-foreground">{t("students.leaving.checking")}</p>
          )}
        </section>
        {moved ? (
          <ErrorText>
            {s.leaving
              ? t("students.leaving.moved", {
                  day: day(s.leaving.lastDay, today),
                  reason: s.leaving.reason
                    ? t(`students.leaving.reasons.${s.leaving.reason}`)
                    : t("students.leaving.noReason"),
                })
              : t("students.leaving.movedCleared")}
          </ErrorText>
        ) : (
          error !== null &&
          error !== undefined && <ErrorText>{t("students.leaving.failed")}</ErrorText>
        )}
        <DialogFooter className="flex-row flex-wrap items-center justify-between sm:justify-between">
          <span className="text-muted-foreground">{t("students.leaving.later")}</span>
          <Button type="submit" disabled={!shown || saving}>
            {t("students.leaving.save")}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}

/** What saving does, for this student and this date. */
function Happens({
  preview,
  name,
  lastDay,
  locked,
  list,
}: {
  preview: LeavingPreview;
  name: string;
  lastDay: string;
  /** A locked account is off the lists already, whatever the date. */
  locked: boolean;
  list: (items: string[]) => string;
}) {
  const { t } = useTranslation();
  const today = useMe().today;
  const booking = useBookingText();
  const gone = new Date(`${lastDay}T00:00:00Z`);
  gone.setUTCDate(gone.getUTCDate() + 1);
  const lines = [
    locked
      ? t("students.leaving.offListsLocked", { name })
      : t("students.leaving.offLists", { name, day: day(gone.toISOString().slice(0, 10), today) }),
    // A locked account's parents stopped hearing through it when it was locked.
    ...(!locked && preview.stops.length
      ? [
          t("students.leaving.stops", {
            count: preview.stops.length,
            parents: list(preview.stops.map(firstName)),
          }),
        ]
      : []),
    ...preview.stays.map((s) =>
      t("students.leaving.stays", {
        count: s.parents.length,
        parents: list(s.parents.map(firstName)),
        children: list(s.children.map(firstName)),
      }),
    ),
    ...preview.cancelled.map((b) => t("students.leaving.cancelled", { booking: booking(b) })),
    ...preview.restored.map((b) => t("students.leaving.restored", { booking: booking(b) })),
    ...preview.lost.map((b) => t("students.leaving.lost", { booking: booking(b) })),
    ...([...preview.cancelled, ...preview.restored].some((b) => b.kind === "conference")
      ? [t(preview.familyTold ? "students.leaving.told" : "students.leaving.teacherTold")]
      : []),
    t("students.leaving.kept"),
  ];
  return (
    <ul className="flex list-disc flex-col gap-1 ps-5 wrap-anywhere">
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}
