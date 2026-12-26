import { expect, test, type Page } from "@playwright/test"
import { CLOUD_PLANS, type BillingStatus } from "@worktable/hosted-contract"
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

test.beforeAll(async () => {
  harness = await startWebHarness("account-browser")
})

test.afterAll(async () => {
  await harness?.stop()
})

async function mockCloudAccount(
  page: Page,
  billing: BillingStatus = activeBilling()
): Promise<void> {
  await page.route("**/api/system/deployment", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        mode: "cloud",
        capabilities: {
          cloudAccount: true,
          analyticsChoice: true,
          workspaceName: true,
          workspacePath: false,
          workspaceUrl: false,
          editorSettings: true,
          historySettings: true,
          softwareUpdates: false,
          updateChecks: false,
        },
      }),
    })
  )
  await page.route("**/api/system/connection", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ ...connection, mcpAuthMode: "oauth" }),
    })
  )
  await page.route("**/api/billing/status", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(billing),
    })
  )
}

async function openCloudAccount(
  page: Page,
  name: "Billing" | "Privacy" = "Billing"
): Promise<void> {
  await page.goto(appUrl(), { waitUntil: "domcontentloaded" })
  await expect(page.locator("body")).toHaveClass(/loaded/, { timeout: 30_000 })
  await page.getByRole("button", { name: "Settings", exact: true }).click()
  const settings = page.getByRole("dialog")
  const section = settings.getByRole("button", { name, exact: true })
  await section.click()
  await expect(section).toHaveAttribute("aria-pressed", "true")
}

function activeBilling(overrides: Partial<BillingStatus> = {}): BillingStatus {
  return {
    plan: CLOUD_PLANS.team,
    access: "active",
    subscription: {
      status: "active",
      currentPeriodEnd: Date.UTC(2026, 7, 29),
      cancelAtPeriodEnd: false,
    },
    canCheckout: false,
    canManageBilling: true,
    canExport: true,
    canChangeTo: [],
    ...overrides,
  }
}

test("Cloud Billing opens a CSRF-protected checkout without re-entering signup", async ({
  page,
}) => {
  await mockCloudAccount(page, {
    plan: CLOUD_PLANS.team,
    access: "payment_required",
    canCheckout: true,
    canManageBilling: false,
    canExport: true,
    canChangeTo: [],
  })
  await page.route("**/gateway/session", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        authenticated: true,
        csrfToken: "csrf-billing-checkout",
        accessTokenExpiresAt: 1_900_000_000,
      }),
    })
  )
  const checkoutRequests: Array<{ method: string; csrf?: string }> = []
  await page.route("**/api/billing/checkout", (route) => {
    const request = {
      method: route.request().method(),
      csrf: route.request().headers()["x-worktable-csrf"],
    }
    checkoutRequests.push(request)
    if (request.csrf !== "csrf-billing-checkout") {
      return route.fulfill({
        status: 403,
        contentType: "application/json",
        body: JSON.stringify({ code: "CSRF_REQUIRED" }),
      })
    }
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ url: appUrl("/checkout-destination") }),
    })
  })
  await page.route("**/checkout-destination", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<h1>Polar checkout</h1>",
    })
  )

  await openCloudAccount(page)
  const settings = page.getByRole("dialog")
  await expect(settings.getByText("Payment required")).toBeVisible()
  await settings.getByRole("button", { name: "Subscribe" }).click()
  await expect(
    page.getByRole("heading", { name: "Polar checkout" })
  ).toBeVisible()
  expect(checkoutRequests.at(-1)).toEqual({
    method: "POST",
    csrf: "csrf-billing-checkout",
  })
})

