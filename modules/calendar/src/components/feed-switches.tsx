import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { FeedSettings, Role } from "@school-os/contract";
import { Button } from "@school-os/ui/components/button";
import { Checkbox } from "@school-os/ui/components/checkbox";
import { ErrorText } from "@school-os/ui/components/error-text";
import { PageSection } from "@school-os/ui/components/page";
import { Skeleton } from "@school-os/ui/components/skeleton";
import { useFeedSettings, useSetFeedSettings } from "../hooks.ts";

const FEED_ROLES = ["parent", "student", "teacher"] as const satisfies Role[];

/** The principal's feed switches (#36): private feeds on or off, off by role, and the public feed. */
export function FeedSwitches() {
  const { t } = useTranslation();
  const current = useFeedSettings(true);
  return (
    <PageSection
      title={t("calendar.feedSettings.title")}
      description={t("calendar.feedSettings.description")}
    >
      {current.isPending ? (
        <Skeleton className="h-24" />
      ) : current.isError ? (
        <ErrorText>{t("calendar.feedSettings.loadFailed")}</ErrorText>
      ) : (
        <FeedSwitchesForm saved={current.data} />
      )}
    </PageSection>
  );
}

function FeedSwitchesForm({ saved }: { saved: FeedSettings }) {
  const { t } = useTranslation();
  const save = useSetFeedSettings();
  const [draft, setDraft] = useState(saved);
  const [done, setDone] = useState(false);
  const changed = JSON.stringify(draft) !== JSON.stringify(saved);
  const set = (next: Partial<FeedSettings>) => {
    setDone(false);
    setDraft((d) => ({ ...d, ...next }));
  };
  return (
    <div className="flex flex-col gap-3 text-sm">
      <SwitchRow
        checked={draft.enabled}
        onChange={(on) => set({ enabled: on })}
        label={t("calendar.feedSettings.enabled")}
        help={t("calendar.feedSettings.enabledHelp")}
      />
      <fieldset className="flex flex-col gap-2 ps-6" disabled={!draft.enabled}>
        <legend className="mb-1 text-muted-foreground">{t("calendar.feedSettings.offFor")}</legend>
        {FEED_ROLES.map((role) => (
          <label key={role} className="flex items-center gap-2">
            <Checkbox
              checked={draft.offForRoles.includes(role)}
              disabled={!draft.enabled}
              onCheckedChange={(on) =>
                set({
                  offForRoles: on
                    ? [...draft.offForRoles, role]
                    : draft.offForRoles.filter((r) => r !== role),
                })
              }
            />
            {t(`roles.${role}`)}
          </label>
        ))}
      </fieldset>
      <SwitchRow
        checked={draft.publicFeed}
        onChange={(on) => set({ publicFeed: on })}
        label={t("calendar.feedSettings.publicFeed")}
        help={t("calendar.feedSettings.publicFeedHelp")}
      />
      {changed && (
        <div>
          <Button
            disabled={save.isPending}
            onClick={() => save.mutate(draft, { onSuccess: () => setDone(true) })}
          >
            {t("calendar.feedSettings.save")}
          </Button>
        </div>
      )}
      <div aria-live="polite" className="empty:hidden">
        {done && !changed && <p>{t("calendar.feedSettings.saved")}</p>}
        {save.isError && <ErrorText>{t("calendar.feedSettings.saveFailed")}</ErrorText>}
      </div>
    </div>
  );
}

function SwitchRow(props: {
  checked: boolean;
  onChange: (on: boolean) => void;
  label: string;
  help: string;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-2">
      <Checkbox
        id={id}
        aria-describedby={`${id}-help`}
        checked={props.checked}
        onCheckedChange={props.onChange}
      />
      <div>
        <label htmlFor={id} className="font-medium">
          {props.label}
        </label>
        <p id={`${id}-help`} className="text-muted-foreground">
          {props.help}
        </p>
      </div>
    </div>
  );
}
