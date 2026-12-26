import {
  errorKind,
  type LunchOrderer,
  type LunchSettings,
  USUAL_LUNCH_CLOSING,
} from "@school-os/contract";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@school-os/ui/components/button";
import { Checkbox } from "@school-os/ui/components/checkbox";
import { ErrorText } from "@school-os/ui/components/error-text";
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@school-os/ui/components/field";
import { PageSection } from "@school-os/ui/components/page";
import { QueryError } from "@school-os/ui/components/query-error";
import { Skeleton } from "@school-os/ui/components/skeleton";
import { toast } from "@school-os/ui/components/toast";
import { weekdayName } from "@school-os/ui/lib/format";
import { useLunchSettings, useSaveLunchSettings } from "../hooks.ts";
import { Choice, ClosingKind, DayAndTime, DayClosing } from "./choices.tsx";

/** How the school does lunch (issue 831), and who may order (issue 487). */
export function LunchSettingsSections() {
  const { t } = useTranslation();
  const settings = useLunchSettings();
  if (settings.isPending) return <Skeleton className="h-40" />;
  if (settings.isError)
    return <QueryError kind={errorKind(settings.error)} onRetry={settings.refetch} />;
  return (
    <>
      <PageSection title={t("lunch.manage.settings")}>
        <SettingsForm saved={settings.data} futureOrders={settings.data.futureOrders} />
      </PageSection>
      {settings.data.way === "orderAhead" && <Orderers on={settings.data.orderers} />}
    </>
  );
}

type Rules = Pick<LunchSettings, "way" | "closing">;

/** The choices that differ from the saved ones. A menu has no closing time to change. */
const changes = (next: Rules, saved: Rules): Partial<Rules> => ({
  ...(next.way !== saved.way && { way: next.way }),
  ...(next.way === "orderAhead" &&
    JSON.stringify(next.closing) !== JSON.stringify(saved.closing) && { closing: next.closing }),
});

const WEEKDAYS = ["1", "2", "3", "4", "5", "6", "7"] as const;

function SettingsForm({ saved, futureOrders }: { saved: Rules; futureOrders: number }) {
  const { t } = useTranslation();
  const save = useSaveLunchSettings();
  // Only what this person changed, so a save never puts back someone else's change to the other choice.
  const [picked, setPicked] = useState<Partial<Rules>>({});
  const next = { ...saved, ...picked };
  const { closing } = next;
  const changed = changes(next, saved);
  const pick = (choice: Partial<Rules>) => setPicked({ ...picked, ...choice });
  return (
    <form
      className="flex flex-col gap-6"
      onSubmit={(e) => {
        e.preventDefault();
        if (save.isPending) return;
        save.mutate(changed, {
          onSuccess: () => {
            setPicked({});
            toast.success(t("lunch.manage.settingsSaved"));
          },
        });
      }}
    >
      <Choice
        legend={t("lunch.manage.way.title")}
        value={next.way}
        options={(["orderAhead", "menuOnly"] as const).map((way) => ({
          value: way,
          label: t(`lunch.manage.way.${way}`),
          help: t(`lunch.manage.way.${way}Help`),
        }))}
        onChange={(way) => pick({ way })}
      />
      {next.way === "orderAhead" && (
        <div className="flex flex-col gap-3">
          <ClosingKind
            help
            value={closing.kind}
            onChange={(kind) =>
              pick({
                closing: saved.closing.kind === kind ? saved.closing : USUAL_LUNCH_CLOSING[kind],
              })
            }
          />
          {closing.kind === "week" ? (
            <DayAndTime
              day={WEEKDAYS[closing.weekday - 1] ?? "5"}
              days={WEEKDAYS.map((d) => ({ value: d, label: weekdayName(Number(d)) }))}
              time={closing.time}
              onDay={(d) => pick({ closing: { ...closing, weekday: Number(d) } })}
              onTime={(time) => pick({ closing: { ...closing, time } })}
            />
          ) : (
            <DayClosing value={closing} onChange={(value) => pick({ closing: value })} />
          )}
          <p className="text-sm text-muted-foreground">{t("lunch.manage.closing.newWeeks")}</p>
        </div>
      )}
      <div className="flex flex-col">
        {/* Never hidden, so a screen reader hears what saving will do as soon as a choice changes. */}
        <output className="flex flex-col gap-1 text-sm font-medium not-empty:mb-6">
          {changed.way && (
            <>
              <span>{t("lunch.manage.way.futureOrders", { n: futureOrders })}</span>
              <span>{t(`lunch.manage.way.${changed.way}Effect`)}</span>
            </>
          )}
        </output>
        {save.isError && <ErrorText className="mb-4">{t("lunch.failed")}</ErrorText>}
        <Button
          type="submit"
          className="self-start"
          disabled={save.isPending || !Object.keys(changed).length}
        >
          {t("lunch.manage.saveSettings")}
        </Button>
      </div>
    </form>
  );
}

const ORDERERS: LunchOrderer[] = ["families", "staff"];

function Orderers({ on }: { on: LunchOrderer[] }) {
  const { t } = useTranslation();
  const save = useSaveLunchSettings();
  const ids = useId();
  return (
    <PageSection title={t("lunch.manage.whoTitle")} description={t("lunch.manage.whoHelp")}>
      <FieldSet>
        <FieldLegend className="sr-only">{t("lunch.manage.whoTitle")}</FieldLegend>
        <FieldGroup className="gap-3">
          {ORDERERS.map((o) => (
            <Field key={o} orientation="horizontal">
              <Checkbox
                id={`${ids}-${o}`}
                checked={on.includes(o)}
                disabled={save.isPending}
                onCheckedChange={(checked) =>
                  save.mutate({ orderers: checked ? [...on, o] : on.filter((x) => x !== o) })
                }
              />
              <FieldLabel htmlFor={`${ids}-${o}`}>{t(`lunch.manage.who.${o}`)}</FieldLabel>
            </Field>
          ))}
        </FieldGroup>
      </FieldSet>
      {save.isError && <ErrorText>{t("lunch.failed")}</ErrorText>}
    </PageSection>
  );
}
