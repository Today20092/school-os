import type { SectionId } from "@school-os/contract";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@school-os/ui/components/breadcrumb";
import { PageHeader } from "@school-os/ui/components/page";
import { Skeleton } from "@school-os/ui/components/skeleton";
import { clock, gradeName } from "@school-os/ui/lib/format";

import { useRoster, useScreenAvailable, useSections } from "../hooks.ts";

const TABS = [
  { to: "/classes/$sectionId", key: "home" },
  { to: "/classes/$sectionId/announcements", key: "announcements" },
  { to: "/classes/$sectionId/assignments", key: "assignments" },
  { to: "/classes/$sectionId/discussions", key: "discussions" },
  { to: "/classes/$sectionId/grades", key: "grades" },
  { to: "/classes/$sectionId/attendance", key: "attendance" },
  { to: "/classes/$sectionId/people", key: "people" },
] as const;

// The chevron points the reading direction.
const chevron = "rtl:[&>svg]:rotate-180";

/** Breadcrumb, class heading and tabs around every page inside a class. */
export function ClassLayout({
  sectionId,
  children,
}: {
  sectionId: SectionId;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const available = useScreenAvailable();
  const tabs = TABS.filter((tab) => available(tab.to));
  const sections = useSections();
  // The roster is refused to anyone who can't open this class, so it doubles as the access check.
  const roster = useRoster(sectionId);
  const section = sections.data?.find((s) => s.id === sectionId);

  if (sections.isPending || roster.isPending) {
    return (
      <div aria-busy="true" className="flex flex-col gap-4">
        <Skeleton className="h-5 w-64" />
        <Skeleton className="h-64" />
      </div>
    );
  }
  if (!section || roster.isError) {
    return (
      <section aria-labelledby="class-missing" className="flex flex-col gap-2">
        <h1 id="class-missing" className="font-heading text-2xl font-semibold">
          {t("classes.notFound.title")}
        </h1>
        <p role="alert">{t("classes.notFound.detail")}</p>
        <Link to="/classes" className="underline underline-offset-4">
          {t("classes.notFound.back")}
        </Link>
      </section>
    );
  }

  const params = { sectionId };

  return (
    <div className="flex flex-col gap-6">
      <Breadcrumb aria-label={t("classes.breadcrumb")}>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink
              className="underline-offset-4 hover:underline"
              render={<Link to="/classes" />}
            >
              {t("nav.classes")}
            </BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator className={chevron} />
          <BreadcrumbItem>
            <BreadcrumbPage>{section.courseName}</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      <PageHeader
        title={section.courseName}
        description={`${gradeName(section.gradeLevel)} · ${section.room} · ${clock(section.startsAt)} · ${t("classes.students", { count: section.studentIds.length })}`}
      />
      <nav aria-label={t("classes.sections", { course: section.courseName })}>
        {/* One row that scrolls sideways on phones. */}
        <ul className="-mx-4 flex gap-1 overflow-x-auto border-b px-4 sm:mx-0 sm:px-0">
          {tabs.map((tab) => (
            <li key={tab.key}>
              <Link
                to={tab.to}
                params={params}
                activeOptions={{ exact: true, includeSearch: false }}
                className="-mb-px block border-b-2 border-transparent px-3 py-2 text-sm whitespace-nowrap text-muted-foreground hover:text-foreground data-[status=active]:border-primary data-[status=active]:font-semibold data-[status=active]:text-foreground"
              >
                {t(`classes.tabs.${tab.key}`)}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
