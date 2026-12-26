import { describe, expect, test } from "bun:test"

import {
  parseThreadDrafts,
  serializeThreadDrafts,
  type ThreadDraftCollection,
} from "./thread-drafts"
import { threadDraftBody } from "./thread-content"
import { retainThreadSubmission } from "./thread-submission"

describe("thread draft persistence", () => {
  test("round-trips location-isolated values, intent, and submission identity", () => {
    const drafts: ThreadDraftCollection = {
      "worktable:thr_same": {
        key: "worktable:thr_same",
        value: "Review 〔Launch〕",
        audience: { id: "private", agent: "idn_maya" },
        docs: [
          {
            token: "〔Launch〕",
            path: "launch",
            spaceId: "product",
            documentId: "doc_launch",
          },
        ],
        uploads: [
          {
            key: "upload-1",
            name: "@Finn.png",
            file: { id: "att_" + "a".repeat(32), name: "@Finn.png", size: 200 },
          },
        ],
        recipientId: "ptc_atlas",
        notifyIdentityIds: ["idn_finn"],
        responseIdentityId: "idn_maya",
        replyTo: "msg_question",
        responseTo: "msg_question",
        submission: {
          fingerprint: "same intent",
          idempotencyKey: "thread-post_stable",
        },
        updatedAt: 2,
      },
      "space:product:thr_same": {
        key: "space:product:thr_same",
        value: "In Product 〔Pending〕",
        audience: { id: "inv_jo" },
        docs: [
          {
            token: "〔Pending〕",
            path: "pending",
            spaceId: "product",
            documentId: "",
          },
        ],
        updatedAt: 1,
      },
    }

    const restored = parseThreadDrafts(serializeThreadDrafts(drafts))
    expect(restored).toEqual(drafts)
    const body = threadDraftBody(restored["worktable:thr_same"]!)
    expect(body).toContain(
      "[Launch](/spaces/product/documents/launch?wtRef=doc_launch)"
    )
    expect(body).toContain("/threads/files/att_")
    expect(body).not.toContain("@Finn")
    expect(
      retainThreadSubmission(
        restored["worktable:thr_same"]?.submission,
        "same intent",
        () => "thread-post_rotated"
      ).idempotencyKey
    ).toBe("thread-post_stable")
  })
})
