// Text people are still writing stays on the device, so a refresh or a dropped connection never
// loses it (ADR 0003). Signing out wipes it.
import { useState } from "react";

const PREFIX = "school-os:draft:";
type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

let owner = "";
/**
 * Drafts belong to the signed-in person, so on a shared device nobody opens another person's
 * half-written message. The app shell sets this before any screen reads a draft. Until it is set,
 * drafts are neither read nor saved, so a missed call can't share them.
 */
export function setDraftOwner(personId: string) {
  owner = personId;
}
const stored = (key: string) => `${PREFIX}${owner}:${key}`;

export const readDraft = (storage: DraftStorage, key: string) =>
  (owner && storage.getItem(stored(key))) || "";

export function saveDraft(storage: DraftStorage, key: string, text: string) {
  if (!owner) return;
  if (text) storage.setItem(stored(key), text);
  else storage.removeItem(stored(key));
}

export function clearDrafts(storage: DraftStorage) {
  const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
  for (const key of keys) if (key?.startsWith(PREFIX)) storage.removeItem(key);
}

// localStorage can throw (private windows, blocked site data); a draft then lives only in memory.
const browser = (): DraftStorage | undefined => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
};

/**
 * A text field's value, saved on the device as the person types. Call `set("")` once it is sent.
 * `key` names the field, such as `message:<threadId>`. `initial` is the saved text an edit starts
 * from; `forget` drops the draft but keeps the field's text, for a form that stays filled after saving.
 */
export function useDraft(key: string, initial = "") {
  const [text, setText] = useState(() => {
    const draft = browser()?.getItem(PREFIX + key);
    return draft ?? initial;
  });
  const set = (next: string) => {
    setText(next);
    const storage = browser();
    if (storage) saveDraft(storage, key, next);
  };
  const forget = () => browser()?.removeItem(PREFIX + key);
  return [text, set, forget] as const;
}
