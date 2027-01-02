import { useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { errorKind, type StudentDetail } from "@school-os/contract";
import { Badge } from "@school-os/ui/components/badge";
import { Button } from "@school-os/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@school-os/ui/components/dialog";
import { ErrorText } from "@school-os/ui/components/error-text";
import { Label } from "@school-os/ui/components/label";
import { Textarea } from "@school-os/ui/components/textarea";
import { firstName, personName } from "@school-os/ui/lib/format";

import { useSetNoContact } from "../hooks.ts";

/** Focus alone can leave an error clipped by the scrollable dialog. */
function showSaveError(element: HTMLElement | null) {
  element?.focus({ preventScroll: true });
  element?.scrollIntoView({ block: "center" });
}

type Guardian = StudentDetail["households"][number][number];

/**
 * "No school contact" for one guardian and this student (issue 789), on screen "Stop messages": what is
 * set, and the way to turn it on or off. The server sends `noContact` only to people who may set it.
 */
export function NoContact({
  guardian,
  student,
}: {
  guardian: Guardian;
  student: Pick<StudentDetail, "id" | "givenName" | "arabicGivenName">;
}) {
  const { t } = useTranslation();
  const save = useSetNoContact();
  /** What was set when the pop-up opened: it keeps that meaning, whatever another tab saves meanwhile. */
  const [was, setWas] = useState<Guardian["noContact"]>();
  // Kept while the page is open, so closing the pop-up loses nothing.
  const [reason, setReason] = useState("");
  /** The action that reason was written for: a reason to turn it on is none to allow it again. */
  const [reasonOn, setReasonOn] = useState<boolean>();
  const [tried, setTried] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const why = useRef<HTMLTextAreaElement>(null);
  const reasonId = useId();
  const errorId = useId();
  if (guardian.noContact === undefined) return null;
  const set = guardian.noContact;
  const names = {
    guardian: firstName(guardian),
    fullName: personName(guardian),
    child: firstName(student),
  };
  const failure = save.isError && errorKind(save.error);
  const short = reason.trim().length < 3;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTried(true);
    if (short) why.current?.focus();
    else if (!save.isPending)
      save.mutate(
        {
          studentId: student.id,
          guardianId: guardian.id,
          on: !was,
          reason: reason.trim(),
          was: was?.reason ?? null,
        },
        {
          onSuccess: () => {
            setWas(undefined);
            setReason("");
            setTried(false);
          },
        },
      );
  };
  return (
    <div className="flex flex-col items-start gap-1">
      <output className="flex flex-col items-start gap-1">
        {set && (
          <>
            <Badge variant="secondary">{t("students.noContact.on")}</Badge>
            <span className="text-sm text-muted-foreground">
              {t("students.noContact.because", { reason: set.reason })}
            </span>
          </>
        )}
      </output>
      <Button
        ref={opener}
        variant="ghost"
        className="-ms-2 h-auto min-h-11 px-2 text-start whitespace-normal sm:min-h-8"
        aria-label={t(set ? "students.noContact.allowFor" : "students.noContact.stopFor", names)}
        onClick={() => {
          save.reset();
          setWas(set);
          if (reasonOn !== !set) {
            setReason("");
            setTried(false);
          }
          setReasonOn(!set);
        }}
      >
        {t(set ? "students.noContact.allow" : "students.noContact.stop", names)}
      </Button>
      <Dialog
        open={was !== undefined}
        onOpenChange={(next) => !next && !save.isPending && setWas(undefined)}
      >
        {was !== undefined && (
          <DialogContent className="sm:max-w-lg" finalFocus={() => opener.current}>
            <DialogHeader>
              <DialogTitle className="pe-8 leading-snug">
                {t(was ? "students.noContact.allowTitle" : "students.noContact.title", names)}
              </DialogTitle>
            </DialogHeader>
            <form noValidate className="flex flex-col gap-4" onSubmit={submit}>
              {was ? (
                <p className="text-sm">{t("students.noContact.allowHappens", names)}</p>
              ) : (
                <>
                  <Lines title={t("students.noContact.stops")}>
                    {t("students.noContact.stopsMessages", names)}
                    {t("students.noContact.stopsShared", names)}
                    {t("students.noContact.stopsOlder")}
                    {t("students.noContact.stopsStaff", names)}
                  </Lines>
                  <Lines title={t("students.noContact.stays")}>
                    {t("students.noContact.staysRecords", names)}
                    {t("students.noContact.staysAlerts", names)}
                    {t("students.noContact.staysOthers", names)}
                    {t("students.noContact.staysKept")}
                  </Lines>
                </>
              )}
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={reasonId}>{t("students.noContact.why")}</Label>
                <Textarea
                  ref={why}
                  id={reasonId}
                  dir="auto"
                  rows={2}
                  maxLength={500}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  aria-invalid={(tried && short) || undefined}
                  aria-describedby={tried && short ? errorId : undefined}
                />
                {tried && short && (
                  <ErrorText id={errorId}>{t("students.noContact.whyNeeded")}</ErrorText>
                )}
              </div>
              {failure && (
                <ErrorText ref={showSaveError} tabIndex={-1} className="rounded-lg outline-none">
                  {t(
                    failure === "conflict"
                      ? "students.noContact.changed"
                      : failure === "forbidden"
                        ? "students.noContact.notAllowed"
                        : "students.noContact.failed",
                  )}
                </ErrorText>
              )}
              <DialogFooter>
                <Button type="submit" disabled={save.isPending}>
                  {t(was ? "students.noContact.allowSave" : "students.noContact.save", names)}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}

function Lines({ title, children }: { title: string; children: string[] }) {
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="text-sm font-medium">{title}</h3>
      <ul className="list-disc ps-5 text-sm">
        {children.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </section>
  );
}
