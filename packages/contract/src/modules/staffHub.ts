import * as z from "zod";
import { apiErrors } from "../errors.ts";
import { api } from "../procedure.ts";
import { PersonId, hasRole, type Person } from "../schemas.ts";

/** A staff identity is never inferred from family participation or from a saved chat. */
export const usesStaffHub = (p: Pick<Person, "roles" | "access">) =>
  !hasRole(p, "student") && (hasRole(p, "teacher") || (hasRole(p, "admin") && p.access.length > 0));

export const MAX_FORWARDED_MESSAGES = 20;
const key = z.string().min(1).max(160);
const title = z.string().trim().min(1).max(120);
const reason = z.string().trim().min(3).max(500);
// All comparisons and date cursors use the same sortable UTC form as toISOString().
const instant = z.iso.datetime({ precision: 3 });
const ids = z.array(PersonId);
const body = z.string().trim().max(8000);
const fileKind = z.enum(["image", "video", "voice", "document"]);
const emoji = z.string().max(32).regex(new RegExp("^\\p{RGI_Emoji}$", "v"));
const file = z.object({
  key: z.string().regex(/^[\w-]+\.[a-z0-9]+$/),
  name: z
    .string()
    .trim()
    .min(1)
    .max(180)
    .regex(/^[^\\/\p{Cc}\p{Bidi_Control}]+$/u),
  type: z.string().max(80),
  caption: z.string().trim().max(300),
});
export type HubFile = z.infer<typeof file>;

export const hubPreferences = z.object({
  density: z.enum(["compact", "standard", "comfortable"]),
  available: z.enum(["hidden", "available", "busy", "away"]),
  acceptDirect: z.boolean(),
  typing: z.boolean(),
  previews: z.boolean(),
  mutedChannels: z.array(key).max(500),
  favorites: z.array(emoji).max(12),
  snoozeUntil: instant.nullable(),
  pauseInClass: z.boolean(),
});
export type HubPreferences = z.infer<typeof hubPreferences>;
export const hubDefaults: HubPreferences = {
  density: "standard",
  available: "hidden",
  acceptDirect: true,
  typing: true,
  previews: true,
  mutedChannels: [],
  favorites: ["👍", "❤️", "👏", "😊", "✅"],
  snoozeUntil: null,
  pauseInClass: false,
};
const person = z.object({
  id: PersonId,
  givenName: z.string(),
  familyName: z.string(),
  arabicName: z.string().nullable(),
  title: z.string().nullable(),
  available: hubPreferences.shape.available,
  acceptDirect: z.boolean(),
});
export type HubPerson = z.infer<typeof person>;
const policy = z.object({
  enabled: z.boolean(),
  editMinutes: z.int().min(0).max(525600),
  allowForward: z.boolean(),
  anonymousMinimum: z.int().min(2).max(1000),
  holidays: z.array(z.iso.date()).max(366),
});
export type HubPolicy = z.infer<typeof policy>;
const channelSettings = z.object({
  purpose: z.string().trim().max(280).describe("What the channel is for."),
  history: z
    .enum(["year", "joining", "all", "date"])
    .describe("Rule for how far back members can read."),
  since: z.iso.date().nullable().describe("First readable date for date-based history."),
  start: z.enum(["members", "publishers"]).describe("Who may start topics."),
  reply: z.enum(["members", "publishers"]).describe("Who may reply to topics."),
  archived: z.boolean().describe("Whether the channel is archived."),
  idleDays: z
    .int()
    .min(0)
    .max(3650)
    .describe("Inactive days before a topic counts as resolved, or zero to disable."),
});
export type HubChannelSettings = z.infer<typeof channelSettings>;
/** A member may have joined before a date or school-year cutoff, or after it. */
export function widensHistory(current: HubChannelSettings, next: HubChannelSettings) {
  if (current.history === "all") return false;
  return (
    current.history !== next.history ||
    (next.history === "date" && (next.since ?? "") < (current.since ?? ""))
  );
}
const channel = channelSettings.extend({
  id: key.describe("Channel identifier."),
  name: z.string().describe("Channel display name."),
  kind: z
    .enum(["staff", "group", "managed", "open"])
    .describe("How channel membership is determined."),
  members: ids.describe("Staff members visible to the viewer."),
  joined: z.boolean().describe("Whether the viewer belongs to this channel."),
  canPublish: z.boolean().describe("Whether the viewer is a publisher."),
  canManage: z.boolean().describe("Whether the viewer may manage this channel."),
  canStart: z.boolean().describe("Whether the viewer may start topics."),
  canReply: z.boolean().describe("Whether the viewer may reply."),
  canLeave: z.boolean().describe("Whether the viewer may leave."),
  historyFrom: z
    .string()
    .nullable()
    .describe("Earliest history visible to this viewer, if limited."),
  // Public listings of open channels have no send token or member list.
  audience: key.or(z.literal("")).describe("Audience token for sending, empty on public listings."),
});
export type HubChannel = z.infer<typeof channel>;
const directory = z.object({
  viewerId: PersonId,
  policy,
  preferences: hubPreferences,
  people: z.array(person),
  channels: z.array(channel),
  canCreate: z.boolean(),
  canConfigure: z.boolean(),
  canReview: z.boolean(),
  canRedact: z.boolean(),
  canExport: z.boolean(),
  timeZone: z.string(),
  today: z.iso.date(),
  now: instant,
});
export type HubDirectory = z.infer<typeof directory>;

