import { expect, test } from "@playwright/test"
import { startWebHarness, type WebHarness } from "./harness"

let harness: WebHarness

test.beforeAll(async () => {
  harness = await startWebHarness("sidebar-organization", { storageVersion: 2 })
})
test.afterAll(async () => {
  await harness?.stop()
})

test("a person's groups and pins are their own, and the sidebar stays as they left it", async ({
  page,
}) => {
  for (const space of [
    { id: "alpha", name: "Alpha", group: "research" },
    { id: "beta", name: "Beta" },
  ]) {
    expect(
      (await page.request.post(`${harness.apiUrl}/api/spaces`, { data: space })).ok()
    ).toBe(true)
  }
  await page.goto(new URL("/", harness.webUrl).href)
  const sidebar = page.locator("[data-worktable-sidebar-root]")
  const named = (name: string) =>
    sidebar.getByRole("button", { name, exact: true })

  // They start from the groups Spaces already name.
  await expect(named("Research")).toBeVisible({ timeout: 30_000 })

  const saved = () =>
    page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/profile/navigation") &&
        response.request().method() === "PUT" &&
        response.ok()
    )

  await named("Beta").hover()
  const pinned = saved()
  await sidebar.getByRole("button", { name: "Pin Beta" }).click()
  await pinned
  await expect(sidebar.getByText("Pinned", { exact: true })).toBeVisible()

  const listed = sidebar
    .locator(".group\\/space", {
      has: page.getByRole("button", { name: "Beta", exact: true }),
    })
    .last()
  await listed.hover()
  await listed.locator("button[aria-haspopup='menu']").last().click()
  await page.getByRole("menuitem", { name: "Change Group" }).hover()
  await page.getByRole("menuitem", { name: "New Group" }).click()
  await page.getByLabel("Name").fill("Clients")
  const grouped = saved()
  await page.getByRole("button", { name: "Create" }).click()
  await grouped
  await expect(named("Clients")).toBeVisible()

  // What is open stays on this device: a folded section and an open Space.
  await named("Research").click()
  await expect(named("Alpha")).toHaveCount(0)
  await named("Beta").last().click()
  await expect(named("Beta").last()).toHaveAttribute("aria-expanded", "true")
  await expect(sidebar.getByRole("link", { name: "Space Home" })).toBeVisible()

  await page.reload()
  await expect(named("Clients")).toBeVisible({ timeout: 30_000 })
  await expect(named("Beta")).toHaveCount(2)
  await expect(named("Beta").last()).toHaveAttribute("aria-expanded", "true")
  await expect(named("Alpha")).toHaveCount(0)

  // None of it changed the Spaces themselves.
  const spaces = (await (
    await page.request.get(`${harness.apiUrl}/api/spaces`)
  ).json()) as { spaces: { id: string; group?: string }[] }
  expect(spaces.spaces.find((space) => space.id === "alpha")?.group).toBe("research")
  expect(spaces.spaces.find((space) => space.id === "beta")).not.toHaveProperty("group")
})

