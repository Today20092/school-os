import { groupOfEvent } from "@school-os/contract";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toldOffice } from "@school-os/module-attendance";
import { buttonVariants } from "@school-os/ui/components/button";
import { longDate, personName } from "@school-os/ui/lib/format";
import { eventKindIcon, messageIcon, statusIcon } from "@school-os/ui/lib/icons";
import { cn } from "@school-os/ui/lib/utils";

import { useMe } from "../hooks.ts";
import { useAbsenceItem } from "./absence-item.tsx";
import type { AttentionItem } from "./attention.tsx";
import { About, listOf, useFamily } from "./family.tsx";
import { NeedsYou, type NeedRow } from "./needs-you.tsx";

/**
 * A parent's "Needs you", for every child: today's urgent notices and absences, then called-off
 * meetings, unread messages, missing work and conferences to book.
 */
export default function FamilyNeeds() {
  const { t, i18n } = useTranslation();
  const { today } = useMe();
  const { data, shown, shows, who } = useFamily();
  const absenceItem = useAbsenceItem();
  // Whoever the office still waits to hear about comes first. The order stays while the page is
  // open: a second tap must never land on a brother's or sister's reasons that just moved up.
  const [told] = useState(
    () =>
      new Set(
        data.children.flatMap((c) => (c.absence && toldOffice(c.absence) ? [c.studentId] : [])),
      ),
  );

  const first: AttentionItem[] = data.news.flatMap(({ announcement: a, studentIds }) =>
    a.urgent && a.publishedAt.startsWith(today) && shows(studentIds)
      ? [
          {
            id: a.id,
            tone: "urgent",
            title: <About who={who(studentIds)}>{a.title}</About>,
            detail: a.body,
          },
        ]
      : [],
  );
  // The office's message about an absence opens from the absence, not from a second row.
  const linked = new Set<string>();
  const away = shown
    .flatMap(({ student, home: { absence } }) => (absence ? [{ student, absence }] : []))
    .toSorted((a, b) => Number(told.has(a.student.id)) - Number(told.has(b.student.id)));
  for (const { student, absence } of away) {
    const message = data.messages.find((m) => m.officeToday && m.studentIds.includes(student.id));
    const item = absenceItem(
      student,
      absence,
      message && (
        <Link
          to="/inbox"
          search={{ c: message.threadId }}
          className={cn(buttonVariants({ variant: "outline" }), "min-h-11")}
        >
          {t("home.parent.officeMessage")}
        </Link>
      ),
      true,
    );
    if (!item) continue;
    first.push(item);
    if (message) linked.add(message.threadId);
  }

  const rows: NeedRow[] = data.events.flatMap(({ event: e, studentIds }) =>
    e.calledOff && e.startsAt.startsWith(today) && shows(studentIds)
      ? [
          {
            id: e.id,
            kind: "calledOff",
            icon: statusIcon.warning,
            tone: "warning",
            title: (
              <About who={who(studentIds)}>
                {t("home.offToday", { group: e.calledOff.group })}
              </About>
            ),
            detail: <bdi>{e.calledOff.reason}</bdi>,
            link: { to: "/groups/$groupId", params: { groupId: groupOfEvent(e.id) ?? "" } },
          },
        ]
      : [],
  );
  for (const m of data.messages)
    if (shows(m.studentIds) && !linked.has(m.threadId))
      rows.push({
        id: m.threadId,
        kind: "family",
        icon: messageIcon.message,
        title: (
          <About who={who(m.studentIds)}>
            {t("home.family.messageFrom", { name: personName(m.from) })}
          </About>
        ),
        detail: <bdi>{m.excerpt}</bdi>,
        link: { to: "/inbox", search: { c: m.threadId } },
      });
  for (const { student, home } of shown) {
    const missing = home.work?.missing ?? [];
    if (missing.length === 0) continue;
    rows.push({
      id: `missing-${student.id}`,
      kind: "missing",
      icon: statusIcon.destructive,
      tone: "destructive",
      title: (
        <About who={who([student.id])}>
          {t("home.family.missing", { count: missing.reduce((n, m) => n + m.count, 0) })}
        </About>
      ),
      detail: (
        <bdi>
          {listOf(
            missing.map((m) => m.courseName),
            i18n,
          )}
        </bdi>
      ),
      link: {
        to: "/grades",
        search: {
          student: student.id,
          class: missing.length === 1 ? missing[0]?.sectionId : undefined,
        },
      },
    });
  }
  const toBook = shown.flatMap(({ student, home }) =>
    home.conferencesFrom ? [{ id: student.id, from: home.conferencesFrom }] : [],
  );
  const from = toBook.map((c) => c.from).toSorted()[0];
  if (from)
    rows.push({
      id: "conferences",
      kind: "conference",
      icon: eventKindIcon.meeting,
      title: <About who={who(toBook.map((c) => c.id))}>{t("home.family.conference")}</About>,
      detail: t("home.family.conferenceFrom", { date: longDate(from) }),
      link: { to: "/conferences" },
    });

  return <NeedsYou first={first} rows={rows} error={null} />;
}
