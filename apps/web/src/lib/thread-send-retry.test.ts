import { describe, expect, it } from "bun:test"
import { retainThreadSend } from "./thread-send-retry"

const intent = (responseIdentityId: string | null, body = "Ship it?") =>
  JSON.stringify({
    kind: "reply",
    location: { kind: "worktable" },
    threadId: "thr_1",
    body,
    recipientId: null,
    notifyIdentityIds: [],
    responseIdentityId,
    inReplyTo: null,
    responseTo: null,
  })

describe("retrying a thread send", () => {
  it("sends the same message again after a lost response, even once the thread names responders another way", () => {
    let created = 0
    const create = () => `thread-reply_${++created}`
    // Sent with Atlas as its responder; the response was lost.
    const first = retainThreadSend(undefined, intent("atlas"), create)
    // The thread now loads as a chat, which drops a chosen responder.
    const retry = retainThreadSend(first.submission, intent(null), create)

    expect(retry.submission.idempotencyKey).toBe(
      first.submission.idempotencyKey
    )
    expect(retry.responseIdentityId).toBe("atlas")
    expect(created).toBe(1)
  })

  it("starts a new message when the draft itself changed", () => {
    let created = 0
    const create = () => `thread-reply_${++created}`
    const first = retainThreadSend(undefined, intent("atlas"), create)
    const edited = retainThreadSend(
      first.submission,
      intent(null, "Ship it today?"),
      create
    )
    expect(edited.submission.idempotencyKey).not.toBe(
      first.submission.idempotencyKey
    )
    expect(edited.responseIdentityId).toBeUndefined()
  })
})
