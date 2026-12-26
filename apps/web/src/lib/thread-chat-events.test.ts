import { describe, expect, it } from "bun:test"
import { QueryClient } from "@tanstack/react-query"
import type { ThreadLocation, ThreadReadResult } from "@worktable/types"
import { applyThreadChatEvent, withLiveChat } from "./thread-chat-events"
import { threadQueryKeys } from "./threads-queries"

const here: ThreadLocation = { kind: "space", spaceId: "launch" }

function read(
  threadId: string,
  places: { memberId: string; sequence: number }[],
  extra: Partial<ThreadReadResult> = {}
): ThreadReadResult {
  return {
    thread: { id: threadId, revision: 1, messages: [] },
    places,
    turns: [],
    turnsVersion: 1,
    openAsks: [],
    ...extra,
  } as unknown as ThreadReadResult
}

describe("live chat state", () => {
  it("keeps a place, a turn and an open ask the socket showed when an older read lands after it", () => {
    const client = new QueryClient()
    const key = threadQueryKeys.detail(here, "thr_live")
    client.setQueryData(
      key,
      read("thr_live", [{ memberId: "ana", sequence: 1 }])
    )

    // Ana reads on, Atlas takes a turn, and an ask closes.
    applyThreadChatEvent(client, here, {
      type: "thread_places",
      threadId: "thr_live",
      location: here,
      data: [{ memberId: "ana", sequence: 2 }],
    })
    applyThreadChatEvent(client, here, {
      type: "thread_activity",
      threadId: "thr_live",
      location: here,
      turns: [{ memberId: "atlas", identityId: "atlas" }],
      turnsVersion: 5,
    })
    applyThreadChatEvent(client, here, {
      type: "thread_update",
      threadId: "thr_live",
      location: here,
      data: { revision: 3 },
      openAsks: [],
    })
    // A detail read that started before them lands now.
    client.setQueryData(
      key,
      read("thr_live", [{ memberId: "ana", sequence: 1 }], {
        turns: [],
        turnsVersion: 4,
        openAsks: [{ messageId: "m1", identityId: "atlas" }],
      })
    )

    const shown = withLiveChat(
      here,
      client.getQueryData<ThreadReadResult>(key)!
    )
    expect(shown.places).toEqual([{ memberId: "ana", sequence: 2 }])
    expect(shown.turns).toEqual([{ memberId: "atlas", identityId: "atlas" }])
    expect(shown.openAsks).toEqual([])
  })
})
