import type { SchoolHit } from "./modules/core.ts";
import type { ParseKeys } from "i18next";
import type { ComponentType, LazyExoticComponent } from "react";
import { holds, sectionsHeld, type CLASS_ABILITIES } from "./abilities.ts";
import { hasRole, type Person, type Role } from "./schemas.ts";

/** The person, with what the server adds only for the menu (`core.me`). */
type MenuPerson = Person & { runsGroup?: true | undefined; readsLunch?: true | undefined };

/** One entry in the app's main menu. The shell reads these from every manifest (ADR 0005). */
export type ModuleNavItem = {
  to: string;
  /** Translation key for the label, for example "nav.calendar". */
  labelKey: ParseKeys;
  /** One short line on what is there, shown on the phone's More page. */
  hintKey: ParseKeys;
  icon: ComponentType<{ className?: string }>;
  /** The help page for this screen: apps/help/src/content/docs/<helpSlug>.md (#29). */
  helpSlug: string;
  /** Narrower than the module's roles, for example admins with one permission. Default: everyone in `roles`. */
  visible?: (person: MenuPerson) => boolean;
  /** Shows the module's unread count beside the label. */
  badge?: "unread-messages" | "unread-staff";
  /** One lowercase letter: `g` then this letter goes here (issue 475). Unique across all manifests. */
  sequence?: string;
};

/**
 * Something the command palette offers (issue 474). Each kind says how it runs; `keywordsKey` names
 * comma-separated words, translated like the label, so a search in either language finds it.
 */
export type ModuleCommand = {
  labelKey: ParseKeys;
  shortcut?: string;
  keywordsKey: ParseKeys;
  icon: ComponentType<{ className?: string }>;
  /** Narrower than the module's roles. A class command defaults to whoever may do its `ability` somewhere. */
  visible?: (person: Person) => boolean;
} & (
  | { kind: "navigate"; to: string }
  /** Asks which class first, from the person's own classes where they may do `ability`. */
  | {
      kind: "navigate-in-class";
      to: `/classes/$sectionId${string}`;
      ability: (typeof CLASS_ABILITIES)[number];
    }
  /** Run by the screen that registers it with `useScreenCommand` while it is open. */
  | { kind: "action"; id: string }
);

/** What every module declares about itself (ADR 0005). A contract with module authors from 1.0 on. */
export type ModuleManifest = {
  id: string;
  name: string;
  /** Roles that see this module. Nobody else loads it. */
  roles: readonly Role[];
  /** Screens; `helpSlug` names the help page for one reached from inside the module, not the menu. */
  pages: ReadonlyArray<{ path: string; helpSlug?: string }>;
  /** Menu entries, in menu order within the module. */
  nav: readonly ModuleNavItem[];
  /** Blocks it supplies to the customizable home screens (issue 435). */
  widgets?: readonly ModuleWidget[];
  /** Palette commands beyond the menu entries. */
  commands: readonly ModuleCommand[];
  /** Search result headings. An empty set means the module offers only destinations or commands.
   * Record access is checked by the owner on the server, including family and section grants. */
  records: Partial<Record<SchoolHit["kind"], ParseKeys>>;
  permissions: readonly string[];
  events: { sends: readonly string[]; receives: readonly string[] };
};

/** The menu entries this person sees, in manifest order. */
export function navFor(manifests: readonly ModuleManifest[], person: MenuPerson): ModuleNavItem[] {
  return manifests
    .filter((m) => m.roles.some((r) => person.roles.includes(r)))
    .flatMap((m) => m.nav)
    .filter((item) => item.visible?.(person) ?? true);
}

/**
 * The order of the places on a phone's bottom menu (issue 840), most wanted first. The school decides
 * its own rules, so this is the one place a school setting would replace. A place the person can't use
 * is skipped and the next one moves up; anything not named follows in menu order.
 */
const PHONE_ORDER: Record<"family" | "teacher" | "office", readonly string[]> = {
  family: ["/", "/grades", "/inbox", "/calendar", "/discussions"],
  teacher: ["/", "/classes", "/inbox", "/staff-hub", "/calendar"],
  office: ["/", "/inbox", "/staff-hub", "/calendar", "/classes"],
};

