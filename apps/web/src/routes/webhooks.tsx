import { createFileRoute } from "@tanstack/react-router"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import {
  WebhookEventType,
  type WebhookDelivery,
  type WebhookEndpoint,
} from "@workspace/contract"
import { Badge } from "@workspace/ui/components/badge"
import { Button } from "@workspace/ui/components/button"
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@workspace/ui/components/field"
import { Input } from "@workspace/ui/components/input"
import { Page, PageHeader, PageSection } from "@workspace/ui/components/page"

import { shortDate, time } from "@/lib/format"
import {
  useCreateWebhook,
  useDeleteWebhook,
  useMe,
  usePauseWebhook,
  useResendWebhook,
  useTestWebhook,
  useWebhooks,
} from "@/modules/hooks"

export const Route = createFileRoute("/webhooks")({ component: Webhooks })

const EVENTS = WebhookEventType.options

/**
 * Where the school sends events, for automation tools such as n8n or Zapier
 * (#34). Each event is signed, so the receiver can check it came from the school.
 */
function Webhooks() {
  const { t } = useTranslation()
  const me = useMe()
  const data = useWebhooks()

  if (!(
    me.person.role === "admin" && me.person.permissions.includes("principal")
  ))
    return (
      <Page width="narrow">
        <PageHeader title={t("webhooks.title")} />
        <p className="text-muted-foreground">{t("webhooks.notAllowed")}</p>
      </Page>
    )

  const endpoints = data.data?.endpoints ?? []
  const deliveries = data.data?.deliveries ?? []
  const urlOf = (id: string) => endpoints.find((e) => e.id === id)?.url ?? ""

  return (
    <Page width="narrow">
      <PageHeader
        title={t("webhooks.title")}
        description={t("webhooks.description")}
      />
      <PageSection title={t("webhooks.endpoints")}>
        {data.isError && (
          <p role="alert" className="text-destructive">
            {t("webhooks.failed")}
          </p>
        )}
        {data.data && endpoints.length === 0 && (
          <p className="text-sm text-muted-foreground">{t("webhooks.none")}</p>
        )}
        <ul className="flex flex-col gap-3">
          {endpoints.map((e) => (
            <li key={e.id}>
              <EndpointCard endpoint={e} />
            </li>
          ))}
        </ul>
      </PageSection>
      <PageSection title={t("webhooks.add")}>
        <AddEndpoint />
      </PageSection>
      {deliveries.length > 0 && (
        <PageSection
          title={t("webhooks.log")}
          description={t("webhooks.logHelp")}
        >
          <ol className="flex flex-col divide-y rounded-xl border bg-card text-sm">
            {deliveries.slice(0, 20).map((d) => (
              <DeliveryRow key={d.id} delivery={d} url={urlOf(d.endpointId)} />
            ))}
          </ol>
        </PageSection>
      )}
    </Page>
  )
}

function Url({ url }: { url: string }) {
  // URLs read left to right in every language.
  return (
    <bdi dir="ltr" className="font-mono text-sm break-all">
      {url}
    </bdi>
  )
}

function EndpointCard({ endpoint: e }: { endpoint: WebhookEndpoint }) {
  const { t } = useTranslation()
  const test = useTestWebhook()
  const pause = usePauseWebhook()
  const remove = useDeleteWebhook()
  const [confirming, setConfirming] = useState(false)
  return (
    <article className="flex flex-col gap-3 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <Url url={e.url} />
        <Badge variant={e.paused ? "outline" : "success"}>
          {e.paused ? t("webhooks.paused") : t("webhooks.active")}
        </Badge>
      </div>
      <p className="text-sm text-muted-foreground">
        {e.events.map((ev) => t(`webhooks.event.${ev}`)).join(", ")} ·{" "}
        {t("webhooks.secretEnd", { end: e.secretEnd })}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={test.isPending || e.paused}
          onClick={() => test.mutate({ id: e.id })}
        >
          {t("webhooks.test")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={pause.isPending}
          onClick={() => pause.mutate({ id: e.id, paused: !e.paused })}
        >
          {e.paused ? t("webhooks.resume") : t("webhooks.pause")}
        </Button>
        {!confirming && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => setConfirming(true)}
          >
            {t("webhooks.delete")}
          </Button>
        )}
      </div>
      <div aria-live="polite" className="text-sm empty:hidden">
        {test.data && (
          <p>
            {test.data.status === "delivered"
              ? t("webhooks.testOk", { code: test.data.responseCode })
              : t("webhooks.testFailed", {
                  code: test.data.responseCode ?? "—",
                })}
          </p>
        )}
        {(test.isError || pause.isError || remove.isError) && (
          <p className="text-destructive">{t("webhooks.notSaved")}</p>
        )}
      </div>
      {confirming && (
        <div className="flex flex-col gap-2 border-t pt-3 text-sm">
          <p>{t("webhooks.deleteConfirm")}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="danger"
              size="sm"
              disabled={remove.isPending}
              onClick={() => remove.mutate({ id: e.id })}
            >
              {t("webhooks.deleteYes")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setConfirming(false)}
            >
              {t("webhooks.keep")}
            </Button>
          </div>
        </div>
      )}
    </article>
  )
}

