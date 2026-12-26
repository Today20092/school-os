import { hubPlain, hubTitle } from "@school-os/contract/staff-text";
import {
  hubDefaults,
  hubScheduleError,
  hubSend,
  type HubPoll,
  type HubSend,
  type PersonId,
} from "@school-os/contract";
import { and, eq, gt, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { type SignedIn } from "../access.ts";
import { wallTimeIn } from "../clock.ts";
import { schoolSchema as t, type SchoolDb } from "../db/index.ts";
import { quietHoursOf, quietMinutes } from "../quiet-hours.ts";
import {
  type HubDirectory,
  audience,
  channelOf,
  conflict,
  currentTopicId,
  deny,
  digest,
  invalid,
  missing,
  stamp,
  topicFor,
  type TopicRow,
  type MessageRow,
} from "./access.ts";
import { changed, changedChannel } from "./live.ts";
import { typing } from "./typing.ts";

const { hubMessage: m, hubTopic: h, hubState: s, hubUpload: u, hubScheduled: q } = t;
export function directMembers(d: HubDirectory, recipients: PersonId[]) {
  const participants = [...new Set([d.viewerId, ...recipients])].toSorted();
  if (participants.length < 2 || participants.length > 31) invalid();
  if (!participants.every((id) => d.people.some((p) => p.id === id && p.acceptDirect))) deny();
  return participants;
}
function checkPoll(poll: HubPoll, participants: PersonId[], d: HubDirectory) {
  const eligible = poll.eligible.length ? [...new Set(poll.eligible)] : participants;
  if (eligible.some((id) => !participants.includes(id))) deny();
  if (
    new Set(poll.options.map((x) => x.toLowerCase())).size !== poll.options.length ||
    (poll.mode === "yesNoMaybe" && poll.options.length !== 3) ||
    (poll.anonymous && eligible.length < d.policy.anonymousMinimum)
  )
    invalid();
  return {
    ...poll,
    eligible,
    minimum: d.policy.anonymousMinimum,
    suggestions: !poll.anonymous && poll.suggestions,
    results: poll.anonymous ? ("closed" as const) : poll.results,
  };
}
async function verifyFiles(db: SchoolDb, d: HubDirectory, input: HubSend) {
  if (!input.files.length) return;
  const files = await db
    .select()
    .from(u)
    .where(
      and(
        inArray(
          u.key,
          input.files.map((f) => f.key),
        ),
        eq(u.personId, d.viewerId),
        isNull(u.messageId),
        isNull(u.expiredAt),
      ),
    )
    .for("update");
  if (
    files.length !== input.files.length ||
    input.files.some((f) => !files.some((x) => x.key === f.key && x.type === f.type))
  )
    invalid({ reason: "attachmentUnavailable" });
}
async function validate(db: SchoolDb, d: HubDirectory, input: HubSend, delivering = false) {
  const target = input.target;
  if (hubScheduleError(delivering ? null : input.scheduledAt, input.poll, stamp())) invalid();
  if (!input.body && !input.files.length && !input.poll) invalid();
  const topic =
    target.kind === "topic"
      ? await topicFor(db, d, currentTopicId(target.topicId), "no key update")
      : null;
  // Reject a stale quotation before offering local recovery of a merged reply.
  // The queue must clear any copy that still holds a withdrawn passage.
  let quoted: PersonId | undefined;
  if (input.quote) {
    if (!topic) invalid();
    const [source] = await db
      .select({ author: m.authorId, body: m.body, editedAt: m.editedAt })
      .from(m)
      .where(and(eq(m.id, input.quote.messageId), eq(m.topicId, topic.id), eq(m.deleted, false)));
    if (
      !source ||
      (input.quote.sourceEditedAt !== undefined &&
        source.editedAt !== input.quote.sourceEditedAt) ||
      !hubPlain(source.body).includes(input.quote.passage)
    )
      missing();
    quoted = source.author;
  }
  // An old link can still be readable. A queued or scheduled send must never
  // silently follow it, even if the two topics still have the same readers.
  if (topic && target.kind === "topic" && topic.id !== target.topicId)
    invalid({ reason: "topicMerged" });
  const rights = topic ? audience(d, topic) : null;
  const channel = target.kind === "channel" ? channelOf(d, target.channelId) : rights?.channel;
  if (
    (target.kind === "channel" && !channel?.canStart) ||
    (target.kind === "topic" && !rights?.canReply)
  )
    deny();
  const participants =
    target.kind === "direct"
      ? directMembers(d, target.recipients)
      : (rights?.participants ?? channel?.members ?? missing());
  if (target.kind !== "direct" && target.audience !== (rights?.token ?? channel?.audience))
    conflict();
  if (input.everyone && !channel?.canPublish) deny();
  if (input.mentions.some((id) => !participants.includes(id))) deny();
  const poll = input.poll ? checkPoll(input.poll, participants, d) : null;
  await verifyFiles(db, d, input);
  return { topic, channel, participants, poll, quoted };
}

async function destination(
  c: SignedIn,
  input: HubSend,
  checked: Awaited<ReturnType<typeof validate>>,
  messageId: string,
) {
  if (checked.topic) return checked.topic;
  const { target } = input;
  const at = stamp();
  const direct = target.kind === "direct";
  const title =
    target.kind === "channel"
      ? target.title || hubTitle(input.body || input.poll?.question || input.files[0]?.name || "")
      : "";
  if (!direct && !title) invalid();
  const directKey = direct ? digest(checked.participants) : null;
  const [inserted] = await c.db
    .insert(h)
    .values({
      id: crypto.randomUUID(),
      schoolId: c.schoolId,
      title,
      titleSource: target.kind === "channel" && !target.title ? messageId : null,
      createdAt: at,
      lastAt: at,
      createdBy: c.viewer.id,
      channelId: checked.channel?.id ?? null,
      participants: direct ? checked.participants : [],
      directKey,
    })
    .onConflictDoNothing({ target: h.directKey })
    .returning();
  if (inserted) return inserted;
  if (!directKey) conflict();
  // Two colleagues can start the same direct chat concurrently. Serialize both sends on its row.
  // The same lock as a reply takes: see topicFor.
  const [existing] = await c.db
    .select()
    .from(h)
    .where(eq(h.directKey, directKey))
    .for("no key update");
  return existing ?? missing();
}

export async function readThrough(db: SchoolDb, topicId: string, personId: PersonId, seq: number) {
  await db
    .insert(s)
    .values({ topicId, personId, readSeq: seq })
    .onConflictDoUpdate({
      target: [s.personId, s.topicId],
      set: { readSeq: sql`greatest(${s.readSeq},${seq})` },
    });
}

/** Quiet hours use the school's civil clock. A pause suppresses alerts, never the actual message. */
async function alertMembers(
  c: SignedIn,
  d: HubDirectory,
  topic: TopicRow,
  row: MessageRow,
  participants: PersonId[],
  quoted: PersonId | undefined,
  fresh: boolean,
) {
  const { db, today } = c;
  const p = t.hubProfile;
  if (d.policy.holidays.includes(today)) return;
  // Ordinary channel posts notify followers only. Do not load every colleague's
  // preferences, timetable or even topic state unless they are a candidate for an alert.
  const routine = !!topic.channelId && !row.everyone && !quoted && row.mentions.length === 0;
  // A new topic has no one's state yet but the sender's.
  const states = fresh
    ? []
    : await db
        .select()
        .from(s)
        .where(
          and(
            eq(s.topicId, topic.id),
            routine
              ? eq(s.following, true)
              : topic.channelId && !row.everyone
                ? sql`(${s.following} or ${s.personId} = any(${sql.param([...row.mentions, ...(quoted ? [quoted] : [])])}::text[]))`
                : undefined,
          ),
        );
  if (routine && !states.length) return;
  const statesById = new Map(states.map((state) => [state.personId, state]));
  const mentioned = new Set(row.mentions);
  const people = participants.filter(
    (id) =>
      id !== d.viewerId &&
      (!topic.channelId ||
        row.everyone ||
        id === quoted ||
        mentioned.has(id) ||
        statesById.get(id)?.following),
  );
  if (!people.length) return;
  const prefs = await db
    .select({ personId: t.person.id, preferences: p.preferences, quietHours: quietHoursOf })
    .from(t.person)
    .innerJoin(t.school, eq(t.school.id, t.person.schoolId))
    .leftJoin(p, eq(p.personId, t.person.id))
    .where(sql`${t.person.id} = any(${sql.param(people)}::text[])`);
  const profiles = new Map(prefs.map((profile) => [profile.personId, profile.preferences]));
  const at = wallTimeIn(d.timeZone);
  const quiet = new Set(
    prefs.filter((x) => quietMinutes(x.quietHours, at) > 0).map((x) => x.personId),
  );
  const time = at.slice(11, 16);
  const minutes = Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
  const day = new Date(today).getUTCDay() || 7;
  const teaching = people.filter((id) => profiles.get(id)?.pauseInClass);
  const sm = t.sectionMember;
  const section = t.section;
  const inClass = new Set(
    teaching.length
      ? (
          await db
            .select({ id: sm.personId })
            .from(sm)
            .innerJoin(section, eq(sm.sectionId, section.id))
            .where(
              and(
                inArray(sm.personId, teaching),
                eq(sm.kind, "teacher"),
                or(isNull(sm.startsOn), lte(sm.startsOn, today)),
                or(isNull(sm.endsOn), gte(sm.endsOn, today)),
                lte(section.startsAt, minutes),
                gt(section.endsAt, minutes),
                sql`${day}=any(${section.days})`,
              ),
            )
        ).map((v) => v.id)
      : [],
  );
  const alerts: (typeof t.hubAlert.$inferInsert)[] = [];
  for (const personId of people) {
    const state = statesById.get(personId);
    const preferences = profiles.get(personId) ?? hubDefaults;
    const { snoozeUntil } = preferences;
    if (
      state?.muted ||
      quiet.has(personId) ||
      (snoozeUntil && snoozeUntil > stamp()) ||
      inClass.has(personId) ||
      (topic.channelId && preferences.mutedChannels.includes(topic.channelId) && !state?.following)
    )
      continue;
    const kind = mentioned.has(personId)
      ? "mention"
      : quoted === personId
        ? "reply"
        : row.everyone
          ? "group"
          : !topic.channelId
            ? "direct"
            : state?.following
              ? "follow"
              : null;
    if (kind) alerts.push({ personId, messageId: row.id, kind });
  }
  if (alerts.length) await db.insert(t.hubAlert).values(alerts);
}

export async function send(c: SignedIn, d: HubDirectory, input: HubSend, delivering = false) {
  const { db } = c;
  const { senderId, clientId } = input;
  if (senderId !== d.viewerId) deny();
  // Lock the replay key before any side effects, including creation of a new topic.
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${senderId + clientId}, 0))`);
  // A delivery is the queued copy itself, so it looks for a sent message only.
  const [replay] = await db
    .select({
      saved: sql<{
        id: string;
        topicId: string;
      } | null>`(select json_build_object('id', ${m.id}, 'topicId', ${m.topicId})
        from ${m} where ${m.senderId}=${senderId} and ${m.clientId}=${clientId})`,
      queued: delivering
        ? sql<null>`null`
        : sql<{ send: HubSend | null } | null>`(select json_build_object('send', ${q.send})
        from ${q} where ${q.personId}=${senderId} and ${q.clientId}=${clientId})`,
    })
    .from(t.school);
  const id = digest(hubSend.parse(input));
  const saved = replay?.saved;
  if (saved) {
    if (saved.id !== id) conflict();
    await topicFor(db, d, saved.topicId);
    return { topicId: saved.topicId, messageId: saved.id, scheduled: false };
  }
  const queued = replay?.queued;
  if (queued) {
    if (!queued.send || digest(hubSend.parse(queued.send)) !== id) conflict();
    await validate(db, d, input);
    return { topicId: null, messageId: null, scheduled: true };
  }
  const checked = await validate(db, d, input, delivering);
  if (input.scheduledAt && !delivering) {
    await db.insert(q).values({ personId: senderId, clientId, at: input.scheduledAt, send: input });
    await changed(c, [d.viewerId], { scope: "personal", actorId: d.viewerId });
    return { topicId: null, messageId: null, scheduled: true };
  }
  const topic = await destination(c, input, checked, id);
  // Inserted just now, or found already in use by a concurrent first message.
  const fresh = !checked.topic && topic.lastSeq === 0;
  if (input.target.kind !== "channel" && !audience(d, topic).canReply) deny();
  const sentAt = stamp();
  const [row] = await db
    .insert(m)
    .values({
      id,
      topicId: topic.id,
      senderId,
      clientId,
      authorId: senderId,
      body: input.body,
      sentAt,
      files: input.files,
      quote: input.quote,
      mentions: [...new Set(input.mentions)],
      everyone: input.everyone,
      poll: checked.poll,
    })
    .returning();
  if (!row) conflict();
  if (input.files.length)
    await db
      .update(u)
      .set({ messageId: id })
      .where(
        inArray(
          u.key,
          input.files.map((f) => f.key),
        ),
      );
  // A new message is never removed or forwarded, so its sender answers unread checks.
  await db
    .update(h)
    .set({ lastAt: sentAt, lastSeq: row.seq, lastSenderId: senderId })
    .where(eq(h.id, topic.id));
  await readThrough(db, topic.id, senderId, row.seq);
  typing(c.schoolId, topic.id, senderId, false);
  if (!input.silent)
    await alertMembers(c, d, topic, row, checked.participants, checked.quoted, fresh);
  const meta = {
    scope: "topic" as const,
    topicId: topic.id,
    structural: fresh,
    actorId: senderId,
  };
  const stopTyping: [string, PersonId] = [topic.id, senderId];
  if (topic.channelId)
    await changedChannel(c, topic.channelId, checked.participants, meta, stopTyping);
  else await changed(c, checked.participants, meta, stopTyping);
  return { topicId: topic.id, messageId: id, scheduled: false };
}

export async function reschedule(
  c: SignedIn,
  d: HubDirectory,
  input: { clientId: string; at: string | null; body: string },
) {
  const { db } = c;
  const where = and(eq(q.personId, d.viewerId), eq(q.clientId, input.clientId));
  const [item] = await db.select().from(q).where(where).for("update");
  if (!item?.send) missing();
  const updated = input.at ? { ...item.send, body: input.body, scheduledAt: input.at } : null;
  if (updated) await validate(db, d, updated);
  await db
    .update(q)
    .set({ at: input.at ?? item.at, send: updated, failed: false })
    .where(where);
  await changed(c, [d.viewerId], { scope: "personal", actorId: d.viewerId });
  return { ok: true } as const;
}
