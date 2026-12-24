import { Link } from "@tanstack/react-router";
import { AttendanceStatus, errorKind, type Person } from "@school-os/contract";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { Button } from "@school-os/ui/components/button";
import { ListSkeleton } from "@school-os/ui/components/list-skeleton";
import { PageSection } from "@school-os/ui/components/page";
import { QueryError } from "@school-os/ui/components/query-error";
import { toast } from "@school-os/ui/components/toast";
import { IconTile } from "@school-os/ui/components/icon-tile";
import { ToggleGroup, ToggleGroupItem } from "@school-os/ui/components/toggle-group";
import { useDraft } from "@school-os/ui/lib/drafts";
import { longDate, personName } from "@school-os/ui/lib/format";
import { attendanceIcon } from "@school-os/ui/lib/icons";

import {
  type NewMark,
  type RegisterOf,
  useKeepsRegister,
  usePendingMarks,
  useRegister,
  useTakeAttendance,
} from "../hooks.ts";

/** The chosen mark has the toggle's selected style; only absent and tardy add a colour when chosen. */
const markTone: Partial<Record<AttendanceStatus, string>> = {
  absent:
    "group-aria-pressed/toggle:bg-destructive group-aria-pressed/toggle:text-destructive-foreground",
  tardy: "group-aria-pressed/toggle:bg-warning group-aria-pressed/toggle:text-warning-foreground",
};

const outcomeText = {
  saved: "classes.attendance.saved",
  changed: "classes.attendance.changed",
  unchecked: "classes.attendance.savedUnchecked",
  queued: "classes.attendance.savedOnDevice",
  notKept: "offline.notKept",
} as const;

export function AttendancePage({ sectionId }: { sectionId: string }) {
  return <Register key={sectionId} of={{ sectionId }} />;
}

/** A group's register (issue 511), for the staff who run it, or the office for a student only it may mark (issue 815). */
export function GroupAttendancePage({ groupId }: { groupId: string }) {
  return <Register key={groupId} of={{ groupId }} />;
}

/**
 * Everyone starts as present, so the teacher only marks who isn't, and present has no button: pressing
 * the chosen mark again goes back to it. Only a row nobody could check has one (`unconfirmed` below).
 * The save button says how many are marked absent or late, so the count can be checked first.
 */