test("Cloud Billing keeps export available while billing access is locked", async ({
  page,
}) => {
  await mockCloudAccount(
    page,
    activeBilling({
      access: "locked",
      subscription: {
        status: "revoked",
        currentPeriodEnd: Date.UTC(2026, 7, 29),
        cancelAtPeriodEnd: false,
      },
      canCheckout: true,
    })
  )
  let exportMethod: string | null = null
  await page.route("**/api/workspace/export", (route) => {
    exportMethod = route.request().method()
    return route.fulfill({
      contentType: "text/html",
      body: "<h1>Workspace export ready</h1>",
    })
  })

  await openCloudAccount(page)
  const settings = page.getByRole("dialog")
  await expect(settings.getByText("Locked", { exact: true })).toBeVisible()
  await settings.getByRole("button", { name: "Export" }).click()
  await expect(
    page.getByRole("heading", { name: "Workspace export ready" })
  ).toBeVisible()
  expect(exportMethod).toBe("GET")
})

test("Cloud analytics leaves counting to the gateway, carries a browser refusal, and saves the account choice", async ({
  page,
}) => {
  await mockCloudAccount(page)
  let preference: {
    version: number
    enabled: boolean
    updatedAt: number
  } | null = null
  const choices: unknown[] = []
  const collector: string[] = []
  await page.route("**/api/analytics/preference", async (route) => {
    if (route.request().method() === "POST") {
      const choice = route.request().postDataJSON()
      choices.push(choice)
      preference = {
        version: 1,
        enabled: choice.enabled,
        updatedAt: Date.now(),
      }
    }
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        preference,
        distinctId: "workos:user_analytics",
        projectToken: "phc_browser_product_test",
        apiHost: "https://edge.worktable.dev",
        surface: "web",
        worktableId: "table_test",
      }),
    })
  })
  await page.route("https://edge.worktable.dev/**", async (route) => {
    collector.push(route.request().url())
    await route.fulfill({ contentType: "application/json", body: "{}" })
  })
  // This browser refused analytics in an earlier version, and the account
  // has no choice yet: the refusal becomes the account's.
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("seeded")) {
      localStorage.setItem("worktable.public-analytics", "off")
      sessionStorage.setItem("seeded", "1")
    }
  })
  // The gateway counts the visit; the page itself sends nothing.
  await page.goto(appUrl(), { waitUntil: "domcontentloaded" })
  await expect
    .poll(() => choices)
    .toEqual([{ enabled: false, initialOnly: true }])
  await openCloudAccount(page, "Privacy")
  const choice = page.getByRole("switch", { name: "Share usage analytics" })
  await expect(choice).not.toBeChecked()
  await choice.click()
  await expect(choice).toBeChecked()
  await choice.click()
  await expect(choice).not.toBeChecked()
  expect(choices).toEqual([
    { enabled: false, initialOnly: true },
    { enabled: true },
    { enabled: false },
  ])
  expect(collector).toEqual([])
})

test("keeping fewer old versions deletes none until it is confirmed", async ({
  page,
}) => {
  const saved: unknown[] = []
  page.on("request", (request) => {
    if (
      new URL(request.url()).pathname === "/api/system/settings" &&
      request.method() === "PUT"
    )
      saved.push(request.postDataJSON())
  })
  await page.goto(appUrl(), { waitUntil: "domcontentloaded" })
  await page
    .getByRole("button", { name: "Settings", exact: true })
    .click({ timeout: 30_000 })
  const settings = page.getByRole("dialog", { name: "Settings" })
  await settings.getByRole("button", { name: "Data", exact: true }).click()
  const history = settings
    .getByRole("region", { name: "History" })
    .getByRole("combobox")
  const confirm = page.getByRole("dialog", { name: "Delete older versions?" })
  const keepSeven = async () => {
    await history.click()
    await page.getByRole("option", { name: "Keep last 7 per doc" }).click()
    await expect(confirm).toBeVisible()
  }

  await keepSeven()
  await confirm.getByRole("button", { name: "Cancel" }).click()
  await expect(confirm).toBeHidden()
  expect(saved).toEqual([])

  await keepSeven()
  await confirm.getByRole("button", { name: "Delete older versions" }).click()
  await expect
    .poll(() => saved)
    .toEqual([{ history: { retention: { mode: "count", maxPerDoc: 7 } } }])
})
