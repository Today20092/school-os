import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { leaveRetrying } from "./freshness.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const queryKey = ["staffHub", "history"];
/** A conversation on screen, whose next load fails, and a school where something changes every second. */
async function onScreen(load: () => Promise<string>) {
  const client = new QueryClient();
  const queryFn = vi.fn<() => Promise<string>>(async () => "first");
  const observer = new QueryObserver(client, { queryKey, queryFn, retry: 3 });
  const stop = observer.subscribe(() => undefined);
  await vi.advanceTimersByTimeAsync(0);
  queryFn.mockImplementation(load);
  const change = () =>
    void client.invalidateQueries({ queryKey, predicate: (q) => !leaveRetrying(q) });
  return { observer, queryFn, change, stop };
}

it("gives up on a load that keeps failing, however often the school changes (issue 998)", async () => {
  const { observer, change, stop } = await onScreen(() => Promise.reject(new Error("down")));
  for (let second = 0; second < 9; second += 1) {
    change();
    await vi.advanceTimersByTimeAsync(1000);
  }
  expect(observer.getCurrentResult()).toMatchObject({ status: "error", data: "first" });
  stop();
});

it("loads once more after a retry that a change overtook, and only once", async () => {
  const answers: (() => Promise<string>)[] = [
    () => Promise.reject(new Error("down")),
    () => new Promise((done) => setTimeout(() => done("before the change"), 500)),
  ];
  const { observer, queryFn, change, stop } = await onScreen(
    () => answers.shift()?.() ?? Promise.resolve("after the change"),
  );
  change();
  await vi.advanceTimersByTimeAsync(1200);
  change();
  change();
  await vi.advanceTimersByTimeAsync(5000);
  expect(observer.getCurrentResult().data).toBe("after the change");
  expect(queryFn).toHaveBeenCalledTimes(4);
  stop();
});
