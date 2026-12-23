import { expect, test, type Page } from "@playwright/test"
import { CODEX_AGENT_RULES_LINE } from "@worktable/types/agent-rules"
import { startWebHarness, type WebHarness } from "./harness"

let harness: WebHarness

function appUrl(path = "/"): string {
  return new URL(path, harness.webUrl).href
}

async function postJson<T>(
  path: string,
  body: Record<string, unknown>,
  token?: string
): Promise<T> {
  const response = await fetch(`${harness.apiUrl}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    throw new Error(
      `${path} returned ${response.status}: ${await response.text()}`
    )
  }
  return (await response.json()) as T
}

async function completePairing(
  created: { code: string },
  body: Record<string, unknown>
): Promise<string> {
  const redeemed = await postJson<{ token: string }>("/api/pairing/redeem", {
    code: created.code,
    ...body,
  })
  await postJson("/api/pairing/progress", {
    code: created.code,
    event: "config_written",
    detail: "Browser journey simulated the connector write.",
  })
  await postJson(
    "/api/pairing/complete",
    { code: created.code },
    redeemed.token
  )
  return redeemed.token
}

async function waitForPairingCreate(page: Page, click: () => Promise<void>) {
  const response = page.waitForResponse(
    (candidate) =>
      candidate.request().method() === "POST" &&
      new URL(candidate.url()).pathname === "/api/pairing"
  )
  await click()
  const result = await response
  expect(result.status()).toBe(201)
  return (await result.json()) as { code: string; id: string }
}

/** Picks an app; the apps fold away into its card. */
async function pickApp(page: Page, app: string) {
  const apps = page.getByRole("group", { name: "Apps" })
  await apps.getByRole("button", { name: app, exact: true }).click()
  await expect(apps).toBeHidden()
  return page.getByRole("region", { name: `Connect ${app}` })
}

/**
 * Whether the owner has seen the welcome, which otherwise opens over Connect
 * Your Agent. Journeys about other steps start past it.
 */
async function setWelcomed(welcomed: boolean) {
  const response = await fetch(`${harness.apiUrl}/api/profile/setup`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ welcomed }),
  })
  expect(response.ok).toBe(true)
}

test.beforeAll(async () => {
  harness = await startWebHarness("onboarding-browser", {
    onboarding: "pending",
  })
})

test.afterAll(async () => {
  await harness?.stop()
})

for (const wakeMethod of ["webhook", "email"] as const)
  test(`Grok ${wakeMethod} setup waits for a reply and recovers after saving`, async ({
    page,
  }, testInfo) => {
    const candidate = {
      id: "oauth:grok:onboarding",
      displayName: "Grok Bot",
      participantId: "ptc_grokonboarding",
      emailSender: "wake.fixture@agents.worktable.dev",
    }
    let signedIn = false
    let linkReady = false
    let configured = false
    let checking = false
    let verified = false
    let notificationError: string | undefined
    let saves = 0
    let checks = 0
    await page.route("**/api/workspace", async (route) => {
      if (route.request().method() !== "GET") return route.continue()
      const response = await route.fetch()
      await route.fulfill({
        response,
        json: { ...(await response.json()), onboarding: { status: "pending" } },
      })
    })
    await page.route("**/api/agent-connections", (route) =>
      route.fulfill({
        json: {
          connections: [],
          grokBotMcpUrl: linkReady ? "https://example.test/mcp" : null,
          grokBotCandidates: signedIn ? [candidate] : [],
          grokBots: configured
            ? [
                {
                  connectionId: candidate.id,
                  participantId: candidate.participantId,
                  enabled: true,
                  wakeMethod,
                  ...(wakeMethod === "email"
                    ? { emailAddress: "onboarding@mail.grokbot.com" }
                    : {}),
                  executionMinutes: 30,
                  status: verified
                    ? "ready"
                    : notificationError
                      ? "needs-attention"
                      : checking
                        ? "checking"
                        : "configured",
                  ...(notificationError ? { error: notificationError } : {}),
                  ...(verified ? { verifiedAt: "2026-10-22T00:00:00Z" } : {}),
                  ...(checking && !verified
                    ? {
                        probe: {
                          location: { kind: "worktable" },
                          threadId: "thr_grokcheck",
                          messageId: "msg_grokcheck",
                          identityId: "idt_grokcheck",
                        },
                      }
                    : {}),
                },
              ]
            : [],
        },
      })
    )
    await page.route("**/api/grok-bot/**", (route) => {
      if (new URL(route.request().url()).pathname.endsWith("/retry")) {
        notificationError = undefined
        return route.fulfill({ json: { ok: true } })
      }
      if (route.request().method() === "PUT") {
        const body = route.request().postDataJSON()
        expect(body).toMatchObject({
          wakeMethod,
          name: configured ? "Orbit" : "Comet",
          ...(!configured && wakeMethod === "email"
            ? { emailAddress: "onboarding@mail.grokbot.com" }
            : !configured
              ? { webhookKey: "grok-onboarding-secret" }
              : {}),
          enabled: true,
        })
        candidate.displayName = body.name
        configured = true
        saves += 1
        return route.fulfill({ json: { ok: true } })
      }
      checks += 1
      if (checks === 1)
        return route.fulfill({
          status: 503,
          json: { error: "Could not start the check" },
        })
      checking = true
      return route.fulfill({ json: { ok: true } })
    })
    if (wakeMethod === "email")
      await page.setViewportSize({ width: 390, height: 844 })
    await setWelcomed(true)
    await page.goto(appUrl(), { waitUntil: "domcontentloaded" })
    await page.getByLabel("Your name").fill("Grok owner")
    await page.getByLabel("Worktable name").fill("Grok workspace")
    await page
      .getByRole("button", { name: "Create Worktable", exact: true })
      .click()
    const grokCard = await pickApp(page, "Grok Bot")
    const options = page
      .getByRole("list")
      .filter({ hasText: "Connect Worktable" })
    await options.getByRole("button", { name: "Set up Worktable Link" }).click()
    await expect(
      options.getByRole("button", { name: "Sign in", exact: true })
    ).toBeVisible()
    await options
      .getByRole("button", { name: "Continue setup", exact: true })
      .click()
    await expect(
      page.getByText("Finish connecting Worktable Link first.")
    ).toBeVisible()
    await expect(
      options.getByText("Add this MCP server:", { exact: false })
    ).toHaveCount(0)
    linkReady = true
    await options
      .getByRole("button", { name: "Continue setup", exact: true })
      .click()
    await expect(
      options.getByText("Add this MCP server: https://example.test/mcp", {
        exact: true,
      })
    ).toBeVisible()
    await options.getByRole("button", { name: "Continue", exact: true }).click()
    signedIn = true
    await page
      .getByRole("button", { name: "Refresh connections", exact: true })
      .click()
    await expect(
      page.getByRole("combobox", { name: "Notify Grok using" })
    ).toHaveText(wakeMethod === "email" ? "Email" : "Webhook")
    // The recommendation is a starting choice; either method remains available.
    await page.getByRole("combobox", { name: "Notify Grok using" }).click()
    await page
      .getByRole("option", {
        name: wakeMethod === "email" ? /^Webhook/ : /^Email/,
      })
      .click()
    await page.getByRole("combobox", { name: "Notify Grok using" }).click()
    await page
      .getByRole("option", {
        name: wakeMethod === "email" ? /^Email/ : /^Webhook/,
      })
      .click()
    if (wakeMethod === "email") {
      await page
        .getByLabel("Bot email address", { exact: true })
        .fill("owner@example.test")
      await expect(
        options.getByRole("button", { name: "Continue", exact: true })
      ).toBeDisabled()
      await page
        .getByLabel("Bot email address", { exact: true })
        .fill("onboarding@mail.grokbot.com")
    } else {
      await page
        .getByLabel("Webhook URL", { exact: true })
        .fill(
          "grokbot://app/v1/sidebar?target=webhook-url&automation=worktable-inbox"
        )
      await page
        .getByLabel("Webhook key", { exact: true })
        .fill("grok-onboarding-secret")
      await expect(options.getByRole("alert")).toContainText("Grok shortcut")
      await expect(
        options.getByRole("button", { name: "Continue", exact: true })
      ).toBeDisabled()
      await page
        .getByLabel("Webhook URL", { exact: true })
        .fill("https://api2.cursor.sh/automations/webhook/onboarding_fixture")
      await page
        .getByLabel("Webhook key", { exact: true })
        .fill(
          "grokbot://app/v1/sidebar?target=webhook-key&automation=worktable-inbox"
        )
      await expect(
        page.getByLabel("Webhook key", { exact: true })
      ).toHaveAttribute("aria-invalid", "true")
      await expect(
        options.getByRole("button", { name: "Continue", exact: true })
      ).toBeDisabled()
      await page
        .getByLabel("Webhook key", { exact: true })
        .fill("grok-onboarding-secret")
      await expect(options.getByRole("alert")).toHaveCount(0)
    }
    expect(saves).toBe(0)
    await page.getByLabel("Bot name", { exact: true }).fill("Comet")
    await page.screenshot({ path: testInfo.outputPath("grok-setup.png") })
    await options.getByRole("button", { name: "Continue", exact: true }).click()
    await page
      .getByRole("button", { name: "Save and check", exact: true })
      .click()
    await expect(
      page.getByRole("button", { name: "Check connection", exact: true })
    ).toBeVisible()
    // Saving alone does not finish onboarding. The failed check keeps its saved credentials.
    await expect(
      page.getByRole("button", { name: "Continue", exact: true })
    ).toBeDisabled()
    await page
      .getByRole("button", { name: "Check connection", exact: true })
      .click()
    await expect(
      page.getByText("Waiting for Grok Bot to reply…", { exact: true })
    ).toBeVisible()
    notificationError =
      wakeMethod === "email"
        ? "Email notification failed (HTTP 401). Check the Bot address and Worktable connection."
        : "Grok Bot rejected the wake (HTTP 401). Check the routine URL and key."
    await page
      .getByRole("button", { name: "Refresh status", exact: true })
      .click()
    await expect(
      page.getByText("Connection needs attention", { exact: true })
    ).toBeVisible()
    await expect(
      page.getByText(notificationError, { exact: true })
    ).toBeVisible()
    await expect(
      page.getByText("Waiting for Grok Bot to reply…", { exact: true })
    ).toHaveCount(0)
    await expect(
      page.getByRole("button", { name: "Continue", exact: true })
    ).toBeDisabled()
    await page.screenshot({
      path: testInfo.outputPath("grok-notification-failed.png"),
    })
    await page.getByRole("button", { name: "Retry", exact: true }).click()
    await expect(
      page.getByText("Waiting for Grok Bot to reply…", { exact: true })
    ).toBeVisible()
    await expect(
      page.getByRole("button", { name: "Continue", exact: true })
    ).toBeDisabled()
    verified = true
    await page
      .getByRole("button", { name: "Refresh status", exact: true })
      .click()
    await expect(page.getByText("Connected", { exact: true })).toBeVisible()
    await expect(
      page.getByRole("button", { name: "Continue", exact: true })
    ).toBeEnabled()
    expect(saves).toBe(1)
    expect(checks).toBe(2)
    await page.screenshot({ path: testInfo.outputPath("grok-connected.png") })
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(
      page.getByRole("button", { name: "Continue", exact: true })
    ).toBeVisible()
    const header = await grokCard.locator("header").boundingBox()
    const status = await page
      .getByText("Connected", { exact: true })
      .boundingBox()
    expect(header).not.toBeNull()
    expect(status).not.toBeNull()
    expect(status!.y).toBeGreaterThanOrEqual(header!.y + header!.height)
    await page.screenshot({
      path: testInfo.outputPath("grok-connected-mobile.png"),
    })
    const connectionSettings = page.getByRole("button", {
      name: "Connection settings",
      exact: true,
    })
    await connectionSettings.click()
    await expect(connectionSettings).toHaveAttribute("aria-expanded", "true")
    await expect(page.getByLabel("Bot name", { exact: true })).toHaveValue(
      "Comet"
    )
    await page.getByLabel("Bot name", { exact: true }).fill("Orbit")
    await page
      .getByRole("button", { name: "Save changes", exact: true })
      .click()
    await expect(page.getByText("Orbit", { exact: true })).toBeVisible()
    expect(checks).toBe(2)
    await connectionSettings.click()
    await expect(connectionSettings).toHaveAttribute("aria-expanded", "false")
    await expect(page.getByLabel("Bot name", { exact: true })).not.toBeVisible()
    linkReady = false
    await page.reload({ waitUntil: "domcontentloaded" })
    await pickApp(page, "Grok Bot")
    await page.getByText("Connection settings", { exact: true }).click()
    await page.getByRole("combobox", { name: "Notify Grok using" }).click()
    await page
      .getByRole("option", {
        name: wakeMethod === "email" ? "Webhook" : "Email",
      })
      .click()
    await expect(
      page.getByRole("button", { name: "Copy instructions", exact: true })
    ).toBeDisabled()
    await expect(
      page.getByRole("button", { name: "Remove routine", exact: true })
    ).toBeEnabled()
  })

test("Cloud coding agents on a second Worktable get its own command, and each app recognizes only itself", async ({
  page,
}) => {
  const mcpUrl = "https://cloud.example.test/api/mcp/w/wt_fixture"
  // As Cloud lists sign-in agents: by app name, with no known platform.
  const agent = (
    id: string,
    displayName: string,
    clientId: string | null = null
  ) => ({
    id,
    authKind: "oauth",
    displayName,
    platform: "other",
    ownership: "personal",
    icon: null,
    access: "edit",
    target: { kind: "mcp-client", clientId },
    mode: "on-demand",
    participant: null,
    machine: null,
    scopes: [],
    connectedAt: null,
    lastSeenAt: null,
    permissionGroups: null,
  })
  const connections = [agent("agt_chatgpt", "ChatGPT")]
  await page.route("**/api/workspace", async (route) => {
    if (route.request().method() !== "GET") return route.continue()
    const response = await route.fetch()
    await route.fulfill({
      response,
      json: { ...(await response.json()), onboarding: { status: "pending" } },
    })
  })
  await page.route("**/api/system/connection", async (route) => {
    const response = await route.fetch()
    await route.fulfill({
      response,
      json: {
        ...(await response.json()),
        mcpAuthMode: "oauth",
        agentPairing: false,
        remoteMcpUrl: mcpUrl,
        connectorRelease: "v0.1.52",
      },
    })
  })
  await page.route(
    (url) => url.pathname.endsWith("/api/agent-connections"),
    (route) => route.fulfill({ json: { connections } })
  )

  await setWelcomed(true)
  await page.goto(appUrl(), { waitUntil: "domcontentloaded" })
  await page.getByLabel("Your name").fill("Cloud owner")
  await page.getByLabel("Worktable name").fill("Cloud workspace")
  await page
    .getByRole("button", { name: "Create Worktable", exact: true })
    .click()

  // The plugin's shared address lands elsewhere, so the best way is this
  // Worktable's own command, from its release, which adds the skills too;
  // the plugin waits under Other Ways.
  const claudeCode = await pickApp(page, "Claude Code")
  await expect(
    claudeCode.getByText(
      "Run this in your terminal, then choose Allow access when your browser opens."
    )
  ).toBeVisible()
  await expect(
    claudeCode.getByText("Works in Cloud workspace", { exact: false })
  ).toBeVisible()
  const cloudCommand = `curl -fsSL '${new URL(mcpUrl).origin}/connect.sh?release=v0.1.52' | sh -s -- --oauth --server ${new URL(mcpUrl).origin} --mcp-url '${mcpUrl}' --client claude-code`
  // Adding Worktable to the agent's rules is ticked; unticked, the command
  // leaves them alone.
  await expect(claudeCode.locator("code").first()).toHaveText(
    `${cloudCommand} --rules`
  )
  const rules = claudeCode.getByRole("checkbox", {
    name: "Add to Claude Code’s Rules",
  })
  await rules.click()
  await expect(claudeCode.locator("code").first()).toHaveText(cloudCommand)
  await rules.click()
  await claudeCode.getByRole("button", { name: "Other Ways" }).click()
  await expect(
    claudeCode.getByText("claude plugin install worktable@worktable")
  ).toBeVisible()

  // Codex signs in while Claude Code's setup is on show: it isn't Claude Code.
  const poll = page.waitForRequest((request) =>
    new URL(request.url()).pathname.endsWith("/api/agent-connections")
  )
  // Codex CLI signs in as the Codex client, which ChatGPT Desktop shares.
  connections.push(
    agent(
      "agt_codex",
      "Codex",
      "https://chatgpt.com/oauth/codex/AbCdEf123456/client.json"
    )
  )
  await (await poll).response()
  await expect(claudeCode.getByText("Waiting for Claude Code")).toBeVisible()
  await expect(
    claudeCode.getByRole("img", { name: "Connected" })
  ).toHaveCount(0)

  // An agent already connected when the step opened isn't new, while one
  // that signed in since is recognized when its app is chosen. Its command
  // added Worktable to its rules, which finishes that step of Getting Started.
  // Later journeys share this server, so the marks are caught here.
  const marked: unknown[] = []
  for (const path of ["**/api/profile/help", "**/api/profile/setup"])
    await page.route(path, async (route) => {
      const body = route.request().postDataJSON()
      if (body?.evidence !== "rules-added" && body?.done !== "agent-instructions")
        return route.continue()
      marked.push(body)
      // Answered with the setup as stored, which this mark leaves unchanged.
      const stored = await page.request.get(`${harness.apiUrl}/api/workspace`)
      await route.fulfill({
        json: { setup: ((await stored.json()) as { setup: unknown }).setup },
      })
    })
  await claudeCode.getByRole("button", { name: "Change", exact: true }).click()
  const codex = await pickApp(page, "Codex")
  await expect(codex.getByRole("img", { name: "Connected" })).toBeVisible()
  await expect
    .poll(() => marked)
    .toEqual(
      expect.arrayContaining([
        { evidence: "rules-added" },
        { done: "agent-instructions" },
      ])
    )
  await expect(codex.getByLabel("Name", { exact: true })).toHaveValue("Codex")
  await expect(
    page.getByRole("button", { name: "Continue", exact: true })
  ).toBeEnabled()

  // Other takes any agent that signs in, but not Codex again.
  await codex.getByRole("button", { name: "Change", exact: true }).click()
  const other = await pickApp(page, "Other")
  await expect(other.getByText("Waiting for your agent")).toBeVisible()
})

test("a new owner creates their Worktable, connects agents and finishes their first steps in Getting Started", async ({
  page,
}) => {
  // Earlier journeys share this server; this one starts with an unnamed Worktable.
  const reset = await page.request.put(`${harness.apiUrl}/api/workspace`, {
    data: { name: "My Workspace" },
  })
  expect(reset.ok()).toBe(true)
  await setWelcomed(false)
  await page.goto(appUrl(), { waitUntil: "domcontentloaded" })
  await expect(page.locator("body")).toHaveClass(/loaded/, { timeout: 30_000 })

  await expect(
    page.getByRole("heading", { name: "Create your Worktable" })
  ).toBeVisible()
  await page.getByLabel("Your name").fill("Alex")
  await expect(page.getByLabel("Worktable name")).toHaveValue("Alex's Worktable")
  await page.getByLabel("Worktable name").fill("Alex Worktable")
  await page.getByLabel("Your name").fill("Alex Smith")
  await expect(page.getByLabel("Worktable name")).toHaveValue("Alex Worktable")
  await page.getByLabel("Your name").fill("Alex")
  await page.getByRole("button", { name: "Create Worktable" }).click()

  // The welcome opens over Connect Your Agent once, and closing it lands there.
  const welcome = page.getByRole("dialog")
  const next = welcome.getByRole("button", { name: "Next", exact: true })
  const finish = welcome.getByRole("button", {
    name: "Connect Your Agent",
    exact: true,
  })
  await expect(next).toBeVisible()
  while (await next.isVisible()) await next.click()
  await finish.click()
  await expect(welcome).toHaveCount(0)

  await expect(
    page.getByRole("heading", { name: "Connect your agent" })
  ).toBeVisible()
  await page.getByRole("button", { name: "Back", exact: true }).click()
  for (const chosen of ["My Workspace", "Local Workspace"]) {
    await page.getByLabel("Worktable name").fill(chosen)
    await page.getByRole("button", { name: "Create Worktable" }).click()
    await expect(page.getByRole("heading", { name: "Connect your agent" })).toBeVisible()
    await page.reload({ waitUntil: "domcontentloaded" })
    await page.getByRole("button", { name: "Back", exact: true }).click()
    await expect(page.getByLabel("Worktable name")).toHaveValue(chosen)
  }
  await page.getByLabel("Worktable name").fill("Alex Worktable")
  await page.getByRole("button", { name: "Create Worktable" }).click()
  await expect(page.getByRole("heading", { name: "Connect your agent" })).toBeVisible()
  await page.reload({ waitUntil: "domcontentloaded" })
  await expect(
    page.getByRole("heading", { name: "Connect your agent" })
  ).toBeVisible()
  await expect(page.getByRole("button", { name: "Continue" })).toBeDisabled()

  // Every app shows at once; choosing one shows its command straight away.
  await waitForPairingCreate(page, () => pickApp(page, "Claude Code").then(() => {}))
  const claudeCode = page.getByRole("region", { name: "Connect Claude Code" })
  await expect(claudeCode.getByText("On this computer")).toBeVisible()
  await expect(
    claudeCode.getByText(
      /\/connect\.sh \| sh -s -- [A-Z0-9]{5}-[A-Z0-9]{5} --client claude-code --rules$/
    )
  ).toBeVisible()
  await claudeCode.getByRole("button", { name: "Change", exact: true }).click()
  const cliPairing = await waitForPairingCreate(page, () =>
    pickApp(page, "Codex").then(() => {})
  )
  const codex = page.getByRole("region", { name: "Connect Codex" })
  await expect(codex.getByText(/--client codex --rules$/)).toBeVisible()
  const codexToken = await completePairing(cliPairing, {
    hostname: "browser-devbox",
    client: "codex",
  })
  // Connected in the same card: Worktable's name for it, saved as it's
  // changed, and what it may do.
  const codexName = codex.getByLabel("Name", { exact: true })
  await expect(codexName).toHaveValue("Codex CLI", { timeout: 10_000 })
  const renamed = page.waitForResponse(
    (item) =>
      item.request().method() === "PATCH" &&
      new URL(item.url()).pathname.startsWith("/api/agent-connections/")
  )
  await codexName.fill("Codex Devbox")
  await codexName.blur()
  expect((await renamed).ok()).toBe(true)
  await expect(
    page.getByRole("button", { name: "Continue", exact: true })
  ).toBeEnabled()

  const rules = page.getByRole("region", { name: "Agent rules", exact: true })
  await expect(rules.getByText("~/.codex/AGENTS.md")).toBeVisible()
  await expect(rules.getByText("~/.claude/CLAUDE.md")).toHaveCount(0)
  // Copying does not complete the task; the owner confirms they added the rules.
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: new URL(page.url()).origin,
  })
  await rules.getByRole("button", { name: "Copy", exact: true }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(CODEX_AGENT_RULES_LINE)
  await expect(page.getByText("~/.codex/AGENTS.md")).toBeVisible()
  // Either failed write must leave confirmation available to retry.
  let failedHelp = false
  let failedSetup = false
  await page.route("**/api/profile/help", async (route) => {
    if (!failedHelp && route.request().postDataJSON()?.evidence === "rules-added") {
      failedHelp = true
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Try again" }) })
      return
    }
    await route.continue()
  })
  await page.route("**/api/profile/setup", async (route) => {
    if (!failedSetup && route.request().postDataJSON()?.done === "agent-instructions") {
      failedSetup = true
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Try again" }) })
      return
    }
    await route.continue()
  })
  await rules.getByRole("button", { name: "I Added It", exact: true }).click()
  await expect.poll(() => failedHelp).toBe(true)
  await expect(rules.getByRole("button", { name: "I Added It", exact: true })).toBeEnabled()
  expect(failedSetup).toBe(false)
  await rules.getByRole("button", { name: "I Added It", exact: true }).click()
  await expect.poll(() => failedSetup).toBe(true)
  await expect(rules.getByRole("button", { name: "I Added It", exact: true })).toBeEnabled()
  await rules.getByRole("button", { name: "I Added It", exact: true }).click()
  await expect(rules.getByRole("button", { name: "Added", exact: true })).toBeDisabled()
  await page.unroute("**/api/profile/help")
  await page.unroute("**/api/profile/setup")
  await codex.getByRole("button", { name: "Change", exact: true }).click()
  await waitForPairingCreate(page, () => pickApp(page, "OpenClaw").then(() => {}))
  const openclaw = page.getByRole("region", { name: "Connect OpenClaw" })
  await expect(
    openclaw.getByText("Run this in your terminal.", { exact: true })
  ).toBeVisible()
  await expect(openclaw.getByText(/openclaw worktable connect /)).toBeVisible()
  await openclaw.getByRole("button", { name: "Change", exact: true }).click()
  const hermesPairing = await waitForPairingCreate(page, () =>
    pickApp(page, "Hermes").then(() => {})
  )
  const hermes = page.getByRole("region", { name: "Connect Hermes" })
  await expect(hermes.getByText(/hermes worktable connect /)).toBeVisible()
  await completePairing(hermesPairing, {
    hostname: "browser-hermes",
    installationId: "hci_browser_test_0987654321",
  })
  await expect(hermes.getByLabel("Name", { exact: true })).toHaveValue(
    "Hermes",
    { timeout: 10_000 }
  )

  // On this computer there is nobody to invite, so setup ends here.
  await page.getByRole("button", { name: "Continue" }).click()
  await expect(page).toHaveURL(/\/spaces\/welcome$/)
  await expect(
    page.getByRole("heading", { name: "Getting Started" })
  ).toBeVisible()
  await expect(
    page.getByRole("link", { name: /Getting Started\s*2\/3/ })
  ).toBeVisible()

  await expect(
    page.getByText(/^Research \[topic\] and set up a Space in Worktable/)
  ).toBeVisible()

  // The agent's first doc finishes the list, pushed to the page.
  const space = await postJson<{ spaceId: string }>(
    "/api/spaces",
    { name: "Spring Launch" },
    codexToken
  )
  const brief = await fetch(
    `${harness.apiUrl}/api/spaces/${space.spaceId}/docs`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${codexToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ title: "Spring Launch Brief" }),
    }
  )
  expect(brief.status).toBeLessThan(300)
  await expect(page.getByText("Alex Worktable is set up.")).toBeVisible({
    timeout: 10_000,
  })

  const workspace = (await fetch(`${harness.apiUrl}/api/workspace`).then(
    (res) => res.json()
  )) as { name: string; onboarding: { status: string } }
  expect(workspace).toMatchObject({
    name: "Alex Worktable",
    onboarding: { status: "complete" },
  })
  expect(
    await fetch(`${harness.apiUrl}/api/profile`).then((res) => res.json())
  ).toMatchObject({ name: "Alex" })
  expect(
    await fetch(`${harness.apiUrl}/api/agent-connections`).then((res) =>
      res.json()
    )
  ).toMatchObject({
    connections: expect.arrayContaining([
      expect.objectContaining({ displayName: "Codex Devbox" }),
      expect.objectContaining({
        target: expect.objectContaining({ adapter: "hermes" }),
        displayName: "Hermes",
        platform: "hermes",
        access: "edit",
      }),
    ]),
  })

  // The owner renames an always-on agent and narrows what it may do.
  await page.getByRole("button", { name: "Settings", exact: true }).click()
  const agentSettings = page.getByRole("dialog", { name: "Settings" })
  await agentSettings
    .getByRole("button", { name: "Agents", exact: true })
    .click()
  await agentSettings
    .locator("[data-agent-row]")
    .filter({ hasText: "Hermes" })
    .click()
  const agentName = agentSettings.getByRole("textbox", {
    name: "Name",
    exact: true,
  })
  await agentName.fill("Ada Lovelace")
  await agentName.press("Enter")
  await expect(
    agentSettings.locator("[data-agent-row]").filter({ hasText: "Ada Lovelace" })
  ).toBeVisible()
  // Its access saves as soon as it's picked.
  const accessSaved = page.waitForResponse(
    (item) =>
      item.request().method() === "PATCH" &&
      new URL(item.url()).pathname.startsWith("/api/agent-connections/")
  )
  await agentSettings.getByRole("button", { name: /^Access / }).click()
  await page.getByRole("menuitemradio", { name: /^Read and Reply/ }).click()
  expect((await accessSaved).ok()).toBe(true)
  await expect(
    agentSettings.locator("[data-agent-row]").filter({ hasText: "Ada Lovelace" })
  ).toContainText("Read and Reply")
  expect(
    await fetch(`${harness.apiUrl}/api/agent-connections`).then((res) =>
      res.json()
    )
  ).toMatchObject({
    connections: expect.arrayContaining([
      expect.objectContaining({
        displayName: "Ada Lovelace",
        participant: expect.objectContaining({ name: "Ada Lovelace" }),
        access: "read-reply",
      }),
    ]),
  })
  await page.keyboard.press("Escape")

  await page.reload({ waitUntil: "domcontentloaded" })
  await expect(page.locator("[data-worktable-app-shell]")).toBeVisible()
  await expect(
    page.getByRole("heading", { name: "Create your Worktable" })
  ).toHaveCount(0)

  let releaseProfile!: () => void
  const profileGate = new Promise<void>((resolve) => {
    releaseProfile = resolve
  })
  let profileIntercepted!: () => void
  const profileStarted = new Promise<void>((resolve) => {
    profileIntercepted = resolve
  })
  let delayProfile = true
  await page.route("**/api/profile", async (route) => {
    if (route.request().method() === "GET" && delayProfile) {
      delayProfile = false
      profileIntercepted()
      const response = await route.fetch()
      await profileGate
      await route.fulfill({ response })
      return
    }
    await route.continue()
  })
  await page.getByRole("button", { name: "Settings", exact: true }).click()
  const settings = page.getByRole("dialog")
  await settings.getByRole("button", { name: "Profile", exact: true }).click()
  await profileStarted
  const displayName = settings.getByLabel("Display name")
  await displayName.fill("Name still being edited")
  const profileResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      new URL(response.url()).pathname === "/api/profile"
  )
  releaseProfile()
  await profileResponse
  await expect(displayName).toHaveValue("Name still being edited")
})

test("a Solo Cloud owner who opens a link during setup isn't asked to invite and finishes on that page", async ({
  page,
}) => {
  const docPath = "lisbon-trip"
  const written = await page.request.put(
    `${harness.apiUrl}/api/spaces/welcome/docs/${docPath}`,
    {
      data: {
        content: [
          {
            id: "title",
            type: "heading",
            props: { level: 1 },
            content: "Lisbon trip plan",
          },
          { id: "intro", type: "paragraph", content: "Four days in March." },
        ],
      },
    }
  )
  expect(written.ok()).toBe(true)

  // As Cloud describes a Solo owner whose setup hasn't finished.
  let finished = false
  await page.route("**/api/workspace", async (route) => {
    if (route.request().method() !== "GET") {
      finished = true
      return route.continue()
    }
    const response = await route.fetch()
    const workspace = await response.json()
    await route.fulfill({
      response,
      json: {
        ...workspace,
        ...(finished ? {} : { onboarding: { status: "pending" } }),
        person: { ...workspace.person, role: "owner", signOut: "cloud" },
        cloudPlan: {
          plan: "solo",
          access: "active",
          peopleLimit: 1,
          people: 1,
          payerName: "Mara",
          isPayer: true,
        },
      },
    })
  })
  await page.route("**/api/system/connection", async (route) => {
    const response = await route.fetch()
    await route.fulfill({
      response,
      json: {
        ...(await response.json()),
        mcpAuthMode: "oauth",
        agentPairing: false,
        remoteMcpUrl: "https://cloud.example.test/api/mcp/w/wt_fixture",
      },
    })
  })

  await page.goto(appUrl(`/spaces/welcome/documents/${docPath}`), {
    waitUntil: "domcontentloaded",
  })
  await expect(
    page.getByRole("heading", { name: "Connect your agent" })
  ).toBeVisible({ timeout: 30_000 })
  await page.getByRole("button", { name: "Skip for now", exact: true }).click()

  await expect(page.locator("[data-worktable-app-shell]")).toBeVisible()
  await expect(page.getByText("Four days in March.")).toBeVisible()
  expect(new URL(page.url()).pathname).toBe(
    `/spaces/welcome/documents/${docPath}`
  )
  await expect(
    page.getByRole("heading", { name: "Invite your team" })
  ).toHaveCount(0)
})

test("first-run welcome counts visible screens, revisits and finish separately from connection or replay", async ({ page }) => {
  const steps: Array<{
    setupStep: string
    welcomeRole?: string
    welcomeVersion?: number
    welcomeRevisit?: boolean
    at: number
  }> = []
  let role = "owner"
  await page.route("**/api/system/deployment", (route) =>
    route.fulfill({ json: { mode: "cloud", capabilities: { analyticsChoice: true, help: true } } })
  )
  await page.route("**/gateway/session", (route) =>
    route.fulfill({ json: { csrfToken: "test" } })
  )
  await page.route("**/api/workspace", async (route) => {
    const response = await route.fetch()
    const workspace = await response.json()
    await route.fulfill({
      response,
      json: {
        ...workspace, name: "Private team", onboarding: { status: "pending" },
        person: { ...workspace.person, role, signOut: "cloud" },
        setup: { items: {}, welcomed: false },
      },
    })
  })
  await page.route("**/api/profile/setup", (route) =>
    route.fulfill({ json: { setup: { items: {}, welcomed: true } } })
  )
  await page.route("**/api/app-choices?agents=1", (route) =>
    route.fulfill({ json: { apps: [] } })
  )
  await page.route("**/api/analytics/screens", (route) => {
    const { screens } = route.request().postDataJSON()
    for (const event of screens) if (event.setupStep) steps.push(event)
    return route.fulfill({ status: 204 })
  })
  await page.addInitScript(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" })
  })
  const reveal = () => page.evaluate(() => {
    const at = Date.now()
    Object.defineProperty(document, "visibilityState", { value: "visible" })
    document.dispatchEvent(new Event("visibilitychange"))
    document.dispatchEvent(new Event("visibilitychange"))
    return at
  })
  const flush = () => page.evaluate(() => window.dispatchEvent(new Event("pagehide")))
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  await page.goto(appUrl(), { waitUntil: "domcontentloaded" })
  await expect(button("Next")).toBeVisible({ timeout: 30_000 })
  const visibleAt = await reveal()
  await button("Next").click()
  await button("Back").click()
  await button("Next").click()
  await button("Next").click()
  await button("Connect Your Agent").click()
  await button("Skip for now").click()
  await flush()
  await expect.poll(() => steps.map((step) => step.setupStep)).toEqual([
    "welcome_1_shown", "welcome_2_shown", "welcome_1_shown", "welcome_2_shown",
    "welcome_3_shown", "welcome_finished", "picker_shown", "connection_skipped",
  ])
  expect(steps[0]!.at).toBeGreaterThanOrEqual(visibleAt)
  expect(steps.slice(0, 5).map((step) => step.welcomeRevisit)).toEqual([false, false, true, true, false])
  expect(steps.slice(0, 6).every((step) => step.welcomeRole === "owner" && step.welcomeVersion === 1)).toBe(true)

  role = "member"
  await page.goto(appUrl("/spaces/welcome"), { waitUntil: "domcontentloaded" })
  await expect(button("Next")).toBeVisible({ timeout: 30_000 })
  await reveal()
  await page.keyboard.press("ArrowRight")
  await page.keyboard.press("ArrowRight")
  await expect(button("Connect Your Agent")).toBeVisible()
  await page.keyboard.press("Escape")
  await button("Settings").click()
  await button("Help").click()
  await button("Show Again").click()
  await button("Next").click()
  await button("Next").click()
  await button("Done").click()
  await flush()
  await expect.poll(() => steps.filter((step) => step.welcomeRole === "joiner").map((step) => step.setupStep)).toEqual([
    "welcome_1_shown", "welcome_2_shown", "welcome_3_shown", "welcome_finished",
  ])
  expect(steps.slice(8, 12).every((step) => step.welcomeRole === "joiner")).toBe(true)
  expect(JSON.stringify(steps)).not.toContain("Private team")
})
