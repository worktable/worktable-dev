import { afterEach, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  initializeBrowserTeamContext,
  resetBrowserTeamContext,
} from "@/lib/team-context"
import { openSettings, settingsAgent } from "@/lib/settings-open"
import { AccessTokensGroup, AgentsSection } from "./agents"

afterEach(() => resetBrowserTeamContext())

/** A time this many days before now, so a fixture never ages into "not used". */
const daysAgo = (days: number) =>
  new Date(Date.now() - days * 24 * 60 * 60_000).toISOString()

const agent = {
  authKind: "local-token",
  target: { kind: "mcp-client", clientId: "codex" },
  platform: "codex",
  icon: null,
  mode: "on-demand",
  participant: null,
  machine: null,
  scopes: [],
  connectedAt: null,
  lastSeenAt: null,
  permissionGroups: null,
}

/** The agent's name field, in its Name row. */
function nameField(html: string): string {
  const at = html.indexOf('aria-label="Name"')
  expect(at).toBeGreaterThan(-1)
  const start = html.indexOf("<input", at)
  return html.slice(start, html.indexOf(">", start))
}

/** The Access dropdown's trigger, in a settings row. */
function accessMenu(html: string): string {
  const at = html.indexOf('aria-label="Access"')
  expect(at).toBeGreaterThan(-1)
  const start = html.indexOf("<button", at)
  return html.slice(start, html.indexOf("</button>", start))
}

function render(client: QueryClient) {
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <AgentsSection />
    </QueryClientProvider>
  )
}

test("each agent is a row, and the first opens beside the list with its access, Spaces and Remove", () => {
  for (const unavailableAuthKinds of [[], ["oauth"]]) {
    const client = new QueryClient()
    client.setQueryData(["system", "connection"], {
      mcpAuthMode: "local-token",
      agentPairing: true,
    })
    client.setQueryData(["agent-connections", false], {
      unavailableAuthKinds,
      connections: [
        {
          ...agent,
          id: "agent:atlas",
          displayName: "Atlas",
          target: {
            kind: "agent-adapter",
            adapter: "openclaw",
            installationId: "studio",
          },
          platform: "openclaw",
          mode: "always-on",
          machine: "studio-mac",
          access: "edit",
          spaceIds: null,
          connectedAt: daysAgo(10),
          autoReply: { kind: "called", state: "on" },
        },
        // Left from WorkOS Agent Registration, which is retired: it still
        // lists, answers nothing, and can be removed.
        {
          ...agent,
          id: "agent:retired",
          authKind: "agent-registration",
          displayName: "Harbor",
          target: { kind: "mcp-client", clientId: null },
          access: null,
        },
        // Cloud holds a Link app's sign-in and access.
        {
          ...agent,
          id: "acn_link_chatgpt",
          authKind: "oauth",
          displayName: "ChatGPT",
          platform: "chatgpt",
          access: null,
          target: { kind: "mcp-client", clientId: null },
          link: {
            manageUrl: "https://cloud.example/linked/agents?destinationId=d",
          },
        },
        {
          ...agent,
          id: "agent:custom",
          displayName: "Scout",
          access: "custom",
        },
      ],
    })
    try {
      const html = render(client)
      // Each agent is one button: its name, computer and access.
      const rows = html
        .split("<button")
        .filter((part) => part.includes("data-agent-row"))
        .map((part) => part.slice(0, part.indexOf("</button>")))
      // Four agents, then Add Agent and Advanced.
      expect(rows).toHaveLength(6)
      for (const [index, name] of [
        "Atlas",
        "Harbor",
        "ChatGPT",
        "Scout",
      ].entries())
        expect(rows[index]).toContain(`>${name}</span>`)
      expect(html).toContain("studio-mac")
      expect(html).toContain("Worktable Link")
      // Edit is the usual access, so only the others are marked.
      expect(rows[0]).not.toContain(">Edit<")
      expect(rows[3]).toContain(">Custom<")
      expect(html.includes("Some details are unavailable")).toBe(
        unavailableAuthKinds.length > 0
      )
      // The first agent opens beside the list, with its name and icon to
      // change, its access, its Spaces, and Remove at the bottom.
      expect(html).toContain('aria-current="true"')
      expect(nameField(html)).toContain('value="Atlas"')
      expect(nameField(html)).not.toContain("readOnly")
      expect(html).toContain('aria-label="Change Icon"')
      expect(accessMenu(html)).toMatch(/>Edit</)
      expect(accessMenu(html)).not.toContain(' disabled=""')
      expect(html).toContain("All Spaces")
      expect(html).toContain(">Remove Agent<")
      expect(html).toContain("Added ")
      // No search over agents; Add Agent and Advanced end the list.
      expect(html).not.toContain("Search agents")
      expect(html).toContain(">Add Agent<")
      expect(html).toContain(">Advanced<")
    } finally {
      client.clear()
    }
  }
})

