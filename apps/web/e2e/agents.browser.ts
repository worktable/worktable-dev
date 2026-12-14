import { expect, test, type Page, type Route } from "@playwright/test"
import { startWebHarness, type WebHarness } from "./harness"

let harness: WebHarness

function appUrl(path = "/"): string {
  return new URL(path, harness.webUrl).href
}

const connection = {
  endpoint: "http://127.0.0.1:7480/mcp",
  reachable: true,
  authRequired: true,
  origin: "https://staging.example.test",
  remoteMcpUrl: "https://staging.example.test/api/mcp",
  originSource: "resource",
  originConfigured: true,
  mcpTokenRequired: true,
} as const

async function openAgents(page: Page): Promise<void> {
  await page.goto(appUrl(), { waitUntil: "domcontentloaded" })
  // The shell is server-rendered, so its buttons exist before React attaches
  // event handlers. Wait for the root hydration marker before clicking.
  await expect(page.locator("body")).toHaveClass(/loaded/, { timeout: 30_000 })
  await page.getByRole("button", { name: "Settings", exact: true }).click()
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Agents", exact: true })
    .click()
}

/** Cloud as the app sees it: its deployment says so, and agents sign in. */
async function asCloud(page: Page): Promise<void> {
  const response = await fetch(`${harness.apiUrl}/api/system/deployment`)
  expect(response.ok).toBe(true)
  const deployment = { ...(await response.json()), mode: "cloud" }
  await page.route("**/api/system/deployment", (route) =>
    route.fulfill({ json: deployment })
  )
  await page.route("**/api/system/connection", (route) =>
    route.fulfill({ json: { ...connection, mcpAuthMode: "oauth" } })
  )
}

/** Add Agent, the pane beside the list that connects an agent. */
function addAgent(page: Page) {
  return page
    .getByRole("dialog", { name: "Settings" })
    .getByRole("region", { name: "Add Agent", exact: true })
}

/** Selects Add Agent, the pinned row under the agents. */
async function openAdd(page: Page) {
  await page
    .getByRole("dialog", { name: "Settings" })
    .locator("[data-agent-row]")
    .filter({ hasText: "Add Agent" })
    .click()
}

/** The app choices in Add Agent. */
function apps(page: Page) {
  return addAgent(page).getByRole("group", { name: "Apps" })
}

/** Opens Add Agent, unless it's open, and picks the app; its steps follow. */
async function pick(page: Page, app: string) {
  if (!(await addAgent(page).isVisible())) await openAdd(page)
  else if (
    await addAgent(page)
      .getByRole("button", { name: "Back", exact: true })
      .isVisible()
  )
    await back(page)
  await expect(apps(page)).toBeVisible()
  if (app === "Other")
    await addAgent(page)
      .getByRole("region", { name: "Other Ways to Connect" })
      .getByRole("button", { name: "Other", exact: true })
      .click()
  else await apps(page).getByRole("button", { name: app, exact: true }).click()
  await expect(apps(page)).toBeHidden()
  return addAgent(page).getByRole("region", { name: `Connect ${app}` })
}

/** Back to the apps from an app's steps. */
async function back(page: Page) {
  await addAgent(page)
    .getByRole("button", { name: "Back", exact: true })
    .click()
}

/** The list of agents beside the open one. */
function agentRow(page: Page, name: string) {
  return page.locator("[data-agent-row]").filter({ hasText: name })
}

/** Plays the agent's machine: redeems a pairing code and finishes it. */
async function completePairing(code: string, body: Record<string, unknown>) {
  const redeemed = await fetch(`${harness.apiUrl}/api/pairing/redeem`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, ...body }),
  })
  expect(redeemed.ok).toBe(true)
  const { token } = await redeemed.json()
  const progress = await fetch(`${harness.apiUrl}/api/pairing/progress`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, event: "config_written" }),
  })
  expect(progress.ok).toBe(true)
  const completed = await fetch(`${harness.apiUrl}/api/pairing/complete`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ code }),
  })
  expect(completed.ok).toBe(true)
}

test.beforeAll(async () => {
  harness = await startWebHarness("agents-browser")
})

test.afterAll(async () => {
  await harness?.stop()
})

test("the agent list starts while the connection read is still on its way, with rows and the pane shown loading", async ({
  page,
}) => {
  // Hold the connection read from the moment Settings opens.
  const held: Route[] = []
  let holding = true
  await page.route("**/api/system/connection", (route) =>
    holding ? void held.push(route) : route.continue()
  )
  const listed = page.waitForRequest(
    (request) => new URL(request.url()).pathname === "/api/agent-connections"
  )
  await openAgents(page)
  await listed
  const settings = page.getByRole("dialog", { name: "Settings" })
  const loadingPane = settings.getByRole("status", {
    name: "Loading",
    exact: true,
  })
  await expect(loadingPane).toBeVisible()
  // The list itself is already there, ending in its pinned rows.
  await expect(
    settings.locator("[data-agent-row]").filter({ hasText: /^Add Agent$/ })
  ).toBeVisible()
  // Once the connection arrives, the pane opens beside the list.
  holding = false
  for (const route of held) await route.continue()
  await expect(loadingPane).toHaveCount(0)
  await expect(
    addAgent(page).or(
      settings.getByRole("textbox", { name: "Name", exact: true })
    )
  ).toBeVisible()
})

