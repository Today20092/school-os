import { useState } from "react";
import { errorKind, hasRole, holds } from "@school-os/contract";
import { useTranslation } from "react-i18next";
import type { AdminPermission, AuditEntry, Person } from "@school-os/contract";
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
import { Page, PageHeader, PageSection } from "@school-os/ui/components/page";
import { QueryError } from "@school-os/ui/components/query-error";

import { useFormat } from "../format.ts";
import { useMe, usePermissions, useSetPermissions, useSetTeacher } from "../hooks.ts";

const SETS: AdminPermission[] = ["principal", "office", "billing"];
type PermissionEntry = Extract<
  AuditEntry,
  { action: "permissions.changed" | "role.granted" | "role.removed" }
>;
const isPermissionEntry = (e: AuditEntry): e is PermissionEntry =>
  e.action === "permissions.changed" || e.action === "role.granted" || e.action === "role.removed";

/** The principal grants or removes Principal, Office and Billing (#26), and the teacher role (issue 284). */
export function PermissionsPage() {
  const { t } = useTranslation();
  const { personName } = useFormat();
  const me = useMe();
  const allowed = holds(me.person, "manageRoles");
  const data = usePermissions(allowed);

  if (!allowed)
    return (
      <Page width="narrow">
        <PageHeader title={t("permissions.title")} />
        <p className="text-muted-foreground">{t("permissions.notAllowed")}</p>
      </Page>
    );

  const admins = data.data?.admins ?? [];
  // Staff waiting for a role first: they are why the principal opens this section.
  const staff = (data.data?.staff ?? []).toSorted((a, b) => a.roles.length - b.roles.length);
  const principals = admins.filter((p) => p.permissions.includes("principal"));
  const names = new Map([...admins, ...staff].map((p) => [p.id, personName(p)]));

  return (
    <Page width="narrow">
      <PageHeader title={t("permissions.title")} description={t("permissions.description")} />
      <PageSection title={t("permissions.staff")}>
        {data.isPending && <p className="text-muted-foreground">{t("permissions.loading")}</p>}
        {data.isLoadingError && <QueryError kind={errorKind(data.error)} onRetry={data.refetch} />}
        <ul className="flex flex-col gap-3">
          {admins.map((person) => (
            <li key={person.id}>
              <StaffRow
                person={person}
                onlyPrincipal={principals.length === 1 && principals[0]?.id === person.id}
              />
            </li>
          ))}
        </ul>
      </PageSection>
      {staff.length > 0 && (
        <PageSection title={t("permissions.teachers")} description={t("permissions.teachersHelp")}>
          <ul className="flex flex-col divide-y rounded-xl border bg-card">
            {staff.map((person) => (
              <li key={person.id}>
                <TeacherRow person={person} />
              </li>
            ))}
          </ul>
        </PageSection>
      )}
      {data.data && (
        <PageSection title={t("permissions.log")}>
          {data.data.log.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("permissions.logEmpty")}</p>
          ) : (
            <ol className="flex flex-col divide-y rounded-xl border bg-card text-sm">
              {data.data.log.filter(isPermissionEntry).map((entry) => (
                <LogRow key={entry.id} entry={entry} names={names} />
              ))}
            </ol>
          )}
        </PageSection>
      )}
    </Page>
  );
}

function StaffRow({ person, onlyPrincipal }: { person: Person; onlyPrincipal: boolean }) {
  const { t } = useTranslation();
  const { personName } = useFormat();
  const save = useSetPermissions();
  const [sets, setSets] = useState(person.permissions);
  const [saved, setSaved] = useState(false);
  const name = personName(person);
  const key = (list: readonly AdminPermission[]) => [...list].sort().join();
  const changed = key(sets) !== key(person.permissions);
  // The sets as the server last had them: when they change (a save, or another principal's edit),
  // show the new ones unless this row has edits not yet saved.
  const [synced, setSynced] = useState(person.permissions);
  if (key(synced) !== key(person.permissions)) {
    setSynced(person.permissions);
    if (key(sets) === key(synced)) setSets(person.permissions);
  }

  const toggle = (set: AdminPermission, on: boolean) => {
    setSaved(false);
    setSets((s) => (on ? [...s, set] : s.filter((x) => x !== set)));
  };

  return (
    <fieldset className="flex flex-col gap-3 rounded-xl border bg-card p-4">
      <legend className="sr-only">{t("permissions.sets", { name })}</legend>
      <div>
        <p className="font-medium">
          <bdi>{name}</bdi>
        </p>
        {person.title && <p className="text-sm text-muted-foreground">{person.title}</p>}
      </div>
      {SETS.map((set) => {
        const locked = set === "principal" && onlyPrincipal;
        return (
          <label key={set} className="flex items-start gap-3">
            <input
              type="checkbox"
              className="mt-1 size-4 accent-primary"
              checked={sets.includes(set)}
              disabled={locked}
              aria-describedby={locked ? `${person.id}-locked` : undefined}
              onChange={(e) => toggle(set, e.target.checked)}
            />
            <span>
              <span className="font-medium">{t(`roles.${set}`)}</span>
              <span className="block text-sm text-muted-foreground">
                {t(`permissions.${set}Help`)}
              </span>
              {locked && (
                <span id={`${person.id}-locked`} className="block text-sm text-muted-foreground">
                  {t("permissions.lastPrincipal")}
                </span>
              )}
            </span>
          </label>
        );
      })}
      {sets.length === 0 && (
        <p className="text-sm text-muted-foreground">{t("permissions.none", { name })}</p>
      )}
      {changed && (
        <div>
          <Button
            disabled={save.isPending}
            onClick={() =>
              save.mutate(
                { personId: person.id, permissions: sets },
                { onSuccess: () => setSaved(true) },
              )
            }
          >
            {t("permissions.save", { name })}
          </Button>
        </div>
      )}
      <div aria-live="polite" className="text-sm empty:hidden">
        {saved && !changed && <p>{t("permissions.saved", { name })}</p>}
        {save.isError && <p className="text-destructive">{t("permissions.saveFailed")}</p>}
      </div>
    </fieldset>
  );
}

