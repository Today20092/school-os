import type { Person } from "@workspace/contract"

// shortcut: the sync plan lives with the fake server until the real server exists (#6); it becomes the zulip module (#28) then, with the API calls behind an adapter.

/** What Zulip's `GET /api/v1/users` returns, reduced to what the plan needs. */
export type ZulipUser = {
  user_id: number
  email: string
  full_name: string
  is_active: boolean
}

/** A staff group mapped to a channel by the principal, e.g. "Teachers" → #teachers. */
export type ChannelMapping = { channel: string; memberIds: string[] }

export type ZulipPlan = {
  create: { email: string; full_name: string }[]
  reactivate: { user_id: number; email: string }[]
  deactivate: { user_id: number; email: string }[]
  createChannels: { name: string; subscribers: string[] }[]
  subscribe: { channel: string; emails: string[] }[]
  unsubscribe: { channel: string; emails: string[] }[]
  /** People who can't be synced until someone fixes their record. */
  problems: { personId: string; reason: "noEmail" | "sharedEmail" }[]
}

const norm = (email: string) => email.trim().toLowerCase()

/**
 * The full re-sync plan (#28): shown to the principal first, then applied as is.
 * Only staff go to Zulip. A Zulip account school-os didn't create or match by
 * email is never changed, and no channel is ever deleted.
 */
export function planZulipSync({
  people,
  zulipUsers,
  managedEmails,
  mappings,
  channels,
}: {
  people: Person[]
  zulipUsers: ZulipUser[]
  /** Emails of Zulip accounts school-os created or matched earlier. */
  managedEmails: string[]
  mappings: ChannelMapping[]
  /** Existing channels and their subscribers' emails. */
  channels: { name: string; subscribers: string[] }[]
}): ZulipPlan {
  const plan: ZulipPlan = {
    create: [],
    reactivate: [],
    deactivate: [],
    createChannels: [],
    subscribe: [],
    unsubscribe: [],
    problems: [],
  }
  const staff = people.filter((p) => p.role === "teacher" || p.role === "admin")
  const counts = new Map<string, number>()
  for (const p of staff)
    if (p.email) counts.set(norm(p.email), (counts.get(norm(p.email)) ?? 0) + 1)
  const syncable = new Map<string, Person>()
  for (const p of staff) {
    if (!p.email) plan.problems.push({ personId: p.id, reason: "noEmail" })
    else if (counts.get(norm(p.email))! > 1)
      plan.problems.push({ personId: p.id, reason: "sharedEmail" })
    else syncable.set(norm(p.email), p)
  }

  const byEmail = new Map(zulipUsers.map((u) => [norm(u.email), u]))
  const managed = new Set(managedEmails.map(norm))
  for (const [email, p] of syncable) {
    const existing = byEmail.get(email)
    if (!existing)
      plan.create.push({ email, full_name: `${p.givenName} ${p.familyName}` })
    else if (!existing.is_active)
      plan.reactivate.push({ user_id: existing.user_id, email })
  }
  // Only accounts school-os manages can be closed; someone who left is no longer in staff.
  for (const u of zulipUsers) {
    const email = norm(u.email)
    if (u.is_active && managed.has(email) && !syncable.has(email))
      plan.deactivate.push({ user_id: u.user_id, email })
  }

  const emailOf = (id: string) => {
    const p = staff.find((s) => s.id === id)
    return p?.email && syncable.has(norm(p.email)) ? norm(p.email) : undefined
  }
  for (const m of mappings) {
    const want = new Set(
      m.memberIds.map(emailOf).filter((e): e is string => !!e)
    )
    const existing = channels.find((c) => c.name === m.channel)
    if (!existing) {
      plan.createChannels.push({
        name: m.channel,
        subscribers: [...want].sort(),
      })
      continue
    }
    const have = new Set(existing.subscribers.map(norm))
    const add = [...want].filter((e) => !have.has(e)).sort()
    // Remove only people school-os manages; anyone added by hand in Zulip stays.
    const remove = [...have]
      .filter((e) => !want.has(e) && managed.has(e))
      .sort()
    if (add.length) plan.subscribe.push({ channel: m.channel, emails: add })
    if (remove.length)
      plan.unsubscribe.push({ channel: m.channel, emails: remove })
  }
  return plan
}

/**
 * The morning attendance post for a staff channel: counts per grade and a link
 * back, never names (counts-only is the proposed default in #28).
 */
export function attendanceSummary(
  date: string,
  rows: {
    gradeLevel: number
    absent: number
    tardy: number
    unexplained: number
  }[],
  link: string
) {
  const grade = (g: number) => (g === 0 ? "K" : `Grade ${g}`)
  const lines = rows
    .filter((r) => r.absent + r.tardy > 0)
    .sort((a, b) => a.gradeLevel - b.gradeLevel)
    .map(
      (r) =>
        `| ${grade(r.gradeLevel)} | ${r.absent} | ${r.tardy} | ${r.unexplained} |`
    )
  if (!lines.length)
    return `**Attendance ${date}:** everyone is in. [Details](${link})`
  return [
    `**Attendance ${date}**`,
    "| Grade | Absent | Late | No reason yet |",
    "| --- | --- | --- | --- |",
    ...lines,
    `[Open the office list](${link})`,
  ].join("\n")
}