test("a slow agent list leaves the picker usable and keeps the app the person picked", async ({
  page,
}) => {
  let release!: () => void
  const ready = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route("**/api/agent-connections", async (route) => {
    await ready
    await route.fulfill({
      json: {
        connections: [
          {
            id: "agent:studio",
            displayName: "Studio",
            platform: "codex",
            authKind: "local-token",
            target: { kind: "mcp-client", clientId: "codex" },
            scopes: [],
            access: "edit",
          },
        ],
      },
    })
  })
  try {
    await openAgents(page)
    await apps(page)
      .getByRole("button", { name: "OpenClaw", exact: true })
      .click()
    const steps = addAgent(page).getByRole("region", {
      name: "Connect OpenClaw",
    })
    await expect(steps).toBeVisible()
    release()
    await expect(agentRow(page, "Studio")).toBeVisible()
    await expect(steps).toBeVisible()
  } finally {
    release()
  }
})

test("a connected Grok account stays editable while another account is added", async ({
  page,
}, testInfo) => {
  const first = {
    id: "oauth:grok:first",
    displayName: "Comet",
    participantId: "ptc_comet",
    emailSender: "wake.first@agents.worktable.dev",
  }
  const second = {
    id: "oauth:grok:second",
    displayName: "Cursor",
    participantId: "ptc_orbit",
    emailSender: "wake.second@agents.worktable.dev",
  }
  const candidates = [first]
  const bots = [
    {
      connectionId: first.id,
      participantId: first.participantId,
      enabled: true,
      executionMinutes: 30,
      wakeMethod: "email",
      emailAddress: "comet@mail.grokbot.com",
      status: "ready",
      verifiedAt: "2026-10-23T00:00:00Z",
    },
  ]
  await page.route("**/api/system/connection", (route) =>
    route.fulfill({ json: connection })
  )
  await page.route("**/api/agent-connections", (route) =>
    route.fulfill({
      json: {
        connections: [],
        grokBotMcpUrl: "https://example.test/mcp",
        grokBotCandidates: candidates,
        grokBots: bots,
      },
    })
  )
  await page.route("**/api/grok-bot/**", (route) => {
    expect(
      decodeURIComponent(new URL(route.request().url()).pathname)
    ).toContain(second.id)
    if (route.request().method() === "PUT") {
      expect(route.request().postDataJSON()).toMatchObject({
        name: "Orbit",
        wakeMethod: "email",
        emailAddress: "orbit@mail.grokbot.com",
      })
      second.displayName = "Orbit"
      bots.push({
        ...bots[0]!,
        connectionId: second.id,
        participantId: second.participantId,
        emailAddress: "orbit@mail.grokbot.com",
        status: "configured",
        verifiedAt: "",
      })
    } else {
      expect(new URL(route.request().url()).pathname).toMatch(/\/check$/)
      bots[1]!.status = "ready"
      bots[1]!.verifiedAt = "2026-10-23T01:00:00Z"
    }
    return route.fulfill({ json: { ok: true } })
  })
  await openAgents(page)
  const settings = page.getByRole("dialog", { name: "Settings" })
  // An agent's row opens it beside the list, its routine included.
  await agentRow(page, "Comet").click()
  await expect(settings.getByLabel("Bot name", { exact: true })).toHaveValue(
    "Comet"
  )
  const grokCard = await pick(page, "Grok Bot")
  await expect(grokCard.locator("img").first()).toHaveAttribute(
    "src",
    "/agent-logos/grok-bot.svg"
  )
  const adding = addAgent(page)
  await expect(
    adding.getByText("Send this in Grok Bot, then authorize Worktable.", {
      exact: true,
    })
  ).toBeVisible()
  await adding.getByRole("button", { name: "Continue", exact: true }).click()
  await adding
    .getByRole("button", { name: "Refresh connections", exact: true })
    .click()
  await expect(
    adding.getByRole("button", { name: "Refresh connections", exact: true })
  ).toBeVisible()
  candidates.push(second)
  await adding
    .getByRole("button", { name: "Refresh connections", exact: true })
    .click()
  await adding.getByLabel("Bot name", { exact: true }).fill("Orbit")
  // On a computer Grok Bot is notified by webhook unless Email is picked.
  await adding.getByRole("combobox", { name: "Notify Grok using" }).click()
  await page.getByRole("option", { name: /^Email/ }).click()
  await adding
    .getByLabel("Bot email address", { exact: true })
    .fill("orbit@mail.grokbot.com")
  await adding.getByRole("button", { name: "Continue", exact: true }).click()
  await adding
    .getByRole("button", { name: "Save and check", exact: true })
    .click()
  // Grok Bot is one app, whichever account connects.
  await back(page)
  await expect(
    apps(page).getByRole("button", { name: "Grok Bot", exact: true })
  ).toHaveCount(1)
  const orbit = agentRow(page, "Orbit")
  await expect(orbit).toContainText("Connected")
  await expect(agentRow(page, "Comet")).toContainText("Connected")
  await orbit.click()
  await expect(settings.getByLabel("Bot name", { exact: true })).toHaveValue(
    "Orbit"
  )
  await expect(
    settings.getByLabel("Bot email address", { exact: true })
  ).toHaveValue("orbit@mail.grokbot.com")
  await page.screenshot({
    path: testInfo.outputPath("grok-connection-settings.png"),
    animations: "disabled",
  })
  // Arrow keys move through the list.
  await orbit.focus()
  await page.keyboard.press("ArrowUp")
  await expect(settings.getByLabel("Bot name", { exact: true })).toHaveValue(
    "Comet"
  )
  await expect(
    settings.getByLabel("Bot email address", { exact: true })
  ).toHaveValue("comet@mail.grokbot.com")
})

