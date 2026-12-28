import { errorKind } from "@school-os/contract";
import { Link, useSearch } from "@tanstack/react-router";
import { ChevronRightIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ListSkeleton } from "@school-os/ui/components/list-skeleton";
import { PageSection } from "@school-os/ui/components/page";
import { QueryError } from "@school-os/ui/components/query-error";
import { firstName, longDate } from "@school-os/ui/lib/format";

import { useLunch, useMe } from "../hooks.ts";

/** Each child's next lunch, for a parent who adds it to Home (issue 768). A row opens the menus. */
export default function LunchWidget() {
  const { t } = useTranslation();
  const lunch = useLunch();
  return (
    <PageSection title={t("nav.lunch")}>
      {lunch.data ? (
        <NextLunches {...lunch.data} />
      ) : lunch.isError ? (
        <QueryError kind={errorKind(lunch.error)} onRetry={lunch.refetch} />
      ) : (
        <ListSkeleton rows={2} />
      )}
    </PageSection>
  );
}

function NextLunches({
  weeks,
  orderFor,
  orders,
}: Pick<NonNullable<ReturnType<typeof useLunch>["data"]>, "weeks" | "orderFor" | "orders">) {
  const { t } = useTranslation();
  const { today, students } = useMe();
  const { student: picked } = useSearch({ strict: false });
  const meals = weeks.flatMap((w) => w.options).filter((o) => o.date >= today);
  const one = students.some((s) => s.id === picked);
  const rows = orderFor
    .filter((e) => !one || e.personId === picked)
    .flatMap(({ personId, name, lastDay }) => {
      const [date] = meals
        .map((o) => o.date)
        .filter((d) => !lastDay || d <= lastDay)
        .toSorted();
      if (!date) return [];
      const order = orders.find((o) => o.personId === personId && o.date === date);
      const child = students.find((s) => s.id === personId);
      const meal = meals.find((o) => o.id === order?.optionId)?.name;
      return [{ id: personId, name: child ? firstName(child) : name, date, meal }];
    });
  if (rows.length === 0)
    return (
      <p className="text-sm text-muted-foreground">
        {t(orderFor.length > 0 ? "lunch.noMenu" : "lunch.notForYou")}
      </p>
    );
  return (
    <ul className="flex flex-col divide-y overflow-hidden rounded-xl border bg-card">
      {rows.map(({ id, name, date, meal }) => (
        <li key={id}>
          <Link
            to="/lunch"
            className="flex min-h-11 items-center gap-3 p-3 outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <span className="flex min-w-0 flex-1 flex-col wrap-anywhere">
              <span className="font-medium">
                <bdi>{name}</bdi> · <bdi>{meal ?? t("lunch.noLunch")}</bdi>
              </span>
              <span className="text-sm text-muted-foreground">{longDate(date)}</span>
            </span>
            <ChevronRightIcon
              className="size-4 shrink-0 text-muted-foreground rtl:rotate-180"
              aria-hidden
            />
          </Link>
        </li>
      ))}
    </ul>
  );
}
