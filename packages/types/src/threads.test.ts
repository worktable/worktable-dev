import { describe, expect, it } from "bun:test"
import {
  bodyMentions,
  MAX_BODY_MENTION_MARKS,
  ThreadSchema,
  upgradeThreadToV3,
} from "./threads"

const base = {
  type: "worktable.thread" as const,
  id: "thr_abcdefghijkl",
  title: "A portable thread",
  participants: [
    { id: "ptc_abcdefghijkl", kind: "human" as const, name: "Finn" },
    { id: "ptc_mnopqrstuvwx", kind: "agent" as const, name: "Atlas" },
  ],
  revision: 1,
  messages: [
    {
      id: "msg_abcdefghijkl",
      sequence: 1,
      authorId: "ptc_abcdefghijkl",
      recipientIds: ["ptc_mnopqrstuvwx"],
      body: "Hello.",
      expectsReply: true,
      idempotencyKey: "first",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  ],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
}

describe("mentions in a message body", () => {
  it("finds each @Name, the longest name that fits, never inside a word", () => {
    const identities = [
      { id: "idt_claude", name: "Claude" },
      { id: "idt_claude_code", name: "Claude Code" },
      { id: "idt_pip", name: "Pip" },
    ]
    expect(
      bodyMentions("@claude code and @Pip, mail ops@pip.dev", identities).sort()
    ).toEqual(["idt_claude_code", "idt_pip"])
    expect(bodyMentions("@Claude, and @Pipeline", identities)).toEqual(["idt_claude"])
    // A name the author goes by is matched first, then left out.
    const people = [
      { id: "idt_ann", name: "Ann", memberId: "ptc_ann" },
      { id: "idt_ann_marie", name: "Ann Marie", memberId: "ptc_author" },
    ]
    expect(bodyMentions("@Ann Marie, notes for later", people, "ptc_author")).toEqual([])
    // Whole characters on either side: a letter beyond the basic plane
    // joins a name, an emoji doesn't.
    expect(bodyMentions("𝐀@Pip and @Pip𝐀", identities)).toEqual([])
    expect(bodyMentions("😀@Pip", identities)).toEqual(["idt_pip"])
    // Only the first marks are read.
    expect(bodyMentions(`${"@x ".repeat(MAX_BODY_MENTION_MARKS)}@Pip`, identities)).toEqual([])
  })
})

describe("portable thread versions", () => {
  it("preserves additive fields in portable V1 envelopes", () => {
    const thread = ThreadSchema.parse({
      ...base,
      version: 1,
      spaceId: "research",
      externalSession: { provider: "another-tool", id: "session-1" },
    })
    expect(thread).toMatchObject({
      externalSession: { provider: "another-tool", id: "session-1" },
    })
    expect(upgradeThreadToV3(thread)).toMatchObject({
      version: 3,
      spaceId: "research",
      externalSession: { provider: "another-tool", id: "session-1" },
    })
  })

  it("disambiguates duplicate legacy names without losing the thread", () => {
    for (const legacyLocation of [
      { version: 1 as const, spaceId: "research" },
      {
        version: 2 as const,
        location: { kind: "worktable" as const },
      },
    ]) {
      const legacy = ThreadSchema.parse({
        ...base,
        ...legacyLocation,
        participants: [
          base.participants[0],
          { ...base.participants[1], name: "finn" },
          {
            id: "ptc_zyxwvutsrqpo",
            kind: "agent" as const,
            name: "Finn (2)",
          },
        ],
      })

      expect(
        upgradeThreadToV3(legacy).identities.map((identity) => identity.name)
      ).toEqual(["Finn", "finn (2)", "Finn (2) (2)"])
    }
  })

  it("mechanically upgrades V2 members, identities, and response intent", () => {
    const legacy = ThreadSchema.parse({
      ...base,
      version: 2,
      location: { kind: "worktable" },
      messages: [
        {
          ...base.messages[0],
          body: "[Finn → Atlas] Please check this.",
        },
        {
          id: "msg_mnopqrstuvwx",
          sequence: 2,
          authorId: "ptc_abcdefghijkl",
          recipientIds: ["ptc_mnopqrstuvwx"],
          body: "One clarification before Atlas answers.",
          inReplyTo: "msg_abcdefghijkl",
          expectsReply: false,
          idempotencyKey: "clarification",
          createdAt: "2026-01-01T00:00:30.000Z",
        },
        {
          id: "msg_zyxwvutsrqpo",
          sequence: 3,
          authorId: "ptc_mnopqrstuvwx",
          recipientIds: ["ptc_abcdefghijkl"],
          body: "Done.",
          inReplyTo: "msg_abcdefghijkl",
          expectsReply: false,
          idempotencyKey: "reply",
          createdAt: "2026-01-01T00:01:00.000Z",
        },
      ],
      revision: 3,
      updatedAt: "2026-01-01T00:01:00.000Z",
    })

    const upgraded = upgradeThreadToV3(legacy)

    expect(upgraded).toMatchObject({
      version: 3,
      members: [{ id: "ptc_abcdefghijkl" }, { id: "ptc_mnopqrstuvwx" }],
      identities: [
        {
          id: "idt_abcdefghijkl",
          memberId: "ptc_abcdefghijkl",
          name: "Finn",
          default: true,
        },
        {
          id: "idt_mnopqrstuvwx",
          memberId: "ptc_mnopqrstuvwx",
          name: "Atlas",
          default: true,
        },
      ],
    })
    expect(upgraded.messages[0]).toMatchObject({
      body: "[Finn → Atlas] Please check this.",
      authorIdentityId: "idt_abcdefghijkl",
      notifyIdentityIds: [],
      responseRequest: {
        identityId: "idt_mnopqrstuvwx",
        status: "responded",
        respondedBy: "msg_zyxwvutsrqpo",
      },
    })
    expect(upgraded.messages[2]).toMatchObject({
      authorIdentityId: "idt_mnopqrstuvwx",
      inReplyTo: "msg_abcdefghijkl",
    })
    expect(upgraded.messages[2]?.responseRequest).toBeUndefined()
  })
})
