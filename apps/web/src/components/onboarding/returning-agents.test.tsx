import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { returningFrom, type AppChoices } from "@/lib/app-choices"
import { ReturningAgentsStep } from "./returning-agents"

const appsUrl = "https://cloud.example/gateway/worktables/apps"

function render(choices: AppChoices) {
  const returning = returningFrom(choices)
  if (!returning) return null
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <ReturningAgentsStep
        returning={returning}
        onConnectAnother={() => {}}
        onContinue={() => {}}
      />
    </QueryClientProvider>
  )
}

const agent = (key: string, here: boolean) => ({
  key,
  name: key,
  family: null,
  worktables: here ? [] : ["Acme"],
  here,
})

test("someone with no agents anywhere gets the first-time steps", () => {
  expect(render({ apps: [], appsUrl })).toBeNull()
  expect(render({ apps: [], appsUrl, agents: [] })).toBeNull()
  // An app with no Worktable yet isn't one to bring.
  expect(
    render({
      apps: [
        { clientId: "c", name: "ChatGPT", family: "chatgpt", worktable: null },
      ],
      appsUrl,
    })
  ).toBeNull()
})

test("agents from other Worktables start chosen, and ones already here show as here", () => {
  const html = render({
    apps: [],
    appsUrl,
    agents: [
      agent("Claude", false),
      agent("Codex", false),
      agent("ChatGPT", true),
    ],
  })!
  expect(html).toContain("Add your agents")
  expect(html).toContain("Add 2 Agents")
  expect(html.match(/role="checkbox"[^>]*aria-checked="true"/g)).toHaveLength(2)
  // Two groups, headed as Settings heads them.
  expect(html).toContain("Other Worktables")
  expect(html).toContain(">Here</h2>")
  expect(html).toContain("Connect Another Agent")

  const allHere = render({
    apps: [],
    appsUrl,
    agents: [agent("Claude", true)],
  })!
  expect(allHere).toContain("Your agents are here")
  expect(allHere).toContain("Continue")
  expect(allHere).not.toContain('role="checkbox"')
  // One group needs no heading.
  expect(allHere).not.toContain("</h2>")
})

test("without the agent router, an app working elsewhere moves here", () => {
  const html = render({
    apps: [
      {
        clientId: "c",
        name: "ChatGPT",
        family: "chatgpt",
        worktable: { name: "Acme", here: false },
      },
    ],
    appsUrl,
  })!
  expect(html).toContain("Bring your agents")
  expect(html).toContain("Acme")
  expect(html).toContain("Move Here")
})
