import { describe, expect, it } from "bun:test"
import { createServer, type Socket } from "node:net"
import {
  claimAskingForComments,
  claimWithThreadLocations,
  TURNS_REFUSAL_MS,
  McpWorktableClient,
} from "./worktable-client.js"

describe("OpenClaw Worktable client", () => {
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

  it("reads streamed responses and keeps JSON-RPC error codes", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        const rpc = (await request.json()) as {
          id?: number
          method: string
          params?: { arguments?: { request?: { spaceId?: string } } }
        }
        if (rpc.id === undefined) return new Response(null, { status: 202 })
        const reply =
          rpc.method === "initialize"
            ? {
                result: {
                  protocolVersion: "2025-06-18",
                  capabilities: { tools: {} },
                  serverInfo: { name: "stream-test", version: "1" },
                },
              }
            : rpc.params?.arguments?.request?.spaceId
              ? {
                  result: {
                    content: [
                      { type: "text", text: JSON.stringify({ threads: [] }) },
                    ],
                  },
                }
              : { error: { code: -32602, message: "Unknown field" } }
        // Interleave a progress notification before the response, as a
        // streaming server may.
        const body =
          `event: message\r\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: { progress: 1 } })}\r\n\r\n` +
          `event: message\r\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: rpc.id, ...reply })}\r\n\r\n`
        // Deliver it in pieces so lines and CRLFs split across chunks.
        const bytes = new TextEncoder().encode(body)
        const chunks = new ReadableStream<Uint8Array>({
          start(controller) {
            for (let i = 0; i < bytes.length; i += 7)
              controller.enqueue(bytes.slice(i, i + 7))
            controller.close()
          },
        })
        return new Response(chunks, {
          headers: { "Content-Type": "text/event-stream" },
        })
      },
    })
    const client = new McpWorktableClient(server.url.href, "test-token")
    try {
      await expect(client.listThreads()).rejects.toMatchObject({
        code: -32602,
      })
      expect(await client.listThreads("space_1")).toEqual([])
    } finally {
      await client.close()
      await server.stop(true)
    }
  })

  it("closes an initialization request before it becomes connected", async () => {
    let markRequested!: () => void
    const requested = new Promise<void>((resolve) => {
      markRequested = resolve
    })
    const sockets = new Set<Socket>()
    const server = createServer((socket) => {
      sockets.add(socket)
      socket.on("data", () => markRequested())
      socket.on("close", () => sockets.delete(socket))
      // Accept the HTTP request but deliberately never finish initialization.
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("No test port")
    const client = new McpWorktableClient(
      `http://127.0.0.1:${address.port}`,
      "test-token"
    )
    // Observe the rejection immediately, including if shutdown races the request.
    const pending = client.participants().then(
      () => "connected",
      () => "closed"
    )
    try {
      await requested
      await client.close()
      expect(await pending).toBe("closed")
      await expect(client.participants()).rejects.toThrow("closed")
    } finally {
      await client.close()
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      )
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
  })

  it("carries the Worktable a claim names, on agent previews only", async () => {
    let named = true
    const delivery = { messageId: "msg_one", threadId: "thr_one", leaseId: "lease_one" }
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        const rpc = (await request.json()) as { id?: number; method: string }
        if (rpc.id === undefined) return new Response(null, { status: 202 })
        const data = {
          delivery,
          ...(named ? { worktable: { handle: "p3x8w2ra", name: "Acme" } } : {}),
        }
        return Response.json({
          jsonrpc: "2.0",
          id: rpc.id,
          result:
            rpc.method === "initialize"
              ? { protocolVersion: "2025-11-25", capabilities: { tools: {} } }
              : { content: [{ type: "text", text: JSON.stringify(data) }] },
        })
      },
    })
    const client = new McpWorktableClient(server.url.href, "test-token")
    try {
      expect(await client.claim(0)).toMatchObject({
        ...delivery,
        worktable: { handle: "p3x8w2ra", name: "Acme" },
      })
      named = false
      expect(await client.claim(0)).toEqual(delivery as never)
    } finally {
      await client.close()
      await server.stop(true)
    }
  })

  it("advertises location support while claiming deliveries", async () => {
    const requests: Array<Record<string, unknown>> = []
    const result = await claimWithThreadLocations(async (request) => {
      requests.push(request)
      return { delivery: null }
    }, 25)

    expect(requests).toEqual([
      {
        action: "claim",
        waitSeconds: 25,
        threadLocationVersion: 2,
        guestMessages: true,
      },
    ])
    expect(result).toEqual({ delivery: null })
    const failure = Object.assign(new Error("Unauthorized"), { code: 401 })
    await expect(
      claimWithThreadLocations(() => Promise.reject(failure), 0)
    ).rejects.toBe(failure)
  })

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

  it("asks for comments until a Worktable refuses the option, then claims without it", async () => {
    const asks = { comments: true }
    const requests: Array<Record<string, unknown>> = []
    const older = async (request: Record<string, unknown>) => {
      requests.push(request)
      if ("comments" in request)
        throw new Error('Invalid arguments: Unrecognized key: "comments"')
      return { delivery: null }
    }
    expect(await claimAskingForComments(older, 0, asks)).toEqual({
      delivery: null,
    })
    await claimAskingForComments(older, 0, asks)
    expect(requests.map((request) => "comments" in request)).toEqual([
      true,
      false,
      false,
    ])
    // Any other failure is the claim's, not the option's.
    const failure = Object.assign(new Error("Unauthorized"), { code: 401 })
    await expect(
      claimAskingForComments(() => Promise.reject(failure), 0, {
        comments: true,
      })
    ).rejects.toBe(failure)
  })
})
