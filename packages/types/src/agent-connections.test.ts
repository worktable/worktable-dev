import { describe, expect, it } from "bun:test"
import {
  AGENT_PERMISSION_GROUP_SCOPES,
  accessForGroups,
  accessForScopes,
  accessFromResponse,
  checkboxesForLevel,
  currentScopesForStored,
  groupsForCheckboxes,
  levelForScope,
  permissionGroupsForLevel,
  requestedGroups,
  scopesForGroups,
  scopesForLevel,
} from "./agent-connections"
import { DEFAULT_AGENT_TOKEN_SCOPES } from "./mcp-clients"

describe("agent access groups", () => {
  // Every connected agent with a group gets what the group grants here. When
  // this changes, add the table from before the change to
  // EARLIER_AGENT_PERMISSION_GROUP_SCOPES, and give a new kind of authority a
  // new group rather than widening one.
  it("grants exactly these scopes", () => {
    expect(AGENT_PERMISSION_GROUP_SCOPES).toEqual({
      conversations: ["threads:read", "threads:write", "threads:participate"],
      "workspace-read": [
        "annotations:read",
        "documents:read",
        "docs:read",
        "records:read",
        "search:read",
        "widgets:read",
      ],
      "workspace-write": [
        "annotations:read",
        "annotations:write",
        "documents:read",
        "documents:write",
        "docs:read",
        "docs:write",
        "records:read",
        "records:write",
        "search:read",
        "widgets:read",
        "widgets:write",
      ],
      export: ["workspace:export"],
      "comment-replies": ["annotations:reply"],
      "conversations-read": ["threads:read"],
    })
  })

  it("gives each level exactly its groups", () => {
    expect(permissionGroupsForLevel("edit")).toEqual([
      "conversations",
      "workspace-read",
      "workspace-write",
      "export",
    ])
    expect(permissionGroupsForLevel("read-reply")).toEqual([
      "conversations",
      "workspace-read",
      "export",
      "comment-replies",
    ])
    expect(permissionGroupsForLevel("read-only")).toEqual([
      "workspace-read",
      "export",
      "conversations-read",
    ])
    for (const level of ["edit", "read-reply", "read-only"] as const) {
      expect(accessForGroups(permissionGroupsForLevel(level))).toBe(level)
      expect(accessForScopes(scopesForLevel(level))).toBe(level)
    }
    // Edit is what Threads, Read and Edit granted together.
    expect(new Set(scopesForLevel("edit"))).toEqual(
      new Set(groupsForCheckboxes({ threads: true, read: true, edit: true }).flatMap(
        (group) => AGENT_PERMISSION_GROUP_SCOPES[group]
      ))
    )
  })

  it("shows other checkbox choices as Custom and keeps exactly their scopes", () => {
    for (const checkboxes of [
      { threads: true, read: true, edit: false },
      { threads: false, read: true, edit: false },
      { threads: true, read: false, edit: false },
      { threads: false, read: true, edit: true },
    ]) {
      const scopes = scopesForGroups(groupsForCheckboxes(checkboxes))
      expect(accessForScopes(scopes)).toBe("custom")
      expect(new Set(currentScopesForStored(scopes))).toEqual(new Set(scopes))
      expect(accessFromResponse(checkboxes)).toBe("custom")
    }
    expect(
      accessFromResponse({ threads: true, read: true, edit: true })
    ).toBe("edit")
  })

  it("gives access stored as scopes what its groups grant today", () => {
    // Read and threads, stored before documents:* joined the groups.
    const august = [
      "threads:participate",
      "threads:read",
      "threads:write",
      "annotations:read",
      "docs:read",
      "records:read",
      "search:read",
      "widgets:read",
      "workspace:export",
    ]
    expect(new Set(currentScopesForStored(august))).toEqual(
      new Set(
        scopesForGroups(["conversations", "workspace-read", "export"])
      )
    )
    expect(currentScopesForStored(august)).not.toContain("annotations:reply")
    expect(accessForScopes(august)).toBe("custom")
  })

  it("gives a token minted with an earlier default today's default", () => {
    const beforeDocuments = [
      "docs:*",
      "widgets:*",
      "records:*",
      "annotations:*",
      "threads:read",
      "threads:write",
      "search:read",
    ]
    expect(currentScopesForStored(beforeDocuments)).toEqual([
      ...DEFAULT_AGENT_TOKEN_SCOPES,
    ])
    expect(accessForScopes([...DEFAULT_AGENT_TOKEN_SCOPES])).toBe("edit")
  })

  it("keeps any other scope list exactly as stored", () => {
    for (const scopes of [
      ["docs:read"],
      ["*"],
      [...scopesForLevel("edit"), "tokens:manage"],
    ]) {
      expect(accessForScopes(scopes)).toBe("custom")
      expect(currentScopesForStored(scopes)).toEqual(scopes)
    }
  })

  it("reads a level, or checkboxes from a Cloud before levels", () => {
    expect(requestedGroups("read-reply", undefined)).toEqual(
      permissionGroupsForLevel("read-reply")
    )
    // The level wins over the checkboxes sent beside it.
    expect(
      requestedGroups("read-only", checkboxesForLevel("read-only"))
    ).toEqual(permissionGroupsForLevel("read-only"))
    expect(
      requestedGroups(undefined, { threads: true, read: false, edit: false })
    ).toEqual(["conversations"])
    expect(requestedGroups(undefined, undefined)).toBeUndefined()
    expect(requestedGroups("custom", undefined)).toBeNull()
    expect(
      requestedGroups(undefined, { threads: false, read: false, edit: false })
    ).toBeNull()
    // The checkboxes sent for a level never grant more than it.
    for (const level of ["edit", "read-reply", "read-only"] as const) {
      const granted = new Set(scopesForLevel(level))
      for (const scope of scopesForGroups(
        groupsForCheckboxes(checkboxesForLevel(level))
      ))
        expect({ level, scope, granted: granted.has(scope) }).toEqual({
          level,
          scope,
          granted: true,
        })
    }
  })

  it("names the lowest level that grants a scope", () => {
    expect(levelForScope("threads:read")).toBe("read-only")
    expect(levelForScope("workspace:export")).toBe("read-only")
    expect(levelForScope("threads:participate")).toBe("read-reply")
    expect(levelForScope("annotations:reply")).toBe("read-reply")
    expect(levelForScope("documents:write")).toBe("edit")
    expect(levelForScope("tokens:manage")).toBeNull()
  })
})