test("Cloud shows equivalent setup and inventory without touching local credential routes", async ({
  page,
}) => {
  let disconnected = false
  const forbiddenRequests: string[] = []
  let topLevelNavigations = 0
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname
    if (
      path.startsWith("/api/tokens") ||
      path.startsWith("/api/pairing") ||
      path.startsWith("/connect.")
    ) {
      forbiddenRequests.push(path)
    }
  })
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) topLevelNavigations += 1
  })
  await asCloud(page)
  await page.route("**/api/agent-connections", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        connections: disconnected
          ? []
          : [
              {
                id: "oauth:conn_app_claude",
                authKind: "oauth",
                displayName: "Claude",
                target: { kind: "mcp-client", clientId: "conn_app_claude" },
                mode: "on-demand",
                participant: null,
                machine: null,
                scopes: ["docs:read"],
                connectedAt: null,
                lastSeenAt: null,
                permissionGroups: null,
              },
            ],
      }),
    })
  )

  await openAgents(page)
  const navigationsAfterOpen = topLevelNavigations
  const originalUrl = page.url()
  const settings = page.getByRole("dialog", { name: "Settings" })
  await expect(agentRow(page, "Claude")).toBeVisible()
  await expect(settings.getByRole("button", { name: "New token" })).toHaveCount(
    0
  )

  // Every app shows at once, by kind, the most used first.
  await openAdd(page)
  const tiles = apps(page).getByRole("button")
  const order = [
    "Claude",
    "ChatGPT",
    "Grok Bot",
    "Gemini",
    "Perplexity",
    "Claude Code",
    "Codex",
    "Cursor",
    "OpenCode",
    "Kilo",
    "VS Code",
    "Copilot CLI",
    "Gemini CLI",
    "Antigravity",
    "Junie",
    "Cline",
    "Pi",
    "Factory Droid",
    "Amp",
    "Zed",
    "Warp",
    "OpenClaw",
    "Hermes",
    "Devin",
  ]
  await expect(tiles).toHaveCount(order.length)
  for (const [index, name] of order.entries())
    await expect(tiles.nth(index)).toHaveAccessibleName(name)
  // Search narrows them.
  await addAgent(page)
    .getByRole("searchbox", { name: "Search apps" })
    .fill("gem")
  await expect(tiles).toHaveCount(2)
  await addAgent(page).getByRole("searchbox", { name: "Search apps" }).fill("")

  // Claude's plugin comes first; leaving for Claude opens a new tab.
  const claude = await pick(page, "Claude")
  await expect(
    claude.getByText(
      "In Claude, go to Plugins, Add, Add marketplace, and paste this. Then add Worktable and sign in."
    )
  ).toBeVisible()
  await expect(claude.getByText("Through Worktable Cloud")).toBeVisible()
  await expect(
    claude.getByRole("link", { name: "Open Claude", exact: true })
  ).toHaveAttribute("target", "_blank")
  await expect(claude.getByText("Waiting for Claude")).toBeVisible()
  // The connector, for any plan, waits under Other Ways.
  await claude.getByRole("button", { name: "Other Ways" }).click()
  await expect(
    claude.getByRole("link", { name: "Add Connector", exact: true })
  ).toHaveAttribute("target", "_blank")
  await back(page)
  await expect(apps(page)).toBeVisible()

  const grok = await pick(page, "Grok Bot")
  await expect(
    grok.getByText("Send this in Grok Bot, then authorize Worktable.", {
      exact: true,
    })
  ).toBeVisible()
  await back(page)
  // Manual Setup, under Other Ways to Connect, names where each link goes.
  const manual = addAgent(page).getByRole("region", { name: "Manual Setup" })
  await expect(manual.getByText("Skills and the connection")).toBeVisible()
  await expect(
    manual.getByRole("link", { name: "GitHub", exact: true })
  ).toHaveAttribute("target", "_blank")
  await expect(
    manual.getByRole("link", { name: "Guide", exact: true })
  ).toHaveAttribute("target", "_blank")
  const other = await pick(page, "Other")
  await expect(
    other.getByText(connection.remoteMcpUrl, { exact: true })
  ).toBeVisible()
  expect(forbiddenRequests).toEqual([])
  expect(page.url()).toBe(originalUrl)
  expect(topLevelNavigations).toBe(navigationsAfterOpen)
  await page.route("**/api/agent-connections?scope=workspace", (route) =>
    route.fulfill({
      json: {
        connections: [],
        grokBots: [
          {
            connectionId: "oauth:conn_app_claude:owner",
            participantId: "ptc_bot",
            status: "ready",
            enabled: true,
          },
        ],
      },
    })
  )
  await openAgents(page)
  let cleanupRequests = 0
  let disconnectAttempts = 0
  await page.route("**/api/grok-bot/**", (route) => {
    if (route.request().method() !== "DELETE") return route.continue()
    cleanupRequests++
    expect(new URL(route.request().url()).searchParams.get("disconnect")).toBe(
      "1"
    )
    return route.fulfill({
      status: 503,
      json: { error: "Cleanup unavailable" },
    })
  })
  await page.route(
    "**/api/agent-connections/oauth%3Aconn_app_claude",
    (route) => {
      expect(route.request().method()).toBe("DELETE")
      if (++disconnectAttempts === 1)
        return route.fulfill({
          status: 503,
          json: { error: "Disconnect unavailable" },
        })
      disconnected = true
      return route.fulfill({ json: { ok: true } })
    }
  )
  // Remove sits at the bottom of the agent and asks once, in place. In its
  // only Worktable, removing an agent disconnects it.
  await agentRow(page, "Claude").click()
  await settings.getByRole("button", { name: "Remove Agent" }).click()
  const confirm = settings.getByRole("group", { name: "Remove Claude?" })
  await confirm.getByRole("button", { name: "Remove", exact: true }).click()
  await expect(
    page.getByText("Couldn’t remove the agent. Disconnect unavailable", {
      exact: true,
    })
  ).toBeVisible()
  expect(cleanupRequests).toBe(0)
  await expect(
    confirm.getByRole("button", { name: "Remove", exact: true })
  ).toBeEnabled()
  await confirm.getByRole("button", { name: "Remove", exact: true }).click()
  await expect(agentRow(page, "Claude")).toHaveCount(0)
  await expect(
    page.getByText("Agent removed. Couldn’t remove its Grok routine.", {
      exact: true,
    })
  ).toBeVisible()
  expect(disconnected).toBe(true)
})

