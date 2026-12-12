import { useState } from "react";
import {
  hasRole,
  isSchoolAbility,
  mayChangeAccessOf,
  mayManageRole,
  roleAllows,
  type Person,
  type RoleGrant,
  type RoleScope,
  type StaffRole,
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
import { Field, FieldLabel, FieldLegend, FieldSet } from "@school-os/ui/components/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@school-os/ui/components/select";
import { toast } from "@school-os/ui/components/toast";
import { useTranslation } from "react-i18next";

import { useFormat } from "../format.ts";
import { useGiveRole, useMe, useTakeRole } from "../hooks.ts";
import { ABILITY_AREAS, AREAS, useRoleText, type RoleSection } from "../role-text.ts";

export type School = { roles: StaffRole[]; grants: RoleGrant[]; sections: RoleSection[] };

/** One person: the roles they hold, and what those let them do (issue 381). */
export function StaffCard({ person, school }: { person: Person; school: School }) {
  const { t } = useTranslation();
  const { personName } = useFormat();
  const text = useRoleText();
  const me = useMe();
  const [changing, setChanging] = useState<RoleGrant | null>(null);
  const name = personName(person);
  const held = school.roles.flatMap((role) => {
    const grant = school.grants.find((g) => g.roleId === role.id && g.personId === person.id);
    return grant ? [{ role, grant }] : [];
  });
  return (
    <section
      aria-label={name}
      className="flex flex-col gap-3 rounded-xl border bg-card p-4 text-card-foreground"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-medium">
            <bdi>{name}</bdi>
          </h3>
          {person.title && <p className="text-sm text-muted-foreground">{person.title}</p>}
        </div>
        <GiveRoleButton person={person} school={school} />
      </div>
      {held.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("permissions.noRole")}</p>
      ) : (
        <ul className="flex flex-col divide-y border-y">
          {held.map(({ role, grant }) => (
            <li key={role.id} className="flex items-center justify-between gap-3 py-2">
              <p className="min-w-0">
                <span className="font-medium">
                  <bdi>{text.roleName(role)}</bdi>
                </span>
                <span className="block text-sm text-muted-foreground">
                  {text.scope(grant.scope, school.sections)}
                </span>
              </p>
              {mayManageRole(me.person, role) && mayChangeAccessOf(me.person, person.id) && (
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={t("permissions.changeRole", { role: text.roleName(role), name })}
                  onClick={() => setChanging(grant)}
                >
                  {t("permissions.change")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {held.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer py-1 font-medium">
            {t("permissions.canDo", { name })}
          </summary>
          <AccessList held={held} sections={school.sections} />
          {(hasRole(person, "teacher") || hasRole(person, "parent")) && (
            <p className="pt-2 text-muted-foreground">{t("permissions.ownOnTop")}</p>
          )}
        </details>
      )}
      {changing && (
        <GiveRoleDialog
          person={person}
          school={school}
          grant={changing}
          onClose={() => setChanging(null)}
        />
      )}
    </section>
  );
}

/** Each thing the person can do, and which role gives it and where. */
function AccessList({
  held,
  sections,
}: {
  held: { role: StaffRole; grant: RoleGrant }[];
  sections: RoleSection[];
}) {
  const { t } = useTranslation();
  const text = useRoleText();
  const from = ({ role, grant }: (typeof held)[number]) =>
    t("permissions.from", { role: text.roleName(role), scope: text.scope(grant.scope, sections) });
  const full = held.find((h) => h.role.full);
  if (full)
    return (
      <p>
        {t("permissions.everything")} <span className="text-muted-foreground">{from(full)}</span>
      </p>
    );
  const rows = AREAS.flatMap((area) => ABILITY_AREAS[area]).flatMap((ability) => {
    const givers = held.filter((h) => roleAllows(h.role, h.grant.scope).includes(ability));
    return givers.length > 0 ? [{ ability, givers }] : [];
  });
  if (rows.length === 0) return <p>{t("permissions.nothing")}</p>;
  return (
    <ul className="flex flex-col gap-1.5 pt-1">
      {rows.map(({ ability, givers }) => (
        <li key={ability}>
          {text.ability(ability)}
          <span className="block text-muted-foreground">{givers.map(from).join(" · ")}</span>
        </li>
      ))}
    </ul>
  );
}

/** Opens the dialog for a role the person doesn't hold yet; hidden when there is none to give. */
export function GiveRoleButton({ person, school }: { person: Person; school: School }) {
  const { t } = useTranslation();
  const { personName } = useFormat();
  const me = useMe();
  const [open, setOpen] = useState(false);
  if (
    !mayChangeAccessOf(me.person, person.id) ||
    spareRoles(me.person, person, school).length === 0
  )
    return null;
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        aria-label={t("permissions.giveRoleTo", { name: personName(person) })}
        onClick={() => setOpen(true)}
      >
        {t("permissions.giveRole")}
      </Button>
      {open && <GiveRoleDialog person={person} school={school} onClose={() => setOpen(false)} />}
    </>
  );
}

const spareRoles = (actor: Person, person: Person, { roles, grants }: School) =>
  roles.filter(
    (r) =>
      mayManageRole(actor, r) && !grants.some((g) => g.roleId === r.id && g.personId === person.id),
  );

/** Gives a role for the school, some grades or some classes, or changes one that is held. */
function GiveRoleDialog({
  person,
  school,
  grant,
  onClose,
}: {
  person: Person;
  school: School;
  grant?: RoleGrant;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { personName, gradeName } = useFormat();
  const text = useRoleText();
  const me = useMe();
  const give = useGiveRole();
  const take = useTakeRole();
  const [roleId, setRoleId] = useState(grant?.roleId ?? "");
  const [kind, setKind] = useState(grant?.scope.kind ?? "school");
  const [levels, setLevels] = useState(
    grant?.scope.kind === "grades" ? grant.scope.gradeLevels : [],
  );
  const [classes, setClasses] = useState(
    grant?.scope.kind === "classes" ? grant.scope.sectionIds : [],
  );
  const [missing, setMissing] = useState<string>();
  const name = personName(person);
  const { roles, grants, sections } = school;
  const options = grant
    ? roles.filter((r) => r.id === grant.roleId)
    : spareRoles(me.person, person, school);
  const role = options.find((r) => r.id === roleId);
  const grades = [...new Set(sections.map((s) => s.gradeLevel))];
  const limited = !!role && !role.full && kind !== "school";
  const allowed = role ? roleAllows(role, { kind: role.full ? "school" : kind }) : [];
  const lost = limited ? role.abilities.filter(isSchoolAbility) : [];
  const onlyFull =
    !!grant && !!role?.full && grants.filter((g) => g.roleId === role.id).length === 1;

  const submit = () => {
    if (!role) return setMissing(t("permissions.pickRole"));
    if (limited && allowed.length === 0) return setMissing(undefined);
    if (limited && kind === "grades" && levels.length === 0)
      return setMissing(t("permissions.pickGrade"));
    if (limited && kind === "classes" && classes.length === 0)
      return setMissing(t("permissions.pickClass"));
    const scope: RoleScope = !limited
      ? { kind: "school" }
      : kind === "grades"
        ? { kind, gradeLevels: levels }
        : { kind: "classes", sectionIds: classes };
    give.mutate(
      { roleId: role.id, personId: person.id, scope },
      {
        onSuccess: () => {
          toast.add({ title: t("permissions.saved", { name }) });
          onClose();
        },
      },
    );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <form
          noValidate
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {grant && role
                ? t("permissions.changeRole", { role: text.roleName(role), name })
                : t("permissions.giveRoleTo", { name })}
            </DialogTitle>
            <DialogDescription>{t("permissions.giveRoleHelp")}</DialogDescription>
          </DialogHeader>
          {!grant && (
            <Field>
              <FieldLabel htmlFor="give-role">{t("permissions.role")}</FieldLabel>
              <Select
                items={options.map((r) => ({ value: r.id, label: text.roleName(r) }))}
                value={roleId}
                onValueChange={(v) => {
                  setRoleId(v ?? "");
                  setMissing(undefined);
                }}
              >
                <SelectTrigger id="give-role" className="w-full">
                  <SelectValue placeholder={t("permissions.pickRole")} />
                </SelectTrigger>
                <SelectContent>
                  {options.map((r) => (
                    <SelectItem key={r.id} value={r.id}>
                      {text.roleName(r)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          )}
          {role && !role.full && (
            <FieldSet>
              <FieldLegend variant="label">{t("permissions.where")}</FieldLegend>
              {(["school", "grades", "classes"] as const).map((k) => (
                <label key={k} className="flex min-h-6 items-center gap-3">
                  <input
                    type="radio"
                    name="role-scope"
                    className="size-4 accent-primary"
                    checked={kind === k}
                    onChange={() => {
                      setKind(k);
                      setMissing(undefined);
                    }}
                  />
                  {t(`permissions.where_${k}`)}
                </label>
              ))}
            </FieldSet>
          )}
          {limited && kind === "grades" && (
            <Choices
              legend={t("permissions.grades")}
              options={grades.map((g) => ({ value: g, label: gradeName(g) }))}
              chosen={levels}
              onChange={setLevels}
            />
          )}
          {limited && kind === "classes" && (
            <Choices
              legend={t("permissions.classes")}
              options={sections.map((s) => ({
                value: s.id,
                label: s.courseName,
                detail: s.room,
              }))}
              chosen={classes}
              onChange={setClasses}
            />
          )}
          {role && (
            <div aria-live="polite" className="flex flex-col gap-1">
              <p className="font-medium">{t("permissions.willDo", { name })}</p>
              {!role.full && allowed.length > 0 ? (
                <ul className="list-disc ps-5">
                  {allowed.map((a) => (
                    <li key={a}>{text.ability(a)}</li>
                  ))}
                </ul>
              ) : (
                <p>
                  {role.full
                    ? t("permissions.everything")
                    : t(limited ? "permissions.nothingHere" : "permissions.nothing")}
                </p>
              )}
              {lost.length > 0 && allowed.length > 0 && (
                <p className="text-muted-foreground">
                  {t("permissions.lost", { abilities: text.abilities(lost) })}
                </p>
              )}
            </div>
          )}
          {onlyFull && <p className="text-muted-foreground">{t("permissions.lastPrincipal")}</p>}
          {missing && <ErrorText>{missing}</ErrorText>}
          {(give.isError || take.isError) && <ErrorText>{t("permissions.saveFailed")}</ErrorText>}
          <DialogFooter>
            {grant && !onlyFull && (
              <Button
                type="button"
                variant="destructive"
                className="sm:me-auto"
                disabled={take.isPending}
                onClick={() =>
                  take.mutate(
                    { roleId: grant.roleId, personId: person.id },
                    {
                      onSuccess: () => {
                        toast.add({ title: t("permissions.saved", { name }) });
                        onClose();
                      },
                    },
                  )
                }
              >
                {t("permissions.takeRole")}
              </Button>
            )}
            <Button type="button" variant="outline" onClick={onClose}>
              {t("permissions.cancel")}
            </Button>
            {!(grant && role?.full) && (
              <Button type="submit" disabled={give.isPending || (limited && allowed.length === 0)}>
                {t(grant ? "permissions.saveRole" : "permissions.giveRole")}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Choices<T extends string | number>({
  legend,
  options,
  chosen,
  onChange,
}: {
  legend: string;
  options: { value: T; label: string; detail?: string }[];
  chosen: T[];
  onChange: (chosen: T[]) => void;
}) {
  return (
    <FieldSet>
      <FieldLegend variant="label">{legend}</FieldLegend>
      <div className="grid max-h-56 gap-2 overflow-y-auto rounded-lg border p-3 sm:grid-cols-2">
        {options.map(({ value, label, detail }) => (
          <label key={value} className="flex min-h-6 items-start gap-3">
            <input
              type="checkbox"
              className="mt-0.5 size-4 shrink-0 accent-primary"
              checked={chosen.includes(value)}
              onChange={(e) =>
                onChange(e.target.checked ? [...chosen, value] : chosen.filter((c) => c !== value))
              }
            />
            <span>
              <bdi>{label}</bdi>
              {detail && <span className="block text-muted-foreground">{detail}</span>}
            </span>
          </label>
        ))}
      </div>
    </FieldSet>
  );
}
