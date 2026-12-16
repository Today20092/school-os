import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearDrafts,
  deviceStorage,
  readDraft,
  saveDraft,
  setDraftOwner,
  useDraft,
} from "./drafts.ts";

// One component's single state slot, kept across "renders", so useDraft runs without a DOM.
type Slot = { key: string; text: string };
const react = vi.hoisted(() => ({ slot: undefined as Slot | undefined }));
vi.mock("react", () => ({
  useState: (init: () => Slot) => {
    react.slot ??= init();
    return [react.slot, (next: Slot) => (react.slot = next)];
  },
}));

const memory = () => {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
    map,
  };
};

const broken = () => {
  const fail = () => {
    throw new DOMException("full", "QuotaExceededError");
  };
  return { getItem: fail, setItem: fail, removeItem: fail, key: fail, length: 1 };
};

describe("drafts", () => {
  it("neither reads nor saves a draft until the owner is known", () => {
    const storage = memory();
    storage.setItem("school-os:draft::a", "someone's");
    setDraftOwner("");
    saveDraft(storage, "a", "mine");
    expect(readDraft(storage, "a")).toBe("");
    expect(storage.map.get("school-os:draft::a")).toBe("someone's");
  });

  it("keeps typed text on the device until it is sent", () => {
    const storage = memory();
    setDraftOwner("teacher-a");
    saveDraft(storage, "message:t1", "Hello");
    expect(readDraft(storage, "message:t1")).toBe("Hello");
    saveDraft(storage, "message:t1", ""); // Sent, or erased.
    expect(readDraft(storage, "message:t1")).toBe("");
    expect(storage.length).toBe(0);
  });

  it("signing out wipes every draft and nothing else", () => {
    const storage = memory();
    setDraftOwner("teacher-a");
    saveDraft(storage, "a", "one");
    saveDraft(storage, "b", "two");
    storage.setItem("school-os:theme", "dark");
    clearDrafts(storage);
    expect([...storage.map.keys()]).toEqual(["school-os:theme"]);
  });

  it("keeps each person's drafts apart on a shared device", () => {
    const storage = memory();
    setDraftOwner("teacher-a");
    saveDraft(storage, "compose:body", "About Yusuf's reading");
    setDraftOwner("teacher-b");
    expect(readDraft(storage, "compose:body")).toBe("");
    setDraftOwner("teacher-a");
    expect(readDraft(storage, "compose:body")).toBe("About Yusuf's reading");
  });

  it("never throws when storage does", () => {
    setDraftOwner("teacher-a");
    expect(readDraft(broken(), "a")).toBe("");
    expect(() => saveDraft(broken(), "a", "text")).not.toThrow();
    expect(() => saveDraft(broken(), "a", "")).not.toThrow();
    expect(() => clearDrafts(broken())).not.toThrow();
  });
});

describe("useDraft", () => {
  let storage = memory();
  beforeEach(() => {
    storage = memory();
    vi.stubGlobal("localStorage", storage);
    react.slot = undefined;
    setDraftOwner("student-a");
  });
  afterEach(() => vi.unstubAllGlobals());

  // A fresh mount, as after a page reload.
  const useFreshDraft = (key: string, initial?: string) => {
    react.slot = undefined;
    return useDraft(key, initial);
  };

  it("restores what was typed after a reload, under the owner's key", () => {
    const [, set] = useFreshDraft("hand-in:a1");
    set("My essay");
    expect(storage.map.get("school-os:draft:student-a:hand-in:a1")).toBe("My essay");
    expect(useFreshDraft("hand-in:a1")[0]).toBe("My essay");
  });

  it("shows another person nothing of the owner's draft", () => {
    useFreshDraft("hand-in:a1")[1]("My essay");
    setDraftOwner("student-b");
    expect(useFreshDraft("hand-in:a1")[0]).toBe("");
  });

  it("starts an edit from the saved text when there is no draft", () => {
    expect(useFreshDraft("assignment:x:title", "Saved title")[0]).toBe("Saved title");
    useFreshDraft("assignment:x:title", "Saved title")[1]("Typed title");
    expect(useFreshDraft("assignment:x:title", "Saved title")[0]).toBe("Typed title");
  });

  it("forget removes the owner's key but keeps the field's text", () => {
    const [, set] = useFreshDraft("grade:s1");
    set("Good work");
    const [text, , forget] = useDraft("grade:s1");
    forget();
    expect(text).toBe("Good work");
    expect(storage.length).toBe(0);
    expect(useFreshDraft("grade:s1")[0]).toBe("");
  });

  it("never shows one assignment's draft on another", () => {
    useFreshDraft("hand-in:a1")[1]("For a1");
    expect(useDraft("hand-in:a2")[0]).toBe("");
    useDraft("hand-in:a2")[1]("For a2");
    expect(useDraft("hand-in:a2")[0]).toBe("For a2");
    expect(useDraft("hand-in:a1")[0]).toBe("For a1");
  });

  it("keeps typing in memory when storage throws", () => {
    vi.stubGlobal("localStorage", broken());
    const [, set, forget] = useFreshDraft("message:t1");
    expect(() => set("Hello")).not.toThrow();
    expect(useDraft("message:t1")[0]).toBe("Hello");
    expect(() => forget()).not.toThrow();
  });

  it("keeps nothing, and never throws, where even reaching storage throws (blocked site data)", () => {
    setDraftOwner("student-a");
    vi.stubGlobal("localStorage", undefined);
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get: () => {
        throw new DOMException("blocked", "SecurityError");
      },
    });
    expect(deviceStorage()).toBeUndefined();
    expect(() => saveDraft(deviceStorage(), "quiz-log:a", "[]")).not.toThrow();
    expect(readDraft(deviceStorage(), "quiz-log:a")).toBe("");
  });
});
