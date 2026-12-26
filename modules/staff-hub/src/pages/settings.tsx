import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import { PlusIcon, XIcon } from "lucide-react";
import {
  hubPreferences,
  hubScheduleError,
  type HubPolicy,
  type HubPreferences,
  type HubSend,
} from "@school-os/contract";
import { Button } from "@school-os/ui/components/button";
import { ErrorText } from "@school-os/ui/components/error-text";
import { Field, FieldGroup, FieldLabel, FieldDescription } from "@school-os/ui/components/field";
import { Input } from "@school-os/ui/components/input";
import { Textarea } from "@school-os/ui/components/textarea";
import { toast } from "@school-os/ui/components/toast";
import { clockTime } from "@school-os/ui/lib/format";
import {
  useLocalSaving,
  usePending,
  usePolicy,
  usePreferences,
  useMe,
  useSetEnterToSend,
  useReschedule,
  useScheduled,
} from "../hooks.ts";
import { Browse, Channel } from "./channels.tsx";
import { Reports } from "./reports.tsx";
import { Check, Choice, DateTime, Failure, Loading, Modal, useHub } from "./parts.tsx";

export type Panel =
  | { kind: "browse" | "preferences" | "outbox" | "create" | "reports" | "policy" }
  | { kind: "channel"; id: string };
type Close = { close: () => void };

export default function Settings({
  panel,
  close,
  choose,
  destination,
}: Close & {
  panel: Panel;
  choose: (next: Panel) => void;
  destination: (id: string | undefined) => void;
}) {
  const { t, channels } = useHub();
  const nav = {
    close,
    destination,
    show: (id: string) => choose({ kind: "channel", id }),
    create: () => choose({ kind: "create" }),
  };
  switch (panel.kind) {
    case "browse":
      return <Browse {...nav} />;
    case "channel": {
      const current = channels.get(panel.id);
      return current ? (
        <Channel {...nav} current={current} />
      ) : (
        <Modal title={t("manageChannel")} close={close}>
          {t("missing")}
        </Modal>
      );
    }
    case "create":
      return <Channel {...nav} />;
    case "preferences":
      return <Preferences close={close} />;
    case "policy":
      return <Policy close={close} />;
    case "outbox":
      return <Outbox close={close} />;
    case "reports":
      return <Reports close={close} />;
    default:
      return panel satisfies never;
  }
}

function Preferences({ close }: Close) {
  const { d, t } = useHub();
  const local = useLocalSaving();
  const [temporary, setTemporary] = useState(local.temporary);
  const [consent, confirm] = useState(false);
  const [storageError, storageFailed] = useState<ReturnType<typeof local.apply>>(null);
  const action = usePreferences();
  const [p, set] = useState(d.preferences);
  // Kept on the person, not in Staff Hub: Messages reads the same choice (issue 747).
  const { enterToSend, quietHours } = useMe();
  const saveEnter = useSetEnterToSend();
  const [enter, setEnter] = useState(enterToSend);
  const [emoji, write] = useState(p.favorites.join(" "));
  const [invalid, fail] = useState(false);
  const change = (part: Partial<HubPreferences>) => set({ ...p, ...part });
  const save = () => {
    const parsed = hubPreferences.safeParse({
      ...p,
      favorites: [...new Set(emoji.split(/\s+/).filter(Boolean))],
    });
    if (!parsed.success) {
      fail(true);
      return;
    }
    // The dialog stays open until this is saved too, and shows why if it isn't.
    if (enter === enterToSend) saveRest(parsed.data);
    else saveEnter.mutate({ on: enter }, { onSuccess: () => saveRest(parsed.data) });
  };
  const saveRest = (preferences: HubPreferences) => {
    if (temporary !== local.temporary) {
      const error = local.apply(temporary);
      storageFailed(error);
      if (error) return;
      if (p === d.preferences && emoji === p.favorites.join(" ")) {
        toast.add({ title: t("done"), type: "success" });
        close();
        return;
      }
    }
    action.mutate(preferences, {
      onSuccess: () => {
        toast.add({ title: t("done"), type: "success" });
        close();
      },
    });
  };
  return (
    <Modal title={t("preferences")} close={close}>
      <FieldGroup className="gap-4">
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          <Choice
            label={t("density")}
            value={p.density}
            set={(density) => change({ density })}
            options={(["compact", "standard", "comfortable"] as const).map((value) => ({
              value,
              label: t(value),
            }))}
          />
        </div>
        <Choice
          label={t("availabilityState")}
          value={p.available}
          set={(available) => change({ available })}
          options={(["hidden", "available", "busy", "away"] as const).map((value) => ({
            value,
            label: t(value),
          }))}
        />
        <Check
          label={t("acceptDirect")}
          checked={p.acceptDirect}
          set={(acceptDirect) => change({ acceptDirect })}
        />
        <Check label={t("showTyping")} checked={p.typing} set={(typing) => change({ typing })} />
        <Check
          label={t("previewText")}
          checked={p.previews}
          set={(previews) => change({ previews })}
        />
        <Check label={t("enterSend")} checked={enter} set={setEnter} />
        <div className="flex flex-col gap-2">
          <Check
            label={t("sessionOnly")}
            checked={temporary}
            set={(value) => {
              setTemporary(value);
              storageFailed(null);
              confirm(false);
            }}
          />
          <p className="text-sm text-muted-foreground">{t("sessionHelp")}</p>
          {temporary && !local.temporary && (
            <Check label={t("clearOnDevice")} checked={consent} set={confirm} />
          )}
          {storageError && <ErrorText>{t(storageError)}</ErrorText>}
        </div>
        <Field>
          <FieldLabel htmlFor="hub-reactions">{t("favorites")}</FieldLabel>
          <Input id="hub-reactions" value={emoji} onChange={(e) => write(e.target.value)} />
          <FieldDescription>{t("favHelp")}</FieldDescription>
        </Field>
        <h3 className="font-semibold">{t("attention")}</h3>
        <p className="text-sm text-muted-foreground">{t("reminderInfo")}</p>
        <Check
          label={t("lessons")}
          checked={p.pauseInClass}
          set={(pauseInClass) => change({ pauseInClass })}
        />
        {/* Kept on the person, like Enter above: every notification follows them (issue 759). */}
        <p className="text-sm">
          {quietHours.kind === "daily"
            ? t("quietNow", { from: clockTime(quietHours.from), to: clockTime(quietHours.to) })
            : t("quietOff")}{" "}
          <Link to="/quiet-hours" className="text-primary underline">
            {t("quietChange")}
          </Link>
        </p>
        <DateTime
          label={t("snooze")}
          iso={p.snoozeUntil}
          set={(snoozeUntil) => change({ snoozeUntil })}
        />
        {invalid && <ErrorText>{t("invalidPrefs")}</ErrorText>}
        <Failure error={saveEnter.error ?? action.error} />
        <Button
          onClick={save}
          disabled={
            saveEnter.isPending || action.isPending || (temporary && !local.temporary && !consent)
          }
        >
          {t("save")}
        </Button>
      </FieldGroup>
    </Modal>
  );
}

