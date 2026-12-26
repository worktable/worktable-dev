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
  billing: BillingStatus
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

async function openCloudBilling(page: Page): Promise<void> {
  await page.goto(appUrl(), { waitUntil: "domcontentloaded" })
  await expect(page.locator("body")).toHaveClass(/loaded/, { timeout: 30_000 })
  await page.getByRole("button", { name: "Settings", exact: true }).click()
  const settings = page.getByRole("dialog")
  const section = settings.getByRole("button", { name: "Billing", exact: true })
  await section.click()
  await expect(section).toHaveAttribute("aria-pressed", "true")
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

  await openCloudBilling(page)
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