function Register({ of }: { of: RegisterOf }) {
  const { t } = useTranslation();
  const today = useRegister(of);
  // Unsaved marks stay on the device, so a refresh or a lost tab keeps them (ADR 0003).
  const [draft, setDraft] = useDraft(`attendance:${"groupId" in of ? of.groupId : of.sectionId}`);
  const marks = readMarks(draft, today.data?.date);
  const date = today.data?.date;
  const draftOf = (next: MarksDraft["marks"]) =>
    Object.keys(next).length && date
      ? JSON.stringify({ date, marks: next } satisfies MarksDraft)
      : "";
  const setMarks = (next: MarksDraft["marks"]) => setDraft(draftOf(next));
  const putBack = (unsaved: MarksDraft["marks"]) =>
    setDraft((saved) => draftOf({ ...unsaved, ...readMarks(saved, date) }));
  // Saved offline and not sent yet: shown until the server has them.
  const waiting = usePendingMarks(of, date);
  // The register shows as saved at once; the save button stays free for the next change.
  const save = useTakeAttendance(of, {
    onSaving: () => setMarks({}),
    onSuccess: (outcome) =>
      toast.add({
        title: t(outcomeText[outcome]),
        // Anything else isn't finished yet, so it gets no tick.
        ...(outcome === "saved" && { type: "success" }),
      }),
    onChanged: (left) => putBack(left),
    // Refused: the marks go back to unsaved, under any made since, so the teacher can save again.
    onError: (failed) => {
      putBack(failed);
      toast.add({ title: t("classes.attendance.notSaved"), type: "error" });
    },
  });

  // Save tapped while a save was sending: save again, with the marks made since, once it ends.
  const again = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (save.isPending || !again.current) return;
    again.current = false;
    form.current?.requestSubmit();
  }, [save.isPending]);

  const entries = today.data?.entries ?? [];
  const statuses = today.data?.codes ?? [];
  const rowOf = (id: string) => entries.find((e) => e.student.id === id);
  /** Saved, here or on the server. A default waiting to be sent gives way to the server's mark. */
  const savedOf = (id: string) => {
    const status = rowOf(id)?.status;
    const mark = waiting[id];
    return mark && !(mark.byDefault && status) ? mark.status : status;
  };
  /** Choosing the mark shown changes nothing: the server has it, or a waiting save sends it. */
  const settled = (id: string) => {
    const mark = waiting[id];
    return mark ? !mark.byDefault : !rowOf(id)?.unconfirmed;
  };
  const keepsRegister = useKeepsRegister();
  /** The saved mark each choice was made over, so one that changed since shows beside the choice. */
  const [over, setOver] = useState<Record<string, AttendanceStatus | null | undefined>>({});
  const replaces = (id: string) => {
    const saved = savedOf(id);
    return marks[id] && saved && saved !== marks[id] && saved !== over[id] ? saved : undefined;
  };
  /**
   * The marks this screen has shown for the student, and those waiting here, which may have arrived
   * though their answer was lost. The office sends them so it never replaces a teacher's newer one
   * unseen (issue 1002). A class's own staff send none: their mark, also one sent late, stands.
   */
  const seenOf = (id: string) => {
    if (!keepsRegister) return undefined;
    const mark = waiting[id];
    const seen = [...(mark?.seen ?? []), mark?.status, savedOf(id)];
    return [...new Set(seen.flatMap((s) => s ?? []))];
  };
  const statusOf = (id: string) => marks[id] ?? savedOf(id) ?? "present";
  /**
   * Nobody knows the school's mark: a save here set it and no reload has confirmed it. While that
   * save and its first reload run, the row shows what was sent. After that nothing chosen no longer
   * means present, so the row offers Present as a button too.
   */
  const unconfirmed = (id: string) => {
    const state = rowOf(id)?.unconfirmed;
    if (!state || waiting[id]) return false;
    const reloading = (save.isPending || today.isFetching) && !today.isError && !today.isPaused;
    return state === "unchecked" || !reloading;
  };
  /** Such a row shows no mark until one is chosen or loads. */
  const unchecked = (id: string) => !marks[id] && unconfirmed(id);
  /** The school's marks, and the student's own if the school has since stopped using it. */
  const choicesOf = (id: string) =>
    [...new Set([...statuses, savedOf(id) ?? "present", statusOf(id)])].filter(
      (s) => s !== "present" || unconfirmed(id),
    );
  const markFor = (mark: AttendanceStatus, student: Person) =>
    t("classes.attendance.markFor", {
      mark: t(`classes.attendance.status.${mark}`),
      name: personName(student),
    });
  // Said to a screen reader after a press, since going back to present only un-presses a button.
  const [said, setSaid] = useState("");
  // The mark a key went down on. Held, moved or let go on another mark, the key changes nothing there.
  const pressed = useRef<EventTarget | null>(null);
  // Staff never mark their own child (issue 119): that row has no marks and isn't sent.
  const mine = entries.filter((e) => !e.ownChild);
  const someUnchecked = mine.some((e) => unchecked(e.student.id));
  const exceptions = mine.filter((e) => statusOf(e.student.id) !== "present").length;

  return (
    <PageSection
      title={
        today.data?.name
          ? t("attendance.title", { course: today.data.name })
          : t("classes.attendance.title")
      }
      description={
        today.data &&
        (today.data.meets === false
          ? longDate(today.data.date)
          : Object.keys(waiting).length
            ? t("classes.attendance.waiting")
            : today.data.taken
              ? t("classes.attendance.alreadyTaken")
              : t("classes.attendance.notTaken", { date: longDate(today.data.date) }))
      }
      className="max-w-3xl"
    >
      {"groupId" in of && (
        <Link
          to="/groups/$groupId"
          params={{ groupId: of.groupId }}
          className="self-start text-sm text-primary underline"
        >
          {t("attendance.backToGroup")}
        </Link>
      )}
      {!today.data ? (
        today.isError ? (
          <QueryError kind={errorKind(today.error)} onRetry={today.refetch} />
        ) : (
          <ListSkeleton rows={6} />
        )
      ) : today.data.meets === false ? (
        <p className="rounded-xl border border-dashed p-4 text-muted-foreground">
          {t("classes.attendance.notMeeting")}
        </p>
      ) : (
        <form
          ref={form}
          onSubmit={(e) => {
            e.preventDefault();
            // Queued behind the save still sending, it would wrongly say "saved on this device":
            // it runs once that one ends instead.
            if (save.isPending) {
              again.current = true;
              return;
            }
            save.mutate({
              date: today.data.date,
              // Only what differs from the saved mark, so a register someone else also has open keeps
              // their marks. A student nobody marked goes as a default, which never replaces one.
              entries: mine.flatMap(({ student: { id } }): NewMark[] => {
                const chosen = marks[id];
                if (!chosen)
                  return savedOf(id) ? [] : [{ studentId: id, status: "present", byDefault: true }];
                return chosen === savedOf(id) && settled(id)
                  ? []
                  : [{ studentId: id, status: chosen, seen: seenOf(id) }];
              }),
            });
          }}
          className="flex flex-col gap-4"
        >
          {/* The reload after a save failed, so these marks may not be the ones the school has. */}
          {(today.isError || someUnchecked) && (
            <QueryError kind={errorKind(today.error)} onRetry={today.refetch} />
          )}
          {mine.some((e) => e.officeMarks) && (
            <p className="text-sm text-muted-foreground">{t("classes.attendance.officePart")}</p>
          )}
          {mine.length > 0 && (
            <p className="text-sm text-muted-foreground">{t("classes.attendance.howTo")}</p>
          )}
          <ul className="flex flex-col divide-y rounded-xl border bg-card">
            {entries.map(({ student, status, ownChild, officeMarks, officeSet }) => {
              const { id } = student;
              // The one who took it left out their own child, so "present" here isn't saved.
              const newer = replaces(id);
              const markWord = (s: AttendanceStatus) => t(`classes.attendance.status.${s}`);
              const note = [
                unchecked(id)
                  ? t("classes.attendance.notChecked")
                  : today.data.taken && !ownChild && !savedOf(id)
                    ? t("classes.attendance.notMarkedYet")
                    : newer && t("classes.attendance.replaces", { mark: markWord(newer) }),
                officeSet && t("classes.attendance.officeSet", { mark: markWord(officeSet) }),
              ]
                .filter(Boolean)
                .join(" ");
              return (
                // The marks go under the name when both don't fit: large text, or a school's many marks.
                <li key={id} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1">
                  <div className="min-w-28 flex-1 wrap-break-word">
                    <span className="font-medium" id={`name-${id}`}>
                      {personName(student)}
                    </span>
                    {/* Nothing pressed means present, so a screen reader gets the mark in words. */}
                    {!ownChild && (
                      <span id={`mark-${id}`} className="sr-only">
                        {!unchecked(id) && t(`classes.attendance.status.${statusOf(id)}`)}
                      </span>
                    )}
                    {note && (
                      <p id={`note-${id}`} className="text-sm text-muted-foreground">
                        {note}
                      </p>
                    )}
                  </div>
                  {ownChild ? (
                    <span className="flex flex-col py-2 text-sm text-muted-foreground">
                      {status && (
                        <span className="font-medium text-foreground">
                          {t(`classes.attendance.status.${status}`)}
                        </span>
                      )}
                      {t(
                        "groupId" in of && !officeMarks
                          ? "classes.attendance.groupStaffMark"
                          : "classes.attendance.officeMarks",
                      )}
                    </span>
                  ) : (
                    <ToggleGroup
                      aria-labelledby={`name-${id} mark-${id}`}
                      aria-describedby={note ? `note-${id}` : undefined}
                      value={unchecked(id) ? [] : [statusOf(id)]}
                      onValueChange={(v) => {
                        // Pressing the chosen mark again gives none: the student is present.
                        const next = AttendanceStatus.catch("present").parse(v[0]);
                        setMarks({ ...marks, [id]: next });
                        setOver({ ...over, [id]: savedOf(id) });
                        setSaid(markFor(next, student));
                      }}
                      onKeyDown={(e) => {
                        if (e.key !== "Enter" && e.key !== " ") return;
                        if (e.repeat) e.preventDefault();
                        else pressed.current = e.target;
                      }}
                      onBlur={() => (pressed.current = null)}
                      onKeyUp={(e) => {
                        if (e.key === " " && pressed.current !== e.target) e.preventDefault();
                      }}
                      variant="outline"
                      spacing={1}
                      className="max-w-full flex-wrap"
                    >
                      {choicesOf(id).map((s) => (
                        <ToggleGroupItem
                          key={s}
                          value={s}
                          aria-label={markFor(s, student)}
                          // On a phone the word goes under its icon, which leaves room for the name.
                          className="h-11 min-w-11 flex-col gap-0 px-1.5 text-xs sm:flex-row sm:gap-1.5 sm:px-2.5 sm:text-sm"
                        >
                          <IconTile
                            icon={attendanceIcon[s]}
                            size="sm"
                            className={`size-5 rounded-full ${markTone[s] ?? ""}`}
                          />
                          {t(`classes.attendance.status.${s}`)}
                        </ToggleGroupItem>
                      ))}
                    </ToggleGroup>
                  )}
                </li>
              );
            })}
          </ul>
          <output className="sr-only">{said}</output>
          {mine.length > 0 && (
            <div className="sticky bottom-[calc(var(--phone-bar,0px)+1rem)] flex justify-end">
              <Button type="submit" size="lg">
                {someUnchecked
                  ? t("classes.attendance.saveChosen")
                  : exceptions === 0
                    ? t("classes.attendance.saveAllPresent")
                    : t("classes.attendance.save", { count: exceptions })}
              </Button>
            </div>
          )}
        </form>
      )}
    </PageSection>
  );
}

/** Unsaved marks and the day they were made for, as kept on the device. */
const MarksDraft = z.object({ date: z.string(), marks: z.record(z.string(), AttendanceStatus) });
type MarksDraft = z.infer<typeof MarksDraft>;

/** The draft's marks, if they were made on the day the register is for. */
function readMarks(draft: string, date: string | undefined): MarksDraft["marks"] {
  if (!draft || !date) return {};
  try {
    const parsed = MarksDraft.safeParse(JSON.parse(draft));
    return parsed.success && parsed.data.date === date ? parsed.data.marks : {};
  } catch {
    return {};
  }
}
