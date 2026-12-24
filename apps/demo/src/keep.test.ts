import { expect, it } from "vitest";
import { keeper } from "./keep.ts";

it("never saves a sign-in the saved school doesn't have, and saves the newest one next", async () => {
  // A sign-in adds its session to the school first and sets its cookie after that.
  const sessions = ["first"];
  let cookie = "first";
  let duringCopy = () => {};
  const saved: { sessions: string[]; cookie: string | undefined }[] = [];
  const kept = keeper({
    cookies: () => [["session", cookie]],
    copy: async (position) => {
      const at = String(sessions.length);
      if (at === position) return undefined;
      const file = [...sessions];
      await Promise.resolve();
      duringCopy();
      return { file, position: at };
    },
    save: async (file, [session]) => {
      saved.push({ sessions: file, cookie: session?.[1] });
    },
  });

  // Another tab signs in again while the school is being copied.
  duringCopy = () => {
    sessions.push("second");
    cookie = "second";
  };
  await kept();
  expect(saved).toEqual([{ sessions: ["first"], cookie: "first" }]);

  // The copy already has a third session, whose cookie comes a moment later.
  sessions.push("third");
  duringCopy = () => {
    cookie = "third";
  };
  await kept();
  duringCopy = () => {};
  await kept();
  expect(saved.at(-1)).toEqual({ sessions: ["first", "second", "third"], cookie: "third" });

  await kept();
  expect(saved).toHaveLength(3);
});
