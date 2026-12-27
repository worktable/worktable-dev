import type {
  Thread,
  ThreadActivity,
  ThreadListItem,
  ThreadLocation,
  ThreadReadResult,
} from "./threads"
import { threadLocationKey } from "./constants"

// How a client that already holds a thread applies a change the server sent,
// so the web app and the mobile app show the same thread without reading it again.

/**
 * The open window keeps its oldest message and gains everything newer. A
 * payload older than what is shown changes nothing.
 */
export function withThreadPayload(
  current: ThreadReadResult,
  thread: Thread
): ThreadReadResult {
  if (thread.revision < current.thread.revision) return current
  const messages = thread.messages.filter(
    (message) => message.sequence >= current.oldestCursor
  )
  const firstSequence = thread.messages[0]?.sequence
  return {
    ...current,
    thread: { ...thread, messages },
    messages,
    cursor: messages.at(-1)?.sequence ?? current.cursor,
    hasOlder:
      firstSequence !== undefined &&
      firstSequence < (messages[0]?.sequence ?? Number.POSITIVE_INFINITY),
    hasNewer: false,
  }
}

/** One agent's progress on one message, unless a later step is already shown. */
export function withThreadActivity(
  current: ThreadReadResult,
  activity: ThreadActivity
): ThreadReadResult {
  const same = (item: ThreadActivity) =>
    item.messageId === activity.messageId &&
    item.identityId === activity.identityId
  const previous = current.activities.find(same)
  const next =
    previous && previous.revision > activity.revision ? previous : activity
  const sequence = (messageId: string) =>
    current.thread.messages.find((message) => message.id === messageId)
      ?.sequence ?? Number.MAX_SAFE_INTEGER
  const activities = current.activities
    .filter((item) => !same(item))
    .concat(next)
    .sort((a, b) => sequence(a.messageId) - sequence(b.messageId))
  return { ...current, activities, activity: activities.at(-1) }
}

/** Whether a list row should show this progress in place of what it shows. */
export function shouldReplaceThreadSummaryActivity(
  current: ThreadActivity | undefined,
  incoming: ThreadActivity,
  messages: ThreadReadResult["thread"]["messages"],
  latestMessageId?: string
): boolean {
  if (!current) return true
  if (current.messageId === incoming.messageId) {
    return incoming.revision >= current.revision
  }
  if (current.messageId === latestMessageId) return false
  if (incoming.messageId === latestMessageId) return true
  const sequence = (messageId: string) =>
    messages.find((message) => message.id === messageId)?.sequence
  const currentSequence = sequence(current.messageId)
  const incomingSequence = sequence(incoming.messageId)
  return (
    currentSequence !== undefined &&
    incomingSequence !== undefined &&
    incomingSequence >= currentSequence
  )
}

/** The same progress in a list of threads. */
export function withListActivity(
  threads: ThreadListItem[],
  location: ThreadLocation,
  threadId: string,
  activity: ThreadActivity,
  messages: ThreadReadResult["thread"]["messages"] = []
): ThreadListItem[] {
  return threads.map((thread) =>
    thread.id === threadId &&
    threadLocationKey(thread.location) === threadLocationKey(location) &&
    shouldReplaceThreadSummaryActivity(
      thread.activity,
      activity,
      messages,
      thread.lastMessage.id
    )
      ? { ...thread, activity }
      : thread
  )
}

/** The threads a view shows, from the list it reads. */
export function threadsInView(
  threads: ThreadListItem[],
  view: "people" | "agents" | "all" | "archived"
): ThreadListItem[] {
  if (view === "all" || view === "archived") return threads
  const withPeople = view === "people"
  return threads.filter(
    (thread) =>
      thread.members.some((member) => member.kind === "human") === withPeople
  )
}

/**
 * A new reading of a thread's latest messages, with the older ones already
 * loaded still above them. If messages were missed between the two, only the
 * new reading stands.
 */
export function continueThread(
  read: ThreadReadResult,
  held: ThreadReadResult | undefined
): ThreadReadResult {
  const start = read.messages[0]?.sequence
  if (!held || held.thread.id !== read.thread.id || start === undefined)
    return read
  const older = held.messages.filter((message) => message.sequence < start)
  if (!older.length || older.at(-1)!.sequence < start - 1) return read
  const kept = new Set(older.map((message) => message.id))
  const messages = [...older, ...read.messages]
  return {
    ...read,
    thread: { ...read.thread, messages },
    messages,
    activities: [
      ...held.activities.filter((activity) => kept.has(activity.messageId)),
      ...read.activities.filter((activity) => !kept.has(activity.messageId)),
    ],
    oldestCursor: older[0]!.sequence,
    hasOlder: held.hasOlder,
  }
}