test("on Cloud, an agent that signs in closes Add Agent and opens, so adding again waits for the next one", async ({
  page,
}) => {
  // As Cloud lists sign-in agents: by app name, with no known platform.
  const agent = (id: string, displayName: string) => ({
    id,
    authKind: "oauth",
    displayName,
    platform: "other",
    ownership: "personal",
    icon: null,
    access: "edit",
    target: { kind: "mcp-client", clientId: null },
    mode: "on-demand",
    participant: null,
    machine: null,
    scopes: [],
    connectedAt: null,
    lastSeenAt: null,
    permissionGroups: null,
  })
  const connections: ReturnType<typeof agent>[] = []
  await asCloud(page)
  await page.route("**/api/agent-connections", (route) =>
    route.fulfill({ json: { connections } })
  )

  await openAgents(page)
  const settings = page.getByRole("dialog", { name: "Settings" })
  const name = settings.getByRole("textbox", { name: "Name", exact: true })
  let other = await pick(page, "Other")
  await expect(other.getByText("Waiting for your agent")).toBeVisible()
  connections.push(agent("agt_opencode", "OpenCode"))
  await expect(addAgent(page)).toBeHidden()
  await expect(name).toHaveValue("OpenCode")

  other = await pick(page, "Other")
  await expect(other.getByText("Waiting for your agent")).toBeVisible()
  connections.push(agent("agt_vscode", "VS Code"))
  await expect(addAgent(page)).toBeHidden()
  await expect(name).toHaveValue("VS Code")
})

