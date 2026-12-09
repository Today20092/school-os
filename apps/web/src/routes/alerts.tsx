import type { Alert, AlertTemplate } from "@workspace/contract"
import {
  AlertTemplate as Templates,
  SMS_COST_PER_SEGMENT,
  smsSegments,
} from "@workspace/contract"
import { createFileRoute, Link } from "@tanstack/react-router"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import * as z from "zod"
import {
  Alert as Callout,
  AlertDescription,
  AlertTitle,
} from "@workspace/ui/components/alert"
import { Button, buttonVariants } from "@workspace/ui/components/button"
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@workspace/ui/components/field"
import { Page, PageHeader, PageSection } from "@workspace/ui/components/page"
import { Textarea } from "@workspace/ui/components/textarea"
import { toast } from "@workspace/ui/components/toast"
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@workspace/ui/components/toggle-group"
import { SirenIcon } from "lucide-react"

import { time } from "@/lib/format"
import { useAlertAudience, useMe, useSendAlert } from "@/modules/hooks"

export const Route = createFileRoute("/alerts")({
  validateSearch: z.object({ template: Templates.optional() }),
  component: EmergencyAlerts,
})

type Lang = "en" | "ar"

/**
 * Emergency texts to every family (#23). Write, check who it reaches and what it
 * costs, send, then see who it didn't reach so the office can phone them.
 */
