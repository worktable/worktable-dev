import { expect, test, type Page } from "@playwright/test"
import { defaultSharingPolicy, type ShareLink } from "@worktable/types"
import { writeFile } from "node:fs/promises"
import { startWebHarness, type WebHarness } from "./harness"

let harness: WebHarness

function appUrl(path = "/"): string {
  return new URL(path, harness.webUrl).href
}

const cloudDeployment = {
  mode: "cloud",
  capabilities: {
    cloudAccount: true,
    workspaceName: true,
    workspacePath: false,
    workspaceUrl: false,
    workspacePortability: true,
    editorSettings: true,
    historySettings: true,
    softwareUpdates: false,
    updateChecks: false,
    documentSharing: true,
  },
} as const

async function createFixture(): Promise<void> {
  const headers = { "Content-Type": "application/json" }
  const space = await fetch(`${harness.apiUrl}/api/spaces`, {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "Share Browser" }),
  })
  expect(space.status).toBe(201)

  await writeFile(
    harness.workspacePath("spaces/share-browser/docs/launch-plan.md"),
    "# Launch plan\n\nThe latest saved plan.\n"
  )

  const widget = await fetch(
    `${harness.apiUrl}/api/spaces/share-browser/widgets`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        id: "status-card",
        name: "Status card",
        html: "<!doctype html><main><h1>On track</h1></main>",
      }),
    }
  )
  expect(widget.status).toBe(201)
}

const SHARED_URL =
  "https://share.worktable.cloud/s/workspace_browser/abcdefghijklmnopqrstuvwxyzABCDEFGH123456789"
const DAY = 86_400_000

const COMMENTS = {
  acceptComments: true,
  autoPaused: false,
} as const

/** A link as the server returns it, the nth made in a journey. */
function mockLink(
  index: number,
  target: { kind: "doc" | "html"; path: string },
  body: Record<string, unknown>
): ShareLink {
  return {
    id: `lnk_${String(index).padStart(22, "a")}`,
    spaceId: "share-browser",
    documentId: "doc_shared",
    kind: target.kind,
    path: target.path,
    title: target.path,
    label: String(body.label ?? ""),
    level: "view",
    createdBy: { id: "local:owner", name: "Owner" },
    createdAt: new Date(Date.now() + index).toISOString(),
    expiresAt: typeof body.expiresAt === "string" ? body.expiresAt : null,
    hasPassword: typeof body.password === "string",
    lastUsedAt: null,
    status: "active",
    tokenHint: "abcd",
    url: index === 0 ? SHARED_URL : `${SHARED_URL.slice(0, -1)}${index}`,
    canManage: true,
    previewImage: target.kind === "html" && body.previewImage !== false,
    pageNameInLink: false,
    comments: { ...COMMENTS },
    ...(body.grant ? { grant: body.grant as ShareLink["grant"] } : {}),
  }
}

/** Applies a PATCH body as the server would. */
function patched(link: ShareLink, body: Record<string, unknown>): ShareLink {
  const next: ShareLink = { ...link }
  if (typeof body.label === "string") next.label = body.label
  if (body.expiresAt !== undefined)
    next.expiresAt = body.expiresAt as string | null
  if (body.password !== undefined) next.hasPassword = body.password !== null
  if (typeof body.previewImage === "boolean" && next.kind === "html")
    next.previewImage = body.previewImage
  if (body.grant !== undefined) {
    if (body.grant) next.grant = body.grant as ShareLink["grant"]
    else delete next.grant
  }
  return next
}

type Mutation = { method: string; path: string; body: Record<string, unknown> }

