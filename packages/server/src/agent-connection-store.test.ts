import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtemp, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import {
  disconnectAgentConnection,
  createAgentCredential,
  listAgentConnections,
  rotateAgentCredential,
  updateAgentConnection,
  upsertAgentConnection,
} from "./agent-connection-store.ts"
import {
  DEFAULT_AGENT_TOKEN_SCOPES,
  permissionGroupsForLevel,
} from "@worktable/types"
import { resolveParticipant } from "./participant-store.ts"
import {
  cachedParticipantPresentations,
  listThreadParticipants,
  listThreadParticipantsForDisplay,
} from "./thread-service.ts"
import { createToken, rotateAgentToken, verifyToken } from "./token-store.ts"
import { setWorkspaceRootOverride } from "./workspace.ts"

let appDir: string
let workspaceDir: string

beforeEach(async () => {
  appDir = await mkdtemp(join(tmpdir(), "worktable-agent-connections-app-"))
  workspaceDir = await mkdtemp(
    join(tmpdir(), "worktable-agent-connections-workspace-")
  )
  setAppDirOverride(appDir)
  setWorkspaceRootOverride(workspaceDir)
})

afterEach(async () => {
  setAppDirOverride(null)
  setWorkspaceRootOverride(null)
  await Promise.all([
    rm(appDir, { recursive: true, force: true }),
    rm(workspaceDir, { recursive: true, force: true }),
  ])
})