function Policy({ close }: Close) {
  const { d, t } = useHub();
  const action = usePolicy();
  const [p, set] = useState<HubPolicy>(d.policy);
  const [day, date] = useState("");
  return (
    <Modal title={t("policy")} description={t("boardInfo")} close={close}>
      <FieldGroup className="gap-4">
        <Check label={t("enable")} checked={p.enabled} set={(enabled) => set({ ...p, enabled })} />
        <Check
          label={t("allowForward")}
          checked={p.allowForward}
          set={(allowForward) => set({ ...p, allowForward })}
        />
        <Field>
          <FieldLabel htmlFor="edit-minutes">{t("editLimit")}</FieldLabel>
          <Input
            id="edit-minutes"
            type="number"
            min={0}
            max={525600}
            value={String(p.editMinutes)}
            onChange={(e) => set({ ...p, editMinutes: Number(e.target.value) })}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="min-votes">{t("minAnon")}</FieldLabel>
          <Input
            id="min-votes"
            type="number"
            min={2}
            max={1000}
            value={String(p.anonymousMinimum)}
            onChange={(e) => set({ ...p, anonymousMinimum: Number(e.target.value) })}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="holiday">{t("holidays")}</FieldLabel>
          <div className="flex min-w-0 gap-2">
            <Input id="holiday" type="date" value={day} onChange={(e) => date(e.target.value)} />
            <Button
              variant="outline"
              disabled={!day || p.holidays.includes(day)}
              onClick={() => {
                set({ ...p, holidays: [...p.holidays, day].toSorted() });
                date("");
              }}
            >
              <PlusIcon aria-hidden />
              {t("addDate")}
            </Button>
          </div>
        </Field>
        <div className="flex flex-wrap gap-2">
          {p.holidays.map((value) => (
            <Button
              key={value}
              variant="secondary"
              onClick={() => set({ ...p, holidays: p.holidays.filter((h) => h !== value) })}
            >
              {value}
              <XIcon aria-label={t("remove")} />
            </Button>
          ))}
        </div>
        <Failure error={action.error} />
        <Button
          onClick={() =>
            action.mutate(p, {
              onSuccess: () => {
                toast.add({ title: t("done"), type: "success" });
                close();
              },
            })
          }
          disabled={action.isPending}
        >
          {t("save")}
        </Button>
      </FieldGroup>
    </Modal>
  );
}

