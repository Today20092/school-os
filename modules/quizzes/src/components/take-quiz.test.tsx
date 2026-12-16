// @vitest-environment happy-dom
// A reload mid-quiz must give the student back their answers, and only their own (issue 522).
import { QuizQuestionForStudent } from "@school-os/contract";
import { clearDrafts, setDraftOwner } from "@school-os/ui/lib/drafts";
import { createInstance } from "i18next";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { initReactI18next } from "react-i18next";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TakeQuiz } from "./take-quiz.tsx";

const handIn = vi.fn<(input: unknown) => Promise<void>>();
vi.mock("../hooks.ts", () => ({
  useSubmitQuiz: () => ({ mutateAsync: handIn, isPending: false, isError: false }),
  useQuizLeaveLog: () => ({ note: () => {}, unsent: () => [], clear: () => {} }),
}));

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const i18n = createInstance();
beforeAll(() => i18n.use(initReactI18next).init({ lng: "en", resources: {} }));

const questions = [
  QuizQuestionForStudent.parse({
    kind: "short",
    id: "q1",
    prompt: "Capital of Jordan?",
    points: 1,
  }),
];

let container: HTMLElement;
let root: Root;
const mount = () =>
  act(async () => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    root.render(
      <TakeQuiz
        assignmentId="quiz-1"
        questions={questions}
        secondsLeft={600}
        startedAt="2026-12-16T09:00:00.000Z"
        oneAtATime={false}
      />,
    );
  });
const unmount = () =>
  act(async () => {
    root.unmount();
    container.remove();
  });
const field = () => {
  const input = container.querySelector("input");
  if (!input) throw new Error("no answer field");
  return input;
};
const type = (text: string) =>
  act(async () => {
    Reflect.set(HTMLInputElement.prototype, "value", text, field());
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });

beforeEach(() => {
  localStorage.clear();
  handIn.mockReset();
  setDraftOwner("student-demo-10");
});
afterEach(unmount);

describe("TakeQuiz", () => {
  it("gives the answers back after a reload, until they are handed in", async () => {
    await mount();
    await type("Amman");
    await unmount();
    await mount();
    expect(field().value).toBe("Amman");

    handIn.mockResolvedValue();
    await act(async () => container.querySelector("form")?.requestSubmit());
    expect(handIn).toHaveBeenCalledWith(
      expect.objectContaining({ answers: [{ kind: "short", text: "Amman" }] }),
    );
    await unmount();
    await mount();
    expect(field().value).toBe("");
  });

  it("never shows another person's answers on a shared device, and signing out wipes them", async () => {
    await mount();
    await type("Amman");
    await unmount();
    setDraftOwner("student-demo-11");
    await mount();
    expect(field().value).toBe("");
    await unmount();

    // What signing out does (apps/web/src/lib/device.ts).
    clearDrafts(localStorage);
    expect(localStorage.length).toBe(0);
    setDraftOwner("student-demo-10");
    await mount();
    expect(field().value).toBe("");
  });
});
