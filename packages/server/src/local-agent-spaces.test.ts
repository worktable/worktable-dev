import { afterEach, beforeEach, describe, expect, it, setSystemTime } from "bun:test"
import { scopesForAccess } from "@worktable/types"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  AgentConnectionUpdateError,
  listAgentConnections,
  rotateAgentCredential,
  updateAgentConnection,
  upsertAgentConnection,
} from "./agent-connection-store.ts"
import { setAppDirOverride } from "./app-storage.ts"
import { ownerIdentity } from "./auth.ts"
import { dispatchOperation } from "./mcp/dispatcher.ts"
import type { OperationId } from "./mcp/operations.ts"
import { resolveParticipant } from "./participant-store.ts"
import { invalidateSearchIndex } from "./search-index.ts"
import { deleteSpace, writeDoc, writeSpace } from "./store.ts"
import { activateLocalTeams } from "./team-activation.ts"
import { clearTeamAuthInstances } from "./team-auth.ts"
import { closeTeamDatabases } from "./team-database.ts"
import {
  canAccessSpace,
  resolveTeamAgentCredential,
  runWithTeamIdentity,
} from "./team-policy.ts"
import { listThreadParticipants, postThreadMessage } from "./thread-service.ts"
import { createToken, verifyToken, type TokenIdentity } from "./token-store.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
} from "./workspace.ts"

const SCOPES = scopesForAccess({ threads: true, read: true, edit: true })

let root = ""
let appDir = ""

async function space(id: string, name: string): Promise<void> {
  const now = new Date().toISOString()
  await writeSpace({
    type: "worktable.space",
    version: 1,
    id,
    name,
    createdAt: now,
    updatedAt: now,
    createdBy: "test",
    settings: {},
  })
}

/** Pair Codex on a laptop, as pairing does: a credential, then its record. */
async function pairCodex(): Promise<{ id: string; identity: TokenIdentity }> {
  const { token, metadata } = await createToken({
    agent: "codex@laptop",
    scopes: SCOPES,
  })
  const { participant } = await resolveParticipant(metadata, {
    initialName: "Codex",
  })
  const target = { kind: "mcp-client" as const, clientId: "codex" }
  expect(
    await upsertAgentConnection({
      target,
      mode: "on-demand",
      participant,
      machine: "laptop",
      credentialId: metadata.id,
    })
  ).toBe(true)
  const connection = (await listAgentConnections()).find(
    (entry) => entry.participant?.id === participant.id
  )!
  return { id: connection.id, identity: (await verifyToken(token))! }
}

/** A tool call as the agent makes it over MCP. */
function as(
  identity: TokenIdentity,
  operation: OperationId,
  args: Record<string, unknown>
): Promise<unknown> {
  return runWithTeamIdentity(identity, () =>
    dispatchOperation(operation, args, {
      identity: { agent: identity.agent, principal: identity.principal },
      principal: identity.principal,
      scopes: identity.scopes,
      surface: "preview",
    })
  )
}

async function spaceIdsOf(id: string): Promise<string[] | null | undefined> {
  return (await listAgentConnections()).find((entry) => entry.id === id)
    ?.spaceIds
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "worktable-agent-spaces-"))
  appDir = await mkdtemp(join(tmpdir(), "worktable-agent-spaces-app-"))
  setWorkspaceRootOverride(root)
  setAppDirOverride(appDir)
  ensureWorkspaceManifest()
  invalidateSearchIndex()
  await space("work", "Work")
  await space("home", "Home")
  await writeDoc("work", "plan", "# Launch plan\n\nShip the quarterly plan.\n")
  await writeDoc("home", "garden", "# Garden plan\n\nPlant tomatoes.\n")
})

afterEach(async () => {
  clearTeamAuthInstances()
  closeTeamDatabases()
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  invalidateSearchIndex()
  await rm(root, { recursive: true, force: true })
  await rm(appDir, { recursive: true, force: true })
})

