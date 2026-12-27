import { describe, expect, test } from "bun:test"
import type {
  ThreadActivity,
  ThreadMessage,
  ThreadReadResult,
} from "@worktable/types"

import { applyPostedThreadMessage } from "./use-thread-mutations"

const createdAt = "2026-08-15T10:00:00.000Z"

function message(
  sequence: number,
  body = `Message ${sequence}`
): ThreadMessage {
  return {
    id: `msg_message${String(sequence).padStart(8, "0")}`,
    sequence,
    authorIdentityId: "idt_finnparticipant",
    authorMemberId: "ptc_finnparticipant",
    notifyIdentityIds: [],
    body,
    idempotencyKey: `message-${sequence}`,
    createdAt,
  }
}

function result(
  messages: ThreadMessage[],
  input: {
    revision: number
    oldestCursor: number
    hasOlder: boolean
    activities?: ThreadActivity[]
  }
): ThreadReadResult {
  return {
    location: { kind: "worktable" },
    thread: {
      type: "worktable.thread",
      version: 3,
      id: "thr_refreshmerge1",
      location: { kind: "worktable" },
      title: "Refresh merge",
      members: [
        {
          id: "ptc_finnparticipant",
          kind: "agent",
          name: "Finn",
          addedAt: createdAt,
        },
      ],
      identities: [
        {
          id: "idt_finnparticipant",
          memberId: "ptc_finnparticipant",
          name: "Finn",
          default: true,
          status: "active",
          createdAt,
          updatedAt: createdAt,
        },
      ],
      revision: input.revision,
      messages,
      createdAt,
      updatedAt: createdAt,
    },
    messages,
    cursor: messages.at(-1)?.sequence ?? 0,
    oldestCursor: input.oldestCursor,
    hasOlder: input.hasOlder,
    hasNewer: false,
    activities: input.activities ?? [],
    viewerMemberId: "ptc_finnparticipant",
    viewerIdentityId: "idt_finnparticipant",
    viewerParticipantId: "ptc_finnparticipant",
  }
}

describe("thread query refresh", () => {
  test("shows a posted reply from the response once, and asks for a read across a gap", () => {
    const current = result([message(1), message(2)], {
      revision: 2,
      oldestCursor: 1,
      hasOlder: false,
    })
    const posted = (sequence: number) => ({
      threadId: current.thread.id,
      location: current.location,
      messageId: message(sequence).id,
      cursor: sequence,
      createdThread: false,
      replies: [],
      timedOut: false,
      message: message(sequence, "My reply"),
    })

    const shown = applyPostedThreadMessage(current, posted(3))
    expect(shown.complete).toBe(true)
    expect(shown.thread?.messages.map((entry) => entry.sequence)).toEqual([
      1, 2, 3,
    ])
    expect(shown.thread?.thread.messages).toEqual(shown.thread?.messages)
    expect(shown.thread?.cursor).toBe(3)
    // The thread's own update may have shown it first.
    expect(applyPostedThreadMessage(shown.thread, posted(3)).thread).toBe(
      shown.thread
    )
    // Messages this tab has not seen sit between: read the thread.
    expect(applyPostedThreadMessage(current, posted(5)).complete).toBe(false)
  })
})
