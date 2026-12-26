import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { openSettings, settingsAgent } from "@/lib/settings-open"
import { AgentsSection } from "./agents"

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

function render(client: QueryClient) {
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <AgentsSection />
    </QueryClientProvider>
  )
}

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
