import { useState } from "react";
import {
  beyondPrivacyTable,
  hasFullAccess,
  isSchoolAbility,
  mayManageRole,
  withNeeded,
  withoutAbility,
  type Ability,
  type RoleGrant,
  type StaffRole,
} from "@school-os/contract";
import { Alert, AlertDescription, AlertTitle } from "@school-os/ui/components/alert";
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
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@school-os/ui/components/field";
import { Input } from "@school-os/ui/components/input";
import { PageSection } from "@school-os/ui/components/page";
import { toast } from "@school-os/ui/components/toast";
import { useTranslation } from "react-i18next";

import { useDeleteRole, useMe, useSaveRole } from "../hooks.ts";
import { ABILITY_AREAS, AREAS, useRoleText } from "../role-text.ts";

/** What the editor opens with: a new role, a copy, or a role to change. */
type Draft = { id?: string; name: string; abilities: Ability[]; full: boolean };

/** The school's roles: make, copy, rename and change them (issue 381). */
export function RolesSection({ roles, grants }: { roles: StaffRole[]; grants: RoleGrant[] }) {
  const { t } = useTranslation();
  const { roleName, abilities } = useRoleText();
  const me = useMe();
  const [draft, setDraft] = useState<Draft | null>(null);
  const holders = (id: string) => grants.filter((g) => g.roleId === id).length;
  return (
    <PageSection title={t("permissions.roles")} description={t("permissions.rolesHelp")}>
      <ul className="flex flex-col divide-y rounded-xl border bg-card">
        {roles.map((role) => {
          const name = roleName(role);
          return (
            <li key={role.id} className="flex flex-wrap items-start justify-between gap-3 p-4">
              <div className="min-w-0 flex-1 basis-64">
                <p className="font-medium">
                  <bdi>{name}</bdi>
                </p>
                <p className="text-sm text-muted-foreground">
                  {role.full
                    ? t("permissions.everything")
                    : role.abilities.length === 0
                      ? t("permissions.nothing")
                      : abilities(withNeeded(role.abilities))}
                </p>
                <p className="text-sm text-muted-foreground">
                  {t("permissions.holders", { count: holders(role.id) })}
                </p>
              </div>
              <div className="flex gap-2">
                {!role.full && (
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={t("permissions.copyRole", { role: name })}
                    onClick={() =>
                      setDraft({
                        name: t("permissions.copyName", { role: name }),
                        abilities: role.abilities,
                        full: false,
                      })
                    }
                  >
                    {t("permissions.copy")}
                  </Button>
                )}
                {mayManageRole(me.person, role) && (
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={t("permissions.editRole", { role: name })}
                    onClick={() => setDraft({ ...role, name })}
                  >
                    {t("permissions.edit")}
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <Button
        variant="outline"
        className="self-start"
        onClick={() => setDraft({ name: "", abilities: [], full: false })}
      >
        {t("permissions.newRole")}
      </Button>
      {draft && (
        <RoleDialog
          draft={draft}
          roles={roles}
          holders={draft.id ? holders(draft.id) : 0}
          onClose={() => setDraft(null)}
        />
      )}
    </PageSection>
  );
}

function RoleDialog({
  draft,
  roles,
  holders,
  onClose,
}: {
  draft: Draft;
  roles: StaffRole[];
  holders: number;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { roleName, ability: abilityText } = useRoleText();
  const me = useMe();
  const save = useSaveRole();
  const remove = useDeleteRole();
  const [name, setName] = useState(draft.name);
  const [abilities, setAbilities] = useState(draft.abilities);
  const [nameError, setNameError] = useState<string>();
  const before = roles.find((r) => r.id === draft.id);
  // The server asks for a yes only to what this change adds, so the warning shows the same.
  const beyond = beyondPrivacyTable(abilities).filter((a) => !before?.abilities.includes(a));
  const title = before
    ? t("permissions.editRole", { role: roleName(before) })
    : t("permissions.newRole");

  const submit = () => {
    const wanted = name.trim();
    const taken = roles.some(
      (r) =>
        r.id !== draft.id &&
        [r.name, roleName(r)].some((n) => n.toLowerCase() === wanted.toLowerCase()),
    );
    if (!wanted || taken) {
      setNameError(t(wanted ? "permissions.nameTaken" : "permissions.nameNeeded"));
      document.getElementById("role-name")?.focus();
      return;
    }
    save.mutate(
      {
        ...(draft.id !== undefined && { id: draft.id }),
        // An unchanged starting role keeps its stored name, so it stays translated.
        name: before && wanted === roleName(before) ? before.name : wanted,
        abilities: draft.full ? [] : abilities,
        confirmed: beyond.length > 0,
      },
      {
        onSuccess: () => {
          toast.add({ title: t("permissions.roleSaved", { role: wanted }) });
          onClose();
        },
      },
    );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl">
        <form
          noValidate
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>
              {holders > 0
                ? t("permissions.editAffects", { count: holders })
                : t("permissions.newRoleHelp")}
            </DialogDescription>
          </DialogHeader>
          <Field data-invalid={!!nameError || undefined}>
            <FieldLabel htmlFor="role-name">{t("permissions.roleName")}</FieldLabel>
            <Input
              id="role-name"
              dir="auto"
              maxLength={60}
              value={name}
              aria-invalid={!!nameError || undefined}
              aria-describedby={nameError ? "role-name-error" : undefined}
              onChange={(e) => {
                setName(e.target.value);
                setNameError(undefined);
              }}
            />
            <FieldError id="role-name-error">{nameError}</FieldError>
          </Field>
          {draft.full ? (
            <p className="text-muted-foreground">{t("permissions.fullFixed")}</p>
          ) : (
            AREAS.map((area) => (
              <FieldSet key={area}>
                <FieldLegend variant="label">{t(`permissions.area.${area}`)}</FieldLegend>
                {ABILITY_AREAS[area]
                  // Only full access can let someone else manage roles.
                  .filter((a) => a !== "manageRoles" || hasFullAccess(me.person))
                  .map((a) => (
                    <label key={a} className="flex min-h-6 items-start gap-3">
                      <input
                        type="checkbox"
                        className="mt-0.5 size-4 shrink-0 accent-primary"
                        checked={abilities.includes(a)}
                        onChange={(e) =>
                          setAbilities(
                            e.target.checked
                              ? withNeeded([...abilities, a])
                              : withoutAbility(abilities, a),
                          )
                        }
                      />
                      <span>
                        {abilityText(a)}
                        {isSchoolAbility(a) && (
                          <span className="block text-muted-foreground">
                            {t("permissions.schoolOnly")}
                          </span>
                        )}
                      </span>
                    </label>
                  ))}
              </FieldSet>
            ))
          )}
          <div aria-live="polite" className="empty:hidden">
            {beyond.length > 0 && (
              <Alert>
                <AlertTitle>{t("permissions.beyondTitle")}</AlertTitle>
                <AlertDescription>
                  <p>{t("permissions.beyondBody")}</p>
                  <ul className="list-disc ps-5">
                    {beyond.map((a) => (
                      <li key={a}>{abilityText(a)}</li>
                    ))}
                  </ul>
                </AlertDescription>
              </Alert>
            )}
          </div>
          {(save.isError || remove.isError) && <ErrorText>{t("permissions.saveFailed")}</ErrorText>}
          {before && !before.full && holders > 0 && (
            <FieldDescription>{t("permissions.deleteHeld")}</FieldDescription>
          )}
          <DialogFooter>
            {before && !before.full && holders === 0 && (
              <Button
                type="button"
                variant="destructive"
                className="sm:me-auto"
                disabled={remove.isPending}
                onClick={() =>
                  remove.mutate(
                    { roleId: before.id },
                    {
                      onSuccess: () => {
                        toast.add({
                          title: t("permissions.roleDeleted", { role: roleName(before) }),
                        });
                        onClose();
                      },
                    },
                  )
                }
              >
                {t("permissions.deleteRole")}
              </Button>
            )}
            <Button type="button" variant="outline" onClick={onClose}>
              {t("permissions.cancel")}
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {t(beyond.length > 0 ? "permissions.saveBeyond" : "permissions.saveRole")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
