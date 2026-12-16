// Text people are still writing stays on the device, so a refresh or a dropped connection never
// loses it (ADR 0003). Signing out wipes it.
import { useState } from "react";

const PREFIX = "school-os:draft:";
export type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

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

// Storage can throw on any call (a full quota, a private window, blocked site data); a draft then
// lives only in memory instead of breaking the keystroke.
function safely<T>(run: () => T): T | undefined {
  try {
    return run();
  } catch {
    return undefined;
  }
}

// `storage` is undefined where the browser blocks site data: nothing is kept then.
export const readDraft = (storage: DraftStorage | undefined, key: string) =>
  (owner && storage && safely(() => storage.getItem(stored(key)))) || "";

export function saveDraft(storage: DraftStorage | undefined, key: string, text: string) {
  if (!owner || !storage) return;
  safely(() => (text ? storage.setItem(stored(key), text) : storage.removeItem(stored(key))));
}

export function clearDrafts(storage: DraftStorage) {
  safely(() => {
    const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
    for (const key of keys) if (key?.startsWith(PREFIX)) storage.removeItem(key);
  });
}

/** The browser's localStorage, or undefined where even reaching it throws (blocked site data). */
export const deviceStorage = (): DraftStorage | undefined => safely(() => globalThis.localStorage);

/**
 * A text field's value, saved on the device as the person types. Call `set("")` once it is sent.
 * `key` names the field, such as `message:<threadId>`. `initial` is the saved text an edit starts
 * from; `forget` drops the draft but keeps the field's text, for a form that stays filled after saving.
 * When `key` changes (another assignment or section on the same screen), the field shows that
 * key's draft, never the last one's text.
 */
export function useDraft(key: string, initial = "") {
  const load = () => readDraft(deviceStorage(), key) || initial;
  const [state, setState] = useState(() => ({ key, text: load() }));
  const text = state.key === key ? state.text : load();
  const set = (next: string) => {
    setState({ key, text: next });
    saveDraft(deviceStorage(), key, next);
  };
  const forget = () => saveDraft(deviceStorage(), key, "");
  return [text, set, forget] as const;
}
