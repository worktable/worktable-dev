import { describe, expect, it } from "bun:test"
import { parseRoutes, ROUTES_VARIABLE } from "./router-host.js"
import { plannedServers } from "./tool-entry.js"

const command = { command: "/usr/bin/node", args: ["/plugins/worktable/dist/router.js"] }
const accounts = [
  { accountId: "default", server: "https://own.example", token: "wt_own" },
  { accountId: "acme", server: "https://acme.example", token: "wt_acme" },
  { accountId: "north", server: "https://north.example", token: "wt_north" },
]
const own = (server: string, token: string) => ({
  url: `${server}/mcp`,
  transport: "streamable-http",
  headers: { Authorization: `Bearer ${token}` },
})
const separate = {
  worktable: own("https://own.example", "wt_own"),
  "worktable-acme": own("https://acme.example", "wt_acme"),
  "worktable-north": own("https://north.example", "wt_north"),
  github: { command: "github-mcp" },
}

function routes(entry: unknown) {
  return parseRoutes((entry as { env: Record<string, string> }).env[ROUTES_VARIABLE])
}

describe("the agent's Worktable tools entries", () => {
  it("never lets a Worktable take another's handle", () => {
    // Acme claims the first Worktable's handle: the first keeps it, Acme keeps its own entry.
    const own = { handle: "k7q2m9xd", name: "Ana's Worktable" }
    const joined = plannedServers({
      servers: separate,
      accounts,
      labels: new Map([
        ["default", own],
        ["acme", { handle: own.handle, name: "Acme" }],
        ["north", { handle: "q9z8y7x6", name: "North" }],
      ]),
      command,
    })!
    expect(routes(joined.worktable)!.worktables.map((worktable) => worktable.account)).toEqual(["default", "north"])
    expect(joined["worktable-acme"]).toEqual(separate["worktable-acme"])
  })
})