function AddEndpoint() {
  const { t } = useTranslation()
  const create = useCreateWebhook()
  const [url, setUrl] = useState("")
  const [events, setEvents] = useState<WebhookEventType[]>([...EVENTS])
  const [allowPrivate, setAllowPrivate] = useState(false)
  const [secret, setSecret] = useState<string>()

  if (secret)
    return (
      <div className="flex flex-col gap-3 rounded-xl border bg-card p-4">
        <p className="font-medium">{t("webhooks.secretTitle")}</p>
        <p className="text-sm text-muted-foreground">
          {t("webhooks.secretHelp")}
        </p>
        <code
          dir="ltr"
          className="rounded-lg bg-muted p-3 font-mono text-sm break-all"
        >
          {secret}
        </code>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            onClick={() => void navigator.clipboard?.writeText(secret)}
          >
            {t("webhooks.copy")}
          </Button>
          <Button onClick={() => setSecret(undefined)}>
            {t("webhooks.copied")}
          </Button>
        </div>
      </div>
    )

  return (
    <form
      className="flex flex-col gap-4 rounded-xl border bg-card p-4"
      onSubmit={(ev) => {
        ev.preventDefault()
        create.mutate(
          { url: url.trim(), events, allowPrivate },
          {
            onSuccess: (r) => {
              setSecret(r.secret)
              setUrl("")
              setAllowPrivate(false)
            },
          }
        )
      }}
    >
      <Field>
        <FieldLabel htmlFor="webhook-url">{t("webhooks.url")}</FieldLabel>
        <Input
          id="webhook-url"
          type="url"
          dir="ltr"
          required
          placeholder="https://"
          value={url}
          onChange={(ev) => setUrl(ev.target.value)}
        />
        <FieldDescription>{t("webhooks.urlHelp")}</FieldDescription>
      </Field>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">
          {t("webhooks.events")}
        </legend>
        {EVENTS.map((ev) => (
          <label key={ev} className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-primary"
              checked={events.includes(ev)}
              onChange={(e) =>
                setEvents((s) =>
                  e.target.checked ? [...s, ev] : s.filter((x) => x !== ev)
                )
              }
            />
            <span>
              {t(`webhooks.event.${ev}`)}
              <span className="block text-muted-foreground">
                {t(`webhooks.eventHelp.${ev}`)}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          className="mt-0.5 size-4 accent-primary"
          checked={allowPrivate}
          onChange={(e) => setAllowPrivate(e.target.checked)}
        />
        <span>
          {t("webhooks.allowPrivate")}
          <span className="block text-muted-foreground">
            {t("webhooks.allowPrivateHelp")}
          </span>
        </span>
      </label>
      {create.isError && (
        <p role="alert" className="text-sm text-destructive">
          {create.error.message.includes("own network")
            ? t("webhooks.private")
            : t("webhooks.notSaved")}
        </p>
      )}
      <div>
        <Button type="submit" disabled={create.isPending || !events.length}>
          {t("webhooks.addButton")}
        </Button>
      </div>
    </form>
  )
}

function DeliveryRow({
  delivery: d,
  url,
}: {
  delivery: WebhookDelivery
  url: string
}) {
  const { t } = useTranslation()
  const resend = useResendWebhook()
  return (
    <li className="flex flex-col gap-2 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={d.status === "delivered" ? "success" : "destructive"}>
          {d.status === "delivered"
            ? t("webhooks.delivered")
            : t("webhooks.failedDelivery")}
        </Badge>
        <span className="font-medium">
          {t(`webhooks.event.${d.event}`)}
          {d.test && ` (${t("webhooks.testLabel")})`}
        </span>
        <span className="ms-auto text-muted-foreground tabular-nums">
          {shortDate(d.at)} {time(d.at)}
        </span>
      </div>
      <p className="text-muted-foreground">
        {url && <Url url={url} />} ·{" "}
        {t("webhooks.code", { code: d.responseCode ?? "—" })}
      </p>
      <details>
        <summary className="cursor-pointer text-muted-foreground">
          {t("webhooks.sent")}
        </summary>
        <pre
          dir="ltr"
          className="mt-2 overflow-x-auto rounded-lg bg-muted p-3 text-xs"
        >
          {Object.entries(d.headers)
            .map(([k, v]) => `${k}: ${v}`)
            .join("\n")}
          {"\n\n"}
          {d.body}
        </pre>
      </details>
      <div>
        <Button
          variant="outline"
          size="sm"
          disabled={resend.isPending}
          onClick={() => resend.mutate({ deliveryId: d.id })}
        >
          {t("webhooks.resend")}
        </Button>
      </div>
    </li>
  )
}