function UnavailableMessage({ id }: { id: string }) {
  const { t } = useHub();
  const action = useReschedule();
  return (
    <li className="space-y-2 py-3">
      <p>{t("scheduledUnavailable")}</p>
      <Failure error={action.error} />
      <Button
        variant="destructive"
        disabled={action.isPending}
        onClick={() => action.mutate({ clientId: id, at: null, body: "" })}
      >
        {t("cancelSchedule")}
      </Button>
    </li>
  );
}
function ScheduledMessage({
  send,
  failed,
  title,
  single,
}: {
  send: HubSend;
  failed: boolean;
  title: string;
  single: boolean;
}) {
  const { t, d, channelName, channels, name, scheduledTime } = useHub();
  const id = useId();
  const action = useReschedule();
  const [at, set] = useState(send.scheduledAt);
  const [body, write] = useState(send.body);
  const { target, clientId } = send;
  const missing = target.kind === "channel" && !channels.get(target.channelId)?.joined;
  const timing = hubScheduleError(at, send.poll, d.now);
  const destination =
    target.kind === "channel"
      ? [channelName(target.channelId), target.title].filter(Boolean).join(" · ")
      : target.kind === "direct"
        ? target.recipients.map(name).join(" · ")
        : title || t("privateChat");
  return (
    <li className="min-w-0">
      <details open={single}>
        <summary className="cursor-pointer py-3 wrap-anywhere">
          <bdi className="font-medium">{destination}</bdi>
          {send.scheduledAt && (
            <bdi className="mt-0.5 block text-xs text-muted-foreground">
              {scheduledTime(send.scheduledAt)}
            </bdi>
          )}
          {!single && (
            <bdi className="mt-1 line-clamp-1">
              {send.body || send.poll?.question || send.files[0]?.name}
            </bdi>
          )}
          {(failed || missing) && <span className="block text-destructive">{t("failed")}</span>}
        </summary>
        <div className="flex min-w-0 flex-col gap-3 pb-3">
          {send.silent && <span className="text-sm text-muted-foreground">{t("silent")}</span>}
          {send.poll && (
            <p>
              {t("poll")} · <bdi>{send.poll.question}</bdi>
            </p>
          )}
          {send.files.map((file) => (
            <p key={file.key} className="wrap-anywhere">
              {t("file")} · <bdi>{file.name}</bdi>
            </p>
          ))}
          {!missing && (
            <>
              <Field>
                <FieldLabel htmlFor={id}>{t("message")}</FieldLabel>
                <Textarea
                  dir="auto"
                  maxLength={8000}
                  id={id}
                  value={body}
                  onChange={(e) => write(e.target.value)}
                />
              </Field>
              <DateTime label={t("sendAt")} iso={at} set={set} />
              {timing && !failed && <ErrorText>{t(timing)}</ErrorText>}
            </>
          )}
          <Failure error={action.error} />
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="destructive"
              disabled={action.isPending}
              onClick={() => action.mutate({ clientId, at: null, body: "" })}
            >
              {t("cancelSchedule")}
            </Button>
            {!missing && (
              <Button
                disabled={
                  action.isPending ||
                  !at ||
                  !!timing ||
                  !(body.trim() || send.files.length || send.poll)
                }
                onClick={() => action.mutate({ clientId, at, body })}
              >
                {t("save")}
              </Button>
            )}
          </div>
        </div>
      </details>
    </li>
  );
}
function Outbox({ close }: Close) {
  const { t } = useHub();
  const pending = usePending();
  const [pages, change] = useState<{ at: string; clientId: string }[]>([]);
  const q = useScheduled(pages.at(-1));
  const next = q.data?.next;
  return (
    <Modal title={t("openOutbox")} close={close}>
      {!!pending.length && (
        <>
          <p className="text-muted-foreground">{t("cancelExplain")}</p>
          {pending.map(({ send, retry, cancel }) => (
            <div className="flex min-w-0 flex-wrap items-center gap-2" key={send.clientId}>
              <bdi className="min-w-0 flex-1 truncate">
                {send.body || send.poll?.question || send.files[0]?.name}
              </bdi>
              <Button variant="outline" onClick={retry}>
                {t("retry")}
              </Button>
              <Button variant="destructive" onClick={cancel}>
                {t("cancelSend")}
              </Button>
            </div>
          ))}
        </>
      )}
      {q.isPending ? (
        <Loading />
      ) : !q.data ? (
        <Failure error={q.error} retry={q.refetch} />
      ) : (
        <ul className="divide-y">
          {q.data.items.map((row) =>
            row.kind === "unavailable" ? (
              <UnavailableMessage key={row.clientId} id={row.clientId} />
            ) : (
              <ScheduledMessage
                key={row.send.clientId + row.send.scheduledAt}
                {...row}
                single={q.data.items.length === 1}
              />
            ),
          )}
        </ul>
      )}
      {!pending.length && q.data?.items.length === 0 && (
        <p>{pages.length ? t("noLaterScheduled") : t("noPending")}</p>
      )}
      {!!pages.length && (
        <Button variant="outline" onClick={() => change(pages.slice(0, -1))}>
          {t("earlier")}
        </Button>
      )}
      {next && (
        <Button variant="outline" onClick={() => change([...pages, next])}>
          {t("next")}
        </Button>
      )}
    </Modal>
  );
}