test("once Cloud keeps the agent list, each agent says which Worktables it works in", () => {
  const client = new QueryClient()
  client.setQueryData(["system", "connection"], {
    mcpAuthMode: "local-token",
    agentPairing: true,
  })
  const cloudUrl = "https://cloud.example/gateway/agents/agent?key=claude"
  client.setQueryData(["agent-connections", false], {
    connections: [
      {
        ...agent,
        id: "acn_link_claude",
        authKind: "oauth",
        displayName: "Claude",
        platform: "claude",
        access: null,
        target: { kind: "mcp-client", clientId: null },
        lastSeenAt: new Date().toISOString(),
        link: { manageUrl: cloudUrl },
        reach: { worktables: ["Here", "Acme", "Northwind"], cloudUrl },
      },
      {
        ...agent,
        id: "agent:codex",
        displayName: "Codex",
        access: "edit",
        reach: { worktables: ["Here"] },
      },
    ],
  })
  try {
    const html = render(client)
    const rows = html
      .split("<button")
      .filter((part) => part.includes("data-agent-row"))
    expect(rows[0]).toContain("3 Worktables")
    expect(rows[1]).not.toContain("Worktables")
    // Claude opens first: Cloud keeps it, so its Worktables open Cloud.
    const worktables = html.slice(html.indexOf('aria-label="Worktables"'))
    expect(worktables).toContain("Here, Acme and Northwind")
    expect(worktables).toContain(`href="${cloudUrl}"`)
    expect(html).not.toContain("Worktable Link")
    expect(html).not.toContain("Cloud holds its sign-in")
  } finally {
    client.clear()
  }
})

test("an agent connected here alone can be added to the owner's other Worktables, unless it's paired here", () => {
  for (const [platform, offered] of [
    ["codex", true],
    ["openclaw", false],
  ] as const) {
    const client = new QueryClient()
    client.setQueryData(["system", "connection"], {
      mcpAuthMode: "local-token",
      agentPairing: true,
    })
    client.setQueryData(["agent-connections", false], {
      connections: [
        {
          ...agent,
          id: `agent:${platform}`,
          displayName: "Scout",
          platform,
          access: "edit",
          reach: {
            worktables: ["Here"],
            cloudMcpUrl: "https://cloud.example/api/mcp",
          },
        },
      ],
    })
    try {
      const worktables = render(client).split('aria-label="Worktables"')[1]
      expect(worktables).toContain("Only Here")
      expect(worktables?.includes(">Add to Your Worktables<")).toBe(offered)
    } finally {
      client.clear()
    }
  }
})

