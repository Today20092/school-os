import { hasRole } from "@school-os/contract";
import { DailyHours } from "@school-os/ui/components/daily-hours";
import { Page, PageHeader } from "@school-os/ui/components/page";
import { toast } from "@school-os/ui/components/toast";
import { useTranslation } from "react-i18next";
import { useMe, useSetQuietHours } from "../core/hooks.ts";

/** What quiet hours begin with, where the school set none. */
const NIGHT = { from: "21:00", to: "07:00" };

/** When the person's email and phone notifications wait (issue 759): one choice for the whole app. */
export function QuietHoursPage() {
  const { t } = useTranslation();
  const { quietHours, school, person } = useMe();
  const save = useSetQuietHours();
  return (
    <Page width="narrow">
      <PageHeader title={t("quietHours.title")} description={t("quietHours.description")} />
      <DailyHours
        label={t("quietHours.switch")}
        help={t("quietHours.help")}
        hours={quietHours.kind === "daily" ? quietHours : null}
        start={school.quietHours.kind === "daily" ? school.quietHours : NIGHT}
        overnight
        onChange={(hours) =>
          save.mutate(hours ? { ...hours, kind: "daily" } : { kind: "off" }, {
            onSuccess: () => toast.success(t("quietHours.saved")),
            onError: () => toast.error(t("quietHours.failed")),
          })
        }
      />
      <div className="flex max-w-prose flex-col gap-2 text-sm text-muted-foreground">
        <p>{t("quietHours.always")}</p>
        {(hasRole(person, "teacher") || hasRole(person, "admin")) && (
          <p>{t("quietHours.staffHub")}</p>
        )}
      </div>
    </Page>
  );
}
