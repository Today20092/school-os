import { describe, expect, it } from "vitest";
import { PersonId, SectionId, type ThreadWithPeople } from "@school-os/contract";

const me = PersonId.parse("me");
const p = PersonId.parse("p");
import { filterThreads, threadClasses } from "./filter.ts";

const person = (id: PersonId, givenName: string, arabicName?: string) => ({
  id,
  schoolId: "s",
  givenName,
  familyName: "Haddad",
  ...(arabicName && { arabicName }),
  roles: ["parent" as const],
  access: [],
});

const thread = (id: string, over: Partial<ThreadWithPeople> = {}): ThreadWithPeople => ({
  id,
  schoolId: "s",
  subject: `Subject ${id}`,
  participantIds: [me, p],
  participants: [person(me, "Sara"), person(p, "Nadia", "نادية حداد")],
  messages: [{ id: `${id}-m0`, authorId: p, body: "Hello", sentAt: "2026-12-09T08:00:00" }],
  readAt: {},
  unread: false,
  starred: false,
  archived: false,
  ...over,
});

describe("filterThreads", () => {
  it("keeps starred threads at the top, each group in its given order", () => {
    const list = [
      thread("a"),
      thread("b", { starred: true }),
      thread("c"),
      thread("d", { starred: true }),
    ];
    expect(filterThreads(list, { folder: "inbox", meId: "me" }).map((t) => t.id)).toEqual([
      "b",
      "d",
      "a",
      "c",
    ]);
  });

  const threads = [
    thread("a", { unread: true, sectionId: SectionId.parse("math"), sectionName: "Math 7" }),
    thread("b", { starred: true, archived: true }),
    thread("c", {
      sectionId: SectionId.parse("geo"),
      sectionName: "Geometry",
      messages: [{ id: "c-m0", authorId: me, body: "Calculator list", sentAt: "2026-12-09" }],
    }),
  ];
  const ids = (f: Parameters<typeof filterThreads>[1]) =>
    filterThreads(threads, f).map((t) => t.id);

  it("puts each thread in the right folders", () => {
    expect(ids({ folder: "inbox", meId: "me" })).toEqual(["a", "c"]);
    expect(ids({ folder: "unread", meId: "me" })).toEqual(["a"]);
    expect(ids({ folder: "starred", meId: "me" })).toEqual(["b"]);
    expect(ids({ folder: "sent", meId: "me" })).toEqual(["c"]);
    expect(ids({ folder: "archived", meId: "me" })).toEqual(["b"]);
  });

  it("narrows by class and searches subject, text and names in either script", () => {
    expect(ids({ folder: "inbox", sectionId: SectionId.parse("geo"), meId: "me" })).toEqual(["c"]);
    expect(ids({ folder: "inbox", q: "CALCULATOR", meId: "me" })).toEqual(["c"]);
    expect(ids({ folder: "inbox", q: "subject a", meId: "me" })).toEqual(["a"]);
    expect(ids({ folder: "inbox", q: "نادية", meId: "me" })).toEqual(["a", "c"]);
    expect(ids({ folder: "inbox", q: "nothing like this", meId: "me" })).toEqual([]);
  });

  it("lists each class once, by name", () => {
    expect(threadClasses(threads)).toEqual([
      { id: "geo", name: "Geometry" },
      { id: "math", name: "Math 7" },
    ]);
  });
});