test("on a Team, an admin sets a member's agent's access and removes it, and only its member changes the rest", () => {
  initializeBrowserTeamContext({
    worktableId: "wt",
    memberId: "member:admin",
    policyRevision: 1,
  })
  const client = new QueryClient()
  client.setQueryData(["system", "connection"], { mcpAuthMode: "local-token" })
  client.setQueryData(["spaces"], [{ id: "sales", name: "Sales" }])
  const personal = { ...agent, ownership: "personal" }
  client.setQueryData(["agent-connections", false], {
    connections: [
      {
        ...personal,
        id: "agent:priya",
        displayName: "Codex",
        machine: "a-build-server-with-a-long-name",
        memberId: "member:priya",
        ownerName: "Priya",
        access: "custom",
        spaceIds: ["sales"],
        autoReply: { kind: "session", state: "off" },
        canManage: false,
        canManageAccess: true,
      },
      {
        ...agent,
        ownership: "team",
        id: "agent:scout",
        displayName: "Scout",
        access: "read-reply",
        canManage: true,
        canManageAccess: true,
      },
    ],
  })
  try {
    const html = render(client)
    expect(html).toContain(">Team<")
    expect(html).not.toContain(">Yours<")
    expect(html).toContain("Priya’s agent")
    // Access and Remove are the admin's; name, icon and Spaces are Priya's.
    expect(accessMenu(html)).toMatch(/>Custom</)
    expect(accessMenu(html)).not.toContain(' disabled=""')
    expect(html).toContain("Pick a level to replace it.")
    expect(html).toContain(">Remove Agent<")
    expect(nameField(html)).toContain('value="Codex"')
    expect(nameField(html)).toContain("readOnly")
    expect(html).not.toContain('aria-label="Change Icon"')
    expect(html).toContain("Sales")
    expect(html).toContain("Only Priya can change this.")
    // Only Priya can paste the auto-reply prompt into her agent.
    expect(html).not.toContain("Watch Worktable for comments")
    expect(html).toMatch(/>Off</)
  } finally {
    client.clear()
  }
})

test("on a Team, a member's agent asking to join opens first for an admin, with access to choose; its member sees it waiting", () => {
  const waiting = {
    ...agent,
    ownership: "personal",
    id: "agent:priya-claude",
    displayName: "Claude Code",
    platform: "claude-code",
    memberId: "member:priya",
    ownerName: "Priya",
    access: "edit",
    spaceIds: null,
    joinRequestedAt: "2026-12-06T10:00:00Z",
    autoReply: { kind: "session", state: "off" },
    canManage: false,
    canManageAccess: true,
  }
  const listing = {
    connections: [
      {
        ...agent,
        ownership: "personal",
        id: "agent:admin-codex",
        displayName: "Codex",
        memberId: "member:admin",
        access: "edit",
        spaceIds: null,
        lastSeenAt: daysAgo(1),
        canManage: true,
        canManageAccess: true,
      },
      { ...waiting, canApprove: true },
    ],
  }
  const view = (memberId: string, connections: unknown[]) => {
    initializeBrowserTeamContext({ worktableId: "wt", memberId, policyRevision: 1 })
    const client = new QueryClient()
    client.setQueryData(["system", "connection"], { mcpAuthMode: "local-token" })
    client.setQueryData(["agent-connections", false], { connections })
    try {
      return render(client)
    } finally {
      client.clear()
      resetBrowserTeamContext()
    }
  }

  const admin = view("member:admin", listing.connections)
  // Requests come before the admin's own agents, and the first opens.
  expect(admin.indexOf(">Requests<")).toBeGreaterThan(-1)
  expect(admin.indexOf(">Requests<")).toBeLessThan(admin.indexOf(">Yours<"))
  expect(admin).toContain("Priya’s agent")
  expect(admin).toMatch(/Asked (Dec 6|6 Dec)/)
  expect(accessMenu(admin)).toMatch(/>Edit</)
  expect(admin).toContain("What it can do once approved.")
  expect(admin).toContain(">Approve<")
  expect(admin).toContain(">Decline<")
  expect(admin).not.toContain(">Remove Agent<")

  // Priya sees her own agent waiting, without access to set yet.
  const priya = view("member:priya", [{ ...waiting, canManage: true }])
  expect(priya).not.toContain(">Requests<")
  expect(priya).toContain(">Waiting<")
  expect(priya).toContain("Waiting for approval")
  expect(priya).not.toContain('aria-label="Access"')
  expect(priya).not.toContain('aria-label="Auto-reply"')
  expect(priya).not.toContain(">Approve<")
  expect(priya).toContain(">Remove Agent<")

  // Made an admin while it waited, Priya can approve her own.
  const promoted = view("member:priya", [
    { ...waiting, canManage: true, canApprove: true },
  ])
  expect(promoted).toContain(">Requests<")
  expect(promoted).toContain(">Approve<")
})

