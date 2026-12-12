import { ORPCError, os } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { afterEach, expect, it, vi } from "vitest";
import * as z from "zod";
import { log } from "./log.ts";
import { logServerErrors } from "./server-errors.ts";

const router = {
  forbidden: os.handler(() => {
    throw new ORPCError("FORBIDDEN");
  }),
  crash: os.handler(() => {
    throw new Error("duplicate value for dana@example.org");
  }),
  badReply: os.output(z.object({ weight: z.number().max(1) })).handler(() => ({ weight: 40 })),
};
const handler = new RPCHandler(router, { clientInterceptors: [logServerErrors] });
const call = (name: string) =>
  handler.handle(
    new Request(`http://school.test/rpc/${name}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ json: {} }),
    }),
    { prefix: "/rpc", context: {} },
  );

afterEach(() => vi.restoreAllMocks());

it("logs unexpected failures by name and field path, without messages or values", async () => {
  const errors = vi.spyOn(log, "error").mockImplementation(() => true);
  await call("forbidden");
  expect(errors).not.toHaveBeenCalled();

  await call("crash");
  expect(errors).toHaveBeenLastCalledWith(
    "request failed",
    expect.objectContaining({
      procedure: "crash",
      failure: expect.objectContaining({ name: "Error" }),
    }),
  );
  expect(JSON.stringify(errors.mock.lastCall)).not.toContain("dana@example.org");

  await call("badReply");
  expect(errors).toHaveBeenLastCalledWith(
    "request failed",
    expect.objectContaining({ procedure: "badReply", fields: ["weight"] }),
  );
  expect(JSON.stringify(errors.mock.lastCall)).not.toContain("40");
});
