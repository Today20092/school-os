import type { ModuleManifest } from "@school-os/contract";
import { manifest as attendance } from "@school-os/module-attendance";
import { manifest as admin } from "@school-os/module-admin";
import { manifest as calendar } from "@school-os/module-calendar";
import { manifest as home } from "@school-os/module-home";
import { manifest as gradebook } from "@school-os/module-gradebook";
import { manifest as messages } from "@school-os/module-messages";
import { manifest as projects } from "@school-os/module-projects";
import { manifest as roster } from "@school-os/module-roster";
import { manifest as discussions } from "@school-os/module-discussions";
import { manifest as core } from "./core/manifest.ts";

/**
 * Modules (by id) and menu entries (by path) the server doesn't serve yet. A real school (a
 * production build with VITE_API=server) doesn't see them; development and the fake-data demo
 * still do. Remove one once its server procedures land.
 */
const NOT_ON_SERVER = new Set(["discussions", "projects", "/webhooks", "/alerts"]);
const live = import.meta.env.PROD && import.meta.env.VITE_API === "server";

const all: ModuleManifest[] = [
  core,
  home,
  roster,
  discussions,
  gradebook,
  attendance,
  messages,
  calendar,
  projects,
  admin,
];

/** Menu order. A module only shows for the roles its manifest names (ADR 0005). */
export const manifests = all
  .filter((m) => !live || !NOT_ON_SERVER.has(m.id))
  .map((m) => (live && m.nav ? { ...m, nav: m.nav.filter((n) => !NOT_ON_SERVER.has(n.to)) } : m));

/** "/classes/$sectionId/discussions" covers "/classes/sec-1/discussions" and the pages under it. */
const covers = (to: string, pathname: string) => {
  const parts = pathname.split("/");
  return to === "/"
    ? pathname === "/"
    : to.split("/").every((seg, i) => (seg.startsWith("$") ? !!parts[i] : seg === parts[i]));
};

const unavailable = [
  ...all.filter((m) => NOT_ON_SERVER.has(m.id)).flatMap((m) => m.pages.map((p) => p.path)),
  ...[...NOT_ON_SERVER].filter((x) => x.startsWith("/")),
];
/** A screen a real school can't use yet: the shell shows "not available yet" instead. */
export const screenUnavailable = (pathname: string) =>
  live && unavailable.some((to) => covers(to, pathname));

/** The help page for the screen at this path (#29): the closest menu entry or module screen. */
export function helpSlugFor(pathname: string): string {
  const screens = manifests.flatMap((m) => [
    ...(m.nav ?? []),
    ...m.pages.flatMap((p) => ("helpSlug" in p ? [{ to: p.path, helpSlug: p.helpSlug }] : [])),
  ]);
  const match = screens
    .filter((s) => covers(s.to, pathname))
    .sort((a, b) => b.to.length - a.to.length)[0];
  return match?.helpSlug ?? "getting-started";
}