function EmergencyAlerts() {
  const { t, i18n } = useTranslation()
  const me = useMe()
  const search = Route.useSearch()
  const audience = useAlertAudience()
  const send = useSendAlert()
  const [template, setTemplate] = useState<AlertTemplate>(
    search.template ?? "closure"
  )
  const [lang, setLang] = useState<Lang>(i18n.language === "ar" ? "ar" : "en")
  const textFor = (tpl: AlertTemplate, l: Lang) =>
    tpl === "custom"
      ? ""
      : t(`alerts.text.${tpl}`, { lng: l, school: me.school.shortName })
  const [message, setMessage] = useState(() => textFor(template, lang))
  const [step, setStep] = useState<"write" | "confirm" | "sent">("write")
  const [sent, setSent] = useState<Alert>()

  if (!(
    me.person.role === "admin" && me.person.permissions.includes("principal")
  ))
    return (
      <Page width="narrow">
        <PageHeader title={t("alerts.title")} />
        <p className="text-muted-foreground">{t("alerts.notAllowed")}</p>
      </Page>
    )

  const choose = (tpl: AlertTemplate, l: Lang) => {
    setTemplate(tpl)
    setLang(l)
    setMessage(textFor(tpl, l))
  }
  const sms = smsSegments(message)
  const phones = audience.data?.phones ?? 0
  const sendable = phones - (audience.data?.optedOut ?? 0)
  const cost = (sendable * sms.segments * SMS_COST_PER_SEGMENT).toLocaleString(
    i18n.language,
    {
      style: "currency",
      currency: "USD",
    }
  )

  const sendTest = () =>
    send.mutate(
      { template, message, test: true },
      {
        onSuccess: () => toast.add({ title: t("alerts.testSent") }),
        onError: () => toast.add({ title: t("alerts.failed") }),
      }
    )
  const sendAll = () =>
    send.mutate(
      { template, message, test: false },
      {
        onSuccess: (alert) => {
          setSent(alert)
          setStep("sent")
        },
      }
    )

  if (step === "sent" && sent)
    return (
      <Page width="narrow">
        <PageHeader
          title={t("alerts.reportTitle")}
          description={t("alerts.sentAt", { time: time(sent.sentAt) })}
        />
        <Report alert={sent} />
        {sent.template !== "allClear" && (
          <Callout>
            <AlertTitle>{t("alerts.allClearReminder")}</AlertTitle>
            <AlertDescription>
              <p>{t("alerts.allClearHelp")}</p>
              <Button
                className="mt-3"
                variant="outline"
                onClick={() => {
                  choose("allClear", lang)
                  send.reset()
                  setStep("write")
                }}
              >
                {t("alerts.writeAllClear")}
              </Button>
            </AlertDescription>
          </Callout>
        )}
      </Page>
    )

  if (step === "confirm")
    return (
      <Page width="narrow">
        <PageHeader title={t("alerts.confirmTitle")} />
        <div className="flex flex-col gap-6">
          <p className="text-xl font-semibold">
            {t("alerts.confirmReach", {
              phones: sendable,
              families: audience.data?.families ?? 0,
            })}
          </p>
          <blockquote
            className="rounded-xl border bg-card p-4 whitespace-pre-wrap"
            dir={lang === "ar" ? "rtl" : "ltr"}
            lang={lang}
          >
            {message}
          </blockquote>
          <ul className="flex flex-col gap-1 text-sm">
            <li>{t("alerts.segments", { count: sms.segments })}</li>
            <li>{t("alerts.cost", { cost })}</li>
            <li>
              {t("alerts.noMobile", { count: audience.data?.noMobile ?? 0 })}
            </li>
            <li>
              {t("alerts.optedOut", { count: audience.data?.optedOut ?? 0 })}
            </li>
          </ul>
          <p className="text-sm text-muted-foreground">
            {t("alerts.cantRecall")}
          </p>
          {send.isError && (
            <p role="alert" className="text-sm text-destructive">
              {t("alerts.failed")}
            </p>
          )}
          <div className="flex flex-wrap gap-3">
            <Button
              variant="destructive"
              onClick={sendAll}
              disabled={send.isPending}
            >
              <SirenIcon data-icon="inline-start" />
              {send.isPending
                ? t("alerts.sending")
                : t("alerts.sendNow", { count: sendable })}
            </Button>
            <Button
              variant="ghost"
              onClick={() => setStep("write")}
              disabled={send.isPending}
            >
              {t("alerts.backToEdit")}
            </Button>
          </div>
        </div>
      </Page>
    )

  return (
    <Page width="narrow">
      <PageHeader
        title={t("alerts.title")}
        description={t("alerts.description")}
      />
      <div className="flex flex-col gap-6">
        <PageSection title={t("alerts.whatHappened")}>
          <ToggleGroup
            aria-label={t("alerts.whatHappened")}
            value={[template]}
            onValueChange={(v: string[]) =>
              v[0] && choose(v[0] as AlertTemplate, lang)
            }
            variant="outline"
            className="flex-wrap"
          >
            {Templates.options.map((tpl) => (
              <ToggleGroupItem key={tpl} value={tpl}>
                {t(`alerts.template.${tpl}`)}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </PageSection>

        <Field>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <FieldLabel htmlFor="alert-message">
              {t("alerts.message")}
            </FieldLabel>
            <ToggleGroup
              aria-label={t("alerts.textLanguage")}
              value={[lang]}
              onValueChange={(v: string[]) =>
                v[0] && choose(template, v[0] as Lang)
              }
              variant="outline"
              size="sm"
            >
              <ToggleGroupItem value="en">English</ToggleGroupItem>
              <ToggleGroupItem value="ar">العربية</ToggleGroupItem>
            </ToggleGroup>
          </div>
          <Textarea
            id="alert-message"
            rows={5}
            dir={lang === "ar" ? "rtl" : "ltr"}
            lang={lang}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            aria-describedby="alert-length"
          />
          <FieldDescription id="alert-length" aria-live="polite">
            {t("alerts.length", { length: sms.length, single: sms.single })}{" "}
            {sms.segments > 1 && (
              <span className="rounded bg-warning px-1 font-medium text-warning-foreground">
                {t("alerts.multiPart", { count: sms.segments })}
              </span>
            )}
          </FieldDescription>
        </Field>

        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="destructive"
            disabled={!message.trim() || !audience.data}
            onClick={() => setStep("confirm")}
          >
            {t("alerts.review")}
          </Button>
          <Button
            variant="outline"
            disabled={!message.trim() || send.isPending}
            onClick={sendTest}
          >
            {t("alerts.sendTest")}
          </Button>
        </div>
      </div>
    </Page>
  )
}

function Report({ alert }: { alert: Alert }) {
  const { t } = useTranslation()
  const r = alert.report
  const stats = [
    ["sent", r.sent],
    ["delivered", r.delivered],
    ["failedCount", r.failed],
    ["optedOutCount", r.optedOut],
    ["noMobileCount", r.noMobile],
  ] as const
  return (
    <div className="flex flex-col gap-6">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {stats.map(([key, n]) => (
          <div key={key} className="rounded-xl border bg-card p-3">
            <dt className="text-sm text-muted-foreground">
              {t(`alerts.stat.${key}`)}
            </dt>
            <dd className="text-2xl font-semibold tabular-nums">{n}</dd>
          </div>
        ))}
      </dl>
      <PageSection
        title={t("alerts.notReached", { count: r.notReached.length })}
        description={
          r.notReached.length ? t("alerts.notReachedHelp") : undefined
        }
      >
        {r.notReached.length > 0 && (
          <ul className="flex flex-col divide-y rounded-xl border bg-card">
            {r.notReached.map((f) => (
              <li
                key={f.familyId}
                className="flex items-center justify-between gap-3 p-3"
              >
                <span>{f.name}</span>
                <span className="text-sm text-muted-foreground">
                  {t(`alerts.reason.${f.reason}`)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </PageSection>
      <Link
        to="/"
        className={buttonVariants({
          variant: "outline",
          className: "self-start",
        })}
      >
        {t("alerts.backHome")}
      </Link>
    </div>
  )
}
