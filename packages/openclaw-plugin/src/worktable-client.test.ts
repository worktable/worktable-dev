import { describe, expect, it } from "bun:test"
import { claimAskingForComments, McpWorktableClient, TURNS_REFUSAL_MS } from "./worktable-client.js"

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

  it("recovers from failed initialization with one shared fresh handshake", async () => {
    let initializations = 0
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        if (request.method !== "POST")
          return new Response(null, { status: 405 })
        const rpc = (await request.json()) as { id?: number; method: string }
        if (rpc.method === "initialize") {
          initializations += 1
          if (initializations === 1)
            return new Response("Unavailable", { status: 503 })
          return Response.json({
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              protocolVersion: "2025-03-26",
              capabilities: { tools: {} },
              serverInfo: { name: "recovery-test", version: "1" },
            },
          })
        }
        if (rpc.id === undefined) return new Response(null, { status: 202 })
        return Response.json({
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            content: [
              { type: "text", text: JSON.stringify({ participants: [] }) },
            ],
          },
        })
      },
    })
    const client = new McpWorktableClient(server.url.href, "test-token")
    try {
      // A stopped caller starts no handshake that could fail unobserved.
      const realFetch = globalThis.fetch
      let requests = 0
      globalThis.fetch = ((...args: Parameters<typeof fetch>) => {
        requests += 1
        return realFetch(...args)
      }) as typeof fetch
      try {
        await expect(client.participants(AbortSignal.abort())).rejects.toThrow()
      } finally {
        globalThis.fetch = realFetch
      }
      expect(requests).toBe(0)
      await expect(client.participants()).rejects.toThrow()
      expect(
        await Promise.all([client.participants(), client.participants()])
      ).toEqual([[], []])
      expect(initializations).toBe(2)
    } finally {
      await client.close()
      await server.stop(true)
    }
  })

  it("answers recovered comments once per send, skips gone ones, and fails the send while Worktable is down", async () => {
    const replies: string[] = []
    let down = false
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        const rpc = (await request.json()) as {
          id?: number
          method: string
          params?: { arguments?: { request?: { annotationId?: string } } }
        }
        if (rpc.id === undefined) return new Response(null, { status: 202 })
        if (rpc.method === "initialize")
          return Response.json({
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              protocolVersion: "2025-03-26",
              capabilities: { tools: {} },
              serverInfo: { name: "answers-test", version: "1" },
            },
          })
        const annotationId = rpc.params?.arguments?.request?.annotationId ?? ""
        if (annotationId === "ann_down" && down)
          return new Response("Unavailable", { status: 503 })
        if (annotationId === "ann_gone")
          return Response.json({
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              isError: true,
              content: [{ type: "text", text: "Annotation not found: ann_gone" }],
            },
          })
        replies.push(annotationId)
        return Response.json({
          jsonrpc: "2.0",
          id: rpc.id,
          result: { content: [{ type: "text", text: "{}" }] },
        })
      },
    })
    const client = new McpWorktableClient(server.url.href, "test-token")
    const send = (deliveryId: string) =>
      client.answerComments({
        spaceId: "demo",
        annotationIds: ["ann_first", "ann_gone", "ann_down"],
        body: "Done.",
        deliveryId,
      })
    try {
      down = true
      await expect(send("out_1")).rejects.toThrow()
      down = false
      expect(await send("out_1")).toEqual(["ann_first", "ann_down"])
      expect(replies).toEqual(["ann_first", "ann_down"])
      // Another send with the same words is another answer.
      await send("out_2")
      expect(replies).toEqual(["ann_first", "ann_down", "ann_first", "ann_down"])
    } finally {
      await client.close()
      server.stop(true)
    }
  })})
