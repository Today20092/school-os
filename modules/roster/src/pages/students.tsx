import { errorKind, holds } from "@school-os/contract";
import { Link } from "@tanstack/react-router";
import { ChevronRightIcon, UsersIcon } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@school-os/ui/components/breadcrumb";
import { Button } from "@school-os/ui/components/button";
import { Input } from "@school-os/ui/components/input";
import { Label } from "@school-os/ui/components/label";
import { ListSkeleton } from "@school-os/ui/components/list-skeleton";
import { Page, PageHeader } from "@school-os/ui/components/page";
import { QueryError } from "@school-os/ui/components/query-error";
import { ToggleGroup, ToggleGroupItem } from "@school-os/ui/components/toggle-group";
import { gradeName, mediumDate, personName } from "@school-os/ui/lib/format";

import { useMe, useStudents } from "../hooks.ts";
import { listMemory, StudentList } from "./student-parts.tsx";
import { GroupResult, SeveralLeaving } from "./students-leaving.tsx";

/**
 * Everyone at school, searched by student or parent (issue 946). `view="left"` lists who left,
 * `view="leaving"` sets one last day for several (issue 949).
 */
export function StudentsPage({ view }: { view?: "left" | "leaving" | undefined }) {
  const me = useMe();
  const { t } = useTranslation();
  if (!holds(me.person, "managePeople"))
    return (
      <Page width="narrow">
        <PageHeader title={t("students.title")} />
        <p className="text-muted-foreground">{t("students.notAllowed")}</p>
      </Page>
    );
  // A different person on this device starts from an empty search.
  if (listMemory.viewer !== me.person.id)
    Object.assign(listMemory, {
      viewer: me.person.id,
      query: "",
      grade: undefined,
      opened: "",
      view: undefined,
      group: undefined,
    });
  if (view === "leaving") return <SeveralLeaving />;
  return view === "left" ? <LeftList /> : <AllList />;
}

const remember = (view?: "left") => (id: string) => {
  listMemory.opened = id;
  listMemory.view = view;
};

/** Puts focus, and the scroll, back on the row last opened, once its list is on screen. */
function useReturnToRow(ready: boolean) {
  useEffect(() => {
    const id = ready ? listMemory.opened : "";
    // After the router's own scroll to the top. Forgotten once done, so it happens once.
    const frame = id
      ? requestAnimationFrame(() => {
          listMemory.opened = "";
          const row = document.querySelector<HTMLElement>(`[data-student="${CSS.escape(id)}"]`);
          row?.scrollIntoView({ block: "center" });
          row?.focus({ preventScroll: true });
        })
      : 0;
    return () => cancelAnimationFrame(frame);
  }, [ready]);
}

function Loaded({
  list,
  children,
}: {
  list: ReturnType<typeof useStudents>;
  children: (students: NonNullable<ReturnType<typeof useStudents>["data"]>) => ReactNode;
}) {
  if (list.data) return children(list.data);
  return list.isError ? (
    <QueryError kind={errorKind(list.error)} onRetry={list.refetch} />
  ) : (
    <ListSkeleton rows={8} />
  );
}