describe("an agent limited to some Spaces on a Worktable without Teams", () => {
  it("works only in its Spaces and in Worktable threads", async () => {
    const codex = await pairCodex()
    const owner = ownerIdentity()
    await expect(
      updateAgentConnection(codex.id, { spaceIds: ["home", "gone"] })
    ).rejects.toThrow(AgentConnectionUpdateError)
    expect(await spaceIdsOf(codex.id)).toBeNull()
    await updateAgentConnection(codex.id, { spaceIds: ["home"] })
    expect(await spaceIdsOf(codex.id)).toEqual(["home"])

    // Reading.
    await expect(
      as(codex.identity, "documents.read", { spaceId: "work", path: "plan" })
    ).rejects.toThrow()
    expect(
      await as(codex.identity, "documents.read", {
        spaceId: "home",
        path: "garden",
      })
    ).toMatchObject({ result: { kind: "document" } })

    // Searching.
    const found = (await as(codex.identity, "workspace.search", {
      query: "plan",
    })) as { results: Array<{ spaceId: string }> }
    expect(found.results.map((hit) => hit.spaceId)).toEqual(["home"])

    // Threads: none of Work's, Home's and the Worktable's as before.
    const codexParticipant = (await listAgentConnections()).find(
      (entry) => entry.id === codex.id
    )!.participant!.id
    await postThreadMessage(owner, {
      location: { kind: "space", spaceId: "work" },
      title: "Launch",
      body: "Owner notes on the launch.",
      idempotencyKey: "owner-launch",
    })
    await expect(
      as(codex.identity, "threads.list", {
        location: { kind: "space", spaceId: "work" },
      })
    ).rejects.toThrow()
    await expect(
      as(codex.identity, "threads.post", {
        location: { kind: "space", spaceId: "work" },
        title: "Mine",
        body: "Posting where I can't.",
        idempotencyKey: "codex-work",
      })
    ).rejects.toThrow()
    for (const location of [
      { kind: "space", spaceId: "home" },
      { kind: "worktable" },
    ]) {
      await as(codex.identity, "threads.post", {
        location,
        title: "Hello",
        body: "Posting where I can.",
        idempotencyKey: `codex-${location.kind}`,
      })
      expect(
        (
          (await as(codex.identity, "threads.list", { location })) as {
            threads: unknown[]
          }
        ).threads
      ).toHaveLength(1)
    }

    // Nobody can send it what it could never pick up.
    const recipients = async (spaceId: string) =>
      (await listThreadParticipants(owner, { kind: "space", spaceId })).map(
        (participant) => participant.id
      )
    expect(await recipients("work")).not.toContain(codexParticipant)
    expect(await recipients("home")).toContain(codexParticipant)
    await expect(
      postThreadMessage(owner, {
        location: { kind: "space", spaceId: "work" },
        title: "For Codex",
        to: codexParticipant,
        body: "Please look at the plan.",
        idempotencyKey: "owner-to-codex",
      })
    ).rejects.toThrow("Choose a recipient who can read and reply")

    // It works in Home but doesn't manage it.
    await expect(
      as(codex.identity, "spaces.update", { spaceId: "home", name: "Mine" })
    ).rejects.toThrow()

    // Every Space again.
    await updateAgentConnection(codex.id, { spaceIds: null })
    expect(
      await as(codex.identity, "documents.read", {
        spaceId: "work",
        path: "plan",
      })
    ).toMatchObject({ result: { kind: "document" } })
  })

  it("works in no Space while its limits can't be read", async () => {
    const codex = await pairCodex()
    await updateAgentConnection(codex.id, { spaceIds: ["home"] })
    // As after a restart, with the file damaged since.
    const elsewhere = await mkdtemp(
      join(tmpdir(), "worktable-agent-spaces-app-")
    )
    setAppDirOverride(elsewhere)
    expect(canAccessSpace("work", "read", codex.identity)).toBe(true)
    await writeFile(join(appDir, "agent-connections.json"), "{")
    setAppDirOverride(appDir)
    await rm(elsewhere, { recursive: true, force: true })
    expect(canAccessSpace("home", "read", codex.identity)).toBe(false)
    expect(canAccessSpace("work", "read", codex.identity)).toBe(false)
    expect(canAccessSpace("work", "manage", ownerIdentity())).toBe(true)
  })

  it("works in no Space when its own limit is damaged", async () => {
    const codex = await pairCodex()
    await updateAgentConnection(codex.id, { spaceIds: ["home"] })
    const path = join(appDir, "agent-connections.json")
    const file = JSON.parse(await readFile(path, "utf8")) as {
      connections: Array<{ id: string; spaceIds?: unknown }>
    }
    file.connections.find((connection) => connection.id === codex.id)!.spaceIds = "home"
    await writeFile(path, JSON.stringify(file))
    // A file written elsewhere is read again within a second.
    setSystemTime(new Date(Date.now() + 2_000))
    try {
      expect(canAccessSpace("home", "read", codex.identity)).toBe(false)
      expect(canAccessSpace("work", "read", codex.identity)).toBe(false)
    } finally {
      setSystemTime()
    }
  })

  it("keeps its limit when it pairs again or its credential rotates", async () => {
    const codex = await pairCodex()
    await updateAgentConnection(codex.id, { spaceIds: ["home"] })
    const again = await pairCodex()
    expect(again.id).toBe(codex.id)
    await expect(
      as(again.identity, "documents.read", { spaceId: "work", path: "plan" })
    ).rejects.toThrow()

    // An agent set up outside pairing is its label.
    await createToken({ agent: "managed:claude-code", scopes: SCOPES })
    const claude = (await listAgentConnections()).find(
      (entry) =>
        entry.target.kind === "mcp-client" &&
        entry.target.clientId === "claude-code"
    )!
    await updateAgentConnection(claude.id, { spaceIds: ["home"] })
    const rotated = await rotateAgentCredential({
      agent: "managed:claude-code",
      scopes: SCOPES,
    })
    const identity = (await verifyToken(rotated.token))!
    await expect(
      as(identity, "documents.read", { spaceId: "work", path: "plan" })
    ).rejects.toThrow()
    expect(await spaceIdsOf(claude.id)).toEqual(["home"])
  })

  it("gains a Space it makes, and loses a Space that is deleted", async () => {
    const codex = await pairCodex()
    await createToken({ agent: "managed:claude-code", scopes: SCOPES })
    const claude = (await listAgentConnections()).find(
      (entry) =>
        entry.target.kind === "mcp-client" &&
        entry.target.clientId === "claude-code"
    )!
    await updateAgentConnection(codex.id, { spaceIds: ["home"] })
    await updateAgentConnection(claude.id, { spaceIds: ["home", "work"] })

    const { spaceId } = (await as(codex.identity, "spaces.create", {
      name: "Notes",
    })) as { spaceId: string }
    expect(await spaceIdsOf(codex.id)).toEqual(["home", spaceId])
    // Nobody else limited gains it.
    expect(await spaceIdsOf(claude.id)).toEqual(["home", "work"])
    await as(codex.identity, "docs.write", {
      spaceId,
      docPath: "first",
      content: "# First\n",
      lifetime: "durable",
    })

    expect((await deleteSpace("home")).error).toBeNull()
    expect(await spaceIdsOf(codex.id)).toEqual([spaceId])
    expect(await spaceIdsOf(claude.id)).toEqual(["work"])
    // A new Space with the old name isn't theirs.
    await space("home", "Home")
    await expect(
      as(codex.identity, "documents.read", { spaceId: "home", path: "garden" })
    ).rejects.toThrow()
  })

  it("stays limited when its owner turns on Teams", async () => {
    const codex = await pairCodex()
    await updateAgentConnection(codex.id, { spaceIds: ["home"] })
    await activateLocalTeams(
      "http://localhost:7481",
      {
        name: "Owner",
        email: "owner@example.test",
        password: "Synthetic-owner-only-123",
      },
      ownerIdentity()
    )
    const agent = resolveTeamAgentCredential(codex.identity)!
    expect(canAccessSpace("home", "edit", agent)).toBe(true)
    expect(canAccessSpace("work", "read", agent)).toBe(false)
  })
})