/** The bar holds five places; past that, the fifth is "More" and `more` holds the rest. */
export function phonePlaces<T extends { to: string; labelKey: ParseKeys }>(
  items: readonly T[],
  person: Person,
): { bar: T[]; more: T[] } {
  const kind = hasRole(person, "teacher")
    ? "teacher"
    : hasRole(person, "admin")
      ? "office"
      : "family";
  const order = PHONE_ORDER[kind];
  const rank = (item: T) => {
    const i = order.indexOf(item.to);
    return i === -1 ? order.length : i;
  };
  // Families have no class list of their own: their grades page is it, so the bar calls it that.
  const sorted = items
    .map((item) =>
      kind === "family" && item.to === "/grades"
        ? { ...item, labelKey: "nav.classes" as const }
        : item,
    )
    .toSorted((a, b) => rank(a) - rank(b));
  if (sorted.length <= 5) return { bar: sorted, more: [] };
  const bar = sorted.slice(0, 4);
  // More keeps the menu's own order.
  return { bar, more: items.filter((item) => !bar.some((b) => b.to === item.to)) };
}

/**
 * The home screens a person can customize (issue 435). The fixed K–5 student home is not one of them:
 * which students get it is the home module's choice, not a widget's.
 */
export type HomeKind = "parent" | "student" | "teacher" | "office";

/** A block on a home screen that a module supplies (issue 436). `home` only arranges them (ADR 0005). */
export type ModuleWidget = {
  /** Stable and unique across modules, for example "attendance.summary". Saved layouts store it. */
  id: string;
  /** Translation key for its heading. */
  titleKey: string;
  roles: readonly Role[];
  /** Narrower than `roles`. Default: everyone in `roles`. */
  visible?: (person: Person) => boolean;
  homes: readonly HomeKind[];
  /** A laptop shows two columns, a phone one; a wide widget takes a whole row. */
  width: "wide" | "narrow";
  /** Always shown: a person cannot hide it, for example emergency alerts. */
  pinned?: boolean;
  /** Its place in the default layout; lower comes first. */
  defaultOrder: number;
  /** Shown before the person changes anything. A widget that isn't is one they can add. */
  defaultShown: boolean;
  /** Lazy, so a hidden widget downloads no code (`React.lazy(() => import(...))`). */
  component: LazyExoticComponent<ComponentType>;
};

/** One person's changes to the default layout of one home (issue 438 stores it). */
export type SavedHomeLayout = {
  /** Widget ids in the order the person chose. */
  order: readonly string[];
  /** Hidden widgets that are shown by default. Ignored for pinned ones. */
  hidden: readonly string[];
  /** Widgets the person added that are not shown by default. */
  added: readonly string[];
};

/** The widgets this person may use on this home, in default order. */
export function widgetsFor(
  manifests: readonly ModuleManifest[],
  person: Person,
  home: HomeKind,
): ModuleWidget[] {
  const has = (roles: readonly Role[]) => roles.some((r) => person.roles.includes(r));
  return manifests
    .filter((m) => has(m.roles))
    .flatMap((m) => m.widgets ?? [])
    .filter((w) => w.homes.includes(home) && has(w.roles) && (w.visible?.(person) ?? true))
    .toSorted((a, b) => a.defaultOrder - b.defaultOrder);
}

/**
 * The widgets shown on this home, in order. Saved ids that no longer exist are skipped;
 * widgets the saved order doesn't name follow it in default order; pinned widgets always show.
 */
export function homeLayout(
  manifests: readonly ModuleManifest[],
  person: Person,
  home: HomeKind,
  saved?: SavedHomeLayout,
): ModuleWidget[] {
  const available = widgetsFor(manifests, person, home);
  const rank = new Map((saved?.order ?? []).map((id, i) => [id, i]));
  const shown = (w: ModuleWidget) =>
    w.pinned === true ||
    (!saved?.hidden.includes(w.id) && (w.defaultShown || saved?.added.includes(w.id) === true));
  // Unsaved widgets go after every saved one; the stable sort keeps them in default order.
  const at = (w: ModuleWidget) => rank.get(w.id) ?? Number.MAX_SAFE_INTEGER;
  return available.filter(shown).toSorted((a, b) => at(a) - at(b));
}

/** May this person do this in at least one class: their own as a teacher, or through a staff role? */
export const mayInSomeClass = (person: Person, ability: (typeof CLASS_ABILITIES)[number]) =>
  hasRole(person, "teacher") || holds(person, ability) || sectionsHeld(person, ability).length > 0;

/** The palette commands this person may use, in manifest order, filtered like `navFor`. */
export function commandsFor(manifests: readonly ModuleManifest[], person: Person): ModuleCommand[] {
  return manifests
    .filter((m) => m.roles.some((r) => person.roles.includes(r)))
    .flatMap((m) => m.commands)
    .filter(
      (c) =>
        (c.visible?.(person) ?? true) &&
        (c.kind !== "navigate-in-class" || mayInSomeClass(person, c.ability)),
    );
}
