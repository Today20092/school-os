import type { ParseKeys } from "i18next";
import type { ComponentType } from "react";
import type { Person, Role } from "./schemas.ts";

/** One entry in the app's main menu. The shell reads these from every manifest (ADR 0005). */
export type ModuleNavItem = {
  to: string;
  /** Translation key for the label, for example "nav.calendar". */
  labelKey: ParseKeys;
  icon: ComponentType<{ className?: string }>;
  /** The help page for this screen: apps/help/src/content/docs/<helpSlug>.md (#29). */
  helpSlug: string;
  /** Narrower than the module's roles, for example admins with one permission. Default: everyone in `roles`. */
  visible?: (person: Person) => boolean;
  /** Shows the module's unread count beside the label. */
  badge?: "unread-messages";
};

/** What every module declares about itself (ADR 0005). A contract with module authors from 1.0 on. */
export type ModuleManifest = {
  id: string;
  name: string;
  /** Roles that see this module. Nobody else loads it. */
  roles: readonly Role[];
  /** Screens; `helpSlug` names the help page for one reached from inside the module, not the menu. */
  pages: ReadonlyArray<{ path: string; title: string; helpSlug?: string }>;
  /** Menu entries, in menu order within the module. */
  nav?: readonly ModuleNavItem[];
  permissions: readonly string[];
  events: { sends: readonly string[]; receives: readonly string[] };
};

/** The menu entries this person sees, in manifest order. */
export function navFor(manifests: readonly ModuleManifest[], person: Person): ModuleNavItem[] {
  return manifests
    .filter((m) => m.roles.some((r) => person.roles.includes(r)))
    .flatMap((m) => m.nav ?? [])
    .filter((item) => item.visible?.(person) ?? true);
}