test("on this computer, each app says how it connects here, and Manual Setup says what works", async ({
  page,
}) => {
  await page.route("**/api/system/connection", (route) =>
    route.fulfill({
      contentType: "application/json",
      // A local install with a password reports itself reachable; opened on
      // this computer, it's still this computer.
      body: JSON.stringify({ ...connection, mcpAuthMode: "local-token" }),
    })
  )
  await page.route("**/api/tokens", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        tokens: [
          {
            id: "123456789abc",
            user: "owner",
            agent: "codex@studio-mac",
            scopes: ["docs:*"],
            workspace: "/tmp/worktable",
            createdAt: "2026-01-01T00:00:00Z",
            revokedAt: null,
            lastUsedAt: null,
          },
        ],
      }),
    })
  )

  await openAgents(page)
  const settings = page.getByRole("dialog", { name: "Settings" })
  await openAdd(page)
  // The Gemini app and Perplexity connect from their own servers.
  await expect(
    apps(page).getByRole("button", { name: "Gemini", exact: true })
  ).toHaveCount(0)
  await expect(
    apps(page).getByRole("button", { name: "Perplexity", exact: true })
  ).toHaveCount(0)

  const claudeCode = await pick(page, "Claude Code")
  await expect(claudeCode.getByText("On this computer")).toBeVisible()
  // One command: it installs the skills plugin once the connection works.
  // It adds Worktable to Claude Code's rules unless that is unticked.
  await expect(claudeCode.locator("code")).toHaveText(
    /^curl -fsSL http:\/\/127\.0\.0\.1:\d+\/connect\.sh \| sh -s -- [A-Z0-9]{5}-[A-Z0-9]{5} --client claude-code --rules$/
  )
  await claudeCode
    .getByRole("checkbox", { name: "Add to Claude Code’s Rules" })
    .click()
  await expect(claudeCode.locator("code")).toHaveText(/--client claude-code$/)
  await back(page)

  const openclaw = await pick(page, "OpenClaw")
  await expect(
    openclaw.getByText("Run this in your terminal.", { exact: true })
  ).toBeVisible()
  await back(page)

  // Claude reaches this Worktable through Worktable Link; the Desktop
  // extension stays one step away.
  const claude = await pick(page, "Claude")
  await expect(claude.getByText("Through Worktable Link")).toBeVisible()
  await expect(claude.getByText("Turn on Worktable Link")).toBeVisible()
  await claude.getByRole("button", { name: "Other Ways" }).click()
  await expect(
    claude.getByRole("region", { name: "Desktop Extension" })
  ).toBeVisible()

  await back(page)
  const manual = addAgent(page).getByRole("region", { name: "Manual Setup" })
  await expect(
    manual.getByText("Skills and the connection, through Worktable Link")
  ).toBeVisible()
  await expect(
    manual.getByRole("link", { name: "Download", exact: true })
  ).toHaveCount(2)

  // Access tokens are under Advanced, pinned under the agents.
  await agentRow(page, "Advanced").click()
  const accessTokens = settings.getByRole("button", { name: /^Access tokens/ })
  await expect(accessTokens).toContainText("1 active token")
  await accessTokens.click()
  await expect(settings.getByRole("row", { name: /studio-mac/ })).toBeVisible()
})

