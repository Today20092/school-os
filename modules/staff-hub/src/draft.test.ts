// @vitest-environment happy-dom
import { PersonId, type HubTarget } from "@school-os/contract";
import { setDraftOwner } from "@school-os/ui/lib/drafts";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { readdressed, useComposerDraft, type Moved } from "./draft.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const [stays, leaves] = [PersonId.parse("staff-1"), PersonId.parse("staff-2")];
const draft = {
  body: "Lunch duty?",
  files: [],
  mentions: [stays, leaves],
  everyone: true,
  silent: true,
  poll: {
    question: "Which day?",
    options: ["Sunday", "Monday"],
    anonymous: false,
    mode: "one" as const,
    results: "immediate" as const,
    eligible: [leaves],
    changes: true,
    suggestions: false,
    closesAt: null,
  },
  scheduledAt: "2026-12-11T12:00:00.000Z",
  quote: { messageId: "m1", sourceEditedAt: null, passage: "Earlier words" },
  title: "Duty",
  clientId: "first",
  audience: "old readers",
};

// The poll keeps its voters: an empty list would let everyone vote.
it("takes what was typed to new readers, without a quote or alerts they can't have", () => {
  const next = readdressed(draft, "new readers", { ids: [stays], canPublish: false });
  expect(next).toEqual({
    ...draft,
    audience: "new readers",
    quote: null,
    mentions: [stays],
    everyone: false,
    clientId: next.clientId,
  });
  // A new address is a new message, so the school doesn't take it for a retry of the first.
  expect(next.clientId).not.toBe("first");
});

it("keeps an alert to everyone where the writer may send one", () => {
  expect(readdressed(draft, "", { ids: [stays], canPublish: true }).everyone).toBe(true);
});

/** Opens the box for `target`, does `use` with it, and closes it again. */
async function visit<T>(
  target: HubTarget,
  moved: Moved | undefined,
  use: (box: ReturnType<typeof useComposerDraft>) => T,
) {
  const root = createRoot(document.createElement("div"));
  const seen: ReturnType<typeof useComposerDraft>[] = [];
  function Box() {
    seen.push(useComposerDraft(target, { ids: [stays], canPublish: true }, undefined, moved));
    return null;
  }
  await act(async () => root.render(createElement(Box)));
  const result = await act(async () => use(seen.at(-1)!));
  await act(async () => root.unmount());
  return result;
}

it("goes back to the first people as it was, when an older draft was waiting at the second", async () => {
  setDraftOwner("staff-3");
  const channel: HubTarget = { kind: "channel", channelId: "all", audience: "a1", title: "" };
  const direct: HubTarget = { kind: "direct", recipients: [stays] };
  await visit(direct, undefined, (box) => box.change({ body: "Older words" }));
  await visit(channel, undefined, (box) => box.change({ body: "New words", mentions: [leaves] }));
  const typed = await visit(channel, undefined, (box) => box.carry());

  const back = await visit(direct, typed, (box) => {
    expect(box).toMatchObject({ waiting: true, draft: { body: "New words", mentions: [] } });
    return box.carry();
  });
  await visit(channel, back, (box) =>
    expect(box).toMatchObject({
      changed: false,
      conflict: false,
      draft: { body: "New words", mentions: [leaves] },
    }),
  );
  // Neither was lost, and once settled somewhere new it leaves the place it came from.
  await visit(direct, undefined, (box) => expect(box.draft.body).toBe("Older words"));
  const other: HubTarget = { kind: "channel", channelId: "math", audience: "a2", title: "" };
  await visit(other, typed, (box) => expect(box.changed).toBe(false));
  await visit(channel, undefined, (box) => expect(box.draft.body).toBe(""));
  await visit(other, undefined, (box) => expect(box.draft.body).toBe("New words"));
});
