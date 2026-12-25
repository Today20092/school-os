// The two pop-ups of a group (issue 963): make or change it, then "Who is in it?". What is typed stays
// on the device, for this person only, until it is saved or thrown away.
import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import * as z from "zod";
import {
  errorKind,
  hasRole,
  PersonId,
  searchKey,
  type GroupKind,
  type GroupPerson,
  type GroupSchedule,
  type ListedGroup,
  type StudentGroup,
} from "@school-os/contract";
import { Button } from "@school-os/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@school-os/ui/components/dialog";
import { ErrorText } from "@school-os/ui/components/error-text";
import {
  Field,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@school-os/ui/components/field";
import { Input } from "@school-os/ui/components/input";
import { ListSkeleton } from "@school-os/ui/components/list-skeleton";
import { QueryError } from "@school-os/ui/components/query-error";
import { SaveProblem, useVersionedSave } from "@school-os/ui/components/save-problem";
import { useKept } from "@school-os/ui/lib/drafts";
import { gradeName, longDate, personName } from "@school-os/ui/lib/format";

import {
  useCallOff,
  useCallOffChoices,
  useChangeStudents,
  useDeleteGroup,
  useGroupCandidates,
  useLoadGroup,
  useMe,
  useSaveGroup,
} from "../hooks.ts";
import { DAYS, dayName, useKindName } from "./group-text.ts";

const toMinutes = (value: string) => {
  const [h = "", m = ""] = value.split(":");
  return Number(h) * 60 + Number(m);
};
const toTime = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/** An ID this browser makes, so a save sent again is known. crypto.randomUUID needs HTTPS. */
const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");

/** No answer came, so the change may be saved: it is sent again as it was, not edited. */
const unconfirmed = (error: unknown) => {
  const kind = errorKind(error);
  return kind === "network" || kind === "server" || kind === "unknown";
};

/** A form's unsaved input, kept on the device until saved or thrown away. */
const Form = z.object({
  name: z.string(),
  kindId: z.string(),
  ownerId: PersonId,
  staffIds: z.array(PersonId),
  days: z.array(z.number()),
  startsAt: z.string(),
  endsAt: z.string(),
  room: z.string(),
  startsOn: z.string(),
  endsOn: z.string(),
});
type Form = z.infer<typeof Form>;
const Schedule = z.object({
  days: z.array(z.number()),
  startsAt: z.number(),
  endsAt: z.number(),
  room: z.string().optional(),
  startsOn: z.string().optional(),
  endsOn: z.string().optional(),
});
const Sent = z.object({
  id: z.string().optional(),
  newId: z.string().optional(),
  name: z.string(),
  kindId: z.string(),
  ownerId: PersonId,
  staffIds: z.array(PersonId),
  schedule: Schedule.nullable(),
  version: z.string().optional(),
});
/**
 * Only the fields this person changed, so an edit never writes back one they didn't touch, and the
 * group's version when they started, so it isn't saved over newer changes unasked (issue 983).
 */
const GroupDraft = z.object({
  fields: Form.partial(),
  version: z.string().optional(),
  sent: Sent.optional(),
});

export function GroupDialog({
  group,
  kinds,
  people,
  onClose,
  onSaved,
  onDeleted,
}: {
  group: (StudentGroup & { version?: string | undefined }) | undefined;
  kinds: GroupKind[];
  people: GroupPerson[];
  onClose: () => void;
  onSaved: (saved: StudentGroup) => void;
  onDeleted?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const me = useMe();
  const kindName = useKindName();
  const save = useSaveGroup();
  const remove = useDeleteGroup();
  const loadGroup = useLoadGroup();
  const kindRadios = useId();
  const element = useRef<HTMLFormElement>(null);
  const [kept, keep] = useKept(`group:${group?.id ?? "new"}`, GroupDraft);
  const [nameError, setNameError] = useState<string>();
  const [problem, setProblem] = useState<string>();

  const staff = people.filter((p) => !hasRole(p, "student"));
  const s = group?.schedule;
  const stored: Form = {
    name: group?.name ?? "",
    kindId: group?.kindId ?? kinds[0]?.id ?? "",
    ownerId: group?.ownerId ?? me.person.id,
    staffIds: group?.staffIds ?? [],
    days: s?.days ?? [],
    startsAt: toTime(s?.startsAt ?? 15 * 60),
    endsAt: toTime(s?.endsAt ?? 16 * 60),
    room: s?.room ?? "",
    startsOn: s?.startsOn ?? "",
    endsOn: s?.endsOn ?? "",
  };
  // Stored JSON has no `undefined`, so a field is either the person's or the group's.
  const form: Form = Object.assign(stored, kept?.fields);
  const sent = kept?.sent;
  const version = kept?.version ?? group?.version;
  // While a save may or may not have happened, the form only offers to send it again.
  const locked = !!sent || save.isPending;
  const set = (patch: Partial<Form>) => {
    keep({ fields: { ...kept?.fields, ...patch }, version });
    setProblem(undefined);
    // Typing doesn't answer "someone else changed this".
    if (!versioned.blocked) save.reset();
  };

  const send = (input: z.infer<typeof Sent>) => {
    const fields = kept?.fields ?? {};
    keep({ fields, version: input.version, sent: input });
    // onSaved as the mutation's option, so it doesn't close a dialog opened after this one.
    // Only while the draft still holds what this save sent: newer typing is not its to drop.
    const settle = (next: z.infer<typeof GroupDraft> | undefined) =>
      keep((saved) =>
        JSON.stringify(saved?.sent) === JSON.stringify(Sent.parse(input)) ? next : saved,
      );
    save.mutateAsync(input, { onSuccess: onSaved }).then(
      () => settle(undefined),
      (error: unknown) => {
        if (!unconfirmed(error)) settle({ fields, version: input.version });
      },
    );
  };

  const submit = (over: string | undefined) => {
    if (sent) {
      send(sent);
      return;
    }
    const name = form.name.trim();
    if (!name) {
      setNameError(t("groups.nameNeeded"));
      document.getElementById("group-name")?.focus();
      return;
    }
    let schedule: GroupSchedule | null = null;
    if (form.days.length > 0) {
      if (!form.startsAt || !form.endsAt || toMinutes(form.endsAt) <= toMinutes(form.startsAt)) {
        setProblem(t("groups.endAfterStart"));
        return;
      }
      if (form.startsOn && form.endsOn && form.endsOn < form.startsOn) {
        setProblem(t("groups.lastAfterFirst"));
        return;
      }
      schedule = {
        days: form.days.toSorted((a, b) => a - b),
        startsAt: toMinutes(form.startsAt),
        endsAt: toMinutes(form.endsAt),
        ...(form.room.trim() && { room: form.room.trim() }),
        ...(form.startsOn && { startsOn: form.startsOn }),
        ...(form.endsOn && { endsOn: form.endsOn }),
      };
    }
    send({
      ...(group ? { id: group.id } : { newId: newId() }),
      name,
      kindId: form.kindId,
      ownerId: form.ownerId,
      staffIds: form.staffIds,
      schedule,
      version: over,
    });
  };
  const versioned = useVersionedSave({
    opened: version,
    kept: [version, (now) => keep({ fields: kept?.fields ?? {}, version: now })],
    isNew: !group,
    error: save.error,
    saving: save.isPending,
    load: () => loadGroup(group?.id ?? ""),
    reopen: () => {
      keep(undefined);
      save.reset();
      setNameError(undefined);
      setProblem(undefined);
      // The button that had the focus goes away.
      element.current?.focus();
    },
    send: submit,
  });
  const deleted = !!group && versioned.problem?.kind === "notFound";

  const chosenKind = kinds.find((k) => k.id === form.kindId);
  const byName = staff.toSorted((a, b) =>
    personName(a).localeCompare(personName(b), i18n.language),
  );
  const field = (
    id: string,
    label: string,
    key: "startsAt" | "endsAt" | "startsOn" | "endsOn" | "room",
    type: "time" | "date" | "text",
  ) => (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        type={type}
        dir={type === "text" ? "auto" : undefined}
        maxLength={type === "text" ? 60 : undefined}
        value={form[key]}
        onChange={(e) => set({ [key]: e.target.value })}
      />
    </Field>
  );

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl">
        <form
          ref={element}
          tabIndex={-1}
          noValidate
          className="flex min-w-0 flex-col gap-5 outline-none"
          onSubmit={(e) => {
            e.preventDefault();
            versioned.save();
          }}
        >
          <DialogHeader>
            <DialogTitle className="break-words">
              {group ? t("groups.editNamed", { name: group.name }) : t("groups.new")}
            </DialogTitle>
            <DialogDescription>
              {t(group ? "groups.calendarChanges" : "groups.chooseNext")}
            </DialogDescription>
          </DialogHeader>
          {/* Also still while the other version loads: what is typed now would be lost. */}
          <fieldset disabled={locked || versioned.loading} className="flex min-w-0 flex-col gap-5">
            <Field data-invalid={!!nameError || undefined}>
              <FieldLabel htmlFor="group-name">{t("groups.name")}</FieldLabel>
              <Input
                id="group-name"
                dir="auto"
                maxLength={80}
                value={form.name}
                aria-invalid={!!nameError || undefined}
                aria-describedby={nameError ? "group-name-error" : undefined}
                onChange={(e) => {
                  set({ name: e.target.value });
                  setNameError(undefined);
                }}
              />
              <FieldError id="group-name-error">{nameError}</FieldError>
            </Field>
            <FieldSet>
              <FieldLegend variant="label">{t("groups.kind")}</FieldLegend>
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {kinds.map((k) => (
                  <label key={k.id} className="flex min-h-6 items-center gap-2 break-words">
                    <input
                      type="radio"
                      name={kindRadios}
                      className="size-4 shrink-0 accent-primary"
                      checked={form.kindId === k.id}
                      onChange={() => set({ kindId: k.id })}
                    />
                    <bdi>{kindName(k)}</bdi>
                  </label>
                ))}
              </div>
              <output className="block text-sm text-muted-foreground">
                {chosenKind?.private ? t("groups.privateHelp") : ""}
              </output>
            </FieldSet>
            <Field>
              <FieldLabel htmlFor="group-owner">{t("groups.owner")}</FieldLabel>
              <select
                id="group-owner"
                className="h-9 w-full min-w-0 rounded-md border bg-background px-3"
                value={form.ownerId}
                onChange={(e) => {
                  const found = staff.find((p) => p.id === e.target.value);
                  if (found) set({ ownerId: found.id });
                }}
              >
                {byName.map((p) => (
                  <option key={p.id} value={p.id}>
                    {personName(p)}
                  </option>
                ))}
              </select>
            </Field>
            <details>
              <summary className="min-h-6 cursor-pointer text-sm font-medium">
                {t("groups.othersRun")} ({t("groups.chosen", { count: form.staffIds.length })})
              </summary>
              <div className="pt-2">
                <PeoplePicker
                  legend={t("groups.staff")}
                  people={byName}
                  chosen={form.staffIds}
                  onChange={(staffIds) => set({ staffIds })}
                />
              </div>
            </details>
            <FieldSet>
              <FieldLegend variant="label">{t("groups.days")}</FieldLegend>
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {DAYS.map((d) => (
                  <label key={d} className="flex min-h-6 items-center gap-2">
                    <input
                      type="checkbox"
                      className="size-4 accent-primary"
                      checked={form.days.includes(d)}
                      onChange={(e) =>
                        set({
                          days: e.target.checked
                            ? [...form.days, d]
                            : form.days.filter((x) => x !== d),
                        })
                      }
                    />
                    {dayName(d, i18n.language)}
                  </label>
                ))}
              </div>
            </FieldSet>
            {form.days.length > 0 && (
              <div className="grid gap-4 sm:grid-cols-2">
                {field("group-starts", t("groups.startsAt"), "startsAt", "time")}
                {field("group-ends", t("groups.endsAt"), "endsAt", "time")}
                {field("group-room", t("groups.room"), "room", "text")}
                {group && field("group-first", t("groups.startsOn"), "startsOn", "date")}
                {field("group-last", t("groups.endsOn"), "endsOn", "date")}
              </div>
            )}
          </fieldset>
          {problem && <ErrorText>{problem}</ErrorText>}
          {sent && !save.isPending ? (
            <ErrorText>{t("groups.unconfirmed")}</ErrorText>
          ) : (
            <SaveProblem of={versioned} refused={t(`errors.${errorKind(save.error)}`)} />
          )}
          {remove.isError && <ErrorText>{t(`errors.${errorKind(remove.error)}`)}</ErrorText>}
          <DialogFooter>
            {group && !sent && !deleted && (
              <Button
                type="button"
                variant="destructive"
                className="sm:me-auto"
                disabled={remove.isPending || save.isPending || versioned.loading}
                onClick={() =>
                  remove.mutate(
                    { id: group.id },
                    {
                      onSuccess: () => {
                        keep(undefined);
                        onDeleted?.();
                      },
                    },
                  )
                }
              >
                {t("groups.delete")}
              </Button>
            )}
            {kept && (
              <Button
                type="button"
                variant="outline"
                disabled={save.isPending}
                onClick={() => {
                  keep(undefined);
                  onClose();
                }}
              >
                {t("groups.discard")}
              </Button>
            )}
            <Button type="submit" disabled={save.isPending || versioned.blocked}>
              {t(sent ? "groups.tryAgain" : group ? "groups.save" : "groups.makeGroup")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function PeoplePicker({
  legend,
  people,
  chosen,
  onChange,
}: {
  legend: string;
  people: GroupPerson[];
  chosen: PersonId[];
  onChange: (chosen: PersonId[]) => void;
}) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState("");
  const filterId = useId();
  const wanted = searchKey(filter);
  const shown = people.filter(
    (p) => chosen.includes(p.id) || searchKey(searchText(p)).includes(wanted),
  );
  return (
    <FieldSet>
      <FieldLegend variant="label" className="sr-only">
        {legend}
      </FieldLegend>
      <label htmlFor={filterId} className="sr-only">
        {t("groups.find", { what: legend })}
      </label>
      <Input
        id={filterId}
        type="search"
        dir="auto"
        placeholder={t("groups.find", { what: legend })}
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
      />
      <div className="grid max-h-56 gap-2 overflow-y-auto rounded-lg border p-3 sm:grid-cols-2">
        {shown.map((p) => (
          <Tick
            key={p.id}
            person={p}
            checked={chosen.includes(p.id)}
            onChange={(on) => onChange(on ? [...chosen, p.id] : chosen.filter((c) => c !== p.id))}
          />
        ))}
        {shown.length === 0 && <p className="text-muted-foreground">{t("groups.nobody")}</p>}
      </div>
    </FieldSet>
  );
}

const searchText = (p: GroupPerson) => `${p.givenName} ${p.familyName} ${p.arabicName ?? ""}`;

function Tick({
  person,
  checked,
  onChange,
}: {
  person: GroupPerson;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const detail = person.gradeLevel !== undefined ? gradeName(person.gradeLevel) : person.title;
  return (
    <label className="flex min-h-11 items-center gap-3 break-words">
      <input
        type="checkbox"
        className="size-4 shrink-0 accent-primary"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="min-w-0">
        <bdi>{personName(person)}</bdi>
        {detail && <span className="block text-sm text-muted-foreground">{detail}</span>}
      </span>
    </label>
  );
}

const Change = z.object({
  id: z.string(),
  changeId: z.string(),
  add: z.array(PersonId),
  remove: z.array(PersonId),
});
/** The ticks changed, not the whole list, so two people changing a group at once lose nothing. */
const StudentsDraft = z.object({
  add: z.array(PersonId),
  remove: z.array(PersonId),
  sent: Change.optional(),
});

export function StudentsDialog({
  group,
  onClose,
  onSaved,
}: {
  group: ListedGroup;
  onClose: () => void;
  onSaved: (change: { changeId: string; count: number }) => void;
}) {
  const { t, i18n } = useTranslation();
  const candidates = useGroupCandidates(group.id);
  // The list kept from before can be out of date, and ticks made on it would change when the fresh
  // one comes (issue 998). Once shown it stays: a later refresh doesn't take it away.
  const [fresh, setFresh] = useState(false);
  if (!fresh && candidates.isSuccess && candidates.fetchStatus === "idle") setFresh(true);
  const listed = fresh ? candidates.data : undefined;
  const change = useChangeStudents();
  const [kept, keep] = useKept(`group-students:${group.id}`, StudentsDraft);
  const [filter, setFilter] = useState("");
  const searchId = useId();
  const sent = kept?.sent;
  const locked = !!sent || change.isPending;

  const inGroup = new Set(listed?.inGroup);
  const offered = new Set(listed?.students.map((p) => p.id));
  const add = (kept?.add ?? []).filter((id) => offered.has(id) && !inGroup.has(id));
  const remove = (kept?.remove ?? []).filter((id) => inGroup.has(id));
  const chosen = new Set([...inGroup].filter((id) => !remove.includes(id)).concat(add));
  const count = group.studentIds.length - remove.length + add.length;
  // Chosen first, as they were when the list opened or the search changed: a tick never moves a row.
  const [first, setFirst] = useState<ReadonlySet<PersonId>>();
  if (!first && listed) setFirst(chosen);
  const wanted = searchKey(filter);
  const shown = listed?.students
    .filter((p) => searchKey(searchText(p)).includes(wanted))
    .toSorted(
      (a, b) =>
        Number(first?.has(b.id) ?? false) - Number(first?.has(a.id) ?? false) ||
        personName(a).localeCompare(personName(b), i18n.language),
    );

  const tick = (id: PersonId, on: boolean) => {
    const rest = (ids: PersonId[]) => ids.filter((x) => x !== id);
    const next = inGroup.has(id)
      ? { add, remove: on ? rest(remove) : [...remove, id] }
      : { add: on ? [...add, id] : rest(add), remove };
    keep(next.add.length || next.remove.length ? next : undefined);
    change.reset();
  };

  const submit = () => {
    if (!sent && add.length === 0 && remove.length === 0) {
      onClose();
      return;
    }
    const input = sent ?? { id: group.id, changeId: newId(), add, remove };
    const ticks = { add: kept?.add ?? [], remove: kept?.remove ?? [] };
    keep({ ...ticks, sent: input });
    change.mutateAsync(input).then(
      () => {
        keep(undefined);
        onSaved({ changeId: input.changeId, count });
      },
      (error: unknown) => {
        if (!unconfirmed(error)) keep(ticks);
      },
    );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <form
          noValidate
          className="flex min-w-0 flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <DialogHeader>
            <DialogTitle className="break-words">
              {t("groups.whoIsIn", { name: group.name })}
            </DialogTitle>
            <DialogDescription>{t("groups.newFamiliesMessage")}</DialogDescription>
          </DialogHeader>
          {!listed ? (
            candidates.isError ? (
              <QueryError kind={errorKind(candidates.error)} onRetry={candidates.refetch} />
            ) : (
              <ListSkeleton rows={3} />
            )
          ) : listed.students.length === 0 ? (
            <p className="rounded-xl border border-dashed p-4 text-muted-foreground">
              {t("groups.noStudentsToAdd")}
            </p>
          ) : (
            <>
              <Field>
                <FieldLabel htmlFor={searchId}>{t("groups.findStudent")}</FieldLabel>
                <Input
                  id={searchId}
                  type="search"
                  dir="auto"
                  autoComplete="off"
                  placeholder={t("groups.aName")}
                  value={filter}
                  onChange={(e) => {
                    setFilter(e.target.value);
                    setFirst(chosen);
                  }}
                  onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
                />
              </Field>
              <fieldset
                disabled={locked}
                aria-label={t("groups.whoIsIn", { name: group.name })}
                className="max-h-72 min-w-0 overflow-y-auto rounded-lg border p-3"
              >
                {shown?.map((p) => (
                  <Tick
                    key={p.id}
                    person={p}
                    checked={chosen.has(p.id)}
                    onChange={(on) => tick(p.id, on)}
                  />
                ))}
              </fieldset>
              <output className="block text-sm text-muted-foreground">
                {shown?.length === 0 ? t("groups.noStudentByName") : ""}
              </output>
            </>
          )}
          {sent && !change.isPending ? (
            <ErrorText>{t("groups.unconfirmed")}</ErrorText>
          ) : (
            change.isError && <ErrorText>{t(`errors.${errorKind(change.error)}`)}</ErrorText>
          )}
          <DialogFooter>
            {kept && (
              <Button
                type="button"
                variant="outline"
                disabled={change.isPending}
                onClick={() => {
                  keep(undefined);
                  onClose();
                }}
              >
                {t("groups.discard")}
              </Button>
            )}
            <Button type="submit" disabled={change.isPending || !listed}>
              {sent ? t("groups.tryAgain") : t("groups.saveStudents", { count })}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const Off = z.object({
  id: z.string(),
  changeId: z.string(),
  date: z.string(),
  reason: z.string(),
});
const OffDraft = z.object({
  date: z.string().optional(),
  reason: z.string().optional(),
  sent: Off.optional(),
});

/** Calls off one meeting, the next one unless another is chosen (issue 964). */
export function CallOffDialog({
  group,
  onClose,
  onSaved,
}: {
  group: ListedGroup;
  onClose: () => void;
  onSaved: (done: { already: boolean; date: string }) => void;
}) {
  const { t } = useTranslation();
  const choices = useCallOffChoices(group.id);
  const callOff = useCallOff();
  const [kept, keep] = useKept(`group-call-off:${group.id}`, OffDraft);
  const dateId = useId();
  const reasonId = useId();
  const helpId = useId();
  const sent = kept?.sent;
  const meetings = choices.data ? choices.data.meetings : [];
  // A day typed before and since gone falls back to the next one, which the box then shows.
  const meeting = meetings.find((m) => m.date === kept?.date) ?? meetings[0];
  const date = sent?.date ?? meeting?.date;
  const reason = sent?.reason ?? kept?.reason ?? "";
  const set = (patch: z.infer<typeof OffDraft>) => {
    keep({ ...kept, ...patch });
    callOff.reset();
  };

  const submit = () => {
    if (!date) return;
    const input = sent ?? { id: group.id, changeId: newId(), date, reason: reason.trim() };
    const typed = { date, reason };
    keep({ ...typed, sent: input });
    callOff.mutateAsync(input).then(
      ({ already }) => {
        keep(undefined);
        onSaved({ already, date: input.date });
      },
      (error: unknown) => {
        if (!unconfirmed(error)) keep(typed);
      },
    );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <form
          noValidate
          className="flex min-w-0 flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <DialogHeader>
            <DialogTitle className="break-words">
              {t("groups.callOffTitle", { name: group.name })}
            </DialogTitle>
            <DialogDescription>{t("groups.otherWeeks")}</DialogDescription>
          </DialogHeader>
          {!choices.data && !sent ? (
            choices.isError ? (
              <QueryError kind={errorKind(choices.error)} onRetry={choices.refetch} />
            ) : (
              <ListSkeleton rows={2} />
            )
          ) : !date ? (
            <p className="rounded-xl border border-dashed p-4 text-muted-foreground">
              {t("groups.noneToCallOff")}
            </p>
          ) : (
            <fieldset
              disabled={!!sent || callOff.isPending}
              className="flex min-w-0 flex-col gap-4"
            >
              <Field>
                <FieldLabel htmlFor={dateId}>{t("groups.whichMeeting")}</FieldLabel>
                <select
                  id={dateId}
                  className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm"
                  value={date}
                  onChange={(e) => set({ date: e.target.value })}
                >
                  {meetings.map((m) => (
                    <option key={m.date} value={m.date}>
                      {longDate(m.date)}
                    </option>
                  ))}
                  {!meetings.some((m) => m.date === date) && (
                    <option value={date}>{longDate(date)}</option>
                  )}
                </select>
              </Field>
              {meeting?.date === date && meeting.attendanceTaken && (
                <p className="text-sm">{t("groups.attendanceKept")}</p>
              )}
              <Field>
                <FieldLabel htmlFor={reasonId}>{t("groups.why")}</FieldLabel>
                <Input
                  id={reasonId}
                  dir="auto"
                  maxLength={120}
                  autoComplete="off"
                  aria-describedby={helpId}
                  value={reason}
                  onChange={(e) => set({ reason: e.target.value })}
                />
                <p id={helpId} className="text-sm text-muted-foreground">
                  {t("groups.whyHelp")}
                </p>
              </Field>
              {choices.data && (
                <p className="text-sm text-muted-foreground">
                  {choices.data.families
                    ? t("groups.familiesTold", { count: choices.data.families })
                    : t("groups.studentsTold")}
                </p>
              )}
            </fieldset>
          )}
          {sent && !callOff.isPending ? (
            <ErrorText>{t("groups.unconfirmed")}</ErrorText>
          ) : (
            callOff.isError && <ErrorText>{t(`errors.${errorKind(callOff.error)}`)}</ErrorText>
          )}
          <DialogFooter>
            {kept && (
              <Button
                type="button"
                variant="outline"
                disabled={callOff.isPending}
                onClick={() => {
                  keep(undefined);
                  onClose();
                }}
              >
                {t("groups.discard")}
              </Button>
            )}
            <Button type="submit" disabled={callOff.isPending || !date}>
              {t(sent ? "groups.tryAgain" : "groups.callItOff")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
