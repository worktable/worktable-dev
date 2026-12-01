import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { TeamSection } from "./team"

test("an owner sees each person's role and Remove, and an invitation's choices, but not their own", () => {
  const client = new QueryClient()
  client.setQueryData(["team"], {
    enabled: true,
    member: { id: "m_alice", role: "owner" },
    operator: false,
  })
  client.setQueryData(["system", "deployment"], { mode: "self-hosted" })
  client.setQueryData(["workspace"], { name: "Studio" })
  client.setQueryData(["spaces"], [])
  client.setQueryData(["team", "agents"], [])
  const person = { userId: "u", actorId: "a", operator: false }
  client.setQueryData(
    ["team", "members"],
    [
      {
        ...person,
        id: "m_alice",
        name: "Alice",
        email: "alice@example.test",
        role: "owner",
      },
      {
        ...person,
        id: "m_bob",
        name: "Bob",
        email: "bob@example.test",
        role: "member",
      },
    ]
  )
  client.setQueryData(["team", "invitations"], {
    email: false,
    invitations: [
      {
        id: "inv_carol",
        email: "carol@example.test",
        status: "pending",
        expired: false,
        url: "https://example.test/invite",
        emailed: false,
        emailStatus: null,
      },
    ],
  })
  try {
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <TeamSection />
      </QueryClientProvider>
    )
    expect(html).toContain('aria-label="Role for Bob"')
    expect(html).toContain('aria-label="Remove Bob"')
    expect(html).not.toContain('aria-label="Role for Alice"')
    expect(html).not.toContain('aria-label="Remove Alice"')
    expect(html).toContain('aria-label="Invitation for carol@example.test"')
    expect(html).toContain(
      'aria-label="Cancel the invitation for carol@example.test"'
    )
    // The role and Remove columns line up down the list.
    expect(
      html.split("grid-cols-[auto_minmax(0,1fr)_7rem_2rem]").length - 1
    ).toBe(3)
  } finally {
    client.clear()
  }
})
