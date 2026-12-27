import { expect, test } from "bun:test"

import { continueThread } from "./thread-updates"
import type { ThreadReadResult } from "./threads"

function read(from: number, to: number, body = "", id = "thr_a") {
  const messages = Array.from({ length: to - from + 1 }, (_, index) => ({
    id: "msg_" + (from + index),
    sequence: from + index,
    body,
  }))
  return {
    thread: { id, revision: to, messages },
    messages,
    activities: messages.map((message) => ({ messageId: message.id })),
    cursor: to,
    oldestCursor: from,
    hasOlder: from > 1,
    hasNewer: false,
  } as unknown as ThreadReadResult
}

test("reading a thread again keeps the earlier messages already loaded", () => {
  const next = continueThread(read(5, 9, "new"), read(1, 6, "old"))
  expect(next.messages.map((message) => message.sequence)).toEqual([
    1, 2, 3, 4, 5, 6, 7, 8, 9,
  ])
  expect(next.messages.map((message) => message.body)).toEqual([
    ...Array(4).fill("old"),
    ...Array(5).fill("new"),
  ])
  expect(next.thread.messages).toEqual(next.messages)
  expect(next.activities).toHaveLength(9)
  expect(next.hasOlder).toBe(false)
  expect(next.oldestCursor).toBe(1)
})

test("messages missed in between leave only the new reading", () => {
  const next = read(8, 12)
  expect(continueThread(next, read(1, 5))).toBe(next)
  expect(continueThread(next, read(1, 9, "", "thr_b"))).toBe(next)
  expect(continueThread(next, undefined)).toBe(next)
})
