// The office's attendance tools on its home page: correct a mark's reason, export the register.
import { DownloadIcon } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AttendanceRecord } from "@school-os/contract";
import { Button } from "@school-os/ui/components/button";
import { Input } from "@school-os/ui/components/input";
import { toast } from "@school-os/ui/components/toast";
import { downloadCsv } from "@school-os/ui/lib/csv";
import { toCsv } from "@school-os/contract";
import { useFetchRegister, useSaveReason } from "../hooks.ts";

/** Records why a student is away; the server keeps the change in the audit log. */
export function ReasonForm({
  record,
  name,
  onSaved,
}: {
  record: AttendanceRecord;
  name: string;
  onSaved?: () => void;
}) {
  const { t } = useTranslation();
  const [reason, setReason] = useState("");
  const save = useSaveReason({
    onSuccess: ({ status }) => {
      toast.add({
        title: t("home.office.reasonSaved"),
        // The row may have left the list for this, so say why.
        ...(status !== record.status && {
          description: t("home.office.markChanged", {
            name,
            mark: t(`attendance.status.${status}`),
          }),
        }),
        type: "success",
      });
      onSaved?.();
    },
    onError: () => toast.add({ title: t("home.office.reasonNotSaved"), type: "error" }),
  });
  return (
    <form
      className="flex gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        if (!reason.trim()) return;
        save.mutate({
          studentId: record.studentId,
          date: record.date,
          sectionId: record.sectionId,
          reason: reason.trim(),
        });
      }}
    >
      <Input
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder={t("home.office.reason")}
        aria-label={t("home.office.reasonFor", { name })}
        maxLength={500}
        className="h-8 w-36"
        required
      />
      <Button type="submit" variant="outline" size="sm" disabled={save.isPending}>
        {t("home.office.saveReason")}
      </Button>
    </form>
  );
}

/**
 * Puts the office's own reason beside what a parent said, or replaces the office's earlier one. The
 * parent's words stay, and the box starts empty: the office's reason is the school's, in its own words.
 */
export function CorrectReason({ record, name }: { record: AttendanceRecord; name: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  return (
    <span className="flex flex-wrap gap-1">
      <Button
        ref={opener}
        variant="outline"
        size="sm"
        aria-label={`${t("home.office.correct")}: ${name}`}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {t("home.office.correct")}
      </Button>
      {open && (
        <ReasonForm
          record={record}
          name={name}
          onSaved={() => {
            setOpen(false);
            opener.current?.focus();
          }}
        />
      )}
    </span>
  );
}

/** Downloads this school year's daily register as a CSV file, the legal record. */
export function ExportRegister({ from, today }: { from: string; today: string }) {
  const { t } = useTranslation();
  const fetchRegister = useFetchRegister();
  const [busy, setBusy] = useState(false);
  const download = async () => {
    setBusy(true);
    try {
      const rows = await fetchRegister(from, today);
      downloadCsv(
        `attendance-register-${from}-${today}.csv`,
        toCsv([
          ["date", "student_id", "family_name", "given_name", "status", "reason", "family_reason"],
          ...rows.map(({ record, student, familyReasons }) => [
            record.date,
            student.id,
            student.familyName,
            student.givenName,
            record.status,
            record.reason,
            familyReasons.join("; "),
          ]),
        ]),
      );
    } catch {
      toast.add({ title: t("home.office.exportFailed"), type: "error" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button variant="outline" size="sm" onClick={() => void download()} disabled={busy}>
      <DownloadIcon aria-hidden />
      {t("home.office.exportRegister")}
    </Button>
  );
}
