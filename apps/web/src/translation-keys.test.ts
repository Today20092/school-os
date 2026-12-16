import type { TFunction } from "i18next";
import { expect, it } from "vitest";

// Issue 425: `t()` takes only keys in the English strings (i18next.d.ts). If that typing goes, the
// expect-error below is unused and `pnpm typecheck` fails.
it("accepts only translation keys that exist", () => {
  const read = (t: TFunction) => [
    t("nav.home"),
    // @ts-expect-error: "quizzes.ownDue" isn't a key, so the type check must reject it.
    t("quizzes.ownDue"),
  ];
  expect(read).toBeTypeOf("function");
});