/** A Cloud Worktable's link routes. */
async function mockSharing(
  page: Page,
  options: {
    policy?: () => Partial<ReturnType<typeof defaultSharingPolicy>>
    links?: ShareLink[]
    toolReads?: string[]
  } = {}
) {
  // Made links are numbered after the ones a journey starts with.
  const state = { links: options.links ?? [], made: options.links?.length ?? 0 }
  const mutations: Mutation[] = []

  await page.route("**/api/system/deployment", (route) =>
    route.fulfill({
      json: {
        ...cloudDeployment,
        capabilities: {
          ...cloudDeployment.capabilities,
          documentSharing: true,
          shareLinks: true,
        },
      },
    })
  )
  await page.route(
    /\/api\/spaces\/share-browser\/documents\/page\?/,
    async (route) => {
      const response = await route.fetch()
      const body = await response.json()
      body.page.sharing = {
        activeLinks: state.links.filter((link) => link.status === "active")
          .length,
        canCreate: true,
      }
      body.page.capabilities.sharing = true
      await route.fulfill({ response, json: body })
    }
  )
  await page.route(
    /\/api\/shares\/links(?:\/lnk_[^/?]+)?(?:\?.*)?$/,
    async (route) => {
      const request = route.request()
      const method = request.method()
      if (method === "GET") {
        await route.fulfill({
          json: {
            links: state.links,
            canCreate: true,
            policy: { ...defaultSharingPolicy(), ...options.policy?.() },
            ...(options.toolReads ? { toolReads: options.toolReads } : {}),
          },
        })
        return
      }
      const path = new URL(request.url()).pathname
      const body = (request.postDataJSON() ?? {}) as Record<string, unknown>
      mutations.push({ method, path, body })
      if (method === "POST") {
        const link = mockLink(
          state.made++,
          body.target as { kind: "doc" | "html"; path: string },
          body
        )
        state.links = [link, ...state.links]
        await route.fulfill({ status: 201, json: { link, url: link.url } })
        return
      }
      const id = path.split("/").at(-1)
      const current = state.links.find((link) => link.id === id)!
      const link =
        method === "DELETE"
          ? { ...current, status: "revoked" as const }
          : patched(current, body)
      state.links =
        method === "DELETE"
          ? state.links.filter((candidate) => candidate.id !== id)
          : state.links.map((candidate) =>
              candidate.id === id ? link : candidate
            )
      await route.fulfill({ json: { link } })
    }
  )

  return { state, mutations }
}

test.beforeAll(async () => {
  harness = await startWebHarness("sharing-browser")
  await createFixture()
})

test.afterAll(async () => {
  await harness?.stop()
})

