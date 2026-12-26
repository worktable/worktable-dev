import { expect, test, type Page, type WebSocketRoute } from "@playwright/test"
import { TIPS } from "../src/lib/help/registry"
import { startWebHarness, type WebHarness } from "./harness"

let harness: WebHarness
const spaceId = "document-connection"

test.beforeAll(async () => {
  harness = await startWebHarness(spaceId, { storageVersion: 2 })
  const create = async (path: string, method: string, body: unknown) => {
    const response = await fetch(`${harness.apiUrl}/api${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
    expect(response.ok).toBe(true)
  }
  await create("/spaces", "POST", { id: spaceId, name: "Document connection" })
  await create(`/spaces/${spaceId}/widgets`, "POST", {
    id: "report",
    name: "Connection report",
    html: '<h1>Loaded report</h1><input aria-label="Unsaved input">',
  })
  // The first HTML Doc points a tip at Comment, over the top of the page;
  // these journeys start past it.
  await create("/profile/help", "PUT", {
    id: TIPS.htmlComment.id,
    event: "closed",
    version: TIPS.htmlComment.version,
  })
})

test.afterAll(async () => {
  await harness?.stop()
})

/** Interrupt the real Space stream; its normal reconnect starts a page check. */
async function connectionFailures(page: Page, path: string) {
  let socket: WebSocketRoute | undefined
  let failure: "network" | number | null = null
  let settled = 0
  await page.routeWebSocket(new RegExp(`/ws\\?spaceId=${spaceId}$`), (next) => {
    socket = next
    next.connectToServer()
  })
  await page.route(
    `**/api/spaces/${spaceId}/documents/page?path=${path}`,
    async (route) => {
      if (failure === "network") await route.abort("internetdisconnected")
      else if (failure !== null)
        await route.fulfill({
          status: failure,
          json: { error: "Page check unavailable" },
        })
      else await route.continue()
      settled += 1
    }
  )
  const recheck = async (next: typeof failure) => {
    failure = next
    const previous = settled
    await expect.poll(() => socket !== undefined).toBe(true)
    const current = socket!
    socket = undefined
    await current.close()
    await expect.poll(() => settled).toBeGreaterThan(previous)
  }
  return { recheck }
}

const url = (path: string) =>
  `${harness.webUrl}/spaces/${spaceId}/documents/${path}`
const frameSelector = "[data-worktable-widget-frame]"
const offline = (page: Page) => page.locator('[data-document-status="offline"]')

test("an HTML page keeps its frame and unsaved input through failed checks, but respects permanent errors", async ({
  page,
}) => {
  test.setTimeout(120_000)
  const { recheck } = await connectionFailures(page, "report")
  await page.goto(url("report"))
  const input = page
    .frameLocator(frameSelector)
    .getByRole("textbox", { name: "Unsaved input" })
  await expect(input).toBeVisible({ timeout: 30_000 })
  await expect(
    page.getByRole("button", { name: "Comment", exact: true })
  ).toBeVisible()
  await input.fill("Keep this draft")
  const originalFrame = await page.locator(frameSelector).elementHandle()

  for (const failure of ["network", 503, 408, 429] as const) {
    await recheck(failure)
    await expect(offline(page)).toHaveCount(1)
    await expect(page.locator("[data-document-state]")).toHaveCount(0)
    expect(await originalFrame!.evaluate((node) => node.isConnected)).toBe(true)
    await expect(input).toHaveValue("Keep this draft")
    await recheck(null)
    await expect(offline(page)).toHaveCount(0)
    expect(await originalFrame!.evaluate((node) => node.isConnected)).toBe(true)
    await expect(input).toHaveValue("Keep this draft")
  }
  for (const status of [404, 403, 409]) {
    await recheck(status)
    await expect(page.locator("[data-document-state]")).toBeVisible()
    await expect(page.locator(frameSelector)).toHaveCount(0)
    // A later transport failure cannot resurrect a page that was refused.
    await recheck("network")
    await expect(page.locator("[data-document-state]")).toContainText(
      "Couldn’t open document"
    )
    await expect(page.locator(frameSelector)).toHaveCount(0)
    await recheck(null)
    await expect(input).toBeVisible({ timeout: 30_000 })
  }
})

test("an open Doc restored to a saved version keeps it after a reload", async ({
  page,
}) => {
  const docs = `${harness.apiUrl}/api/spaces/${spaceId}/docs`
  const blocks = (text: string) => [
    { type: "heading", props: { level: 1 }, content: "Plan" },
    { type: "paragraph", content: text },
  ]
  const created = await page.request.post(docs, {
    data: { title: "Plan", content: blocks("Original paragraph") },
  })
  expect(created.ok()).toBe(true)
  const { path } = (await created.json()) as { path: string }
  const checkpoint = await page.request.post(
    `${docs}/${path}/versions/checkpoint`,
    { data: { label: "Before review" } }
  )
  expect(checkpoint.ok()).toBe(true)
  const { revision } = (await (
    await page.request.get(`${docs}/${path}`)
  ).json()) as { revision: string }
  const replaced = await page.request.put(`${docs}/${path}`, {
    data: { content: blocks("Latest paragraph"), expectedRevision: revision },
  })
  expect(replaced.ok()).toBe(true)

  // The editor holds the latest text in its own collaborative copy.
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(url(path))
  const current = page.getByRole("main").getByRole("textbox").first()
  await expect(
    current.getByText("Latest paragraph", { exact: true })
  ).toBeVisible({ timeout: 30_000 })
  await page.getByRole("button", { name: "More actions", exact: true }).click()
  await page
    .getByRole("menuitem", { name: "Version History", exact: true })
    .click()
  await page
    .getByRole("complementary", { name: "Version history", exact: true })
    .getByRole("button", { name: /^Before review/ })
    .click()
  const preview = page.getByRole("region", {
    name: "Version preview",
    exact: true,
  })
  await expect(
    preview.getByText("Original paragraph", { exact: true })
  ).toBeVisible()
  // Looking at a version changes nothing.
  await expect(
    current.getByText("Latest paragraph", { exact: true })
  ).toBeVisible()

  await preview.getByRole("button", { name: "Restore", exact: true }).click()
  await page
    .getByRole("dialog", { name: "Restore this version?", exact: true })
    .getByRole("button", { name: "Restore", exact: true })
    .click()
  await expect(preview).toBeHidden()
  // Reopening keeps the restored text, not the browser's older copy.
  for (const reopened of [false, true]) {
    if (reopened) await page.reload()
    await expect(
      current.getByText("Original paragraph", { exact: true })
    ).toBeVisible({ timeout: 30_000 })
    await expect(
      current.getByText("Latest paragraph", { exact: true })
    ).toHaveCount(0)
  }
})