const poll = z.object({
  question: title,
  mode: z.enum(["one", "many", "yesNoMaybe", "availability"]),
  options: z.array(z.string().trim().min(1).max(100)).min(2).max(20),
  anonymous: z.boolean(),
  changes: z.boolean(),
  suggestions: z.boolean(),
  results: z.enum(["immediate", "voted", "closed", "organiser"]),
  eligible: ids.max(1000),
  closesAt: instant.nullable(),
});
export type HubPoll = z.infer<typeof poll>;
const pollView = poll.omit({ eligible: true }).extend({
  minimum: z.int(),
  mayVote: z.boolean(),
  closed: z.boolean(),
  mine: z.array(z.number()),
  tallies: z.array(z.object({ total: z.int(), voters: ids })).nullable(),
});
const receiptSource = z.object({
  messageId: key.describe("The supporting post in this topic."),
  editedAt: instant
    .nullable()
    .describe("The revision selected by the resolver, null for the original."),
});
const receiptLinks = z
  .array(
    receiptSource.extend({
      excerpt: z.string().describe("A short passage from the still readable revision."),
    }),
  )
  .describe("Supporting posts whose selected revision the reader may still open.");
const quote = z.object({
  messageId: key,
  passage: z.string().trim().min(1).max(1000),
  sourceEditedAt: instant.nullable().optional(),
});
const channelAddress = z.object({ kind: z.literal("channel"), channelId: key });
const directAddress = z.object({ kind: z.literal("direct"), recipients: ids.min(1).max(30) });
const topicAddress = z.object({ kind: z.literal("topic"), topicId: key });
export const hubAddress = z.discriminatedUnion("kind", [
  channelAddress,
  directAddress,
  topicAddress.extend({
    source: quote.omit({ passage: true }).optional(),
    replyClientId: z.uuid().optional(),
  }),
]);
export type HubAddress = z.infer<typeof hubAddress>;
const target = z.discriminatedUnion("kind", [
  channelAddress.extend({ title: z.string().trim().max(120), audience: key }),
  directAddress,
  topicAddress.extend({ audience: key }),
]);
export type HubTarget = z.infer<typeof target>;
export const hubSend = z.object({
  clientId: z.uuid(),
  senderId: PersonId,
  target,
  body,
  files: z.array(file).max(10),
  quote: quote.nullable(),
  mentions: ids.max(100),
  everyone: z.boolean(),
  poll: poll.nullable(),
  silent: z.boolean(),
  scheduledAt: instant.nullable(),
});
export type HubSend = z.infer<typeof hubSend>;

