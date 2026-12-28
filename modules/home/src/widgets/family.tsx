import type { HomeChild, ParentHomeData, PersonId } from "@school-os/contract";
import { createContext, useContext, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { firstName } from "@school-os/ui/lib/format";

import { useMe } from "../hooks.ts";

type Student = ReturnType<typeof useMe>["students"][number];

type Family = {
  data: ParentHomeData;
  /** The children on screen: all of them, or the one the parent picked. */
  shown: { student: Student; home: HomeChild }[];
  /** Is something about these children on screen? */
  shows: (studentIds: PersonId[]) => boolean;
  /** Names the children, or says it is for the whole family. */
  who: (studentIds: PersonId[]) => string;
};

/**
 * "A, B and C" in the reader's order. Each is kept apart, and an Arabic list starts with a mark that
 * says so: a <bdi> takes its direction from the first letter, which is Latin in a list of grades.
 */
export const listOf = (items: string[], i18n: { language: string; dir: () => string }) =>
  items.length === 1
    ? (items[0] ?? "")
    : (i18n.dir() === "rtl" ? "\u200f" : "") +
      new Intl.ListFormat(i18n.language).format(items.map((x) => `\u2068${x}\u2069`));

const FamilyContext = createContext<Family | null>(null);

/** What the widgets of a parent's Home show: one answer from the server, and the child picked. */
export function useFamily() {
  const family = useContext(FamilyContext);
  if (!family) throw new Error("This widget is for a parent's Home.");
  return family;
}

export function FamilyProvider({
  data,
  picked,
  children,
}: {
  data: ParentHomeData;
  picked: Student | undefined;
  children: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const { students } = useMe();
  const here = students.filter((s) => !s.left);
  const family: Family = {
    data,
    shown: students.flatMap((student) => {
      const home = data.children.find((c) => c.studentId === student.id);
      return home && (!picked || picked.id === student.id) ? [{ student, home }] : [];
    }),
    shows: (ids) => !picked || ids.includes(picked.id),
    who: (ids) => {
      const names = students.filter((s) => ids.includes(s.id)).map(firstName);
      return names.length === 0 || (here.length > 1 && here.every((s) => ids.includes(s.id)))
        ? t("home.family.everyone")
        : listOf(names, i18n);
    },
  };
  return <FamilyContext value={family}>{children}</FamilyContext>;
}

/** "Maryam · …": every row of a parent's Home starts with whom it is about. */
export const About = ({ who, children }: { who: string; children: ReactNode }) => (
  <>
    <bdi>{who}</bdi> · <bdi>{children}</bdi>
  </>
);