test("clipped sidebar names reveal their full text and stop showing a tooltip when they fit", async ({
  page,
}, testInfo) => {
  const spaceName = "Quarterly planning and research"
  const docName =
    "Research findings for the next quarterly planning session with the product and engineering teams"
  const created = await page.request.post(`${harness.apiUrl}/api/spaces`, {
    data: { name: spaceName },
  })
  expect(created.ok()).toBe(true)
  const { spaceId } = (await created.json()) as { spaceId: string }
  expect(
    (
      await page.request.put(
        `${harness.apiUrl}/api/spaces/${spaceId}/docs/research`,
        {
          data: {
            content: [
              {
                type: "heading",
                props: { level: 1 },
                content: [{ type: "text", text: docName, styles: {} }],
              },
            ],
          },
        }
      )
    ).ok()
  ).toBe(true)

  await page.goto(new URL(`/spaces/${spaceId}`, harness.webUrl).href)
  const sidebar = page.locator("[data-worktable-sidebar-root]")
  const space = sidebar.getByRole("button", { name: spaceName, exact: true })
  const doc = sidebar.getByRole("link", { name: docName, exact: true })
  await expect(doc).toBeVisible({ timeout: 30_000 })
  const resize = page.getByRole("separator", { name: "Resize sidebar" })
  await resize.focus()
  await resize.press("Home")
  await expect(resize).toHaveAttribute("aria-valuenow", "220")
  const spaceLabel = space.getByText(spaceName, { exact: true })
  await expect
    .poll(() =>
      spaceLabel.evaluate(
        (element) => element.scrollWidth > element.clientWidth
      )
    )
    .toBe(true)

  await page.clock.install()
  const tooltip = page.getByRole("tooltip")
  await space.focus()
  await expect(tooltip).toHaveText(spaceName)
  await expect(space).toBeFocused()
  await page.keyboard.press("Tab")
  await expect(space).not.toBeFocused()
  await expect(tooltip).not.toBeVisible()

  await spaceLabel.hover()
  await page.clock.runFor(700)
  await expect(tooltip).toHaveText(spaceName)
  await page.keyboard.press("Escape")
  await expect(tooltip).not.toBeVisible()

  // A fitting label does not show a tooltip, even after the hover delay.
  await sidebar.getByRole("link", { name: "Space Home", exact: true }).hover()
  await page.clock.runFor(700)
  await expect(tooltip).not.toBeVisible()

  // An open tooltip follows the actual clipping state during a resize.
  await spaceLabel.hover()
  await page.clock.runFor(700)
  await expect(tooltip).toHaveText(spaceName)
  await resize.press("End")
  await page.clock.runFor(700)
  await expect
    .poll(() =>
      spaceLabel.evaluate(
        (element) => element.scrollWidth > element.clientWidth
      )
    )
    .toBe(false)
  await expect(tooltip).not.toBeVisible()
  await spaceLabel.hover()
  await page.clock.runFor(700)
  await expect(tooltip).not.toBeVisible()

  // Long document titles wrap in the bubble and retain their navigation.
  await doc.getByText(docName, { exact: true }).hover()
  await page.clock.runFor(700)
  await expect(tooltip).toHaveText(docName)
  await expect(tooltip).toHaveCSS("opacity", "1")
  await page.screenshot({ path: testInfo.outputPath("sidebar-tooltip.png") })
  await doc.click()
  await expect(page).toHaveURL(new URL(`/spaces/${spaceId}/documents/research`, harness.webUrl).href)
  await expect(tooltip).not.toBeVisible()
})

test("the temporary Doc's archive date stays visible at the top of the sidebar", async ({
  page,
}) => {
  const spaceId = "archive-tooltip"
  const endpoint = `${harness.apiUrl}/api/spaces/${spaceId}`
  expect(
    (
      await page.request.post(`${harness.apiUrl}/api/spaces`, {
        data: { id: spaceId, name: "Archive tooltip" },
      })
    ).ok()
  ).toBe(true)
  for (let i = 1; i <= 5; i++) {
    expect(
      (
        await page.request.post(`${endpoint}/docs`, {
          data: { title: `Note ${i}`, content: [] },
        })
      ).ok()
    ).toBe(true)
  }
  expect(
    (
      await page.request.post(`${endpoint}/docs`, {
        data: {
          title: "A Temporary Doc",
          content: [],
          lifetime: "temporary",
          archiveOn: new Date(Date.now() + 7 * 86_400_000).toISOString(),
        },
      })
    ).ok()
  ).toBe(true)

  await page.setViewportSize({ width: 1280, height: 360 })
  await page.goto(`${harness.webUrl}/spaces/${spaceId}`)
  const sidebar = page.locator("[data-worktable-sidebar-root]")
  const clock = sidebar
    .locator("[data-tree-row]", {
      has: page.getByRole("link", { name: "A Temporary Doc", exact: true }),
    })
    .getByLabel(/^Archives /)
  await expect(clock).toBeVisible({ timeout: 30_000 })
  // Leave the clock fully inside the viewport but too close to the top for
  // an inline tooltip above it to fit.
  await clock.evaluate((element) => {
    const viewport = element.closest<HTMLElement>(
      '[data-slot="scroll-area-viewport"]'
    )!
    viewport.scrollTop +=
      element.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 8
  })
  await clock.hover()
  const tooltip = page.getByRole("tooltip", { name: /^Archives / })
  await expect(tooltip).toHaveText((await clock.getAttribute("aria-label"))!)
  await expect(tooltip).toBeInViewport({ ratio: 1 })
})
