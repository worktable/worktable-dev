import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { CloudSection } from "./cloud"

const ana = { id: "user_ana", email: "ana@acme.example" }
const bo = { id: "user_bo", email: "bo@northwind.example" }

function render(
  status: Record<string, unknown>,
  worktables?: Array<{
    id: string
    name: string
    plan?: string
    devicesLeft?: number
  }>
) {
  const client = new QueryClient()
  const user = (status.account as { user: { id: string } | null }).user
  client.setQueryData(["linked"], {
    cloudOrigin: "https://cloud.example",
    ...status,
  })
  if (worktables)
    client.setQueryData(["linked-subscriptions", user?.id], {
      worktables: worktables.map((worktable) => ({
        ...worktable,
        access: "owner",
      })),
    })
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <CloudSection active={false} />
    </QueryClientProvider>
  )
}

test("the Plan picker offers only the signed-in account's plans, with their free devices", () => {
  const unlinked = {
    state: "unlinked",
    enabled: false,
    billingWorkspaceId: "acme_worktable",
  }
  // Another account's plan, kept from before unlinking, is not offered.
  const other = render({ ...unlinked, account: { user: bo } }, [
    { id: "northwind_solo", name: "Bo", plan: "solo", devicesLeft: 1 },
    { id: "northwind_team", name: "Northwind", plan: "team", devicesLeft: 3 },
  ])
  expect(other).toContain("Choose a Plan")
  expect(other).not.toContain("acme_worktable")
  // With one plan, that one is chosen.
  expect(
    render({ ...unlinked, account: { user: bo } }, [
      { id: "northwind_team", name: "Northwind", plan: "team", devicesLeft: 3 },
    ])
  ).toContain("Team · Northwind · 3 devices left")
  expect(
    render({ ...unlinked, account: { user: bo } }, [
      { id: "northwind_solo", name: "Bo", plan: "solo", devicesLeft: 1 },
    ])
  ).toContain("Solo · Free · 1 device left")
  // The same account gets its own plan back.
  const same = render({ ...unlinked, account: { user: ana } }, [
    { id: "acme_worktable", name: "Acme", plan: "business", devicesLeft: 0 },
    { id: "acme_other", name: "Studio", plan: "team", devicesLeft: 2 },
  ])
  expect(same).toContain("Business · Acme · No devices left")
  expect(same).not.toContain("Choose a Plan")
  // A plan with no device left isn't chosen for a new device.
  expect(
    render({ ...unlinked, account: { user: bo } }, [
      { id: "northwind_solo", name: "Bo", plan: "solo", devicesLeft: 0 },
    ])
  ).toContain("Choose a Plan")
  // A linked device keeps its plan, so it resumes without the list.
  const paused = render({
    state: "paused",
    enabled: false,
    mcpUrl: "https://cloud.example/api/mcp/w/one",
    billingWorkspaceId: "acme_worktable",
    account: { user: ana },
  })
  expect(paused).toMatch(/role="switch"/)
  expect(paused).not.toMatch(
    /aria-disabled="true"[^>]*role="switch"|role="switch"[^>]*aria-disabled="true"/
  )
  // An older Cloud that doesn't count devices shows the name alone.
  expect(
    render({ ...unlinked, account: { user: ana } }, [
      { id: "acme_worktable", name: "Acme" },
    ])
  ).toContain("Acme")
})

test("Remote names the account Link uses once another or no account is signed in", () => {
  const online = {
    state: "online",
    enabled: true,
    mcpUrl: "https://cloud.example/api/mcp/w/one",
    owner: ana,
  }
  expect(render({ ...online, account: { user: null } })).toContain(
    "Linked to ana@acme.example"
  )
  expect(render({ ...online, account: { user: bo } })).toContain(
    "Linked to ana@acme.example"
  )
  expect(render({ ...online, account: { user: ana } })).not.toContain(
    "Linked to"
  )
  // Nothing is linked any more, so no account is named.
  expect(
    render({
      state: "unlinked",
      enabled: false,
      owner: ana,
      account: { user: null },
    })
  ).not.toContain("Linked to")
})
