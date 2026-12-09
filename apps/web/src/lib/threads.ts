import type { Thread } from "@workspace/contract"

/** A thread is unread when someone else wrote last and the person hasn't opened it since. */
export function isUnread(
  thread: Pick<Thread, "messages" | "readAt">,
  personId: string
) {
  const last = thread.messages.at(-1)
  if (!last || last.authorId === personId) return false
  const read = thread.readAt[personId]
  return !read || read < last.sentAt
}
