import * as z from "zod";
import { apiErrors } from "../errors.ts";
import { api } from "../procedure.ts";
import { Id } from "../record.ts";
import { PersonId } from "../schemas.ts";

/** Who a school lets order lunch (issue 487); the school decides, families and staff by default. */
export const LunchOrderer = z.enum(["families", "staff"]);

/** School-local wall time to the minute, "2026-12-11T12:00", as a time field gives it. */
const WallTime = z.iso.datetime({ local: true, precision: -1 });
/** A time on the school's clock, "08:30". */
const ClockTime = z.iso.time({ precision: -1 });

/** Each day's meals close by themselves: that morning, or the day before. */
const DayClosing = z.object({
  kind: z.literal("day"),
  day: z.enum(["same", "before"]),
  time: ClockTime,
});

/**
 * When ordering closes in a new week (issue 831): once, at a weekday (1 Monday to 7 Sunday) and time
 * in the seven days before the week starts, or day by day.
 */
export const LunchClosing = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("week"),
    weekday: z.number().int().min(1).max(7),
    time: ClockTime,
  }),
  DayClosing,
]);

export const LunchSettings = z.object({
  /** Families and staff order from the menu, or everyone only reads it. */
  way: z.enum(["orderAhead", "menuOnly"]),
  closing: LunchClosing,
  orderers: z.array(LunchOrderer),
});

/** One meal on one day of a week's menu. Prices are in cents. */
export const LunchOption = z.object({
  id: Id,
  date: z.iso.date(),
  name: z.string().trim().min(1).max(80),
  /** Who makes it, so the office knows what to order from whom; a school can use several. */
  caterer: z.string().trim().max(80),
  priceCents: z.number().int().min(0).max(100_000),
});

/** A week's menu: seven days from `startsOn`. */
export const LunchWeek = z.object({
  startsOn: z.iso.date(),
  /** When the whole week closes for orders, or how each of its days does. */
  deadline: z.union([WallTime, DayClosing]),
  /** The office reopened ordering until this time for people who forgot. */
  reopenUntil: WallTime.optional(),
  options: z.array(LunchOption),
  /** The days with meals whose orders can be placed or changed now. */
  openDays: z.array(z.iso.date()),
  /** Only for people who manage lunch. Saving takes the one opened; `""` for a week not there yet. */
  version: z.string().optional(),
});

export const SaveLunchWeek = LunchWeek.omit({ openDays: true, options: true }).extend({
  /** Options without an `id` are new. Leaving one out removes it, unless someone ordered it. */
  options: z.array(LunchOption.partial({ id: true })).max(100),
});

/** One person's lunch on one day. */
export const LunchOrder = z.object({ personId: PersonId, date: z.iso.date(), optionId: Id });

/** Someone the viewer orders for: themself as staff, or their child. */
export const LunchEater = z.object({
  personId: PersonId,
  name: z.string(),
  /** A child who is leaving: no lunch is ordered after this day. */
  lastDay: z.iso.date().optional(),
});

/** An order with who it's for, for the office's totals and hand-out lists. */
export const LunchListRow = LunchOrder.extend({
  name: z.string(),
  /** The meal and its caterer as saved now, so a list never leans on an older menu copy. */
  meal: z.string(),
  caterer: z.string(),
  /** The school's Arabic spelling, when it has one (ADR 0011). */
  arabicName: z.string().optional(),
  /** Absent for staff. */
  gradeLevel: z.number().int().optional(),
});

export type LunchOrderer = z.infer<typeof LunchOrderer>;
export type LunchClosing = z.infer<typeof LunchClosing>;
export type LunchSettings = z.infer<typeof LunchSettings>;
export type LunchOption = z.infer<typeof LunchOption>;
export type LunchWeek = z.infer<typeof LunchWeek>;
export type SaveLunchWeek = z.infer<typeof SaveLunchWeek>;
export type LunchOrder = z.infer<typeof LunchOrder>;
export type LunchEater = z.infer<typeof LunchEater>;
export type LunchListRow = z.infer<typeof LunchListRow>;

