import { describe, expect, it } from "bun:test"
import type { OpenClawConfig } from "openclaw/plugin-sdk/channel-core"
import { worktableChannel } from "./channel.js"

describe("Worktable channel outbound route", () => {
  it("keeps an answer OpenClaw finished alone for its own identity's turn, and fails rather than drop one it can't keep", async () => {
    const { mkdtemp, readFile, rm, writeFile } = await import("node:fs/promises")
    const { tmpdir } = await import("node:os")
    const { join } = await import("node:path")
    const { createOpenClawReplyOutbox } = await import("./reply-outbox.js")
    const stateDir = await mkdtemp(join(tmpdir(), "worktable-outbound-"))
    const previous = process.env.OPENCLAW_STATE_DIR
    process.env.OPENCLAW_STATE_DIR = stateDir
    try {
      const cfg = {
        channels: { worktable: { server: "https://personal.example.com", token: "wt_personal" } },
      } as unknown as OpenClawConfig
      const outbox = createOpenClawReplyOutbox()
      const reply = (identity: string) => ({
        location: { kind: "space" as const, spaceId: "launch" },
        spaceId: "launch",
        threadId: "thr_shared",
        inReplyTo: `msg_${identity}`,
        responseTo: `msg_${identity}`,
        authorIdentityId: identity,
        body: "",
        idempotencyKey: `key_${identity}`,
      })
      // Two identities of one agent, each with a turn in the same thread.
      await outbox.beginTurn("thread:launch/thr_shared", { eventId: "ev_default", reply: reply("idt_default") })
      await outbox.beginTurn("thread:launch/thr_shared/idt_research", { eventId: "ev_research", reply: reply("idt_research") })
      const send = (worktableChannel.outbound as unknown as {
        sendText(ctx: unknown): Promise<unknown>
      }).sendText
      await send({ cfg, to: "thread:launch/thr_shared/idt_research", text: "Research answer." } as never)
      await send({ cfg, to: "thread:launch/thr_shared", text: "Default answer." } as never)
      expect(await outbox.get("ev_research")).toMatchObject({ authorIdentityId: "idt_research", body: "Research answer." })
      expect(await outbox.get("ev_default")).toMatchObject({ authorIdentityId: "idt_default", body: "Default answer." })
      // Sent again, it is kept once.
      await send({ cfg, to: "thread:launch/thr_shared", text: "Default answer." } as never)
      expect((await outbox.get("ev_default"))?.body).toBe("Default answer.")
      // The outbox can't be read: delivery fails, to be tried again, rather than the answer being lost.
      const kept = join(stateDir, "plugins", "worktable", "reply-outbox.json")
      await writeFile(kept, "{ not json")
      await expect(send({ cfg, to: "thread:launch/thr_shared", text: "Another." } as never)).rejects.toMatchObject({
        code: "DURABLE_REPLY_OUTBOX_UNAVAILABLE",
      })
      expect(await readFile(kept, "utf8")).toBe("{ not json")
      await rm(stateDir, { recursive: true, force: true })
    } finally {
      if (previous === undefined) delete process.env.OPENCLAW_STATE_DIR
      else process.env.OPENCLAW_STATE_DIR = previous
    }
  })
})
