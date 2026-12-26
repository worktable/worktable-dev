import { describe, expect, it } from "bun:test"
import {
  decideAccess,
  type Ownership,
  type WorktableAccess,
} from "./access.js"

const OWNER = "ptc_ownerownerowner"
const TEAMMATE = "ptc_teammateteammate"
const AGENT = "ptc_agentagentagent"

function access(overrides: Partial<WorktableAccess> = {}): WorktableAccess {
  return {
    trustOwnAgents: true,
    trustAllMembers: false,
    trustAllAgents: false,
    ...overrides,
  }
}

/** What a current Worktable says: who connected this agent and the author. */
function told(authorOwner?: string): Ownership {
  return { told: true, owner: OWNER, authorOwner }
}

function outcome(
  rule: WorktableAccess,
  ownership: Ownership,
  author: { id: string; kind?: string }
): string {
  const decision = decideAccess(rule, ownership, author, "Atlas")
  return decision.allowed
    ? decision.owner
      ? "owner"
      : "trusted"
    : decision.code
}

const person = (id: string) => ({ id, kind: "human" })
const agent = { id: AGENT, kind: "agent" }

describe("who may direct OpenClaw from a Worktable thread", () => {

  it("lets in another person's agent, or one nobody is on record for, only with its setting", () => {
    for (const authorOwner of [TEAMMATE, undefined]) {
      expect(outcome(access(), told(authorOwner), agent)).toBe(
        "AGENT_NOT_TRUSTED"
      )
      expect(
        outcome(access({ trustAllAgents: true }), told(authorOwner), agent)
      ).toBe("trusted")
    }
    // Trusting other people's agents says nothing about other people.
    expect(
      outcome(access({ trustAllAgents: true }), told(), person(TEAMMATE))
    ).toBe("NOT_OWNER")
  })

  it("lets nobody in while nobody is known to have connected it", () => {
    const open = access({ trustAllMembers: true, trustAllAgents: true })
    for (const author of [person(OWNER), person(TEAMMATE), agent]) {
      expect(outcome(open, { told: true }, author)).toBe("OWNER_UNKNOWN")
      expect(outcome(open, { told: false }, author)).toBe("WORKTABLE_TOO_OLD")
    }
  })
})
