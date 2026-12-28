// Core notifications (issue 124, ADR 0005): any module sends a notice through `send`. Each recipient
// gets one notice in their in-app inbox, and a background job copies it by email (the baseline, with a
// sign-in link), Web Push (when they installed the app) and, for emergencies only, SMS (issue 23).
// Each recipient gets their own email, so split households never see each other's addresses.
// Notices are an outbox (issue 213): a notice row is stored first, then its job is queued and the
// row marked `queued_at`; `recover` queues any row a crash or a queue outage left unmarked.
import { createHash } from "node:crypto";
import type { Language, PersonId } from "@school-os/contract";
import { and, desc, eq, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { createTransport } from "nodemailer";
import { sendNotification } from "web-push";
import * as z from "zod";
import { atSchool, inConversation, stillAtSchool } from "./access.ts";
import { schoolNow, schoolToday } from "./clock.ts";
import { config } from "./config.ts";
import { inBatches, type SchoolConnection, type SchoolDb } from "./db/index.ts";
import {
  notice,
  noticeDelivery,
  person,
  guardianship,
  messageThread,
  project,
  pushSubscription,
  school as schoolRow,
  threadParticipant,
} from "./db/school-schema.ts";
import { PROJECT_PATH, THREAD_PATH } from "./notice-text.ts";
import { quietHoursOf, quietMinutes } from "./quiet-hours.ts";

export type EmailSender = (mail: { to: string; subject: string; text: string }) => Promise<void>;
/** What the SMS provider made of a text. Only a transient failure is tried again. */
export type SmsOutcome =
  | { kind: "accepted"; status: string; id?: string | undefined }
  | { kind: "rejected"; detail: string }
  | { kind: "transient"; detail: string };
export type SmsSender = (to: string, text: string) => Promise<SmsOutcome>;
export type PushSubscription = { endpoint: string; keys: { p256dh: string; auth: string } };
export type PushSender = (subscription: PushSubscription, payload: string) => Promise<void>;
/** `waits`: how often this delivery has already been put off for quiet hours. */
export type DeliveryJob = { schoolId: string; noticeId: string; waits?: number };

/** Each outside call gives up after this long, so a slow provider can't hold a job for long. */
export const OUTSIDE_CALL_TIMEOUT_MS = 15_000;

/**
 * A notice's delivery job ID, made from the notice ID: pg-boss skips a job whose ID it already has,
 * so queuing a notice twice (a retry, or `recover` after a crash) runs it once. Each wait for quiet
 * hours to end is a job of its own.
 */
export function deliveryJobId(noticeId: string, waits = 0) {
  const h = createHash("sha256")
    .update(waits ? `${noticeId} ${waits}` : noticeId)
    .digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/**
 * A delivery held by quiet hours looks again at least this often, in minutes: the person may have
 * turned them off, and a clock change can move their end by an hour.
 */
const LOOK_AGAIN = 60;

/** The most notices one `recover` call queues. */
const RECOVER_LIMIT = 1000;

/** Web Push answers 404 or 410 when the browser has dropped the subscription. */
const isGone = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "statusCode" in error &&
  (error.statusCode === 404 || error.statusCode === 410);

export type NewNotice = {
  /** The text in English, for recipients with no language set or no translation below. */
  title: string;
  body: string;
  /** The same notice in other languages; each recipient gets the one for their language (ADR 0011). */
  translations?: Partial<Record<Language, { title: string; body: string; outside?: Outside }>>;
  /** What email and push say instead, when the notice itself would tell a lock screen too much. */
  outside?: Outside;
  /** The app page the email's sign-in link opens; the home page when not set. */
  path?: string;
  /** Goes to every guardian whatever their settings, and by SMS as well (issue 23). */
  emergency?: boolean;
  /** About something today, so its email and push don't wait for quiet hours (issue 759). */
  atOnce?: boolean;
  people?: PersonId[];
  /** The guardians of these students who receive notices (all of them in an emergency). */
  guardiansOf?: PersonId[];
};

type Outside = { title: string; body: string };

export type Notifications = ReturnType<typeof createNotifications>;

const pick = (n: NewNotice, language: Language | null | undefined) => {
  const { title, body, outside } = (language && n.translations?.[language]) || n;
  return { title, body, outsideTitle: outside?.title, outsideBody: outside?.body };
};

/** How many notices the inbox returns. shortcut: older ones aren't reachable; add paging if people need them. */
export const INBOX_LIMIT = 200;

/**
 * SQL: a notice of a message stands only while its recipient may read the conversation (issue 972), and
 * one about a project until it is deleted, or they are off one for only the people on it (issue 842).
 * Its path names the conversation or project; IDs hold nothing that a path escapes.
 */
const stillStands = sql`(${notice.path} is null or not starts_with(${notice.path}, ${THREAD_PATH}) or exists (
  select 1 from ${threadParticipant}
  join ${messageThread} on ${messageThread.id} = ${threadParticipant.threadId}
  where ${threadParticipant.personId} = ${notice.recipientId}
    and ${messageThread.id} = substr(${notice.path}, ${THREAD_PATH.length + 1}::int) and ${inConversation}
)) and (${notice.path} is null or not starts_with(${notice.path}, ${PROJECT_PATH}) or exists (
  select 1 from ${project}
  where ${project.id} = substr(${notice.path}, ${PROJECT_PATH.length + 1}::int)
    and (${project.visibility} <> 'people' or ${project.ownerId} = ${notice.recipientId}
      or ${project.helperIds} @> jsonb_build_array(${notice.recipientId}))
))`;

/** A person's newest notices, newest first. Served as `core.inbox`. */
export async function inbox(db: SchoolDb, personId: PersonId) {
  return db
    .select()
    .from(notice)
    .where(and(eq(notice.recipientId, personId), stillStands))
    .orderBy(desc(notice.createdAt))
    .limit(INBOX_LIMIT);
}

/** Saves one device's subscription; a device that changes hands moves to its new person. */
export async function savePushSubscription(
  db: SchoolDb,
  personId: PersonId,
  sub: PushSubscription,
) {
  await db
    .insert(pushSubscription)
    .values({ endpoint: sub.endpoint, personId, keys: sub.keys })
    .onConflictDoUpdate({
      target: pushSubscription.endpoint,
      set: { personId, keys: sub.keys },
    });
}

/** These students' guardians, with whether each takes notices. */
export async function guardianLinks(db: SchoolDb, students: PersonId[]) {
  if (!students.length) return [];
  const today = await schoolToday(db);
  const student = alias(person, "student");
  return (
    db
      .select({
        studentId: guardianship.studentId,
        id: guardianship.guardianId,
        receivesNotices: guardianship.receivesNotices,
      })
      .from(guardianship)
      .innerJoin(person, eq(person.id, guardianship.guardianId))
      .innerJoin(student, eq(student.id, guardianship.studentId))
      // Nothing through a student who left (issue 925), nor to a guardian who left (issue 537),
      // an emergency included.
      .where(
        and(inArray(guardianship.studentId, students), atSchool(today), atSchool(today, student)),
      )
  );
}

/**
 * Stores one notice per recipient for each of `inputs`, not queued yet, in a few queries however
 * many there are (issue 554). Returns the notice IDs.
 */
export async function storeNotices(
  { schoolId, db }: SchoolConnection,
  inputs: NewNotice[],
): Promise<string[]> {
  const links = await guardianLinks(db, [...new Set(inputs.flatMap((n) => n.guardiansOf ?? []))]);
  // `separateHousehold` needs no filter: every guardian gets their own notice and email, and a
  // notice carries no other guardian's contact details (tested with split-household guardians).
  const sends = inputs.map((input) => ({
    input,
    to: new Set([
      ...(input.people ?? []),
      ...links
        .filter(
          (l) => input.guardiansOf?.includes(l.studentId) && (input.emergency || l.receivesNotices),
        )
        .map((l) => l.id),
    ]),
  }));
  // The last word on who gets a notice (issue 925): whatever a feature listed, nothing is stored
  // for someone who has left.
  const all = [...new Set(sends.flatMap(({ to }) => [...to]))];
  const today = await schoolToday(db);
  const here = new Set(await stillAtSchool(db, all, today));
  const translated = sends.flatMap(({ input, to }) => (input.translations ? [...to] : []));
  const languages = new Map(
    translated.length
      ? (
          await db
            .select({ id: person.id, language: person.language })
            .from(person)
            .where(inArray(person.id, [...new Set(translated)]))
        ).map((p) => [p.id, p.language])
      : [],
  );
  const rows = sends.flatMap(({ input, to }) =>
    [...to]
      .filter((id) => here.has(id))
      .map((recipientId) => ({
        id: crypto.randomUUID(),
        schoolId,
        recipientId,
        ...pick(input, languages.get(recipientId)),
        emergency: input.emergency ?? false,
        atOnce: input.atOnce ?? false,
        path: input.path,
      })),
  );
  await inBatches(rows, (batch) => db.insert(notice).values(batch));
  return rows.map((r) => r.id);
}

export function createNotifications(deps: {
  schoolFor: (schoolId: string) => Promise<SchoolConnection>;
  /** Queues jobs in one insert, each with its `deliveryJobId`, to run after this many seconds. */
  enqueue: (jobs: DeliveryJob[], afterSeconds?: number) => Promise<unknown>;
  email: EmailSender;
  sms?: SmsSender | undefined;
  push?: PushSender | undefined;
  signInLink: (school: SchoolConnection, email: string, path?: string) => Promise<string>;
}) {
  /** Queues stored notices' delivery in one insert, then marks them queued. */
  async function enqueue({ schoolId, db }: SchoolConnection, noticeIds: string[]) {
    if (noticeIds.length === 0) return;
    await deps.enqueue(noticeIds.map((noticeId) => ({ schoolId, noticeId })));
    await db
      .update(notice)
      .set({ queuedAt: sql`now()` })
      .where(inArray(notice.id, noticeIds));
  }

  return {
    store: storeNotices,
    enqueue,

    /** Stores one notice per recipient and queues its delivery. Returns the notice IDs. */
    async send(school: SchoolConnection, input: NewNotice): Promise<string[]> {
      const ids = await storeNotices(school, [input]);
      await enqueue(school, ids);
      return ids;
    },

    /**
     * Queues notices stored over a minute ago and never queued: the process stopped between
     * storing and queuing them, or the queue was down. Returns how many it queued.
     */
    async recover(school: SchoolConnection) {
      const stuck = await school.db
        .select({ id: notice.id })
        .from(notice)
        .where(and(isNull(notice.queuedAt), lt(notice.createdAt, sql`now() - interval '1 minute'`)))
        .limit(RECOVER_LIMIT);
      await enqueue(
        school,
        stuck.map((s) => s.id),
      );
      return stuck.length;
    },

    inbox: (school: SchoolConnection, personId: PersonId) => inbox(school.db, personId),

    async deliveries({ db }: SchoolConnection, noticeId: string) {
      return db.select().from(noticeDelivery).where(eq(noticeDelivery.noticeId, noticeId));
    },

    savePushSubscription: (school: SchoolConnection, personId: PersonId, sub: PushSubscription) =>
      savePushSubscription(school.db, personId, sub),

    /** The job handler. A channel already sent is skipped, so a retry never sends twice. */
    async deliver({ schoolId, noticeId, waits = 0 }: DeliveryJob) {
      const school = await deps.schoolFor(schoolId);
      const { db } = school;
      const at = await schoolNow(db);
      const [row] = await db
        .select({ notice, email: person.email, phone: person.phone, quietHours: quietHoursOf })
        .from(notice)
        .innerJoin(person, eq(person.id, notice.recipientId))
        .innerJoin(schoolRow, eq(schoolRow.id, person.schoolId))
        // Stored before they left, delivered after: not sent (issue 925).
        .where(and(eq(notice.id, noticeId), atSchool(at.slice(0, 10))));
      if (!row) return;
      const { notice: n } = row;
      // Asked at every try, so a retry in the night waits too. The inbox has the notice already.
      const wait = n.emergency || n.atOnce ? 0 : quietMinutes(row.quietHours, at);
      if (wait) {
        await deps.enqueue(
          [{ schoolId, noticeId, waits: waits + 1 }],
          Math.min(wait, LOOK_AGAIN) * 60,
        );
        return;
      }
      // Nor once out of its conversation or project. Asked only for a notice about one: planning it is slow. Each
      // channel asks again right before it sends (issue 789), since the one before it, or the sign-in
      // link, can take long enough for the conversation to close.
      const stands = async () =>
        ![THREAD_PATH, PROJECT_PATH].some((start) => n.path?.startsWith(start)) ||
        (
          await db
            .select({ id: notice.id })
            .from(notice)
            .where(and(eq(notice.id, noticeId), stillStands))
        ).length > 0;
      if (!(await stands())) return;
      const done = new Set(
        (
          await db
            .select({ channel: noticeDelivery.channel })
            .from(noticeDelivery)
            .where(
              and(
                eq(noticeDelivery.noticeId, noticeId),
                or(
                  eq(noticeDelivery.status, "sent"),
                  and(eq(noticeDelivery.channel, "sms"), ne(noticeDelivery.status, "retrying")),
                ),
              ),
            )
        ).map((d) => d.channel),
      );
      const log = (channel: "email" | "push" | "sms", status: string, detail?: string) =>
        db
          .insert(noticeDelivery)
          .values({ id: crypto.randomUUID(), noticeId, channel, status, detail });

      // Each channel fails alone: a down mail server must not stop an emergency text. Failed email
      // and push are logged and the job is thrown back to the queue, which retries only those.
      const failures: unknown[] = [];

      // An SMS goes first in an emergency and is logged whatever the provider says. Only a
      // transient failure (no answer, a timeout, a 429 or 5xx) is retried with the job; a text the
      // provider accepted or refused is never sent again.
      if (n.emergency && row.phone && deps.sms && !done.has("sms") && (await stands())) {
        const outcome = await deps
          .sms(row.phone, `${n.title}: ${n.body}`)
          .catch((error: unknown): SmsOutcome => ({ kind: "transient", detail: String(error) }));
        switch (outcome.kind) {
          case "accepted":
            await log("sms", outcome.status, outcome.id);
            break;
          case "rejected":
            await log("sms", "failed", outcome.detail);
            break;
          case "transient":
            await log("sms", "retrying", outcome.detail);
            failures.push(new Error("The SMS provider didn't take the text yet."));
            break;
          default:
            outcome satisfies never;
        }
      }
      // What a lock screen may show: the notice itself unless it says to send something plainer.
      const out = { title: n.outsideTitle ?? n.title, body: n.outsideBody ?? n.body };
      if (row.email && !done.has("email")) {
        const to = row.email;
        try {
          const link = await deps.signInLink(school, to, n.path ?? undefined);
          if (await stands()) {
            await deps.email({
              to,
              subject: out.title,
              text: `${out.body}\n\nOpen it in the school app: ${link}\n`,
            });
            await log("email", "sent");
          }
        } catch (error) {
          await log("email", "failed", String(error));
          failures.push(error);
        }
      }
      if (deps.push && !done.has("push")) {
        const push = deps.push;
        const devices = await db
          .select()
          .from(pushSubscription)
          .where(eq(pushSubscription.personId, n.recipientId));
        const subs = devices.length && (await stands()) ? devices : [];
        const payload = JSON.stringify({ ...out, noticeId });
        const results = await Promise.allSettled(subs.map((sub) => push(sub, payload)));
        const errors = results.flatMap((r) => (r.status === "rejected" ? [r.reason] : []));
        // The push service says a device unsubscribed: forget it rather than retry it forever.
        const gone = subs.filter((_, i) => {
          const r = results[i];
          return r?.status === "rejected" && isGone(r.reason);
        });
        if (gone.length)
          await db.delete(pushSubscription).where(
            inArray(
              pushSubscription.endpoint,
              gone.map((g) => g.endpoint),
            ),
          );
        const live = errors.filter((e) => !isGone(e));
        // One device that got it counts as sent, so a retry never repeats it on the others.
        if (results.some((r) => r.status === "fulfilled")) await log("push", "sent");
        else if (live.length) {
          await log("push", "failed", String(live[0]));
          failures.push(...live);
        }
      }
      if (failures.length)
        throw new AggregateError(failures, `Notice ${noticeId} not fully delivered.`);
    },
  };
}

/** Email over SMTP, for example `smtps://user:pass@smtp.example.com`. */
export function smtpEmail(url: string, from: string): EmailSender {
  // Settings in the URL win; these only bound a mail server that stops answering.
  const transport = createTransport({
    url,
    connectionTimeout: OUTSIDE_CALL_TIMEOUT_MS,
    greetingTimeout: OUTSIDE_CALL_TIMEOUT_MS,
    socketTimeout: 2 * OUTSIDE_CALL_TIMEOUT_MS,
  });
  return async (mail) => {
    await transport.sendMail({ from, ...mail });
  };
}

/** The school's email when SMTP_URL is set (issue 124). Production refuses to start without it. */
export const configuredEmail: EmailSender | undefined = config.SMTP_URL
  ? smtpEmail(config.SMTP_URL, config.MAIL_FROM ?? "no-reply@localhost")
  : undefined;

/** Web Push with the school's VAPID keys. */
export function webPush(vapid: {
  subject: string;
  publicKey: string;
  privateKey: string;
}): PushSender {
  return async (subscription, payload) => {
    await sendNotification(subscription, payload, {
      vapidDetails: vapid,
      timeout: OUTSIDE_CALL_TIMEOUT_MS,
    });
  };
}

const TwilioReply = z.object({
  sid: z.string().optional(),
  status: z.string().optional(),
  message: z.string().optional(),
});

/** SMS through Twilio's Messages API. */
export function twilioSms(account: { sid: string; token: string; from: string }): SmsSender {
  return async (to, text) => {
    let res: Response;
    try {
      res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${account.sid}/Messages.json`, {
        method: "POST",
        headers: { authorization: `Basic ${btoa(`${account.sid}:${account.token}`)}` },
        body: new URLSearchParams({ To: to, From: account.from, Body: text }),
        signal: AbortSignal.timeout(OUTSIDE_CALL_TIMEOUT_MS),
      });
    } catch (error) {
      return { kind: "transient", detail: String(error) };
    }
    // A proxy or an outage can answer with an HTML page: read what JSON there is, if any.
    const parsed = TwilioReply.safeParse(await res.json().catch(() => undefined));
    const reply = parsed.success ? parsed.data : {};
    if (res.ok) return { kind: "accepted", status: reply.status ?? "queued", id: reply.sid };
    const detail = `Twilio ${res.status}${reply.message ? `: ${reply.message}` : ""}`;
    return res.status === 429 || res.status >= 500
      ? { kind: "transient", detail }
      : { kind: "rejected", detail };
  };
}
