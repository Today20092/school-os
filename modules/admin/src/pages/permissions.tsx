import { useState } from "react";
import { errorKind, hasRole, holds, PERMISSION_LOG_ACTIONS, starterKey } from "@school-os/contract";
import { useTranslation } from "react-i18next";
import type { AdminPermission, AuditEntry, Person, StaffRole } from "@school-os/contract";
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
import { useGiveRole, useMe, usePermissions, useSetTeacher, useTakeRole } from "../hooks.ts";

type PermissionEntry = Exclude<
  Extract<AuditEntry, { action: (typeof PERMISSION_LOG_ACTIONS)[number] }>,
  { action: "cover.granted" }
>;
const isPermissionEntry = (e: AuditEntry): e is PermissionEntry =>
  e.action !== "cover.granted" && PERMISSION_LOG_ACTIONS.some((a) => a === e.action);

/** Who holds which staff role (issue 380), and who is a teacher (issue 284). */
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
  const roles = data.data?.roles ?? [];
  const grants = data.data?.grants ?? [];
  const fullRole = roles.find((r) => r.full)?.id;
  const fullHolders = grants.filter((g) => g.roleId === fullRole);
  const names = new Map([...admins, ...staff].map((p) => [p.id, personName(p)]));

  return (
    <Page width="narrow">
      <PageHeader title={t("permissions.title")} description={t("permissions.description")} />
      <PageSection title={t("permissions.staff")}>
        {data.isPending && <p className="text-muted-foreground">{t("permissions.loading")}</p>}
        {data.isLoadingError && <QueryError kind={errorKind(data.error)} onRetry={data.refetch} />}
        <ul className="flex flex-col gap-3">
          {[...admins, ...staff.filter((p) => p.roles.length === 0)].map((person) => (
            <li key={person.id}>
              <StaffRow
                person={person}
                roles={roles}
                held={grants.filter((g) => g.personId === person.id).map((g) => g.roleId)}
                onlyFull={fullHolders.length === 1 && fullHolders[0]?.personId === person.id}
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

function StaffRow({
  person,
  roles,
  held,
  onlyFull,
}: {
  person: Person;
  roles: StaffRole[];
  held: string[];
  onlyFull: boolean;
}) {
  const { t } = useTranslation();
  const { personName } = useFormat();
  const give = useGiveRole();
  const take = useTakeRole();
  const name = personName(person);
  const busy = give.isPending || take.isPending;
  const toggle = (roleId: string, on: boolean) => {
    give.reset();
    take.reset();
    if (on) give.mutate({ roleId, personId: person.id, scope: { kind: "school" } });
    else take.mutate({ roleId, personId: person.id });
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
      {roles.map((role) => {
        const locked = role.full && onlyFull;
        const starter = starterKey(role);
        return (
          <label key={role.id} className="flex items-start gap-3">
            <input
              type="checkbox"
              className="mt-1 size-4 accent-primary"
              checked={held.includes(role.id)}
              disabled={locked || busy}
              aria-describedby={locked ? `${person.id}-locked` : undefined}
              onChange={(e) => toggle(role.id, e.target.checked)}
            />
            <span>
              <span className="font-medium">
                <bdi>{starter ? t(`roles.${starter}`) : role.name}</bdi>
              </span>
              {starter && (
                <span className="block text-sm text-muted-foreground">
                  {t(`permissions.${starter}Help`)}
                </span>
              )}
              {locked && (
                <span id={`${person.id}-locked`} className="block text-sm text-muted-foreground">
                  {t("permissions.lastPrincipal")}
                </span>
              )}
            </span>
          </label>
        );
      })}
      {held.length === 0 && (
        <p className="text-sm text-muted-foreground">{t("permissions.none", { name })}</p>
      )}
      <div aria-live="polite" className="text-sm empty:hidden">
        {(give.isSuccess || take.isSuccess) && <p>{t("permissions.saved", { name })}</p>}
        {(give.isError || take.isError) && (
          <p className="text-destructive">{t("permissions.saveFailed")}</p>
        )}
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
  const text = () => {
    switch (entry.action) {
      case "permissions.changed":
        return t("permissions.logEntry", {
          actor,
          subject,
          before: list(entry.before),
          after: list(entry.after),
        });
      // Only the teacher role is ever given this way; staff roles have their own entries.
      case "role.granted":
        return t("permissions.logGaveTeacher", { actor, subject });
      case "role.removed":
        return t("permissions.logTookTeacher", { actor, subject });
      case "staffRole.given":
        return t("permissions.logGaveRole", { actor, subject, role: entry.roleName });
      case "staffRole.taken":
        return t("permissions.logTookRole", { actor, subject, role: entry.roleName });
      case "staffRole.saved":
        return t("permissions.logSavedRole", { actor, role: entry.after.name });
      case "staffRole.deleted":
        return t("permissions.logDeletedRole", { actor, role: entry.roleName });
      default:
        return entry satisfies never;
    }
  };
  return (
    <li className="flex flex-col gap-1 p-3 sm:flex-row sm:justify-between sm:gap-3">
      <span>{text()}</span>
      <span className="shrink-0 text-muted-foreground tabular-nums">
        {shortDate(entry.at)} {time(entry.at)}
      </span>
    </li>
  );
}
