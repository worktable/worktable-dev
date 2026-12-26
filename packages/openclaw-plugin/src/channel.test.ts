import { describe, expect, it } from "bun:test"
import type { OpenClawConfig } from "openclaw/plugin-sdk/channel-core"
import {
  isOnePersonWorktable,
  pairingCompletionOnce,
  resolveWorktableAccount,
  resolveWorktableCommentsTarget,
  worktableAccess,
  worktableChannel,
} from "./channel.js"

describe("Worktable channel account setup", () => {
  it("completes a pairing on the first connection only, retrying after a failure", async () => {
    const attempts: string[] = []
    let fail = true
    const complete = pairingCompletionOnce("PAIR1-CODE2", async (code) => {
      attempts.push(code)
      if (fail) {
        fail = false
        throw new Error("Worktable is restarting")
      }
    })
    await expect(complete()).rejects.toThrow("Worktable is restarting")
    await complete()
    // Reconnects after the completion succeeded do not repeat it.
    await complete()
    await complete()
    expect(attempts).toEqual(["PAIR1-CODE2", "PAIR1-CODE2"])

    const unpaired: string[] = []
    await pairingCompletionOnce(undefined, async (code) => {
      unpaired.push(code)
    })()
    expect(unpaired).toEqual([])
  })

  it("reads each other Worktable from its own settings, never the first one's", () => {
    const cfg = {
      channels: {
        worktable: {
          server: "https://personal.example.com",
          token: "wt_personal",
          ownerMemberId: "ptc_personal_owner",
          trustAllMembers: true,
          accounts: {
            "acme-team": {
              server: "https://acme.example.com",
              token: "wt_acme",
              ownerMemberId: "ptc_acme_team_owner",
            },
          },
        },
      },
    } as unknown as OpenClawConfig
    expect(worktableChannel.config!.listAccountIds(cfg)).toEqual(["default", "acme-team"])
    expect(resolveWorktableAccount(cfg)).toMatchObject({
      server: "https://personal.example.com",
      token: "wt_personal",
      trustAllMembers: true,
      mcpServer: "worktable",
    })
    expect(resolveWorktableAccount(cfg, "acme-team")).toMatchObject({
      accountId: "acme-team",
      server: "https://acme.example.com",
      token: "wt_acme",
      ownerMemberId: "ptc_acme_team_owner",
      trustAllMembers: false,
      mcpServer: "worktable-acme-team",
    })

    // Setup by hand for one account leaves the other as it was.
    const added = worktableChannel.setup!.applyAccountConfig!({
      cfg,
      accountId: "acme-team",
      input: { url: "https://acme.example.com", token: "wt_acme_by_hand" },
    } as never)
    expect(resolveWorktableAccount(added).token).toBe("wt_personal")
    expect(resolveWorktableAccount(added, "acme-team")).toMatchObject({
      token: "wt_acme_by_hand",
      // The same address keeps who it takes direction from.
      ownerMemberId: "ptc_acme_team_owner",
    })
  })

  it("reads the comments a recovered turn answers from its target", () => {
    expect(
      resolveWorktableCommentsTarget(
        "comments:demo-space/ann_abcdefghijkl,ann_mnopqrstuvwx"
      )
    ).toEqual({
      spaceId: "demo-space",
      annotationIds: ["ann_abcdefghijkl", "ann_mnopqrstuvwx"],
    })
    expect(resolveWorktableCommentsTarget("comments:demo-space/")).toBeNull()
    expect(
      resolveWorktableCommentsTarget("thread:demo-space/thr_abcdefghijkl")
    ).toBeNull()
  })

  it("preserves a paired home Space and its owner when standard setup rotates the token", () => {
    const pairedCfg = {
      channels: {
        worktable: {
          server: "http://worktable.test",
          token: "old-token",
          defaultSpaceId: "connected-agents",
          ownerMemberId: "ptc_ownerownerowner",
          trustAllMembers: true,
        },
      },
    } as OpenClawConfig
    const input = {
      url: "http://worktable.test",
      token: "rotated-token",
    }
    expect(
      worktableChannel.setup!.validateInput!({
        cfg: pairedCfg,
        accountId: "default",
        input,
      })
    ).toBeNull()

    const updated = worktableChannel.setup!.applyAccountConfig({
      cfg: pairedCfg,
      accountId: "default",
      input,
    })
    const account = resolveWorktableAccount(updated)
    expect(account).toMatchObject({
      token: "rotated-token",
      defaultSpaceId: "connected-agents",
    })
    expect(worktableChannel.config!.isConfigured!(account, updated)).toBe(true)
    expect(worktableAccess(account)).toEqual({
      ownerMemberId: "ptc_ownerownerowner",
      trustOwnAgents: true,
      trustAllMembers: true,
      trustAllAgents: false,
    })

    // A token for another Worktable names no approver there, so nobody is.
    const moved = worktableChannel.setup!.applyAccountConfig({
      cfg: pairedCfg,
      accountId: "default",
      input: { url: "http://other.test", token: "other-token" },
    })
    expect(worktableAccess(resolveWorktableAccount(moved))).toEqual({
      ownerMemberId: undefined,
      trustOwnAgents: true,
      trustAllMembers: false,
      trustAllAgents: false,
    })
  })

  it("reads the owner's opt-ins as off unless set exactly, and the owner's own agents as on unless turned off", () => {
    const read = (section: Record<string, unknown>) =>
      worktableAccess(
        resolveWorktableAccount({
          channels: {
            worktable: { server: "http://worktable.test", token: "t", ...section },
          },
        } as unknown as OpenClawConfig)
      )
    expect(
      read({ ownerMemberId: "*", trustAllMembers: "true", trustAllAgents: 1 })
    ).toEqual({
      ownerMemberId: undefined,
      trustOwnAgents: true,
      trustAllMembers: false,
      trustAllAgents: false,
    })
    expect(read({ trustOwnAgents: false }).trustOwnAgents).toBe(false)
  })

  it("knows an older Worktable has one person only when it says it is not a Team Worktable", async () => {
    let answer: () => Response = () => Response.json({ enabled: false })
    const bearers: Array<string | null> = []
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        bearers.push(request.headers.get("authorization"))
        return new URL(request.url).pathname === "/api/team"
          ? answer()
          : Response.json({}, { status: 404 })
      },
    })
    try {
      const origin = `http://127.0.0.1:${server.port}`
      expect(await isOnePersonWorktable(`${origin}/`, "wtb_token")).toBe(true)
      expect(bearers).toEqual(["Bearer wtb_token"])
      for (const other of [
        () => Response.json({ enabled: true }),
        () => Response.json({}),
        () => Response.json({ enabled: false }, { status: 401 }),
        () => new Response("not json"),
      ]) {
        answer = other
        expect(await isOnePersonWorktable(origin, "wtb_token")).toBe(false)
      }
      // Without a token of its own it does not ask.
      answer = () => Response.json({ enabled: false })
      expect(await isOnePersonWorktable(origin, "")).toBe(false)
    } finally {
      await server.stop(true)
    }
    expect(await isOnePersonWorktable("http://127.0.0.1:9", "wtb_token")).toBe(
      false
    )
  })
})

describe("Worktable channel outbound route", () => {
  it("keeps an answer OpenClaw finished alone for its own identity's turn, and fails rather than drop one it can't keep", async () => {
    const { mkdtemp, rm, writeFile } = await import("node:fs/promises")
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
      await writeFile(join(stateDir, "plugins", "worktable", "reply-outbox.json"), "{ not json")
      await expect(send({ cfg, to: "thread:launch/thr_shared", text: "Another." } as never)).rejects.toMatchObject({
        code: "DURABLE_REPLY_OUTBOX_UNAVAILABLE",
      })
      await rm(stateDir, { recursive: true, force: true })
    } finally {
      if (previous === undefined) delete process.env.OPENCLAW_STATE_DIR
      else process.env.OPENCLAW_STATE_DIR = previous
    }
  })
})
