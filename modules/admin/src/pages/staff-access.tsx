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
  type StaffGroup,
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
import { Field, FieldLabel } from "@school-os/ui/components/field";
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
import { draftOf, finishScope, ScopePicker } from "./scope-picker.tsx";

export type School = {
  roles: StaffRole[];
  grants: RoleGrant[];
  groups: (StaffGroup & { memberIds: string[]; version?: string | undefined })[];
  sections: RoleSection[];
};

/** A role someone has, given to them or to a group they are in. */
type Held = { role: StaffRole; scope: RoleScope; group?: string };

const heldBy = (person: Person, { roles, grants, groups }: School): Held[] =>
  roles.flatMap((role) => [
    ...grants
      .filter((g) => g.roleId === role.id && g.personId === person.id)
      .map(({ scope }) => ({ role, scope })),
    ...groups
      .filter((g) => g.memberIds.includes(person.id))
      .flatMap((g) =>
        g.roles
          .filter((r) => r.roleId === role.id)
          .map(({ scope }) => ({ role, scope, group: g.name })),
      ),
  ]);

/** One person: the roles they hold, and what those let them do (issue 381). */
export function StaffCard({ person, school }: { person: Person; school: School }) {
  const { t } = useTranslation();
  const { personName } = useFormat();
  const text = useRoleText();
  const me = useMe();
  const [changing, setChanging] = useState<RoleGrant | null>(null);
  const name = personName(person);
  const held = heldBy(person, school);
  const grantOf = ({ role, group }: Held) =>
    group === undefined
      ? school.grants.find((g) => g.roleId === role.id && g.personId === person.id)
      : undefined;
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
          {held.map((h) => {
            const grant = grantOf(h);
            const role = text.roleName(h.role);
            return (
              <li
                key={`${h.role.id} ${h.group ?? ""}`}
                className="flex items-center justify-between gap-3 py-2"
              >
                <p className="min-w-0">
                  <span className="font-medium">
                    <bdi>{role}</bdi>
                  </span>
                  <span className="block text-sm text-muted-foreground">
                    {text.scope(h.scope, school.sections)}
                    {h.group !== undefined && (
                      <> · {t("permissions.throughGroup", { group: h.group })}</>
                    )}
                  </span>
                </p>
                {grant &&
                  mayManageRole(me.person, h.role) &&
                  mayChangeAccessOf(me.person, person.id) && (
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={t("permissions.changeRole", { role, name })}
                      onClick={() => setChanging(grant)}
                    >
                      {t("permissions.change")}
                    </Button>
                  )}
              </li>
            );
          })}
        </ul>
      )}
      <AccessDetails person={person} school={school} />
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

/** What the person can do and which role gives it, folded away; nothing when no role does. */
export function AccessDetails({ person, school }: { person: Person; school: School }) {
  const { t } = useTranslation();
  const { personName } = useFormat();
  const held = heldBy(person, school);
  if (held.length === 0) return null;
  return (
    <details className="text-sm">
      <summary className="cursor-pointer py-1 font-medium">
        {t("permissions.canDo", { name: personName(person) })}
      </summary>
      <AccessList held={held} sections={school.sections} />
      {(hasRole(person, "teacher") || hasRole(person, "parent")) && (
        <p className="pt-2 text-muted-foreground">{t("permissions.ownOnTop")}</p>
      )}
    </details>
  );
}

function AccessList({ held, sections }: { held: Held[]; sections: RoleSection[] }) {
  const { t } = useTranslation();
  const text = useRoleText();
  const from = ({ role, scope, group }: Held) => {
    const own = t("permissions.from", {
      role: text.roleName(role),
      scope: text.scope(scope, sections),
    });
    return group === undefined ? own : `${own} (${t("permissions.throughGroup", { group })})`;
  };
  const full = held.find((h) => h.role.full);
  if (full)
    return (
      <p>
        {t("permissions.everything")} <span className="text-muted-foreground">{from(full)}</span>
      </p>
    );
  const rows = AREAS.flatMap((area) => ABILITY_AREAS[area]).flatMap((ability) => {
    const givers = held.filter((h) => roleAllows(h.role, h.scope).includes(ability));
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
  const { personName } = useFormat();
  const text = useRoleText();
  const me = useMe();
  const give = useGiveRole();
  const take = useTakeRole();
  const [roleId, setRoleId] = useState(grant?.roleId ?? "");
  const [draft, setDraft] = useState(draftOf(grant?.scope));
  const [missing, setMissing] = useState<string>();
  const name = personName(person);
  const { roles, grants, sections } = school;
  const options = grant
    ? roles.filter((r) => r.id === grant.roleId)
    : spareRoles(me.person, person, school);
  const role = options.find((r) => r.id === roleId);
  const limited = !!role && !role.full && draft.kind !== "school";
  const allowed = role ? roleAllows(role, { kind: role.full ? "school" : draft.kind }) : [];
  const lost = limited ? role.abilities.filter(isSchoolAbility) : [];
  const onlyFull =
    !!grant && !!role?.full && grants.filter((g) => g.roleId === role.id).length === 1;

  // Said even when this dialog goes first, as it does once the person's new roles move them to another
  // list on the page (issue 998). Closing is `onSuccess`, which is dropped then: a late answer must not
  // close a dialog opened since. A failure shows below.
  const sayDone = (saving: Promise<unknown>) =>
    void saving.then(
      () => toast.add({ title: t("permissions.saved", { name }), type: "success" }),
      () => undefined,
    );
  const submit = () => {
    if (!role) {
      setMissing(t("permissions.pickRole"));
      return;
    }
    const { scope, missing: pick } = finishScope(role.full ? draftOf() : draft);
    if (!scope) {
      setMissing(t(pick));
      return;
    }
    sayDone(
      give.mutateAsync({ roleId: role.id, personId: person.id, scope }, { onSuccess: onClose }),
    );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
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
            <ScopePicker
              legend={t("permissions.where")}
              draft={draft}
              sections={sections}
              onChange={(next) => {
                setDraft(next);
                setMissing(undefined);
              }}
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
                  sayDone(
                    take.mutateAsync(
                      { roleId: grant.roleId, personId: person.id },
                      { onSuccess: onClose },
                    ),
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
