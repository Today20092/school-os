import { useState } from "react";
import {
  errorKind,
  hasRole,
  holds,
  mayHoldTeacherRole,
  PERMISSION_LOG_ACTIONS,
} from "@school-os/contract";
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
import { useMe, usePermissions, useSetTeacher } from "../hooks.ts";
import { useRoleText } from "../role-text.ts";
import { GroupsSection } from "./groups.tsx";
import { RolesSection } from "./role-editor.tsx";
import { AccessDetails, GiveRoleButton, StaffCard, type School } from "./staff-access.tsx";

type PermissionEntry = Extract<AuditEntry, { action: (typeof PERMISSION_LOG_ACTIONS)[number] }>;
const isPermissionEntry = (e: AuditEntry): e is PermissionEntry =>
  PERMISSION_LOG_ACTIONS.some((a) => a === e.action);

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
  const school = data.data ?? { roles: [], grants: [], groups: [], sections: [] };
  const teachers = data.data
    ? [...staff.filter((p) => mayHoldTeacherRole(p, false)), ...data.data.formerTeachers]
    : [];
  const names = new Map([...admins, ...staff, ...teachers].map((p) => [p.id, personName(p)]));

  return (
    <Page width="narrow">
      <PageHeader title={t("permissions.title")} description={t("permissions.description")} />
      <PageSection title={t("permissions.staff")}>
        {data.isPending && <p className="text-muted-foreground">{t("permissions.loading")}</p>}
        {data.isLoadingError && <QueryError kind={errorKind(data.error)} onRetry={data.refetch} />}
        <ul className="flex flex-col gap-3">
          {[...admins, ...staff.filter((p) => !hasRole(p, "teacher"))].map((person) => (
            <li key={person.id}>
              <StaffCard person={person} school={school} />
            </li>
          ))}
        </ul>
      </PageSection>
      {data.data && (
        <>
          <RolesSection school={school} />
          <GroupsSection
            school={school}
            people={[...admins, ...staff.filter((p) => !hasRole(p, "admin"))]}
          />
        </>
      )}
      {teachers.length > 0 && (
        <PageSection title={t("permissions.teachers")} description={t("permissions.teachersHelp")}>
          <ul className="flex flex-col divide-y rounded-xl border bg-card">
            {teachers.map((person) => (
              <li key={person.id}>
                <TeacherRow person={person} school={school} />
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
                <LogRow key={entry.id} entry={entry} names={names} school={school} />
              ))}
            </ol>
          )}
        </PageSection>
      )}
    </Page>
  );
}

/**
 * A teacher, a former one, or staff with no role yet: the principal gives or takes the teacher role. Taking it
 * hides every class at once, so it asks first.
 */
function TeacherRow({ person, school }: { person: Person; school: School }) {
  const { t } = useTranslation();
  const { personName } = useFormat();
  const save = useSetTeacher();
  const [done, setDone] = useState<"made" | "removed" | null>(null);
  const [confirming, setConfirming] = useState(false);
  const name = personName(person);
  const teacher = hasRole(person, "teacher");
  // A group filled by hand that has a role gives its people access without the teacher role too.
  const inGroup = school.groups.some(
    ({ members, roles }) =>
      roles.length > 0 && members.kind === "people" && members.personIds.includes(person.id),
  );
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
          {teacher
            ? (person.title ?? t("roles.teacher"))
            : person.roles.length > 0
              ? t("permissions.formerTeacher")
              : inGroup
                ? t("permissions.notTeacher")
                : t("permissions.noRole")}
        </p>
        {!hasRole(person, "admin") && <AccessDetails person={person} school={school} />}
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
      <div className="flex flex-wrap gap-2">
        {/* Admin staff and people with no role have a card above with the same button. */}
        {teacher && !hasRole(person, "admin") && <GiveRoleButton person={person} school={school} />}
        <Button
          variant="outline"
          size="sm"
          className="h-auto max-w-full py-1.5 whitespace-normal"
          disabled={save.isPending}
          onClick={() => (teacher ? setConfirming(true) : change(true))}
        >
          {t(teacher ? "permissions.removeTeacher" : "permissions.giveTeacher", { name })}
        </Button>
      </div>
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("permissions.confirmRemoveTitle", { name })}</DialogTitle>
            <DialogDescription>
              {t(
                person.roles.some((r) => r !== "teacher") || inGroup
                  ? "permissions.confirmRemoveKeeps"
                  : "permissions.confirmRemoveBody",
                { name },
              )}
            </DialogDescription>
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

function LogRow({
  entry,
  names,
  school,
}: {
  entry: PermissionEntry;
  names: Map<string, string>;
  school: School;
}) {
  const { t } = useTranslation();
  const { shortDate, coverDays, time } = useFormat();
  const { abilities, scope } = useRoleText();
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
        return t("permissions.logGaveRole", {
          actor,
          subject,
          role: entry.roleName,
          scope: scope(entry.after, school.sections),
        });
      case "staffRole.taken":
        return t("permissions.logTookRole", { actor, subject, role: entry.roleName });
      case "staffRole.saved":
        return entry.beyondPrivacy.length > 0
          ? t("permissions.logSavedBeyond", {
              actor,
              role: entry.after.name,
              abilities: abilities(entry.beyondPrivacy),
            })
          : t("permissions.logSavedRole", { actor, role: entry.after.name });
      case "staffGroup.saved":
        return t("permissions.logSavedGroup", { actor, group: entry.after.name });
      case "staffGroup.deleted":
        return t("permissions.logDeletedGroup", { actor, group: entry.before.name });
      case "staffRole.deleted":
        return t("permissions.logDeletedRole", { actor, role: entry.roleName });
      case "cover.granted":
      case "cover.takenBack":
        return t(
          entry.action === "cover.granted"
            ? "permissions.logGaveCover"
            : "permissions.logTookCover",
          {
            actor,
            subject,
            course:
              school.sections.find((s) => s.id === entry.sectionId)?.courseName ??
              t("permissions.unknownClass"),
            days: coverDays(entry),
          },
        );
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