function AllList() {
  const { t } = useTranslation();
  const searchId = useId();
  const [query, setQuery] = useState(listMemory.query);
  const [sent, setSent] = useState(listMemory.query);
  const [grade, setGrade] = useState(listMemory.grade);
  // A request per pause in typing, not per letter.
  useEffect(() => {
    const timer = setTimeout(() => setSent(query.trim()), 200);
    return () => clearTimeout(timer);
  }, [query]);
  const everyone = useStudents("");
  const list = useStudents(sent);
  useReturnToRow(!!list.data && !list.isPlaceholderData);

  // Nothing is counted until the list is here, so a slow load never reads as an empty school.
  const total = everyone.data && {
    here: everyone.data.filter((p) => !p.left),
    left: everyone.data.filter((p) => p.left).length,
  };
  const grades = total && [...new Set(total.here.flatMap((p) => p.gradeLevel ?? []))];
  grades?.sort((a, b) => a - b);
  const searching = sent !== "";

  return (
    <Page width="narrow">
      <PageHeader
        title={t("students.title")}
        {...(total && { description: t("students.atSchool", { count: total.here.length }) })}
        {...(!!total?.here.length && {
          actions: (
            <Button variant="outline" render={<Link to="/students" search={{ view: "leaving" }} />}>
              <UsersIcon data-icon="inline-start" aria-hidden="true" />
              {t("students.group.open")}
            </Button>
          ),
        })}
      />
      <GroupResult />
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={searchId}>{t("students.find")}</Label>
          <Input
            id={searchId}
            type="search"
            dir="auto"
            autoComplete="off"
            maxLength={200}
            placeholder={t("students.findHint")}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              listMemory.query = e.target.value;
            }}
          />
        </div>
        {!searching && grades && grades.length > 1 && (
          <ToggleGroup
            aria-label={t("students.grade")}
            value={[String(grade ?? "all")]}
            onValueChange={(v: string[]) => {
              if (!v[0]) return;
              const next = v[0] === "all" ? undefined : Number(v[0]);
              setGrade(next);
              listMemory.grade = next;
            }}
            variant="outline"
            className="flex-wrap"
          >
            <ToggleGroupItem value="all">{t("students.everyone")}</ToggleGroupItem>
            {grades.map((g) => (
              <ToggleGroupItem key={g} value={String(g)}>
                {gradeName(g)}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        )}
        <Loaded list={list}>
          {(students) => {
            // Search finds those who left too; the list without a search is who is here.
            const shown = searching
              ? students
              : students.filter((s) => !s.left && (grade === undefined || s.gradeLevel === grade));
            return (
              <>
                <output className="sr-only">{t("students.shown", { count: shown.length })}</output>
                {shown.length ? (
                  <StudentList
                    students={shown}
                    onOpen={remember()}
                    more={(s) => (s.parents ?? []).map((p) => personName(p))}
                  />
                ) : (
                  <p className="text-muted-foreground">
                    {searching ? t("students.noMatch") : t("students.none")}
                  </p>
                )}
              </>
            );
          }}
        </Loaded>
        {!searching && !!total?.left && (
          <Link
            to="/students"
            search={{ view: "left" }}
            className="flex min-h-14 items-center gap-3 rounded-xl border bg-card p-3 outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring sm:px-4"
          >
            <span className="flex flex-1 flex-col">
              <span className="font-medium">{t("students.leftSchool")}</span>
              <span className="text-sm text-muted-foreground">
                {t("students.count", { count: total.left })}
              </span>
            </span>
            <ChevronRightIcon
              aria-hidden="true"
              className="size-4 shrink-0 text-muted-foreground rtl:rotate-180"
            />
          </Link>
        )}
      </div>
    </Page>
  );
}

function LeftList() {
  const { t } = useTranslation();
  const list = useStudents("");
  useReturnToRow(!!list.data);
  return (
    <Page width="narrow">
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink render={<Link to="/students" />}>{t("students.title")}</BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator className="rtl:[&>svg]:rotate-180" />
          <BreadcrumbItem>
            <BreadcrumbPage>{t("students.leftSchool")}</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      <PageHeader title={t("students.leftSchool")} description={t("students.kept")} />
      <GroupResult />
      <Loaded list={list}>
        {(students) => {
          // Newest first; an account closed without a date comes last.
          const gone = students
            .filter((s) => s.left)
            .toSorted((a, b) => (b.lastDay ?? "").localeCompare(a.lastDay ?? ""));
          return gone.length ? (
            <StudentList
              students={gone}
              onOpen={remember("left")}
              more={(s) =>
                s.lastDay ? [t("students.lastDay", { date: mediumDate(s.lastDay) })] : []
              }
            />
          ) : (
            <p className="text-muted-foreground">{t("students.noneLeft")}</p>
          );
        }}
      </Loaded>
    </Page>
  );
}