test("shows and narrows a tool's live data", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const at = new Date().toISOString()
  const suggested = {
    version: 1 as const,
    collections: {
      deals: { rows: null, fields: ["name"], timestamps: false },
    },
    limits: { rowsPerQuery: 200, queriesPerMinute: 120, rowsPerHour: 10_000 },
    state: "visitor" as const,
  }
  const checks: Array<Record<string, unknown>> = []
  const { mutations } = await mockSharing(page, {
    policy: () => ({ liveLinks: true }),
    toolReads: ["deals"],
    links: [
      mockLink(
        0,
        { kind: "html", path: "status-card" },
        { expiresAt: new Date(Date.now() + 14 * DAY).toISOString() }
      ),
    ],
  })
  // Access checks, which the link routes leave alone.
  await page.route("**/api/shares/links/access", async (route) => {
    const body = route.request().postDataJSON()
    checks.push(body)
    // Right after a tool changes, the first check is refused.
    if (checks.length === 1) {
      await route.fulfill({
        status: 503,
        json: { error: "Changed", code: "LINK_PREVIEW_CHANGED" },
      })
      return
    }
    const grant = body.grant ?? suggested
    await route.fulfill({
      json: {
        grant,
        effectiveGrant: grant,
        collections: {
          deals: {
            version: 1,
            kind: "worktable.recordSchema",
            id: "deals",
            name: "Deals",
            fields: {
              name: { type: "text", name: "Name" },
              amount: { type: "number", name: "Amount" },
              secret: { type: "text", name: "Secret" },
            },
            createdAt: at,
            updatedAt: at,
            createdBy: "test",
            metadata: {},
          },
        },
        counts: { deals: 2 },
        sentences: [],
        warnings: [],
        issues: [],
        stateReadable: true,
      },
    })
  })
  await page.goto(appUrl("/spaces/share-browser/documents/status-card"), {
    waitUntil: "domcontentloaded",
  })
  await page.getByRole("button", { name: "Share document" }).click()
  const dialog = page.getByRole("dialog", { name: "Share “Status card”" })
  const live = dialog.getByRole("button", { name: /^Live data/ })
  await expect(live).toContainText("Off")
  await live.click()
  expect(checks).toHaveLength(0)
  await dialog
    .getByRole("switch", { name: "Show live data", exact: true })
    .click()

  // The refused check is asked again, then the suggested access is saved.
  await expect(
    dialog.getByText("Visitors can read all 2 Deals, except:")
  ).toBeVisible()
  expect(checks).toHaveLength(2)
  expect(checks[1]).toMatchObject({
    observe: true,
    linkId: "lnk_aaaaaaaaaaaaaaaaaaaaa0",
  })
  expect(mutations[0]?.body).toEqual({ grant: suggested })
  await expect(live).toContainText("2 Deals")
  const hidden = dialog.getByRole("list", { name: "Hidden from Deals" })
  await expect(hidden.getByRole("listitem")).toHaveText(["Amount", "Secret"])
  await expect(
    dialog.getByRole("button", { name: "View as Visitor", exact: true })
  ).toBeEnabled()

  await dialog.getByRole("button", { name: "Hide Fields", exact: true }).click()
  await expect(
    dialog.getByRole("checkbox", { name: "Name", exact: true })
  ).toBeChecked()
  await dialog.getByRole("checkbox", { name: "Amount", exact: true }).click()
  await dialog.getByRole("button", { name: "Save", exact: true }).click()
  await expect(hidden.getByRole("listitem")).toHaveText(["Secret"])
  expect(
    (mutations[1]?.body.grant as typeof suggested).collections.deals.fields
  ).toEqual(["name", "amount"])

  // It can stop, which takes the access away.
  await dialog
    .getByRole("switch", { name: "Show live data", exact: true })
    .click()
  await expect(live).toContainText("Off")
  expect(mutations.at(-1)?.body).toEqual({ grant: null })
})

test("a link that asks for a password is never made without one", async ({
  page,
}) => {
  const { mutations } = await mockSharing(page, {
    policy: () => ({ requirePassword: true }),
  })
  await page.goto(appUrl("/spaces/share-browser/documents/launch-plan"), {
    waitUntil: "domcontentloaded",
  })
  const share = page.getByRole("button", { name: "Share document" })
  await expect(share).toBeVisible({ timeout: 30_000 })
  await share.click()
  const dialog = page.getByRole("dialog", { name: "Share “Launch plan”" })
  // A Worktable that requires passwords asks for one before the first link.
  const passwordSwitch = dialog.getByRole("switch", {
    name: "Ask for a password",
    exact: true,
  })
  await expect(passwordSwitch).toBeChecked()
  await expect(passwordSwitch).toBeDisabled()
  const newPassword = dialog.getByLabel("Link password", { exact: true })
  await expect(newPassword).toHaveAttribute("required", "")
  // The suggested passphrase is editable. Clearing it must still prevent
  // creating an unprotected link, even when the field is collapsed.
  await expect(newPassword).toHaveValue(/^.{8,128}$/)
  await newPassword.clear()
  const passwordRow = dialog.getByRole("button", { name: /^Password/ })
  await passwordRow.click()
  await expect(newPassword).toBeHidden()
  await dialog.getByRole("button", { name: "Create Link", exact: true }).click()
  await expect(newPassword).toBeFocused()
  expect(mutations).toHaveLength(0)
  await newPassword.fill("test-only board password")
  await dialog.getByRole("button", { name: "Create Link", exact: true }).click()
  await expect(
    dialog.getByRole("textbox", { name: "Link", exact: true })
  ).toHaveValue(SHARED_URL)
  expect(mutations[0]?.body).toMatchObject({
    label: "",
    password: "test-only board password",
  })
})
