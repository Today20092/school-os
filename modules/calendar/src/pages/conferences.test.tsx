// @vitest-environment happy-dom
import type { ErrorKind } from "@school-os/contract";
import { createInstance } from "i18next";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { initReactI18next } from "react-i18next";
import { beforeAll, expect, it, vi } from "vitest";
import { FamilySection } from "./conferences.tsx";

// The kind the server's refusal maps to; screens can't build an oRPC error themselves (ADR 0002).
let kind: ErrorKind = "badRequest";
vi.mock("@school-os/contract", async (original) => ({
  ...(await original<typeof import("@school-os/contract")>()),
  errorKind: () => kind,
}));
const failed = {
  isError: true,
  isPending: false,
  error: new Error("refused"),
  mutate: vi.fn<() => void>(),
};
vi.mock("../hooks.ts", () => ({
  useConferenceChange: () => ({ book: failed, cancel: { ...failed, isError: false } }),
}));

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// No translations: t() returns the key.
const i18n = createInstance();
beforeAll(() => i18n.use(initReactI18next).init({ lng: "en", resources: {} }));

async function shown() {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(<FamilySection students={[]} slots={[]} />));
  const text = container.textContent;
  await act(async () => root.unmount());
  return text;
}

it("tells a parent a time has passed, not to try again (issue 525)", async () => {
  kind = "badRequest";
  expect(await shown()).toContain("conferences.family.passed");
  kind = "conflict";
  expect(await shown()).toContain("conferences.family.taken");
  kind = "server";
  expect(await shown()).toContain("conferences.failed");
});
