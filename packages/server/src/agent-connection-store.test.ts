import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtemp, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import {
  disconnectAgentConnection,
  listAgentConnections,
  upsertAgentConnection, createAgentCredential, updateAgentConnection,
} from "./agent-connection-store.ts"
import { createToken, verifyToken } from "./token-store.ts"
import { setWorkspaceRootOverride } from "./workspace.ts"
import { permissionGroupsForLevel } from "@worktable/types"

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
})