/** The usual closing of each kind: Friday noon for a caterer, that morning for a school kitchen. */
export const USUAL_LUNCH_CLOSING = {
  week: { kind: "week", weekday: 5, time: "12:00" },
  day: { kind: "day", day: "same", time: "08:30" },
} as const satisfies { [K in LunchClosing["kind"]]: Extract<LunchClosing, { kind: K }> };

const daysBefore = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);

/** The closing a new week starts with, by the school's rule. */
export function lunchDeadline(rule: LunchClosing, startsOn: string): LunchWeek["deadline"] {
  if (rule.kind === "day") return rule;
  const first = new Date(`${startsOn}T00:00:00Z`).getUTCDay();
  return `${daysBefore(startsOn, (first - rule.weekday + 7) % 7 || 7)}T${rule.time}`;
}

/** When orders for `date` close, by its week's closing or the later late-order time. */
export function lunchClosesAt(
  { deadline, reopenUntil }: Pick<LunchWeek, "deadline" | "reopenUntil">,
  date: string,
) {
  const usual =
    typeof deadline === "string"
      ? deadline
      : `${deadline.day === "same" ? date : daysBefore(date, 1)}T${deadline.time}`;
  return reopenUntil && usual < reopenUntil ? reopenUntil : usual;
}

/** The settings, and how many lunches are ordered for today or later. */
const LunchSettingsView = LunchSettings.extend({ futureOrders: z.number().int() });

export const lunchProcedures = {
  menus: api
    .route({
      method: "GET",
      path: "/lunch",
      summary:
        "Menus for weeks that haven't ended, who the viewer may order for, and their orders in those weeks. Where the school only shows a menu, nobody orders",
    })
    .output(
      z.object({
        way: LunchSettings.shape.way,
        weeks: z.array(LunchWeek),
        orderFor: z.array(LunchEater),
        orders: z.array(LunchOrder),
      }),
    ),
  order: api
    .route({
      method: "PUT",
      path: "/lunch/orders",
      summary:
        "Order one option for one person and day, or clear it with null. Only for themself as staff or their own child, while the day is open (CONFLICT once closed). FORBIDDEN where the school only shows a menu",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {}, CONFLICT: {} })
    .input(z.object({ personId: PersonId, date: z.iso.date(), optionId: Id.nullable() }))
    .output(z.object({ ok: z.boolean() })),
  saveWeek: api
    .route({
      method: "PUT",
      path: "/lunch/weeks",
      summary:
        "Add or change a week's menu, deadline and late-order time. People who manage lunch only; CONFLICT when it overlaps another week or removes an option someone ordered. With `version`, a save over newer changes is refused (recordChanged)",
    })
    .errors({ FORBIDDEN: {}, BAD_REQUEST: apiErrors.BAD_REQUEST, CONFLICT: {} })
    .input(SaveLunchWeek)
    .output(LunchWeek),
  list: api
    .route({
      method: "GET",
      path: "/lunch/weeks/{startsOn}/orders",
      summary: "Every order in a week, with names and grades. People who manage lunch only",
    })
    .errors({ FORBIDDEN: {} })
    .input(z.object({ startsOn: z.iso.date() }))
    .output(z.array(LunchListRow)),
  settings: api
    .route({ method: "GET", path: "/lunch/settings", summary: "How the school does lunch" })
    .errors({ FORBIDDEN: {} })
    .output(LunchSettingsView),
  saveSettings: api
    .route({
      method: "PUT",
      path: "/lunch/settings",
      summary:
        "Choose how the school does lunch, when ordering closes in new weeks and who may order. Only what is sent changes, and no order is deleted. People who manage lunch only",
    })
    .errors({ FORBIDDEN: {} })
    .input(LunchSettings.partial())
    .output(LunchSettingsView),
};