test("local Desktop Settings manages the two skill targets from allowed operations", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const calls: Array<{ command: string; args?: unknown }> = []
    let removed = false
    const statuses = () => [
      {
        targetId: "claude",
        label: "Claude",
        state: removed ? "not-installed" : "current",
        detail: removed
          ? "Worktable skills are not installed in this folder."
          : "Installed skills match this Worktable release.",
        targetRoot: "/Users/test/.claude/skills",
        resolvedTargetRoot: "/Users/test/.claude/skills",
        sourcePackageDigest: "package-v1",
        installedPackageDigest: removed ? null : "package-v1",
        missingSkills: [],
        modifiedSkills: [],
        allowedOperations: removed ? ["install"] : ["remove"],
      },
      {
        targetId: "agents",
        label: "Other agents",
        state: "conflict",
        detail: "Worktable won’t overwrite skill folders it does not manage.",
        targetRoot: "/Users/test/.agents/skills",
        resolvedTargetRoot: "/Users/test/.agents/skills",
        sourcePackageDigest: "package-v1",
        installedPackageDigest: null,
        missingSkills: [],
        modifiedSkills: [],
        allowedOperations: [],
      },
    ]
    Object.assign(window, {
      __desktopSkillCalls: calls,
      __TAURI__: {
        core: {
          invoke: async (command: string, args?: unknown) => {
            calls.push({ command, args })
            if (command === "desktop_agent_skills_status") {
              return { schemaVersion: 2, statuses: statuses() }
            }
            if (command === "desktop_agent_skills_preview") {
              const status = statuses().find(
                (item) =>
                  item.targetId === (args as { targetId: string }).targetId
              )
              return {
                schemaVersion: 2,
                preview: {
                  planId: "a".repeat(64),
                  allowed: true,
                  action: "remove",
                  changes: ["Remove six unchanged Worktable skill folders."],
                  status,
                },
              }
            }
            if (command === "desktop_agent_skills_apply") {
              removed = true
              const statusAfter = statuses().find(
                (item) => item.targetId === "claude"
              )
              return {
                schemaVersion: 2,
                result: { applied: true, statusAfter },
              }
            }
            throw new Error(`Unexpected Desktop command: ${command}`)
          },
        },
      },
    })
  })
  await page.route("**/api/system/connection", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ ...connection, mcpAuthMode: "local-token" }),
    })
  )

  await openAgents(page)
  const dialog = page.getByRole("dialog")
  const skillDisclosure = dialog.getByRole("button", {
    name: "Local agent skills 1 needs attention",
  })
  await expect(skillDisclosure).toHaveAttribute("aria-expanded", "false")
  await skillDisclosure.click()
  const claude = dialog.getByRole("group", { name: "Claude" })
  await expect(claude.getByText("Installed", { exact: true })).toBeVisible()
  const agents = dialog.getByRole("group", { name: "Other agents" })
  await expect(agents.getByText("Can’t install", { exact: true })).toBeVisible()
  await expect(
    agents.getByRole("button", {
      name: "Remove Worktable skills for Other agents",
    })
  ).toHaveCount(0)
  await claude
    .getByRole("button", { name: "Remove Worktable skills for Claude" })
    .click()

  const confirmation = page.getByRole("dialog", {
    name: "Remove Worktable skills for Claude?",
  })
  await expect(
    confirmation.getByText("Remove six unchanged Worktable skill folders.")
  ).toBeVisible()
  await expect(
    confirmation.getByText("Your agent connections won’t be affected.")
  ).toBeVisible()
  expect(
    await page.evaluate(
      () =>
        (
          window as typeof window & {
            __desktopSkillCalls: Array<{ command: string }>
          }
        ).__desktopSkillCalls.filter(
          ({ command }) => command === "desktop_agent_skills_apply"
        ).length
    )
  ).toBe(0)

  await confirmation.getByRole("button", { name: "Remove skills" }).click()
  await expect(claude.getByText("Not installed", { exact: true })).toBeVisible()
  await expect(
    page.getByText("Worktable skills for Claude removed.")
  ).toBeVisible()
})

test("a one-time token made for an agent survives changing apps, its first use connects it, and it then opens in the list", async ({
  page,
}) => {
  // Time runs as usual, but a quiet stretch can pass without a real wait.
  await page.clock.install()
  // A loopback-only Worktable takes bare local calls, but the agent still
  // gets a token: it names the agent and tells this card it arrived.
  await page.route("**/api/system/connection", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        ...connection,
        reachable: false,
        originConfigured: false,
        mcpTokenRequired: false,
        mcpAuthMode: "local-token",
      }),
    })
  )
  // The agent exists from the moment its token is made.
  const minted = {
    id: "manual-fixture",
    authKind: "local-token",
    displayName: "My agent",
    platform: "other",
    icon: null,
    access: "edit",
    target: { kind: "mcp-client", clientId: null },
    mode: "on-demand",
    participant: null,
    machine: null,
    scopes: ["*"],
    connectedAt: null,
    lastSeenAt: null,
    permissionGroups: null,
  }
  let made = false
  await page.route("**/api/agent-connections", async (route) => {
    if (route.request().method() === "GET") {
      if (!made) return route.continue()
      const response = await route.fetch()
      const listed = await response.json()
      return route.fulfill({
        response,
        json: { ...listed, connections: [...listed.connections, minted] },
      })
    }
    if (route.request().method() !== "POST") return route.continue()
    made = true
    const grant = route.request().postDataJSON()
    expect(grant.client).toBeNull()
    // It connects with the default access; narrowing comes once it's in.
    expect(grant.level).toBe("edit")
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        token: "wt_123456789abc_manual-secret",
        connection: minted,
      }),
    })
  })
  let used = false
  await page.route("**/api/tokens", (route) => {
    if (route.request().method() !== "GET") return route.continue()
    return route.fulfill({
      json: {
        tokens: [
          {
            id: "123456789abc",
            user: "owner",
            agent: null,
            scopes: ["*"],
            workspace: "/tmp/worktable",
            createdAt: new Date().toISOString(),
            revokedAt: null,
            lastUsedAt: used ? new Date().toISOString() : null,
          },
        ],
      },
    })
  })

  await openAgents(page)
  const settings = page.getByRole("dialog", { name: "Settings" })
  const secret = addAgent(page).getByText("wt_123456789abc_manual-secret", {
    exact: true,
  })
  const openToken = async () => {
    const other = await pick(page, "Other")
    await other.getByRole("button", { name: "Other Ways" }).click()
    return other.getByRole("region", { name: "Access Token" })
  }

  const token = await openToken()
  await expect(
    token.getByText(connection.endpoint, { exact: true })
  ).toBeVisible()
  const relisted = page.waitForResponse(
    (item) =>
      item.request().method() === "GET" &&
      new URL(item.url()).pathname === "/api/agent-connections" &&
      made
  )
  await token.getByRole("button", { name: "Create Token" }).click()
  await expect(secret).toBeVisible()
  // The list, read again with the new agent in it, leaves it out while it is
  // still being added.
  await relisted
  const listed = agentRow(page, "My agent")
  await expect(listed).toHaveCount(0)

  await back(page)
  await expect(secret).toBeHidden()
  await openToken()
  await expect(secret).toBeVisible()

  used = true
  // It looks again every few seconds; once used, the agent opens.
  await page.clock.runFor(4_000)
  await expect(addAgent(page)).toBeHidden({ timeout: 10_000 })
  await expect(listed).toBeVisible()
  await expect(
    settings.getByRole("textbox", { name: "Name", exact: true })
  ).toHaveValue("My agent")
})

