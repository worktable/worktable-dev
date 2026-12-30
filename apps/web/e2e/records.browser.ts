import { expect, test } from "@playwright/test"
import { startWebHarness, type WebHarness } from "./harness"

let harness: WebHarness
const base = "/api/spaces/inline-editing/records/tasks"
const recordId = "review-editing"

async function request(path: string, method = "GET", body?: unknown) {
  const response = await fetch(harness.apiUrl + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!response.ok) throw new Error(await response.text())
  return response.json()
}

async function data() {
  return (await request(`${base}/${recordId}`)).record.data
}

test.beforeAll(async () => {
  harness = await startWebHarness("record-editing")
  await request("/api/spaces", "POST", { name: "Inline Editing" })
  await request("/api/spaces/inline-editing/records", "POST", {
    id: "tasks",
    name: "Tasks",
    fields: {
      title: { type: "string", required: true },
      notes: { type: "text" },
      status: { type: "select", values: ["Planned", "Active", "Done"] },
      tags: { type: "multi_select", values: ["Design", "Product"] },
      done: { type: "boolean" },
      due: { type: "date" },
      website: { type: "url" },
      owner: { type: "person" },
      related: { type: "relation", references: "tasks", many: true },
      sources: { type: "document", many: true },
      metadata: { type: "json" },
    },
  })
  await request(base, "POST", { data: { title: "Review editing" } })
  await request(base, "POST", { data: { title: "Follow up" } })
})

test.afterAll(async () => {
  await harness?.stop()
})

test.beforeEach(async () => {
  await request(`${base}/${recordId}`, "PATCH", {
    data: {
      title: "Review editing",
      notes: "First line",
      status: "Planned",
      tags: ["Design"],
      done: false,
      due: "2026-10-15",
      website: "https://example.com",
      owner: null,
      related: [],
      sources: [],
      metadata: { priority: 1 },
    },
  })
})

test("pickers open in one click, cancel drafts, and keep link navigation separate", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1536, height: 1050 })
  await page.goto(
    `${harness.webUrl}/spaces/inline-editing/records/tasks?record=${recordId}`
  )
  await page.getByRole("button", { name: "Edit status", exact: true }).click()
  await page.getByRole("button", { name: "Active", exact: true }).click()
  await expect.poll(async () => (await data()).status).toBe("Active")
  const tags = page.getByRole("button", { name: "Edit tags", exact: true })
  await tags.click()
  await page.getByRole("button", { name: "Product", exact: true }).click()
  await page.keyboard.press("Escape")
  await expect(tags).toBeFocused()
  expect((await data()).tags).toEqual(["Design"])
  await tags.click()
  await page.getByRole("button", { name: "Product", exact: true }).click()
  await page.getByRole("heading", { name: "Properties", exact: true }).click()
  await expect
    .poll(async () => (await data()).tags)
    .toEqual(["Design", "Product"])
  // The picker closes only once its save has answered.
  const product = page.getByRole("button", { name: "Product", exact: true })
  await expect(product).toBeHidden()

  let rejectTags = true
  await page.route(`**${base}/${recordId}`, async (route) => {
    if (
      route.request().method() === "PATCH" &&
      route.request().postDataJSON()?.data?.tags &&
      rejectTags
    ) {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "Tags unavailable" }),
      })
    } else await route.continue()
  })
  await tags.click()
  await page.getByRole("button", { name: "Design", exact: true }).click()
  await page.getByRole("heading", { name: "Properties", exact: true }).click()
  await expect(
    page.getByRole("button", { name: "Retry", exact: true })
  ).toBeVisible()
  expect((await data()).tags).toEqual(["Design", "Product"])
  await expect(
    page.getByRole("button", { name: "Design", exact: true })
  ).toHaveAttribute("aria-pressed", "false")
  rejectTags = false
  await page.getByRole("button", { name: "Retry", exact: true }).click()
  await expect.poll(async () => (await data()).tags).toEqual(["Product"])

  await page.getByRole("button", { name: "Toggle done", exact: true }).click()
  await expect.poll(async () => (await data()).done).toBe(true)
  await page.getByRole("button", { name: "Clear done", exact: true }).click()
  await expect.poll(async () => (await data()).done).toBeNull()

  await page.getByRole("button", { name: "Edit related", exact: true }).click()
  await page.getByRole("button", { name: "Follow up", exact: true }).click()
  await page.keyboard.press("Escape")
  expect((await data()).related).toEqual([])
  await page.getByRole("button", { name: "Edit related", exact: true }).click()
  await page.getByRole("button", { name: "Follow up", exact: true }).click()
  await page.getByRole("heading", { name: "Properties", exact: true }).click()
  await expect.poll(async () => (await data()).related).toEqual(["follow-up"])
  await expect(page.getByPlaceholder("Search tasks…")).toBeHidden()
  await page.getByRole("button", { name: "Edit related", exact: true }).click()
  await expect(page.getByPlaceholder("Search tasks…")).toBeVisible()
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: "Open Related", exact: true }).click()
  await expect(
    page
      .getByRole("dialog", { name: "Open Related" })
      .getByRole("link", { name: "Follow up", exact: true })
  ).toBeVisible()
  await page.keyboard.press("Escape")

  await page.getByRole("button", { name: "Edit sources", exact: true }).click()
  await page
    .getByPlaceholder("Search documents or enter a path…")
    .fill("notes/source")
  await page.getByRole("button", { name: /Link this path/ }).click()
  await page.keyboard.press("Escape")
  expect((await data()).sources).toEqual([])

  await page.getByRole("button", { name: "Edit metadata", exact: true }).click()
  await page.getByRole("textbox", { name: "Edit JSON value" }).fill("{broken")
  await page.getByRole("button", { name: "Save", exact: true }).click()
  await expect(
    page.getByRole("textbox", { name: "Edit JSON value" })
  ).toHaveAttribute("aria-invalid", "true")
  await page
    .getByRole("textbox", { name: "Edit JSON value" })
    .fill('{"priority":2}')
  await page.getByRole("button", { name: "Save", exact: true }).click()
  await expect
    .poll(async () => (await data()).metadata)
    .toEqual({ priority: 2 })
})

test("table editing keeps the collection menu and exit in reach on a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto(`${harness.webUrl}/spaces/inline-editing/records/tasks`)
  const actions = page.getByRole("button", { name: "Collection actions" })
  const view = page.getByRole("button", { name: "View options" })
  await expect(actions).toBeInViewport({ ratio: 1 })
  await view.click()
  await page.getByRole("button", { name: "Edit table cells" }).click()
  await expect(actions).toBeInViewport({ ratio: 1 })
  await view.click()
  const done = page.getByRole("button", { name: "Done editing table cells" })
  await expect(done).toBeInViewport({ ratio: 1 })
  await done.click()
  await expect(done).toBeHidden()
})
