import { describe, expect, it } from "bun:test"
import { QueryClient } from "@tanstack/react-query"
import type { ThreadLocation, ThreadReadResult } from "@worktable/types"
import { applyThreadChatEvent, withLiveChat } from "./thread-chat-events"
import { threadQueryKeys } from "./threads-queries"

const here: ThreadLocation = { kind: "space", spaceId: "launch" }
const elsewhere: ThreadLocation = { kind: "space", spaceId: "other" }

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

  it("keeps the socket's held turns over a read of the same delivery state", () => {
    const client = new QueryClient()
    const key = threadQueryKeys.detail(here, "thr_tie")
    client.setQueryData(
      key,
      read("thr_tie", [], { turns: [], turnsVersion: 7 })
    )
    withLiveChat(here, client.getQueryData<ThreadReadResult>(key)!)
    const holding = [{ memberId: "atlas", identityId: "atlas" }]
    applyThreadChatEvent(client, here, {
      type: "thread_activity",
      threadId: "thr_tie",
      location: here,
      turns: holding,
      turnsVersion: 7,
    })
    // A read from that same reading lands again afterwards.
    client.setQueryData(
      key,
      read("thr_tie", [], { turns: [], turnsVersion: 7 })
    )
    expect(
      withLiveChat(here, client.getQueryData<ThreadReadResult>(key)!).turns
    ).toEqual(holding)
  })

  it("clears an ask answered while the thread is open, with no read again", () => {
    const client = new QueryClient()
    const key = threadQueryKeys.detail(here, "thr_asks")
    const waiting = { messageId: "m1", identityId: "atlas" }
    client.setQueryData(
      key,
      read("thr_asks", [], { openAsks: [waiting], openAsksRevision: 1 })
    )
    expect(
      withLiveChat(here, client.getQueryData<ThreadReadResult>(key)!).openAsks
    ).toEqual([waiting])
    // As the socket does: the thread update lands first, moving the thread's
    // revision on, and its asks follow.
    const current = client.getQueryData<ThreadReadResult>(key)!
    client.setQueryData(key, {
      ...current,
      thread: { ...current.thread, revision: 2 },
    })
    applyThreadChatEvent(client, here, {
      type: "thread_update",
      threadId: "thr_asks",
      location: here,
      data: { revision: 2 },
      openAsks: [],
    })
    expect(
      withLiveChat(here, client.getQueryData<ThreadReadResult>(key)!).openAsks
    ).toEqual([])
  })

  it("leaves the open thread alone for the same thread ID in another Space", () => {
    const client = new QueryClient()
    const key = threadQueryKeys.detail(here, "thr_twin")
    client.setQueryData(
      key,
      read("thr_twin", [{ memberId: "ana", sequence: 1 }])
    )
    applyThreadChatEvent(client, here, {
      type: "thread_places",
      threadId: "thr_twin",
      location: elsewhere,
      data: [{ memberId: "ana", sequence: 9 }],
    })
    expect(
      withLiveChat(here, client.getQueryData<ThreadReadResult>(key)!).places
    ).toEqual([{ memberId: "ana", sequence: 1 }])
  })
})