test("a member sees a team agent's access without changing it", () => {
  initializeBrowserTeamContext({
    worktableId: "wt",
    memberId: "member:jon",
    policyRevision: 1,
  })
  const client = new QueryClient()
  client.setQueryData(["system", "connection"], { mcpAuthMode: "local-token" })
  client.setQueryData(["agent-connections", false], {
    connections: [
      {
        ...agent,
        ownership: "team",
        id: "agent:scout",
        displayName: "Scout",
        access: "read-reply",
        canManage: false,
        canManageAccess: false,
      },
    ],
  })
  try {
    const html = render(client)
    expect(accessMenu(html)).toContain(' disabled=""')
    expect(html).toContain("Only owners and admins can change this.")
    expect(html).not.toContain(">Remove Agent<")
  } finally {
    client.clear()
  }
})

test("agents are listed by when they were last seen, and with none, Add Agent opens beside the list", () => {
  const client = new QueryClient()
  client.setQueryData(["system", "connection"], { mcpAuthMode: "local-token" })
  client.setQueryData(["agent-connections", false], {
    connections: [
      { ...agent, id: "a", displayName: "Never Seen", connectedAt: daysAgo(8) },
      { ...agent, id: "b", displayName: "Seen Early", lastSeenAt: daysAgo(26) },
      {
        ...agent,
        id: "c",
        displayName: "Seen Late",
        lastSeenAt: daysAgo(1),
        autoReply: { kind: "session", state: "off" },
      },
      {
        ...agent,
        id: "d",
        displayName: "Never Seen Older",
        connectedAt: daysAgo(27),
      },
    ].map((item) => ({ access: "edit", ...item })),
  })
  try {
    const html = render(client)
    // The agent opened first shows the auto-reply prompt to paste, in full.
    expect(html).toContain(
      "Watch Worktable for comments and messages sent to you"
    )
    expect(html).toContain("Paste it into Codex CLI’s chat.")
    const rows = html
      .split("<button")
      .filter((part) => part.includes("data-agent-row"))
      .map((part) => part.slice(0, part.indexOf("</button>")))
    expect(
      rows.map(
        (row) => row.match(/font-medium text-foreground[^"]*">([^<]+)</)?.[1]
      )
    ).toEqual([
      "Seen Late",
      "Seen Early",
      "Never Seen",
      "Never Seen Older",
      "Add Agent",
      "Advanced",
    ])
    client.setQueryData(["agent-connections", false], { connections: [] })
    // The apps depend on the page they open in.
    const page = globalThis as { window?: unknown; document?: unknown }
    const before = { window: page.window, document: page.document }
    page.window ??= { location: { hostname: "localhost" } }
    page.document ??= { documentElement: { hasAttribute: () => false } }
    let empty: string
    try {
      empty = render(client)
    } finally {
      page.window = before.window
      page.document = before.document
    }
    expect(empty).toContain("No agents yet.")
    expect(empty).toContain('aria-label="Add Agent"')
    expect(empty).toContain('aria-label="Apps"')
    expect(empty).toContain('aria-label="Other Ways to Connect"')
  } finally {
    client.clear()
  }
})

test("agents not used in 90 days wait at the end, and Remove All lists the ones that can go", () => {
  const client = new QueryClient()
  client.setQueryData(["system", "connection"], { mcpAuthMode: "local-token" })
  client.setQueryData(["agent-connections", false], {
    connections: [
      { ...agent, id: "busy", displayName: "Busy", lastSeenAt: daysAgo(2) },
      // Added lately and not used yet: still new, not stale.
      { ...agent, id: "new", displayName: "New", connectedAt: daysAgo(30) },
      {
        ...agent,
        id: "old",
        displayName: "Old Codex",
        machine: "old-laptop",
        lastSeenAt: daysAgo(120),
      },
      { ...agent, id: "idle", displayName: "Idle", connectedAt: daysAgo(200) },
      // Cloud holds a Link app's sign-in, so it isn't removed here.
      {
        ...agent,
        id: "acn_link",
        authKind: "oauth",
        displayName: "Linked",
        platform: "chatgpt",
        access: null,
        target: { kind: "mcp-client", clientId: null },
        lastSeenAt: daysAgo(100),
        link: { manageUrl: "https://cloud.example/linked/agents" },
      },
    ].map((item) => ({ access: "edit", ...item })),
  })
  const rows = (html: string) =>
    html
      .split("<button")
      .filter((part) => part.includes("data-agent-row"))
      .map((part) => part.slice(0, part.indexOf("</button>")))
  try {
    const list = render(client)
    const names = rows(list).map(
      (row) => row.match(/font-medium text-foreground[^"]*">([^<]+)</)?.[1]
    )
    expect(names).toEqual([
      "Busy",
      "New",
      "Linked",
      "Old Codex",
      "Idle",
      "Add Agent",
      "Advanced",
    ])
    // The heading sits between the agents in use and the stale ones.
    const heading = list.indexOf(">Not Used in 90 Days<")
    expect(heading).toBeGreaterThan(list.indexOf(">New<"))
    expect(heading).toBeLessThan(list.indexOf(">Linked<"))
    expect(rows(list)[3]).toContain("old-laptop · Last used")
    expect(rows(list)[4]).toContain("Never used")
    expect(list).toContain(">Remove All<")

    // Opened, Remove All names the stale agents that can be removed.
    const page = globalThis as { window?: unknown }
    const before = page.window
    page.window ??= { dispatchEvent: () => true }
    try {
      openSettings("agents", "~unused")
    } finally {
      page.window = before
    }
    let pane: string
    try {
      pane = render(client)
    } finally {
      settingsAgent(true)
    }
    const at = pane.indexOf('aria-label="Not Used in 90 Days"')
    expect(at).toBeGreaterThan(-1)
    const section = pane.slice(at)
    expect(section).toContain(">Old Codex<")
    expect(section).toContain(">Idle<")
    expect(section).not.toContain(">Linked<")
    expect(section).not.toContain(">Busy<")
    expect(section).toContain(">Remove 2 Agents<")
  } finally {
    client.clear()
  }
})

test("on Cloud, Your Agents opens the account's Agents page only when Cloud offers it", () => {
  for (const agentsUrl of [undefined, "https://cloud.example/gateway/agents"]) {
    const client = new QueryClient()
    client.setQueryData(["system", "deployment"], { mode: "cloud", capabilities: {} })
    client.setQueryData(["system", "connection"], { mcpAuthMode: "oauth" })
    client.setQueryData(["agent-connections", true], {
      connections: [{ ...agent, id: "a", displayName: "Codex", access: "edit" }],
    })
    client.setQueryData(["app-choices"], {
      apps: [],
      appsUrl: "https://cloud.example/gateway/worktables/apps",
      ...(agentsUrl ? { agentsUrl } : {}),
    })
    try {
      const html = render(client)
      // Cloud has no Advanced; Your Agents sits under Add Agent instead.
      expect(html).not.toContain(">Advanced<")
      if (agentsUrl) {
        const link = html.slice(html.indexOf(`href="${agentsUrl}"`))
        expect(link).toContain('target="_blank"')
        expect(link.slice(0, link.indexOf("</a>"))).toContain("Your Agents")
      } else expect(html).not.toContain("Your Agents")
    } finally {
      client.clear()
    }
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
