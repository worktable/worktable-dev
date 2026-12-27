import { expect, test, type Page } from "@playwright/test"
import { startWebHarness, type WebHarness } from "./harness"

const NONCE = "only-the-page-has-this"

let harness: WebHarness

async function create(path: string, body: unknown) {
  const response = await fetch(`${harness.apiUrl}/api/spaces${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  expect(response.ok).toBe(true)
}

test.beforeAll(async () => {
  harness = await startWebHarness("embedded", { storageVersion: 2 })
  await create("", { id: "team", name: "Team" })
  await create("", { id: "other", name: "Other" })
  await create("/team/docs", { title: "Next Steps", content: [] })
  await create("/team/docs", {
    title: "Launch",
    content: [
      { type: "heading", props: { level: 1 }, content: "Launch" },
      {
        type: "paragraph",
        content: [
          {
            type: "link",
            href: "/spaces/team/documents/next-steps",
            content: [{ type: "text", text: "Read this first", styles: {} }],
          },
        ],
      },
    ],
  })
  await create("/team/widgets", {
    id: "report",
    name: "Report",
    // Reaches for everything the page and the app say to each other.
    html: `<p id="found"></p><script>
      const look = (read) => { try { return String(read()) } catch { return "blocked" } }
      found.textContent = [
        look(() => window.__worktableApp),
        look(() => window.worktableApp),
        look(() => parent.__worktableApp.nonce),
        look(() => parent.worktableApp.dispatch),
        look(() => top.document.documentElement.outerHTML),
      ].join(" ")
      ReactNativeWebView.postMessage(JSON.stringify({ worktable: 1, type: "close" }))
    </script>`,
  })
})

test.afterAll(async () => {
  await harness?.stop()
})

const messages = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { sent: string[] }).sent.map(
      (message) => JSON.parse(message) as Record<string, unknown>
    )
  )
const dispatch = (page: Page, event: unknown) =>
  page.evaluate(
    (sent) =>
      (
        window as unknown as { worktableApp: { dispatch(e: unknown): void } }
      ).worktableApp.dispatch(sent),
    event
  )

test("the mobile app shows only the page and draws its actions itself", async ({
  browser,
}) => {
  const context = await browser.newContext({
    userAgent: "Mozilla/5.0 (Linux; Android 15; wv) Chrome/140 WorktableApp/1",
    viewport: { width: 390, height: 760 },
    colorScheme: "light",
    hasTouch: true,
  })
  await context.addInitScript((nonce) => {
    const page = window as unknown as Record<string, unknown>
    // Android gives every frame the bridge; only the page gets the nonce.
    const sent: string[] = []
    page.sent = sent
    page.ReactNativeWebView = { postMessage: (m: string) => sent.push(m) }
    if (window.top === window) page.__worktableApp = { nonce, theme: "dark" }
  }, NONCE)
  const page = await context.newPage()
  const address = `${harness.webUrl}/spaces/team/documents/launch`
  await page.goto(address)

  await expect
    .poll(() => messages(page), { timeout: 30_000 })
    .toContainEqual(
      expect.objectContaining({
        worktable: 1,
        nonce: NONCE,
        type: "header",
        title: "Launch",
        subtitle: "Team",
        actions: expect.arrayContaining([
          expect.objectContaining({
            id: "move",
            label: "Move",
            icon: "folder-input",
          }),
        ]),
      })
    )
  await expect(page.getByRole("banner")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Toggle sidebar" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Search" })).toHaveCount(0)

  // The phone's theme shows without becoming the person's choice here.
  await expect(page.locator("html")).toHaveClass(/dark/)
  await dispatch(page, { type: "theme", mode: "light" })
  await expect(page.locator("html")).toHaveClass(/light/)
  expect(await page.evaluate(() => Object.values(localStorage))).not.toContain(
    "light"
  )

  await dispatch(page, { type: "action", id: "move" })
  await expect(page.getByRole("dialog")).toBeVisible()
  await expect
    .poll(async () => (await messages(page)).at(-1))
    .toEqual({ worktable: 1, nonce: NONCE, type: "overlay", open: true, dims: true })
  // Back closes what is on top first.
  const space = page.getByRole("combobox", { name: "Space" })
  await space.tap()
  await expect(page.getByRole("option", { name: "Other" })).toBeVisible()
  await dispatch(page, { type: "back" })
  await expect(page.getByRole("option", { name: "Other" })).toHaveCount(0)
  await expect(space).toBeVisible()
  await dispatch(page, { type: "back" })
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await expect
    .poll(async () => (await messages(page)).at(-1))
    .toEqual({ worktable: 1, nonce: NONCE, type: "overlay", open: false, dims: false })

  await page.getByRole("link", { name: "Read this first" }).click()
  await expect
    .poll(async () => (await messages(page)).at(-1))
    .toEqual({
      worktable: 1,
      nonce: NONCE,
      type: "navigate",
      path: "/spaces/team/documents/next-steps",
      title: "Next Steps",
    })
  expect(page.url()).toBe(address)
  await expect(page.getByRole("heading", { name: "Launch" })).toBeVisible()

  // A moved Doc stays open at its new address, and the app follows.
  await dispatch(page, { type: "action", id: "move" })
  await space.tap()
  await page.getByRole("option", { name: "Other" }).tap()
  await page.getByRole("button", { name: "Move", exact: true }).tap()
  await expect
    .poll(() => messages(page))
    .toContainEqual({
      worktable: 1,
      nonce: NONCE,
      type: "replace",
      path: "/spaces/other/documents/launch",
    })
  await expect(page.getByRole("heading", { name: "Launch" })).toBeVisible()

  // An HTML Doc runs its author's script, which must not speak for the page.
  await page.goto(`${harness.webUrl}/spaces/team/documents/report`)
  const report = page.frameLocator("iframe").locator("#found")
  await expect(report).toHaveText(
    "undefined undefined blocked blocked blocked",
    { timeout: 30_000 }
  )
  expect(await report.evaluate(() => (window as unknown as { sent: string[] }).sent)).toEqual([
    expect.not.stringContaining(NONCE),
  ])
  await context.close()
})