test("an agent that connects opens in the list, keeps its logo, and is renamed and narrowed there as it changes", async ({
  page,
}) => {
  test.setTimeout(90_000)
  await openAgents(page)
  const settings = page.getByRole("dialog", { name: "Settings" })
  const name = settings.getByRole("textbox", { name: "Name", exact: true })
  for (const [app, client, label, logo] of [
    ["Claude Code", "claude-code", "Claude Code", "claude-code.svg"],
    ["Codex", "codex", "Codex CLI", "codex.svg"],
    ["Cursor", "cursor", "Cursor", "cursor.svg"],
    ["Kilo", "kilo", "Kilo", "kilo.svg"],
    ["VS Code", "vscode", "VS Code", "vscode.svg"],
    ["Copilot CLI", "copilot", "Copilot CLI", "github-copilot.svg"],
    ["Devin", "devin", "Devin", "devin.svg"],
    ["Junie", "junie", "Junie", "junie.svg"],
    ["Pi", "pi", "Pi", "pi.svg"],
    ["Factory Droid", "droid", "Factory Droid", "factory.svg"],
    ["Other", "opencode", "opencode", "opencode.svg"],
  ] as const) {
    const response = page.waitForResponse(
      (item) =>
        item.request().method() === "POST" &&
        new URL(item.url()).pathname === "/api/pairing"
    )
    const card = await pick(page, app)
    const createdResponse = await response
    expect(createdResponse.status()).toBe(201)
    let created = await createdResponse.json()
    expect(created.client).toBe(app === "Other" ? null : client)
    if (app === "Codex") {
      // Access chosen before the command exists is the access it carries.
      const remade = page.waitForResponse(
        (item) =>
          item.request().method() === "POST" &&
          new URL(item.url()).pathname === "/api/pairing"
      )
      await card.getByRole("button", { name: /^Access / }).click()
      await page.getByRole("menuitemradio", { name: /^Read and Reply/ }).click()
      const again = await remade
      expect(again.request().postDataJSON()).toMatchObject({
        level: "read-reply",
      })
      created = await again.json()
      // Steps left open in another section stop checking until Agents is back.
      const nav = settings.getByRole("navigation", { name: "Settings" })
      const check = (request: { url(): string }) =>
        new URL(request.url()).pathname === `/api/pairing/${created.id}`
      await page.waitForRequest(check)
      await nav.getByRole("button", { name: "General", exact: true }).click()
      await expect(
        settings.getByRole("switch", { name: "Spellcheck" })
      ).toBeVisible()
      // Two polling intervals pass without a check.
      await expect(
        page.waitForRequest(check, { timeout: 4_500 })
      ).rejects.toThrow()
      const resumed = page.waitForRequest(check)
      await nav.getByRole("button", { name: "Agents", exact: true }).click()
      await resumed
      await expect(card).toBeVisible()
    }
    await completePairing(created.code, { client, hostname: "avatar-review" })

    // Add Agent closes and the agent opens, with the name Worktable gave it.
    await expect(addAgent(page)).toBeHidden()
    await expect(name).toHaveValue(label)
    const image = agentRow(page, label).locator(
      `img[src="/agent-logos/${logo}"]`
    )
    await expect(image.first()).toBeVisible()
    await expect
      .poll(() =>
        image
          .first()
          .evaluate((element) => (element as HTMLImageElement).naturalWidth)
      )
      .toBeGreaterThan(0)
  }
  expect(
    await fetch(`${harness.apiUrl}/api/agent-connections`).then((res) =>
      res.json()
    )
  ).toMatchObject({
    connections: expect.arrayContaining([
      expect.objectContaining({
        displayName: "Codex CLI",
        access: "read-reply",
      }),
    ]),
  })

  // Its access saves as soon as it is picked; a new name on Enter.
  await agentRow(page, "Claude Code").click()
  const saved = () =>
    page.waitForResponse(
      (item) =>
        item.request().method() === "PATCH" &&
        new URL(item.url()).pathname.startsWith("/api/agent-connections/")
    )
  const narrowed = saved()
  await settings.getByRole("button", { name: /^Access / }).click()
  await page.getByRole("menuitemradio", { name: /^Read and Reply/ }).click()
  expect((await narrowed).ok()).toBe(true)
  await expect(settings.getByText("Saved", { exact: true })).toBeVisible()
  const renamed = saved()
  await name.fill("Studio Claude")
  await name.press("Enter")
  expect((await renamed).ok()).toBe(true)
  await expect(agentRow(page, "Studio Claude")).toContainText("Read and Reply")
  expect(
    await fetch(`${harness.apiUrl}/api/agent-connections`).then((res) =>
      res.json()
    )
  ).toMatchObject({
    connections: expect.arrayContaining([
      expect.objectContaining({
        displayName: "Studio Claude",
        access: "read-reply",
      }),
    ]),
  })

  // Escape leaves the name as it was, saving nothing, with Settings open.
  let patches = 0
  const countPatches = (request: { method(): string; url(): string }) => {
    if (
      request.method() === "PATCH" &&
      new URL(request.url()).pathname.startsWith("/api/agent-connections/")
    )
      patches++
  }
  page.on("request", countPatches)
  await name.fill("Escaped")
  await name.press("Escape")
  await expect(name).toHaveValue("Studio Claude")
  await expect(settings).toBeVisible()
  expect(patches).toBe(0)
  page.off("request", countPatches)

  // A name that doesn't save goes back, and says so.
  await page.route("**/api/agent-connections/*", (route) =>
    route.request().method() === "PATCH"
      ? route.fulfill({ status: 500, json: { error: "Disk full" } })
      : route.continue()
  )
  await name.fill("Never Saved")
  await name.press("Enter")
  await expect(page.getByText(/^Couldn’t save the change/)).toBeVisible()
  await expect(name).toHaveValue("Studio Claude")
  await page.unroute("**/api/agent-connections/*")

  // Any agent can wear another app's logo, found by searching for it.
  const vscode = agentRow(page, "VS Code")
  await vscode.click()
  await settings.getByRole("button", { name: "Change Icon" }).click()
  await page.getByPlaceholder("Search icons...").fill("claude")
  await page.getByRole("button", { name: "Claude", exact: true }).click()
  await expect(
    vscode.locator('img[src="/agent-logos/claude.svg"]')
  ).toBeVisible()
})

