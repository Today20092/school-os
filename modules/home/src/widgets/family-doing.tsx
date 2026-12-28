import type { HomeChild } from "@school-os/contract";
import { Link } from "@tanstack/react-router";
import { ChevronRightIcon } from "lucide-react";
import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { PageSection } from "@school-os/ui/components/page";
import { firstName } from "@school-os/ui/lib/format";

import { listOf, useFamily } from "./family.tsx";

/**
 * "How they are doing": one line for each child, which opens their grades and attendance. A guardian
 * who doesn't see a child's grades gets the attendance alone, and no page that would refuse them.
 */
export default function FamilyDoing() {
  const { t, i18n } = useTranslation();
  const { shown } = useFamily();
  const line = ({ work, attendance: { absent, tardy, excused } }: HomeChild) => {
    const missing = work?.missing.reduce((n, m) => n + m.count, 0) ?? 0;
    const [letter, ...others] = work?.letters ?? [];
    return [
      work &&
        (letter === undefined
          ? t("grades.noneYet")
          : others.length === 0
            ? t("home.family.allGrades", { letter })
            : listOf(work.letters, i18n)),
      missing > 0 && t("grades.missing", { count: missing }),
      absent > 0 && t("home.family.absent", { count: absent }),
      tardy > 0 && t("home.family.late", { count: tardy }),
      excused > 0 && t("home.family.excused", { count: excused }),
      absent + tardy + excused === 0 && t("home.family.noneAway"),
    ]
      .filter((part) => typeof part === "string")
      .map((part, i) => (
        // Each on its own, so a grade letter never pulls the next count over in Arabic.
        <Fragment key={part}>
          {i > 0 && " · "}
          <bdi>{part}</bdi>
        </Fragment>
      ));
  };
  return (
    <PageSection title={t("home.family.doing")} description={t("home.thisQuarter")}>
      <ul className="@container flex flex-col divide-y overflow-hidden rounded-xl border bg-card">
        {shown.map(({ student, home }) => {
          const text = (
            <span className="flex min-w-0 flex-1 flex-col wrap-anywhere">
              <span className="font-medium" dir="auto">
                {firstName(student)}
              </span>
              <span className="text-sm text-muted-foreground">
                {student.left && `${t("home.left.badge")} · `}
                {line(home)}
              </span>
            </span>
          );
          return (
            <li key={student.id}>
              {home.work ? (
                <Link
                  to="/grades"
                  search={{ student: student.id }}
                  className="flex min-h-11 items-center gap-3 p-3 outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  {text}
                  <ChevronRightIcon
                    className="size-4 shrink-0 text-muted-foreground large-text:@max-[12em]:hidden rtl:rotate-180"
                    aria-hidden
                  />
                </Link>
              ) : (
                <div className="flex min-h-11 items-center p-3">{text}</div>
              )}
            </li>
          );
        })}
      </ul>
    </PageSection>
  );
}
