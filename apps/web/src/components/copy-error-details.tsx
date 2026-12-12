import { useState } from "react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@school-os/ui/components/button";
import { errorDetails } from "../lib/error-report.ts";

/** The error's code, page and version to pass on by hand, for when a report can't be sent. */
export function CopyErrorDetails({ errorRef }: { errorRef: string | undefined }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const details = errorDetails(errorRef);
  return (
    <div className="flex flex-col items-start gap-2">
      <bdi dir="ltr" className="font-mono text-xs break-all">
        {details}
      </bdi>
      {/* Browsers offer the clipboard only over https; the text above can still be selected. */}
      {"clipboard" in navigator && (
        <Button
          type="button"
          variant="outline"
          onClick={() =>
            void navigator.clipboard.writeText(details).then(
              () => setCopied(true),
              () => setCopied(false),
            )
          }
        >
          {copied ? <CheckIcon data-icon="inline-start" /> : <CopyIcon data-icon="inline-start" />}
          {t("feedback.error.copy")}
        </Button>
      )}
      <output className="text-xs empty:hidden">{copied && t("feedback.error.copied")}</output>
    </div>
  );
}
