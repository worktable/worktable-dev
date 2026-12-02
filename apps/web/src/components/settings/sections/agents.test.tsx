import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { AccessTokensGroup, AgentsGroup } from "./agents"

test("each agent lists its identity, access and Remove, also when the OAuth inventory is unavailable", () => {
  for (const unavailableAuthKinds of [[], ["oauth"]]) {
    const client = new QueryClient()
    client.setQueryData(["system", "connection"], {
      mcpAuthMode: "oauth",
      agentPairing: false,
    })
    // OAuth inventories include the workspace's connections even when pairing is unavailable.
    client.setQueryData(["agent-connections", true], {
      unavailableAuthKinds,
      connections: [
        {
          id: "agent:openclaw",
          authKind: "local-token",
          displayName: "Atlas",
          target: {
            kind: "agent-adapter",
            adapter: "openclaw",
            installationId: "studio",
          },
          mode: "always-on",
          participant: { id: "person", kind: "agent", name: "Atlas" },
          machine: "studio-mac",
          scopes: ["threads:*"],
          connectedAt: null,
          lastSeenAt: null,
          permissionGroups: null,
          autoReply: { kind: "called", state: "on" },
        },
        // Left from WorkOS Agent Registration, which is retired: it still
        // lists, answers nothing, and can be removed.
        {
          id: "agent:retired",
          authKind: "agent-registration",
          displayName: "Harbor",
          target: { kind: "mcp-client", clientId: null },
          mode: "always-on",
          participant: null,
          machine: null,
          scopes: ["threads:*"],
          connectedAt: null,
          lastSeenAt: null,
          permissionGroups: null,
        },
        // An app through Worktable Link is managed on Cloud, which holds
        // its sign-in.
        {
          id: "acn_link_chatgpt",
          authKind: "oauth",
          displayName: "ChatGPT",
          platform: "chatgpt",
          icon: null,
          access: null,
          target: { kind: "mcp-client", clientId: null },
          mode: "on-demand",
          participant: null,
          machine: null,
          scopes: [],
          connectedAt: "2026-10-24T10:00:00Z",
          lastSeenAt: "2026-10-24T10:00:00Z",
          permissionGroups: null,
          link: {
            manageUrl: "https://cloud.example/linked/agents?destinationId=d",
          },
        },
        // A Grok Bot through Link keeps its local routine.
        {
          id: "acn_link_grok",
          authKind: "oauth",
          displayName: "Grok",
          platform: "other",
          icon: null,
          access: null,
          target: { kind: "mcp-client", clientId: "grok-app" },
          mode: "on-demand",
          participant: { id: "grok-bot", kind: "agent", name: "Grok Bot" },
          machine: null,
          scopes: [],
          connectedAt: "2026-10-24T09:00:00Z",
          lastSeenAt: "2026-10-24T09:00:00Z",
          permissionGroups: null,
          link: {
            manageUrl: "https://cloud.example/linked/agents?destinationId=d",
          },
        },
      ],
      grokBots: [
        {
          connectionId: "principal:grok",
          participantId: "grok-bot",
          enabled: true,
          executionMinutes: 30,
          status: "ready",
        },
      ],
    })
    try {
      const html = renderToStaticMarkup(
        <QueryClientProvider client={client}>
          <AgentsGroup />
        </QueryClientProvider>
      )
      for (const label of ["Atlas", "studio-mac", "Harbor"])
        expect(html).toContain(label)
      // OpenClaw and the ready Grok Bot answer on their own; ChatGPT doesn't.
      expect(html.split('aria-label="Auto-reply on"').length - 1).toBe(2)
      expect(html.includes("Some details are unavailable")).toBe(
        unavailableAuthKinds.length > 0
      )
      expect(html).toContain("Worktable Link")
      // Each name opens the agent: OpenClaw, the retired Harbor, ChatGPT
      // through Link, and Grok Bot.
      for (const name of ["Atlas", "Harbor", "ChatGPT", "Grok Bot"])
        expect(html).toContain(`>${name}</button>`)
      // Cloud holds a Link app's sign-in, so only the others have Remove.
      for (const name of ["Atlas", "Harbor"])
        expect(html).toContain(`aria-label="Remove ${name}"`)
      expect(html.split('aria-label="Remove ').length - 1).toBe(2)
    } finally {
      client.clear()
    }
  }
})

test("on a Team, a row says whose agent it is, and its access changes only where the viewer manages it", () => {
  const client = new QueryClient()
  client.setQueryData(["system", "connection"], { mcpAuthMode: "local-token" })
  const agent = {
    authKind: "local-token",
    target: { kind: "mcp-client", clientId: "codex" },
    platform: "codex",
    icon: null,
    mode: "on-demand",
    participant: null,
    scopes: [],
    connectedAt: null,
    lastSeenAt: null,
    permissionGroups: null,
    ownership: "personal",
  }
  client.setQueryData(["agent-connections", false], {
    connections: [
      // Another member's agent, for an admin: its access and Remove, not its name.
      {
        ...agent,
        id: "agent:priya",
        displayName: "Codex",
        machine: "a-build-server-with-a-long-name",
        memberId: "member:priya",
        ownerName: "Priya",
        access: "custom",
        canManage: false,
        canManageAccess: true,
      },
      // For a member, someone else's agent is a plain label.
      {
        ...agent,
        id: "agent:jon",
        displayName: "Claude Code",
        machine: null,
        memberId: "member:jon",
        ownerName: "Jon",
        access: "read-reply",
        canManage: false,
        canManageAccess: false,
      },
    ],
  })
  try {
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <AgentsGroup />
      </QueryClientProvider>
    )
    for (const text of ["Priya", "Jon", "a-build-server-with-a-long-name"])
      expect(html).toContain(text)
    // Custom stays Custom until a level is picked.
    expect(html).toContain('aria-label="Access for Codex"')
    expect(html).toContain(">Custom<")
    expect(html).toContain('aria-label="Remove Codex"')
    expect(html).toContain(">Read and Reply</span>")
    expect(html).not.toContain('aria-label="Access for Claude Code"')
    expect(html).not.toContain('aria-label="Remove Claude Code"')
    // Neither name opens: both belong to someone else.
    for (const name of ["Codex", "Claude Code"])
      expect(html).not.toContain(`>${name}</button>`)
  } finally {
    client.clear()
  }
})

test("existing access tokens start collapsed, retain their identity, and omit revoked credentials", () => {
  const client = new QueryClient()
  const token = {
    id: "123456789abc",
    user: "owner",
    agent: "codex@studio-mac",
    scopes: ["docs:*"],
    workspace: "/tmp/worktable",
    createdAt: "2026-01-01T00:00:00Z",
    revokedAt: null,
    lastUsedAt: null,
  }
  client.setQueryData(
    ["tokens"],
    [
      token,
      {
        ...token,
        id: "revoked-token",
        agent: "RevokedAgent",
        revokedAt: "2026-01-02T00:00:00Z",
      },
    ]
  )
  try {
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <AccessTokensGroup />
      </QueryClientProvider>
    )
    for (const label of [
      "1 active token",
      "Codex CLI",
      "studio-mac",
      "wt_1234",
    ])
      expect(html).toContain(label)
    expect(html).not.toContain("RevokedAgent")
    expect(html).toContain('aria-expanded="false"')
  } finally {
    client.clear()
  }
})