/** Check the proposed instant when scheduling and the actual instant when delivering. */
export function hubScheduleError(at: string | null, ballot: HubPoll | null, now: string) {
  if (at && at <= now) return "invalidTime";
  if (ballot?.closesAt && ballot.closesAt <= (at ?? now)) return "pollDeadline";
  return null;
}
const reaction = z.object({ emoji: z.string(), count: z.int(), mine: z.boolean() });
const message = z.object({
  id: key.describe("Message identifier."),
  clientId: z
    .string()
    .nullable()
    .describe("Identifier the viewer's app gave a message the viewer sent, otherwise null."),
  seq: z.int().describe("Message sequence number."),
  topicId: key.describe("Topic containing this message."),
  authorId: PersonId.describe("Person who wrote the message."),
  body: z.string().describe("Readable message text."),
  sentAt: instant.describe("Time the message was sent."),
  files: z.array(file).describe("Attached files."),
  mentions: ids.describe("Staff mentioned by the author."),
  everyone: z.boolean().describe("Whether the message mentions everyone."),
  quote: quote
    .extend({ authorId: PersonId })
    .nullable()
    .describe("Quoted passage with source when available."),
  forwardedBy: PersonId.nullable().describe("Staff member who forwarded the message."),
  originalId: key.nullable().describe("Original message identifier for a forward."),
  editedAt: instant.nullable().describe("Time of the last edit, if edited."),
  deleted: z.boolean().describe("Whether the message was deleted."),
  reactions: z.array(reaction).describe("Emoji counts and viewer reactions."),
  saved: z.boolean().describe("Whether the viewer saved this message."),
  reminder: instant.nullable().describe("Viewer reminder time, if set."),
  pinned: z.boolean().describe("Whether the message is pinned."),
  poll: pollView.nullable().describe("Poll visible to this viewer, if present."),
  canReact: z.boolean().describe("Whether the viewer may react."),
  canEdit: z.boolean().describe("Whether the viewer may edit."),
  canDelete: z.boolean().describe("Whether the viewer may delete."),
});
export type HubMessage = z.infer<typeof message>;
export const hubResolution = z.object({
  id: z.int().describe("Identifier of a past topic resolution."),
  topicId: key.describe("Topic the decision belongs to."),
  resolvedAt: instant.describe("Time the topic was resolved."),
  resolvedBy: PersonId.nullable().describe("Person who resolved the topic, if recorded."),
  summary: z.string().nullable().describe("Decision summary before reopening, if supplied."),
  reopenedAt: instant.describe("Time the topic was reopened."),
  reopenedBy: PersonId.describe("Person who reopened the topic."),
  receipts: receiptLinks,
});
const topic = z.object({
  id: key.describe("Stable topic identifier."),
  channelId: key.nullable().describe("Containing channel, absent for direct conversations."),
  title: z.string().describe("Topic heading."),
  createdBy: PersonId.describe("Staff member who started the topic."),
  participants: ids.describe(
    "Direct participants or the channel members who can see this topic. Empty when all channel members can see it.",
  ),
  audience: key.describe("Audience token for sending replies."),
  canReply: z.boolean().describe("Whether the viewer may reply."),
  canManage: z.boolean().describe("Whether the viewer may manage this topic."),
  canModerate: z.boolean().describe("Whether the viewer may moderate this topic."),
  resolvedAt: instant.nullable().describe("Time of the current resolution, if resolved."),
  resolvedBy: PersonId.nullable().describe("Person who resolved the topic, if recorded."),
  summary: z.string().nullable().describe("Current decision summary, if supplied."),
  closesAt: instant.nullable().describe("Scheduled closing time, if set."),
  locked: z.boolean().describe("Whether replies are locked."),
  pinned: z.boolean().describe("Whether the topic is pinned for everyone."),
  personalPin: z.boolean().describe("Whether the viewer pinned this topic."),
  following: z.boolean().describe("Whether the viewer follows this topic."),
  muted: z.boolean().describe("Whether the viewer muted this topic."),
  readSeq: z.int().describe("Last message sequence read by the viewer."),
  unread: z.int().describe("Number of unread messages for the viewer."),
  related: z
    .array(z.object({ id: key, title: z.string() }))
    .describe("Linked topics visible to the viewer."),
  latest: message.nullable().describe("Latest visible message, if any."),
});
export { channel as hubChannel, topic as hubTopic, message as hubMessage };
export type HubTopic = z.infer<typeof topic>;
const filter = z.enum([
  "all",
  "unread",
  "direct",
  "mentions",
  "groups",
  "replies",
  "followed",
  "saved",
  "reminders",
  "resolved",
  "pins",
  "recent",
  "alerts",
]);
export const hubFilter = z.object({
  channelId: key.optional(),
  topicId: key.optional(),
  filter: filter.optional(),
  phrase: z.string().trim().max(150).optional(),
  authorId: PersonId.optional(),
  from: z.iso.date().optional(),
  until: z.iso.date().optional(),
  file: fileKind.or(z.literal("any")).or(z.literal("poll")).or(z.literal("link")).optional(),
  before: z.int().positive().optional(),
  beforePinned: z.boolean().optional(),
});
export type HubFilter = z.infer<typeof hubFilter>;
const history = z.object({
  topicId: key.optional(),
  anchor: key.optional(),
  day: z.iso.date().optional(),
  firstUnread: z.boolean().optional(),
  before: z.int().positive().optional(),
  after: z.int().positive().optional(),
});
export type HubHistory = z.infer<typeof history>;
const byTopic = z.object({ topicId: key });
const byMessage = z.object({ messageId: key });
const done = z.object({ ok: z.literal(true) });
const endpoint = api.errors({
  FORBIDDEN: {},
  NOT_FOUND: {},
  BAD_REQUEST: apiErrors.BAD_REQUEST,
  CONFLICT: {},
});
const readEndpoint = endpoint.meta({ reads: true });
const channelChange = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("create"),
    name: title,
    mode: z.enum(["managed", "open"]),
    members: ids.max(1000),
    settings: channelSettings,
  }),
  z.object({
    kind: z.literal("configure"),
    channelId: key,
    settings: channelSettings,
    audience: key,
    discloseHistory: z.boolean(),
  }),
  z.object({
    kind: z.literal("members"),
    channelId: key,
    members: ids.max(1000),
    audience: key,
    discloseHistory: z.boolean(),
  }),
  z.object({ kind: z.literal("join"), channelId: key, join: z.boolean() }),
]);
export type HubChannelChange = z.infer<typeof channelChange>;
const organise = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("resolve"),
    summary: z.string().trim().max(500),
    receipts: z.array(receiptSource).max(10).optional(),
  }),
  z.object({ kind: z.literal("reopen") }),
  z.object({ kind: z.literal("rename"), title }),
  z.object({ kind: z.literal("lock"), locked: z.boolean() }),
  z.object({ kind: z.literal("pin"), pinned: z.boolean() }),
  z.object({ kind: z.literal("closeAt"), closesAt: instant.nullable() }),
  z.object({ kind: z.literal("move"), channelId: key, audience: key }),
  z.object({ kind: z.literal("split"), messageId: key, title }),
  z.object({ kind: z.literal("merge"), into: key }),
  z.object({ kind: z.literal("link"), other: key }),
  z.object({ kind: z.literal("promote"), channelId: key, audience: key, title }),
  z.object({
    kind: z.literal("invite"),
    participants: ids.min(1).max(30),
    audience: key,
    discloseHistory: z.literal(true),
  }),
]);
export type HubOrganise = z.infer<typeof organise>;
const action = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("react"), emoji, active: z.boolean() }),
  z.object({ kind: z.literal("save"), saved: z.boolean() }),
  z.object({ kind: z.literal("remind"), at: instant.nullable() }),
  z.object({ kind: z.literal("pin"), pinned: z.boolean() }),
  z.object({ kind: z.literal("edit"), body: body.min(1), editedAt: instant.nullable() }),
  z.object({ kind: z.literal("delete"), reason }),
  z.object({ kind: z.literal("report"), reason }),
  z.object({ kind: z.literal("vote"), choices: z.array(z.int().nonnegative()).max(20) }),
  z.object({ kind: z.literal("suggest"), option: z.string().trim().min(1).max(100) }),
  z.object({ kind: z.literal("closePoll"), closed: z.boolean(), closesAt: instant.nullable() }),
]);
export type HubAction = z.infer<typeof action>;
const state = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("read"), through: z.int().positive() }),
  z.object({ kind: z.literal("unread") }),
  // "No reply needed" up to this message; an earlier number undoes it.
  z.object({ kind: z.literal("noReply"), through: z.int().nonnegative() }),
  z.object({ kind: z.literal("pin"), active: z.boolean() }),
  z.object({ kind: z.literal("follow"), active: z.boolean() }),
  z.object({ kind: z.literal("mute"), active: z.boolean() }),
  z.object({ kind: z.literal("typing"), active: z.boolean() }),
]);
export type HubStateChange = z.infer<typeof state>;
const page = z.object({ more: z.boolean() });
const timed = z.object({ refreshAfter: z.int().positive().nullable() });
const receipt = z.object({
  topicId: key.nullable(),
  messageId: key.nullable(),
  scheduled: z.boolean(),
});
const scheduleCursor = z.object({ at: instant, clientId: z.uuid() });
const report = z.object({
  id: key,
  messageId: key,
  reportedAt: instant,
  held: z.boolean(),
  reviewed: z.boolean(),
});
const oversight = z.object({
  messageId: key,
  reportId: key.optional(),
  reason,
  purpose: z.enum(["review", "export"]),
});

