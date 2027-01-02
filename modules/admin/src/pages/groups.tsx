import { useId, useRef, useState } from "react";
import {
  groupMayHave,
  mayChangeAccessOf,
  mayManageGroup,
  mayManageRole,
  type GroupMembers,
  type Person,
  StaffGroup,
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
import { FieldLegend, FieldSet } from "@school-os/ui/components/field";
import { Form, useSchoolForm } from "@school-os/ui/components/form";
import { PageSection } from "@school-os/ui/components/page";
import { SaveProblem, useVersionedSave } from "@school-os/ui/components/save-problem";
import { toast } from "@school-os/ui/components/toast";
import { useTranslation } from "react-i18next";

import { useFormat } from "../format.ts";
import {
  useDeleteGroup,
  useLoadStaffGroup,
  useMe,
  useSaveGroup,
  useSavingGroups,
} from "../hooks.ts";
import { useRoleText } from "../role-text.ts";
import {
  Choices,
  draftOf,
  finishScope,
  GradeChoices,
  Radios,
  ScopePicker,
  type ScopeDraft,
} from "./scope-picker.tsx";
import type { School } from "./staff-access.tsx";

/** Staff who get the same roles together (issue 382). */
export function GroupsSection({ school, people }: { school: School; people: Person[] }) {
  const { t } = useTranslation();
  const text = useRoleText();
  const { gradeName } = useFormat();
  const me = useMe();
  const [editing, setEditing] = useState<OpenedGroup | "new" | null>(null);
  const saving = useSavingGroups();
  const savingId = useId();
  const who = (members: GroupMembers) => {
    switch (members.kind) {
      case "people":
        return t("permissions.members_people");
      case "teachers":
        return t("permissions.members_teachers");
      case "gradeTeachers":
        return t("permissions.teachersOf", {
          grades: text.list(members.gradeLevels.toSorted((a, b) => a - b).map(gradeName)),
        });
      default:
        return members satisfies never;
    }
  };
  return (
    <PageSection title={t("permissions.groups")} description={t("permissions.groupsHelp")}>
      {school.groups.length > 0 && (
        <ul className="flex flex-col divide-y rounded-xl border bg-card">
          {school.groups.map((group) => {
            const roles = school.roles.filter((r) => group.roles.some((g) => g.roleId === r.id));
            return (
              <li key={group.id} className="flex flex-wrap items-start justify-between gap-3 p-4">
                <div className="min-w-0 flex-1 basis-64">
                  <p className="font-medium">
                    <bdi>{group.name}</bdi>
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {who(group.members)} ·{" "}
                    {t("permissions.inGroup", { count: group.memberIds.length })}
                  </p>
                  <ul className="text-sm">
                    {group.roles.map(({ roleId, scope }) => {
                      const role = roles.find((r) => r.id === roleId);
                      return (
                        role && (
                          <li key={roleId}>
                            {t("permissions.from", {
                              role: text.roleName(role),
                              scope: text.scope(scope, school.sections),
                            })}
                          </li>
                        )
                      );
                    })}
                  </ul>
                  {group.roles.length === 0 && (
                    <p className="text-sm">{t("permissions.groupNoRole")}</p>
                  )}
                </div>
                {mayManageGroup(me.person, roles, new Set(group.memberIds)) && (
                  <div className="flex items-center gap-2">
                    {saving.includes(group.id) && (
                      <p id={`${savingId}-${group.id}`} className="text-sm text-muted-foreground">
                        {t("permissions.saving")}
                      </p>
                    )}
                    {/* Focusable while off: the closing dialog returns focus here. */}
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label={t("permissions.editRole", { role: group.name })}
                      aria-describedby={
                        saving.includes(group.id) ? `${savingId}-${group.id}` : undefined
                      }
                      disabled={saving.includes(group.id)}
                      focusableWhenDisabled
                      className="aria-disabled:opacity-50"
                      onClick={() => setEditing(group)}
                    >
                      {t("permissions.edit")}
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <Button variant="outline" className="self-start" onClick={() => setEditing("new")}>
        {t("permissions.newGroup")}
      </Button>
      {editing && (
        <GroupDialog
          group={editing === "new" ? undefined : editing}
          school={school}
          people={people}
          onClose={() => setEditing(null)}
        />
      )}
    </PageSection>
  );
}

type OpenedGroup = School["groups"][number];
const valuesOf = (group: OpenedGroup | undefined) => ({
  name: group?.name ?? "",
  kind: group?.members.kind ?? "people",
  personIds: group?.members.kind === "people" ? group.members.personIds : [],
  gradeLevels: group?.members.kind === "gradeTeachers" ? group.members.gradeLevels : [],
  scopes: Object.fromEntries(
    (group?.roles ?? []).map((r) => [r.roleId, draftOf(r.scope)]),
  ) as Partial<Record<string, ScopeDraft>>,
});

function GroupDialog({
  group: opened,
  school,
  people,
  onClose,
}: {
  group: OpenedGroup | undefined;
  school: School;
  people: Person[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const text = useRoleText();
  const { personName } = useFormat();
  const me = useMe();
  const save = useSaveGroup();
  const remove = useDeleteGroup();
  // The group as last loaded, when the person chose to see the other version.
  const [theirs, setTheirs] = useState<OpenedGroup>();
  const group = theirs ?? opened;
  const load = useLoadStaffGroup();
  const fields = useRef<HTMLDivElement>(null);
  // A role the chosen members can't hold drops out of the list, so out of the save too.
  const rolesFor = (kind: GroupMembers["kind"]) =>
    school.roles.filter((r) => mayManageRole(me.person, r) && groupMayHave({ kind }, r));
  const form = useSchoolForm({
    values: valuesOf(opened),
    schema: StaffGroup.partial({ id: true }),
    toInput: ({ name, kind, personIds, gradeLevels, scopes }) => ({
      ...(group && { id: group.id }),
      name,
      members:
        kind === "people"
          ? { kind, personIds }
          : kind === "gradeTeachers"
            ? { kind, gradeLevels }
            : { kind },
      roles: rolesFor(kind).flatMap((role) => {
        const draft = scopes[role.id];
        const scope = draft && finishScope(draft).scope;
        return scope ? [{ roleId: role.id, scope }] : [];
      }),
    }),
    check: ({ name, kind, gradeLevels, scopes }) => {
      const wanted = name.trim().toLowerCase();
      const taken = school.groups.some(
        (g) => g.id !== group?.id && g.name.toLowerCase() === wanted,
      );
      // Shown next to the role's own picks below.
      const pick = rolesFor(kind)
        .map((role) => {
          const draft = scopes[role.id];
          return draft && finishScope(draft).missing;
        })
        .find((missing) => missing !== undefined);
      return {
        name: !wanted
          ? t("permissions.groupNameNeeded")
          : taken
            ? t("permissions.groupNameTaken")
            : undefined,
        gradeLevels:
          kind === "gradeTeachers" && gradeLevels.length === 0
            ? t("permissions.pickGrade")
            : undefined,
        scopes: pick && t(pick),
      };
    },
    onSubmit: (checked, over: string | undefined) =>
      // As the mutation's option, so it doesn't close a dialog opened after this one.
      save.mutateAsync(
        { ...checked, version: over },
        {
          onSuccess: () => {
            toast.add({
              title: t("permissions.roleSaved", { role: checked.name }),
              type: "success",
            });
            onClose();
          },
        },
      ),
  });
  const versioned = useVersionedSave({
    opened: opened?.version,
    isNew: !opened,
    error: save.error,
    saving: save.isPending,
    load: async () => (opened ? load(opened.id) : null),
    reopen: (now) => {
      form.reset(valuesOf(now));
      setTheirs(now);
      versioned.saved(now.version);
      save.reset();
      // The button that was pressed is gone.
      fields.current?.focus();
    },
    send: (over) => form.submit(over),
  });
  const { kind, personIds, gradeLevels, scopes } = form.values;
  const roles = rolesFor(kind);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <Form of={form} onSubmit={versioned.save} className="flex flex-col gap-5">
          <DialogHeader>
            <DialogTitle>
              {group ? t("permissions.editRole", { role: group.name }) : t("permissions.newGroup")}
            </DialogTitle>
            <DialogDescription>{t("permissions.groupHelp")}</DialogDescription>
          </DialogHeader>
          {/* Inert while the other version loads: what is typed then would be lost. */}
          <div ref={fields} tabIndex={-1} className="outline-none">
            <div inert={versioned.loading} className="flex flex-col gap-5">
              <form.Text
                name="name"
                label={t("permissions.groupName")}
                inputProps={{ dir: "auto" }}
              />
              <Radios
                legend={t("permissions.members")}
                options={(["people", "teachers", "gradeTeachers"] as const).map((k) => ({
                  value: k,
                  label: t(`permissions.members_${k}`),
                }))}
                chosen={kind}
                onChange={(k) => form.set("kind", k)}
              />
              {kind === "people" ? (
                <Choices
                  legend={t("permissions.people")}
                  // Someone who only manages roles can't put themselves in a group.
                  options={people
                    .filter((p) => mayChangeAccessOf(me.person, p.id))
                    .map((p) => ({
                      value: p.id,
                      label: personName(p),
                      ...(p.title && { detail: p.title }),
                    }))}
                  chosen={personIds}
                  onChange={(next) => form.set("personIds", next)}
                />
              ) : (
                <p className="text-muted-foreground">{t("permissions.fillsItself")}</p>
              )}
              {kind === "gradeTeachers" && (
                <form.Control name="gradeLevels">
                  {({ error }) => (
                    <GradeChoices
                      sections={school.sections}
                      chosen={gradeLevels}
                      mistake={error}
                      onChange={(next) => form.set("gradeLevels", next)}
                    />
                  )}
                </form.Control>
              )}
              <form.Control name="scopes">
                {({ tried }) => (
                  <FieldSet>
                    <FieldLegend variant="label">{t("permissions.groupRoles")}</FieldLegend>
                    {roles.map((role) => {
                      const draft = scopes[role.id];
                      const label = text.roleName(role);
                      const missing = tried && draft ? finishScope(draft).missing : undefined;
                      return (
                        <div key={role.id} className="flex flex-col gap-3">
                          <label className="flex min-h-6 items-start gap-3">
                            <input
                              type="checkbox"
                              className="mt-0.5 size-4 shrink-0 accent-primary"
                              checked={!!draft}
                              onChange={(e) => {
                                const { [role.id]: _, ...rest } = scopes;
                                form.set(
                                  "scopes",
                                  e.target.checked ? { ...rest, [role.id]: draftOf() } : rest,
                                );
                              }}
                            />
                            <bdi>{label}</bdi>
                          </label>
                          {draft && (
                            <div className="flex flex-col gap-3 border-s ps-4 ms-2">
                              <ScopePicker
                                legend={t("permissions.whereRole", { role: label })}
                                draft={draft}
                                sections={school.sections}
                                mistake={missing && t(missing)}
                                onChange={(next) =>
                                  form.set("scopes", { ...scopes, [role.id]: next })
                                }
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </FieldSet>
                )}
              </form.Control>
            </div>
          </div>
          {opened && <SaveProblem of={versioned} refused={t("permissions.saveFailed")} />}
          {((!opened && save.isError) || remove.isError) && (
            <ErrorText>{t("permissions.saveFailed")}</ErrorText>
          )}
          <DialogFooter>
            {group && (
              <Button
                type="button"
                variant="destructive"
                className="sm:me-auto"
                disabled={remove.isPending}
                onClick={() =>
                  remove.mutate(
                    { groupId: group.id },
                    {
                      onSuccess: () => {
                        toast.add({ title: t("permissions.roleDeleted", { role: group.name }) });
                        onClose();
                      },
                    },
                  )
                }
              >
                {t("permissions.deleteGroup")}
              </Button>
            )}
            <Button type="button" variant="outline" onClick={onClose}>
              {t("permissions.cancel")}
            </Button>
            <Button type="submit" disabled={save.isPending || versioned.blocked}>
              {t("permissions.saveRole")}
            </Button>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
