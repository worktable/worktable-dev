import { expect, test, type Page } from "@playwright/test"
import { startWebHarness, type WebHarness } from "./harness"

let harness: WebHarness
const directory = {
  signedIn: true,
  cloudOrigin: "https://cloud.example",
  device: "this-mac",
  worktables: [{ id: "hosted_team", name: "Team Worktable" }],
  linked: [],
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const trigger = (page: Page) =>
  page.getByRole("button", { name: /Worktable menu$/ })

const teamRow = (page: Page) =>
  page.getByRole("menuitem", { name: "Team Worktable", exact: true })

async function desktop(page: Page, list: () => unknown) {
  await page.exposeFunction("listDesktopWorktables", list)
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      document.documentElement.setAttribute("data-worktable-desktop", "")
    })
    Object.assign(window, {
      __TAURI__: {
        core: {
          invoke: async (command: string) =>
            command === "desktop_workspace_worktables"
              ? (
                  window as unknown as {
                    listDesktopWorktables: () => Promise<unknown>
                  }
                ).listDesktopWorktables()
              : null,
        },
      },
    })
  })
}

test.beforeAll(async () => {
  harness = await startWebHarness("worktable-menu-browser")
})

test.afterAll(async () => {
  await harness?.stop()
})

test("Desktop entries and Settings stay usable and focused while Cloud loads", async ({
  page,
}) => {
  const cloud = deferred()
  await desktop(page, () => ({
    schemaVersion: 1,
    device: "this-mac",
    worktables: [
      { id: "ws_client", name: "Client Work", linked: false, current: false },
    ],
  }))
  await page.route("**/api/linked/worktables", async (route) => {
    await cloud.promise
    await route.fulfill({ json: directory })
  })
  try {
    await page.goto(harness.webUrl)
    await trigger(page).click()
    const local = page.getByRole("menuitem", {
      name: "Client Work",
      exact: true,
    })
    await expect(local).toBeVisible()
    await expect(
      page.getByRole("status", { name: "Loading Worktables" })
    ).toBeVisible()
    await local.focus()
    cloud.resolve()
    await expect(teamRow(page)).toBeVisible()
    await expect(teamRow(page)).toHaveAttribute(
      "href",
      "https://cloud.example/t/hosted_team/"
    )
    await expect(local).toBeFocused()
    await expect(
      page.getByRole("status", { name: "Loading Worktables" })
    ).toHaveCount(0)
    await page.getByRole("menuitem", { name: "Worktable Settings" }).click()
    await expect(page.getByRole("dialog")).toBeVisible()
  } finally {
    cloud.resolve()
  }
})
