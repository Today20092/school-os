import { describe, expect, it } from "vitest";
import { clearDrafts, readDraft, saveDraft, setDraftOwner } from "./drafts.ts";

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
});
