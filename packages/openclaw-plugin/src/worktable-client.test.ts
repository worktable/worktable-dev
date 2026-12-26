import { describe, expect, it } from "bun:test"
import { claimAskingForComments, TURNS_REFUSAL_MS } from "./worktable-client.js"

describe("OpenClaw Worktable client", () => {
  it("asks for turns, claims without them from a Worktable that refuses them, and asks again later", async () => {
    const asks: { comments: boolean; turnsRefusedAt?: number } = { comments: true }
    const requests: Array<Record<string, unknown>> = []
    let knowsTurns = false
    const worktable = async (request: Record<string, unknown>) => {
      requests.push(request)
      if ("turns" in request && !knowsTurns)
        throw new Error('Invalid arguments: Unrecognized key: "turns"')
      return { delivery: null }
    }
    await claimAskingForComments(worktable, 0, asks, 1_000)
    await claimAskingForComments(worktable, 0, asks, 2_000)
    // Upgraded since: asked again once the refusal is old.
    knowsTurns = true
    await claimAskingForComments(worktable, 0, asks, 1_000 + TURNS_REFUSAL_MS)
    expect(requests.map((request) => request.turns === true)).toEqual([
      true,
      false,
      false,
      true,
    ])
    expect(requests.every((request) => request.comments === true)).toBe(true)
    expect(asks.turnsRefusedAt).toBeUndefined()
  })
})
