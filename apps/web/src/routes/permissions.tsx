import { createFileRoute } from "@tanstack/react-router"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { AdminPermission, AuditEntry, Person } from "@workspace/contract"
import { Button } from "@workspace/ui/components/button"
import { Page, PageHeader, PageSection } from "@workspace/ui/components/page"

import { personName, shortDate, time } from "@/lib/format"
import { useMe, usePermissions, useSetPermissions } from "@/modules/hooks"

export const Route = createFileRoute("/permissions")({ component: Permissions })

const SETS: AdminPermission[] = ["principal", "office", "billing"]
type PermissionEntry = Extract<AuditEntry, { action: "permissions.changed" }>
const isPermissionEntry = (e: AuditEntry): e is PermissionEntry =>
  e.action === "permissions.changed"

/** The principal grants or removes Principal, Office and Billing (#26). */
function Permissions() {
  const { t } = useTranslation()
  const me = useMe()
  const data = usePermissions()

  if (!(
    me.person.role === "admin" && me.person.permissions.includes("principal")
  ))
    return (
      <Page width="narrow">
        <PageHeader title={t("permissions.title")} />
        <p className="text-muted-foreground">{t("permissions.notAllowed")}</p>
      </Page>
    )

  const admins = data.data?.admins ?? []
  const principals = admins.filter((p) => p.permissions.includes("principal"))
  const names = new Map(admins.map((p) => [p.id, personName(p)]))

  return (
    <Page width="narrow">
      <PageHeader
        title={t("permissions.title")}
        description={t("permissions.description")}
      />
      <PageSection title={t("permissions.staff")}>
        {data.isPending && (
          <p className="text-muted-foreground">{t("permissions.loading")}</p>
        )}
        {data.isError && (
          <p role="alert" className="text-destructive">
            {t("permissions.failed")}
          </p>
        )}
        <ul className="flex flex-col gap-3">
          {admins.map((person) => (
            <li key={person.id}>
              <StaffRow
                person={person}
                onlyPrincipal={
                  principals.length === 1 && principals[0].id === person.id
                }
              />
            </li>
          ))}
        </ul>
      </PageSection>
      {data.data && (
        <PageSection title={t("permissions.log")}>
          {data.data.log.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t("permissions.logEmpty")}
            </p>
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
  )
}

function StaffRow({
  person,
  onlyPrincipal,
}: {
  person: Person
  onlyPrincipal: boolean
}) {
  const { t } = useTranslation()
  const save = useSetPermissions()
  const [sets, setSets] = useState(person.permissions)
  const [saved, setSaved] = useState(false)
  const name = personName(person)
  const changed =
    [...sets].sort().join() !== [...person.permissions].sort().join()

  const toggle = (set: AdminPermission, on: boolean) => {
    setSaved(false)
    setSets((s) => (on ? [...s, set] : s.filter((x) => x !== set)))
  }

  return (
    <fieldset className="flex flex-col gap-3 rounded-xl border bg-card p-4">
      <legend className="sr-only">{t("permissions.sets", { name })}</legend>
      <div>
        <p className="font-medium">
          <bdi>{name}</bdi>
        </p>
        {person.title && (
          <p className="text-sm text-muted-foreground">{person.title}</p>
        )}
      </div>
      {SETS.map((set) => {
        const locked = set === "principal" && onlyPrincipal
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
                <span
                  id={`${person.id}-locked`}
                  className="block text-sm text-muted-foreground"
                >
                  {t("permissions.lastPrincipal")}
                </span>
              )}
            </span>
          </label>
        )
      })}
      {sets.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {t("permissions.none", { name })}
        </p>
      )}
      {changed && (
        <div>
          <Button
            disabled={save.isPending}
            onClick={() =>
              save.mutate(
                { personId: person.id, permissions: sets },
                { onSuccess: () => setSaved(true) }
              )
            }
          >
            {t("permissions.save", { name })}
          </Button>
        </div>
      )}
      <div aria-live="polite" className="text-sm empty:hidden">
        {saved && !changed && <p>{t("permissions.saved", { name })}</p>}
        {save.isError && (
          <p className="text-destructive">{t("permissions.saveFailed")}</p>
        )}
      </div>
    </fieldset>
  )
}

function LogRow({
  entry,
  names,
}: {
  entry: PermissionEntry
  names: Map<string, string>
}) {
  const { t } = useTranslation()
  const list = (sets: AdminPermission[]) =>
    sets.length
      ? sets.map((s) => t(`roles.${s}`)).join(", ")
      : t("permissions.noSets")
  return (
    <li className="flex flex-col gap-1 p-3 sm:flex-row sm:justify-between sm:gap-3">
      <span>
        {t("permissions.logEntry", {
          actor: names.get(entry.actorId) ?? entry.actorId,
          subject: names.get(entry.subjectId) ?? entry.subjectId,
          before: list(entry.before),
          after: list(entry.after),
        })}
      </span>
      <span className="shrink-0 text-muted-foreground tabular-nums">
        {shortDate(entry.at)} {time(entry.at)}
      </span>
    </li>
  )
}