/** Reads use POST for search and private cursors so URLs and access logs carry no search text. */
export const staffHubProcedures = {
  directory: endpoint.route({ method: "GET", path: "/staff-hub/directory" }).output(directory),
  policy: endpoint.route({ method: "POST", path: "/staff-hub/policy" }).input(policy).output(done),
  preferences: endpoint
    .route({ method: "POST", path: "/staff-hub/preferences" })
    .input(hubPreferences)
    .output(done),
  channel: endpoint
    .route({ method: "POST", path: "/staff-hub/channel" })
    .input(channelChange)
    .output(z.object({ id: key })),
  inbox: readEndpoint
    .route({ method: "POST", path: "/staff-hub/inbox" })
    .input(hubFilter)
    .output(page.extend({ ...timed.shape, topics: z.array(topic) })),
  front: readEndpoint.route({ method: "GET", path: "/staff-hub/front" }).output(
    z.object({
      items: z
        .array(
          z.object({
            topicId: key,
            messageId: key,
            seq: z.int(),
            authorId: PersonId,
            sentAt: instant,
            doneSeq: z.int().describe("Where to set No reply needed back to, to undo it."),
            channelId: key.nullable(),
            title: z.string(),
            participants: ids,
            kind: z.enum(["mention", "direct", "reply"]),
            excerpt: z.string(),
          }),
        )
        .describe("Conversations that need the viewer, newest first."),
      channels: z
        .array(z.object({ channelId: key, unread: z.int() }))
        .describe("Unread messages in each channel the viewer has not muted."),
    }),
  ),
  activity: readEndpoint
    .route({ method: "POST", path: "/staff-hub/activity" })
    .input(hubFilter)
    .output(
      page.extend({
        ...timed.shape,
        items: z.array(
          z.object({
            message,
            channelId: key.nullable(),
            title: z.string(),
            decision: z.string().nullable(),
            participants: ids,
            audience: key,
            canReply: z.boolean(),
          }),
        ),
      }),
    ),
  history: readEndpoint
    .route({ method: "POST", path: "/staff-hub/history" })
    .input(history)
    .output(
      timed.extend({
        topic,
        moveAudiences: z.array(z.string()),
        receipts: receiptLinks,
        messages: z.array(message),
        older: z.boolean(),
        newer: z.boolean(),
        typing: ids,
        focus: z.int().nullable(),
      }),
    ),
  resolutions: readEndpoint
    .route({ method: "POST", path: "/staff-hub/resolutions" })
    .input(byTopic.extend({ before: z.int().positive().optional() }))
    .output(
      page.extend({
        items: z.array(hubResolution),
      }),
    ),
  send: endpoint.route({ method: "POST", path: "/staff-hub/send" }).input(hubSend).output(receipt),
  organise: endpoint
    .route({ method: "POST", path: "/staff-hub/organise" })
    .input(byTopic.extend({ action: organise }))
    .output(byTopic),
  state: endpoint
    .route({ method: "POST", path: "/staff-hub/state" })
    .input(byTopic.extend({ action: state }))
    .output(done),
  act: endpoint
    .route({ method: "POST", path: "/staff-hub/act" })
    .input(byMessage.extend({ action }))
    .output(done),
  forward: endpoint
    .route({ method: "POST", path: "/staff-hub/forward" })
    .input(
      z.object({
        messageIds: z.array(key).min(1).max(MAX_FORWARDED_MESSAGES),
        topicId: key,
        audience: key,
        clientId: z.uuid(),
      }),
    )
    .output(done),
  destinations: readEndpoint
    .route({ method: "POST", path: "/staff-hub/destinations" })
    .input(z.object({ addresses: z.array(hubAddress).min(1).max(250) }))
    .output(
      z.array(
        z.object({
          index: z.int(),
          title: z.string(),
          participants: ids,
          channelId: key.nullable(),
          quoteChanged: z.boolean().optional(),
          replySent: z.boolean().optional(),
          mergedInto: key.optional(),
        }),
      ),
    ),
  scheduled: endpoint
    .route({ method: "GET", path: "/staff-hub/scheduled" })
    .input(z.object({ after: scheduleCursor.optional() }).optional())
    .output(
      z.object({
        items: z.array(
          z.discriminatedUnion("kind", [
            z.object({
              kind: z.literal("scheduled"),
              send: hubSend,
              failed: z.boolean(),
              title: z.string(),
            }),
            z.object({ kind: z.literal("unavailable"), clientId: z.uuid() }),
          ]),
        ),
        next: scheduleCursor.nullable(),
      }),
    ),
  reschedule: endpoint
    .route({ method: "POST", path: "/staff-hub/reschedule" })
    .input(z.object({ clientId: z.uuid(), at: instant.nullable(), body }))
    .output(done),
  reports: endpoint
    .route({ method: "GET", path: "/staff-hub/reports" })
    .input(
      z
        .object({ before: report.pick({ id: true, reportedAt: true, reviewed: true }).optional() })
        .optional(),
    )
    .output(z.object({ items: z.array(report), more: z.boolean() })),
  inspect: readEndpoint
    .route({ method: "POST", path: "/staff-hub/inspect" })
    .input(oversight)
    .output(
      z.object({
        body: z.string(),
        concern: z.string().nullable(),
        files: z.array(file.omit({ key: true })),
        poll: z.object({ question: z.string(), options: z.array(z.string()) }).nullable(),
        reactions: z.array(z.object({ personId: PersonId, emoji: z.string() })),
        revisions: z.array(z.object({ body: z.string(), at: instant })),
        authorId: PersonId,
        sentAt: instant,
        held: z.boolean(),
      }),
    ),
  review: endpoint
    .route({ method: "POST", path: "/staff-hub/review" })
    .input(
      z.object({
        reportId: key,
        reason,
        decision: z.enum(["dismiss", "redact", "hold", "release"]),
      }),
    )
    .output(done),
  pulse: readEndpoint
    .route({ method: "POST", path: "/staff-hub/pulse" })
    .input(z.object({ after: z.string().max(80), wait: z.boolean(), watch: key.optional() }))
    .output(
      z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("idle"), version: z.string(), typing: z.boolean() }),
        z.object({
          kind: z.literal("updated"),
          version: z.string(),
          enabled: z.boolean(),
          unread: z.int(),
          alerts: z.int(),
          reminders: z.int(),
          latest: z
            .object({
              seq: z.int(),
              messageId: key,
              topicId: key,
              kind: z.enum(["mention", "group", "reply", "direct", "follow"]),
            })
            .nullable(),
          reminder: z.object({ at: instant, messageId: key, topicId: key }).nullable(),
        }),
      ]),
    ),
};
