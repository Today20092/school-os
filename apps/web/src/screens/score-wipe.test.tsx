// @vitest-environment happy-dom-server
// Issue 454: does any student row stay in TanStack DB's memory once the person is gone?
import { act } from "react";
import { expect, it } from "vitest";
import { books } from "../../../../modules/gradebook/src/hooks.ts";
import { DEMO, describeServer, fakeSchool, renderApp, waitFor } from "../testing/app.tsx";

const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));

describeServer("student rows in memory", () => {
  it.each(["session ended", "signed out", "another person", "refused refresh"] as const)(
    "%s",
    async (how) => {
      const school = fakeSchool(DEMO.teacher);
      const section = (await school.client.core.sections({}))[0]!;
      const { queryClient } = await renderApp(`/classes/${section.id}/grades`, school);
      await waitFor(() => document.querySelector("[data-cell]"), "the grid");
      const rows = () =>
        [...(books.get(queryClient)?.values() ?? [])].map((b) =>
          Object.values(b).map((c) => c.size),
        );
      const before = JSON.stringify(rows());
      if (how === "session ended") school.network.offline = true; // every refetch fails
      if (how === "another person") school.viewAs("staff-science");
      if (how === "refused refresh") school.network.refuse = "gradebook/section";
      await act(async () => {
        if (how === "signed out") queryClient.clear();
        else if (how === "refused refresh") await queryClient.invalidateQueries();
        else await queryClient.resetQueries();
      });
      await wait(150);
      console.log(
        "RESULT",
        how,
        "rows before",
        before,
        "after",
        JSON.stringify(rows()),
        "cells",
        document.querySelectorAll("[data-cell]").length,
      );
      expect(
        rows()
          .flat()
          .every((n) => n === 0),
      ).toBe(true);
    },
  );
});
