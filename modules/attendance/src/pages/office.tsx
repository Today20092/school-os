// The office's attendance tools on its home page: correct a mark's reason, export the register.
import { DownloadIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { AttendanceRecord } from "@school-os/contract";
import { Button } from "@school-os/ui/components/button";
import { Input } from "@school-os/ui/components/input";
import { toast } from "@school-os/ui/components/toast";
import { downloadCsv, toCsv } from "@school-os/ui/lib/csv";
import { useCorrectAttendance, useFetchRegister } from "../hooks.ts";

/** Records why a student is away; the server keeps the change in the audit log. */
export function ReasonForm({ record, name }: { record: AttendanceRecord; name: string }) {
  const { t } = useTranslation();
  const [reason, setReason] = useState("");
  const correct = useCorrectAttendance({
    onSuccess: () => toast.add({ title: t("home.office.reasonSaved") }),
    onError: () => toast.add({ title: t("home.office.reasonNotSaved"), type: "error" }),
  });
  return (
    <form
      className="flex gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        if (!reason.trim()) return;
        correct.mutate({
          studentId: record.studentId,
          date: record.date,
          sectionId: record.sectionId,
          status: record.status,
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
      <Button type="submit" variant="outline" size="sm" disabled={correct.isPending}>
        {t("home.office.saveReason")}
      </Button>
    </form>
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
          ["date", "student_id", "family_name", "given_name", "status", "reason"],
          ...rows.map(({ record, student }) => [
            record.date,
            student.id,
            student.familyName,
            student.givenName,
            record.status,
            record.reason,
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
