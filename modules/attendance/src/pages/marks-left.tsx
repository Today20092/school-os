import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { longDate, personName } from "@school-os/ui/lib/format";
import { useMarksLeft } from "../hooks.ts";

/** Says which marks of a save sent late were left out, as someone else had changed them (issue 1002). */
export function MarksLeft({ input }: { input: unknown }) {
  const { t } = useTranslation();
  const left = useMarksLeft(input);
  if (!left) return null;
  const { sectionId, groupId, date, name, opens, marks } = left;
  const link = {
    className: "self-start font-medium underline underline-offset-4",
    children: t("attendance.left.open"),
  };
  return (
    <>
      <span className="font-medium">
        {[
          name ? t("attendance.title", { course: name }) : t("offline.what.attendance"),
          longDate(date),
        ].join(" · ")}
      </span>
      <span>{t("attendance.left.why")}</span>
      <ul>
        {marks.map(({ studentId, status, student }) => {
          const mark = t(`attendance.status.${status}`);
          return (
            <li key={studentId}>
              {student
                ? t("attendance.left.chose", { name: personName(student), mark })
                : t("attendance.left.choseOne", { mark })}
            </li>
          );
        })}
      </ul>
      {opens && groupId && <Link to="/groups/$groupId/attendance" params={{ groupId }} {...link} />}
      {opens && sectionId && (
        <Link to="/classes/$sectionId/attendance" params={{ sectionId }} {...link} />
      )}
    </>
  );
}
