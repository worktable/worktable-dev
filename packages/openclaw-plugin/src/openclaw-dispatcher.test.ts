import { describe, expect, test } from "bun:test"
import type { OpenClawConfig } from "openclaw/plugin-sdk/channel-core"
import type { PluginRuntime } from "openclaw/plugin-sdk/runtime-store"
import {
  OpenClawAgentDispatcher,
  WORKTABLE_COLLABORATION_PROMPT,
} from "./openclaw-dispatcher.js"

function fakeRuntime(
  inspect: (params: Record<string, unknown>) => Promise<void> | void
): PluginRuntime {
  const dispatchReply = async (params: Record<string, unknown>) => {
    await inspect(params)
    return { dispatched: true, admission: { kind: "dispatch" } }
  }
  const route = {
    accountId: "default",
    agentId: "main",
    sessionKey: "agent:main:worktable:direct:thr_one",
  }
  return {
    channel: {
      routing: {
        resolveAgentRoute: () => route,
      },
      session: {
        resolveStorePath: () => "/tmp/openclaw-sessions.json",
        readSessionUpdatedAt: () => undefined,
        recordInboundSession: async () => undefined,
      },
      reply: {
        resolveEnvelopeFormatOptions: () => ({}),
        formatAgentEnvelope: ({ body }: { body: string }) => body,
        finalizeInboundContext: (context: Record<string, unknown>) => context,
        dispatchReplyWithBufferedBlockDispatcher: async () => ({
          counts: {},
        }),
      },
      inbound: {
        dispatchReply,
      },
    },
  } as unknown as PluginRuntime
}

describe("OpenClawAgentDispatcher", () => {
  test("uses the channel turn kernel and returns its visible final reply", async () => {
    let dispatched: Record<string, unknown> | undefined
    const runtime = fakeRuntime(async (params) => {
      dispatched = params
      const delivery = params.delivery as {
        deliver: (payload: Record<string, unknown>) => Promise<void>
      }
      await delivery.deliver({ text: "Working details", isReasoning: true })
      // OpenClaw's own failure notice is never the agent's words.
      await delivery.deliver({ text: "⚠️ Agent couldn't generate a response.", isError: true })
      await delivery.deliver({ text: "The durable final answer." })
    })
    const dispatcher = new OpenClawAgentDispatcher(
      {} as OpenClawConfig,
      runtime
    )
    const progress: number[] = []

    const reply = await dispatcher.dispatch(
      {
        accountId: "default",
        spaceId: "connected-agents",
        threadId: "thr_one",
        messageId: "msg_one",
        body: "Please investigate",
        sender: { id: "ptc_finn", kind: "agent", name: "Finn" },
        commandAuthorized: false,
      },
      {
        onWorking: async () => undefined,
        onReceiving: async (characters) => {
          progress.push(characters)
        },
      }
    )

    expect(reply).toBe("The durable final answer.")
    expect(progress).toEqual([25])
    expect(dispatched?.routeSessionKey).toBe(
      "agent:main:worktable:direct:connected-agents/thr_one"
    )
    expect(dispatched?.messageId).toBe("connected-agents/thr_one/msg_one")
    expect(
      (dispatched?.ctxPayload as Record<string, unknown>).OriginatingTo
    ).toBe("thread:connected-agents/thr_one")
    expect(dispatched?.replyOptions).toEqual({
      sourceReplyDeliveryMode: "automatic",
    })
    expect(
      (dispatched?.ctxPayload as Record<string, unknown>).ExplicitDeliverRoute
    ).toBeUndefined()
    expect(
      (dispatched?.ctxPayload as Record<string, unknown>).GroupSystemPrompt
    ).toBe(WORKTABLE_COLLABORATION_PROMPT)
    // OpenClaw commands are for the person who connected it, not this author.
    expect(
      (dispatched?.ctxPayload as Record<string, unknown>).CommandAuthorized
    ).toBe(false)
  })

  test("raises for an interrupted turn and runs its retry under a new ID", async () => {
    // Like OpenClaw, skip a message ID that already reached the agent.
    const seen = new Set<string>()
    const interrupt = new AbortController()
    const runtime = fakeRuntime(async (params) => {
      const context = params.ctxPayload as Record<string, unknown>
      expect(context.CommandAuthorized).toBe(true)
      const messageSid = context.MessageSid as string
      if (seen.has(messageSid)) return
      seen.add(messageSid)
      if (!interrupt.signal.aborted) {
        interrupt.abort()
        return
      }
      const delivery = params.delivery as {
        deliver: (payload: Record<string, unknown>) => Promise<void>
      }
      await delivery.deliver({ text: "The retried answer." })
    })
    const dispatcher = new OpenClawAgentDispatcher(
      {} as OpenClawConfig,
      runtime
    )
    const input = {
      accountId: "default",
      spaceId: "connected-agents",
      threadId: "thr_interrupted",
      messageId: "msg_interrupted",
      body: "Please investigate",
      sender: {
        id: "ptc_requester",
        kind: "human" as const,
        name: "Requester",
      },
      commandAuthorized: true,
    }
    const callbacks = {
      onWorking: async () => undefined,
      onReceiving: async () => undefined,
    }

    await expect(
      dispatcher.dispatch(input, callbacks, interrupt.signal)
    ).rejects.toMatchObject({ code: "OPENCLAW_TURN_INTERRUPTED" })
    expect(await dispatcher.dispatch(input, callbacks)).toBe(
      "The retried answer."
    )
  })
})
