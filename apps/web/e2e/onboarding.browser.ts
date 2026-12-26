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

test.beforeAll(async () => {
  harness = await startWebHarness("onboarding-browser", {
    onboarding: "pending",
  })
})

test.afterAll(async () => {
  await harness?.stop()
})

test("a new owner creates their Worktable, connects agents and finishes their first steps in Getting Started", async ({
  page,
}) => {
  test.setTimeout(90_000)
  const reset = await page.request.put(`${harness.apiUrl}/api/workspace`, {
    data: { name: "My Workspace" },
  })
  expect(reset.ok()).toBe(true)
  const unseen = await page.request.put(`${harness.apiUrl}/api/profile/setup`, {
    data: { welcomed: false },
  })
  expect(unseen.ok()).toBe(true)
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