describe("semantic agent connections", () => {
  it("keeps unnamed manual clients separate when their access is edited", async () => {
    const first = await createAgentCredential({
      label: null,
      groups: ["conversations"],
    })
    const second = await createAgentCredential({
      label: null,
      groups: permissionGroupsForLevel("edit"),
    })
    expect(first.connection.id).not.toBe(second.connection.id)
    expect(first.connection.participant?.id).not.toBe(
      second.connection.participant?.id
    )
    expect(
      (await listAgentConnections()).filter(
        (entry) => entry.displayName === "My agent"
      )
    ).toHaveLength(2)
    await updateAgentConnection(second.connection.id, {
      displayName: "Research",
      groups: permissionGroupsForLevel("read-reply"),
    })
    expect((await verifyToken(first.token))?.scopes).not.toContain("docs:read")
    await disconnectAgentConnection(second.connection.id)
    expect(await verifyToken(first.token)).not.toBeNull()
    expect(await verifyToken(second.token)).toBeNull()
  })

  it("stores verified identity privately, rotates credentials, and disconnects", async () => {
    const first = await createToken({
      scopes: ["threads:*"],
      agent: "openclaw@oci_test_install",
    })
    const target = {
      kind: "agent-adapter" as const,
      adapter: "openclaw",
      installationId: "oci_test_install",
    }
    await upsertAgentConnection({
      target,
      mode: "always-on",
      participant: {
        id: "ptc_abcdefghijkl",
        kind: "agent",
        name: "Atlas",
      },
      machine: "studio",
      credentialId: first.metadata.id,
    })
    const initial = (await listAgentConnections())[0]!
    expect(initial).toMatchObject({
      target,
      mode: "always-on",
      machine: "studio",
      scopes: ["threads:*"],
      lastSeenAt: null,
    })
    expect(
      (await stat(join(appDir, "agent-connections.json"))).mode & 0o777
    ).toBe(0o600)

    const second = await createToken({
      scopes: ["threads:*"],
      agent: "openclaw@oci_test_install",
    })
    await upsertAgentConnection({
      target,
      mode: "always-on",
      participant: initial.participant,
      machine: "studio",
      credentialId: second.metadata.id,
      displayName: "Studio Claw",
    })
    const rotated = (await listAgentConnections())[0]!
    expect(rotated.id).toBe(initial.id)
    expect(rotated.connectedAt).toBe(initial.connectedAt)
    // An agent has one name: its thread participant's.
    expect(rotated.displayName).toBe("Atlas")
    expect(await verifyToken(first.token)).toBeNull()
    expect(await verifyToken(second.token)).not.toBeNull()

    const third = await createToken({
      scopes: ["threads:*"],
      agent: "openclaw@oci_test_install",
    })
    await upsertAgentConnection({
      target,
      mode: "always-on",
      participant: initial.participant,
      machine: "studio",
      credentialId: third.metadata.id,
      displayName: "OpenClaw",
    })
    const rotatedAgain = (await listAgentConnections())[0]!
    // Rotating the credential again is not a rename.
    expect(rotatedAgain.displayName).toBe("Atlas")
    expect(await verifyToken(second.token)).toBeNull()
    expect(await verifyToken(third.token)).not.toBeNull()

    expect(await disconnectAgentConnection(rotatedAgain.id)).toBe(true)
    expect(await disconnectAgentConnection(rotatedAgain.id)).toBe(true)
    expect(await listAgentConnections()).toEqual([])
    expect(await verifyToken(third.token)).toBeNull()
  })

  it("lists agent credentials minted outside pairing as agents", async () => {
    await createToken({ scopes: ["docs:read"] })
    const desktop = await createToken({
      scopes: ["docs:read"],
      agent: "manual-codex",
    })
    await createToken({ scopes: ["docs:read"], agent: "managed" })
    const listed = await listAgentConnections()
    // An owner token without an agent label is not an agent.
    expect(listed).toHaveLength(2)
    expect(listed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          displayName: "Codex CLI",
          platform: "codex",
          mode: "on-demand",
        }),
        expect.objectContaining({
          displayName: "Local agents",
          platform: "other",
        }),
      ])
    )

    // Editing records it; the rename is its thread name too.
    const codex = listed.find((connection) => connection.platform === "codex")!
    const renamed = await updateAgentConnection(codex.id, {
      displayName: "Desk Codex",
      icon: "terminal",
    })
    expect(renamed).toMatchObject({
      id: codex.id,
      displayName: "Desk Codex",
      icon: "terminal",
      participant: { name: "Desk Codex" },
    })
    const presentation = {
      name: "Desk Codex",
      platform: "codex",
      icon: "terminal",
      participantId: renamed!.participant!.id,
    } as const
    const directory = await listThreadParticipantsForDisplay()
    expect(directory.presentations[renamed!.participant!.id]).toEqual(
      presentation
    )
    expect(
      directory.presentations[`local-token:${desktop.metadata.id}`]
    ).toEqual(presentation)
    const cachedPresentations = () =>
      cachedParticipantPresentations("principal:local:owner")
    expect(
      (await cachedPresentations())[`local-token:${desktop.metadata.id}`]
    ).toEqual(presentation)
    expect(await listAgentConnections()).toHaveLength(2)
    // Without Threads it cannot read or answer one, so it is not offered.
    const recipients = async () =>
      (await listThreadParticipants()).map((participant) => participant.name)
    expect(await recipients()).not.toContain("Desk Codex")
    // Also for a credential made by hand under a label like a pairing's.
    const handMade = await createToken({
      scopes: ["docs:read"],
      agent: "claude@build-host",
    })
    const { participant: handMadeAgent } = await resolveParticipant(
      (await verifyToken(handMade.token))!
    )
    expect(await recipients()).not.toContain(handMadeAgent.name)

    // Setting it up again re-issues its credential; it stays the same agent,
    // with the access its owner chose.
    await updateAgentConnection(codex.id, {
      groups: permissionGroupsForLevel("read-reply"),
    })
    expect(await recipients()).toContain("Desk Codex")
    const reissued = await rotateAgentCredential({
      agent: "manual-codex",
      scopes: [...DEFAULT_AGENT_TOKEN_SCOPES],
    })
    expect(await verifyToken(desktop.token)).toBeNull()
    const after = await listAgentConnections()
    expect(after).toHaveLength(2)
    expect(
      after.find((connection) => connection.id === codex.id)
    ).toMatchObject({
      displayName: "Desk Codex",
      icon: "terminal",
      access: "read-reply",
    })
    const rotatedDirectory = await listThreadParticipantsForDisplay()
    for (const credential of [desktop, reissued]) {
      expect(
        rotatedDirectory.presentations[`local-token:${credential.metadata.id}`]
      ).toEqual(presentation)
    }
    await updateAgentConnection(codex.id, { icon: null })
    expect(
      (await listThreadParticipantsForDisplay()).presentations[
        `local-token:${desktop.metadata.id}`
      ]
    ).toEqual({ ...presentation, icon: null })

    // Another credential under the same label is the same agent, too.
    // Its alias must also appear in an already-loaded display cache.
    await cachedPresentations()
    const another = await createToken({
      scopes: ["docs:read"],
      agent: "manual-codex",
    })
    expect(
      (await cachedPresentations())[`local-token:${another.metadata.id}`]
    ).toEqual({ ...presentation, icon: null })
    const rotated = await rotateAgentToken({
      agent: "manual-codex",
      scopes: ["docs:read"],
    })
    expect(
      (await cachedPresentations())[`local-token:${rotated.metadata.id}`]
    ).toEqual({ ...presentation, icon: null })
    expect(await listAgentConnections()).toHaveLength(2)
    expect(await disconnectAgentConnection(codex.id)).toBe(true)
    expect(await verifyToken(reissued.token)).toBeNull()
    expect(await verifyToken(another.token)).toBeNull()
  })

  it("keeps the same installation distinct across registered Worktables", async () => {
    const otherWorkspace = await mkdtemp(
      join(tmpdir(), "worktable-agent-connections-other-workspace-")
    )
    const target = {
      kind: "agent-adapter" as const,
      adapter: "openclaw",
      installationId: "oci_shared_install",
    }
    try {
      const first = await createToken({
        scopes: ["threads:*"],
        agent: "openclaw@oci_shared_install",
      })
      await upsertAgentConnection({
        target,
        mode: "always-on",
        participant: null,
        machine: "studio",
        credentialId: first.metadata.id,
      })
      const firstConnection = (await listAgentConnections())[0]!

      setWorkspaceRootOverride(otherWorkspace)
      const second = await createToken({
        scopes: ["threads:*"],
        agent: "openclaw@oci_shared_install",
      })
      await upsertAgentConnection({
        target,
        mode: "always-on",
        participant: null,
        machine: "studio",
        credentialId: second.metadata.id,
      })
      const secondConnection = (await listAgentConnections())[0]!
      expect(secondConnection.id).not.toBe(firstConnection.id)
      expect(await verifyToken(second.token)).not.toBeNull()

      setWorkspaceRootOverride(workspaceDir)
      expect(await listAgentConnections()).toEqual([
        expect.objectContaining({
          id: firstConnection.id,
        }),
      ])
      expect(await disconnectAgentConnection(secondConnection.id)).toBe(false)
      setWorkspaceRootOverride(otherWorkspace)
      expect(await verifyToken(second.token)).not.toBeNull()
    } finally {
      setWorkspaceRootOverride(workspaceDir)
      await rm(otherWorkspace, { recursive: true, force: true })
    }
  })

  it("disconnects a credential rotation that was queued first", async () => {
    const target = {
      kind: "agent-adapter" as const,
      adapter: "openclaw",
      installationId: "oci_disconnect_rotation",
    }
    const first = await createToken({
      scopes: ["threads:*"],
      agent: "openclaw@oci_disconnect_rotation",
    })
    const second = await createToken({
      scopes: ["threads:*"],
      agent: "openclaw@oci_disconnect_rotation",
    })
    const connection = (credentialId: string) => ({
      target,
      mode: "always-on" as const,
      participant: null,
      machine: "studio",
      credentialId,
    })

    await upsertAgentConnection(connection(first.metadata.id))
    const connectionId = (await listAgentConnections())[0]!.id

    const rotation = upsertAgentConnection(connection(second.metadata.id))
    const disconnect = disconnectAgentConnection(connectionId)
    expect(await Promise.all([rotation, disconnect])).toEqual([true, true])

    expect(await listAgentConnections()).toEqual([])
    expect(await verifyToken(second.token)).toBeNull()
  })
})