/**
 * A teacher, or staff with no role yet: the principal gives or takes the teacher role. Taking it
 * hides every class at once, so it asks first.
 */
function TeacherRow({ person }: { person: Person }) {
  const { t } = useTranslation();
  const { personName } = useFormat();
  const save = useSetTeacher();
  const [done, setDone] = useState<"made" | "removed" | null>(null);
  const [confirming, setConfirming] = useState(false);
  const name = personName(person);
  const teacher = hasRole(person, "teacher");
  const change = (to: boolean) => {
    setDone(null);
    save.mutate(
      { personId: person.id, teacher: to },
      {
        onSuccess: () => {
          setConfirming(false);
          setDone(to ? "made" : "removed");
        },
      },
    );
  };
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 p-3">
      <div className="min-w-0">
        <p className="font-medium">
          <bdi>{name}</bdi>
        </p>
        <p className="text-sm text-muted-foreground">
          {teacher ? (person.title ?? t("roles.teacher")) : t("permissions.noRole")}
        </p>
        <div aria-live="polite" className="text-sm empty:hidden">
          {done && (
            <p>
              {t(done === "made" ? "permissions.madeTeacher" : "permissions.removedTeacher", {
                name,
              })}
            </p>
          )}
          {save.isError && !confirming && (
            <p className="text-destructive">{t("permissions.saveFailed")}</p>
          )}
        </div>
      </div>
      <Button
        variant="outline"
        className="h-auto max-w-full py-1.5 whitespace-normal"
        disabled={save.isPending}
        onClick={() => (teacher ? setConfirming(true) : change(true))}
      >
        {t(teacher ? "permissions.removeTeacher" : "permissions.giveTeacher", { name })}
      </Button>
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("permissions.confirmRemoveTitle", { name })}</DialogTitle>
            <DialogDescription>{t("permissions.confirmRemoveBody", { name })}</DialogDescription>
          </DialogHeader>
          {save.isError && <ErrorText>{t("permissions.saveFailed")}</ErrorText>}
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirming(false)}>
              {t("permissions.cancel")}
            </Button>
            <Button variant="destructive" disabled={save.isPending} onClick={() => change(false)}>
              {t("permissions.confirmRemove")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function LogRow({ entry, names }: { entry: PermissionEntry; names: Map<string, string> }) {
  const { t } = useTranslation();
  const { shortDate, time } = useFormat();
  const list = (sets: AdminPermission[]) =>
    sets.length ? sets.map((s) => t(`roles.${s}`)).join(", ") : t("permissions.noSets");
  const actor = names.get(entry.actorId) ?? entry.actorId;
  const subject = names.get(entry.subjectId) ?? entry.subjectId;
  return (
    <li className="flex flex-col gap-1 p-3 sm:flex-row sm:justify-between sm:gap-3">
      <span>
        {entry.action === "permissions.changed"
          ? t("permissions.logEntry", {
              actor,
              subject,
              before: list(entry.before),
              after: list(entry.after),
            })
          : // shortcut: the teacher role is the only one granted here; name the role when others are (issue 285).
            t(
              entry.action === "role.granted"
                ? "permissions.logGaveTeacher"
                : "permissions.logTookTeacher",
              {
                actor,
                subject,
              },
            )}
      </span>
      <span className="shrink-0 text-muted-foreground tabular-nums">
        {shortDate(entry.at)} {time(entry.at)}
      </span>
    </li>
  );
}
