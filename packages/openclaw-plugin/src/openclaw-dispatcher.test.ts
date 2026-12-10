import { describe, expect, test } from "bun:test"
import type { OpenClawConfig } from "openclaw/plugin-sdk/channel-core"
import type { PluginRuntime } from "openclaw/plugin-sdk/runtime-store"
import {
  OpenClawAgentDispatcher,
  WORKTABLE_COLLABORATION_PROMPT,
  worktableSessionRoute,
} from "./openclaw-dispatcher.js"
import { splitTopic, TOPIC_REQUEST } from "./thread-topic.js"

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

  test("asks the agent, not OpenClaw's commands, to name a thread nobody named", async () => {
    let context: Record<string, unknown> | undefined
    const runtime = fakeRuntime(async (params) => {
      context = params.ctxPayload as Record<string, unknown>
      const delivery = params.delivery as {
        deliver: (payload: Record<string, unknown>) => Promise<void>
      }
      await delivery.deliver({ text: "Done." })
    })
    await new OpenClawAgentDispatcher({} as OpenClawConfig, runtime).dispatch(
      {
        accountId: "acme",
        threadId: "thr_p3x8w2ra_one",
        messageId: "msg_one",
        body: "/model fast",
        nameThread: true,
        sender: { id: "ptc_ana", kind: "human", name: "Ana" },
        commandAuthorized: true,
      },
      { onWorking: async () => undefined, onReceiving: async () => undefined }
    )
    expect(context?.BodyForAgent).toBe(`/model fast\n\n${TOPIC_REQUEST}`)
    expect(context?.CommandBody).toBe("/model fast")
  })

  test("takes a topic only from a first line that is one, and never leaves an empty answer", () => {
    expect(splitTopic("\n# Topic: “Release checklist”.\nIt is ready.")).toEqual({
      topic: "Release checklist",
      body: "It is ready.",
    })
    expect(splitTopic("Topic: Setup\n\n    npm ci\n    npm test").body).toBe("    npm ci\n    npm test")
    for (const answer of ["Topic: Release checklist", "It is ready.\nTopic: Release checklist"]) {
      expect(splitTopic(answer)).toEqual({ body: answer })
    }
    const long = splitTopic(`Topic: ${"word ".repeat(60)}\nBody`)
    expect(long.topic!.length).toBeLessThanOrEqual(160)
    expect(long.topic!.endsWith("…")).toBe(true)
    // Worktable counts UTF-16 units, so an emoji counts twice and stays whole.
    const emoji = splitTopic(`Topic: 🚀${"a".repeat(170)}\nBody`).topic!
    expect(emoji.length).toBeLessThanOrEqual(160)
    expect(emoji.startsWith("🚀")).toBe(true)
    expect(splitTopic(`Topic: ${"a".repeat(159)}🚀\nBody`).topic).toBe(`${"a".repeat(159)}…`)
  })

  test("names the Worktable a wake came from for the agent, never for commands", async () => {
    let context: Record<string, unknown> | undefined
    const runtime = fakeRuntime(async (params) => {
      context = params.ctxPayload as Record<string, unknown>
      const delivery = params.delivery as {
        deliver: (payload: Record<string, unknown>) => Promise<void>
      }
      await delivery.deliver({ text: "Done." })
    })
    await new OpenClawAgentDispatcher({} as OpenClawConfig, runtime).dispatch(
      {
        accountId: "acme",
        threadId: "thr_p3x8w2ra_one",
        messageId: "msg_one",
        body: "/model fast\nShip the launch notes",
        worktable: { handle: "p3x8w2ra", name: "Acme\nTeam" },
        sender: { id: "ptc_ana", kind: "human", name: "Ana" },
        commandAuthorized: true,
      },
      { onWorking: async () => undefined, onReceiving: async () => undefined }
    )
    expect(context?.BodyForAgent).toBe("In Acme Team: /model fast\nShip the launch notes")
    expect(context?.BodyForCommands).toBe("/model fast\nShip the launch notes")
    expect(context?.CommandBody).toBe("/model fast\nShip the launch notes")
    expect((context?.ChannelContext as Record<string, unknown>).worktable).toEqual({
      handle: "p3x8w2ra",
      name: "Acme\nTeam",
    })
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

describe("worktableSessionRoute", () => {
  test("keeps threads isolated while preserving one session per thread", () => {
    const cfg = {} as OpenClawConfig
    const first = worktableSessionRoute(
      cfg,
      "default",
      "connected-agents",
      "thr_one"
    )
    const repeated = worktableSessionRoute(
      cfg,
      "default",
      "connected-agents",
      "thr_one"
    )
    const second = worktableSessionRoute(
      cfg,
      "default",
      "connected-agents",
      "thr_two"
    )
    const copied = worktableSessionRoute(
      cfg,
      "default",
      "copied-space",
      "thr_one"
    )

    // The same thread in another Worktable connected to this OpenClaw.
    const otherWorktable = worktableSessionRoute(
      cfg,
      "acme-team",
      "connected-agents",
      "thr_one"
    )

    expect(repeated).toEqual(first)
    expect(second.sessionKey).not.toBe(first.sessionKey)
    expect(copied.sessionKey).not.toBe(first.sessionKey)
    expect(otherWorktable.sessionKey).not.toBe(first.sessionKey)
    // The first Worktable's sessions keep the keys they always had.
    expect(first.sessionKey).toBe(
      "agent:main:worktable:direct:connected-agents/thr_one"
    )
  })
})