test("a failed connection refetch preserves a newly minted one-time token", async ({
  page,
}) => {
  let connectionRequests = 0
  await page.route("**/api/system/connection", (route) => {
    connectionRequests += 1
    if (connectionRequests === 1) {
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ ...connection, mcpAuthMode: "local-token" }),
      })
    }
    return route.fulfill({ status: 503, body: "temporarily unavailable" })
  })
  await page.route("**/api/tokens", (route) => {
    if (route.request().method() !== "POST") return route.continue()
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        token: "wt_123456789abc_one-time-secret",
        metadata: {
          id: "123456789abc",
          user: "owner",
          agent: null,
          scopes: ["*"],
          workspace: "/tmp/worktable",
          createdAt: new Date().toISOString(),
          revokedAt: null,
          lastUsedAt: null,
        },
      }),
    })
  })

  await openAgents(page)
  const settings = page.getByRole("dialog")
  await settings
    .locator("[data-agent-row]")
    .filter({ hasText: "Advanced" })
    .click()
  await settings.getByRole("button", { name: "New token" }).click()
  const tokenDialog = page.getByRole("dialog", { name: "New access token" })
  await tokenDialog.getByText("Full access (*)", { exact: true }).click()
  await tokenDialog.getByRole("button", { name: "Create token" }).click()

  await expect(
    page.getByRole("dialog", { name: "Token created" })
  ).toBeVisible()
  await expect
    .poll(() => connectionRequests, { timeout: 5_000 })
    .toBeGreaterThanOrEqual(3)
  await expect(
    page.getByText("Copy this token now. It won’t be shown again.")
  ).toBeVisible()
  await expect(
    settings.getByText("Couldn’t read the agent connection settings.")
  ).toHaveCount(0)
})
