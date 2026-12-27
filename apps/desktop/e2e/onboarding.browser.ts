import { expect, test, type Page } from "@playwright/test"

// The shell is served under Desktop's packaged content security policy; a
// refused script or style would leave a screen broken in the app.
test.afterEach(async ({ page }) => {
  expect(
    await page.evaluate(
      () =>
        (window as typeof window & { __cspViolations: string[] })
          .__cspViolations
    )
  ).toEqual([])
})

interface BootstrapStatus {
  state: string
  provider?: string | null
  message?: string
  errorCode?: string
  origin?: string
  connectionProfileId?: string
  defaultPath?: string
  workspace?: { id: string; name: string; path: string }
  savedConnections?: unknown[]
  canRepair?: boolean
  canRetry?: boolean
  canRestart?: boolean
  canOpenLogs?: boolean
  canLocateWorkspace?: boolean
  canRemoveConnection?: boolean
}

interface UpdaterStatus {
  state: string
  surfaceVisible?: boolean
  currentVersion: string
  availableVersion?: string | null
  notes?: string | null
  downloadedBytes?: number
  totalBytes?: number | null
  message?: string
  canCheck?: boolean
  canInstall?: boolean
  canDismiss?: boolean
  recovery?: { fromVersion: string; toVersion: string } | null
}

async function installTauriBoundary(
  page: Page,
  initialStatus: BootstrapStatus,
  initialUpdaterStatus: UpdaterStatus = {
    state: "idle",
    surfaceVisible: false,
    currentVersion: "0.0.45",
  }
): Promise<void> {
  await page.addInitScript(
    ({ status, updaterStatus }) => {
      const calls: Array<{ command: string; args: unknown }> = []
      const cspViolations: string[] = []
      document.addEventListener("securitypolicyviolation", (event) => {
        cspViolations.push(`${event.violatedDirective} ${event.blockedURI}`)
      })
      let current = status
      let currentUpdater = {
        ...updaterStatus,
        surfaceVisible:
          updaterStatus.surfaceVisible ?? updaterStatus.state !== "idle",
      }
      Object.assign(window, {
        __desktopCalls: calls,
        __cspViolations: cspViolations,
        __TAURI__: {
          event: {
            listen: async (event: string) => {
              calls.push({ command: "listen", args: event })
              return () => {}
            },
          },
          core: {
            invoke: async (command: string, args: unknown) => {
              calls.push({ command, args })
              if (command === "desktop_shell_identity") {
                return { surface: "trusted-shell", nativeCapabilities: true }
              }
              if (command === "desktop_mark_shell_ready") return
              if (command === "desktop_bootstrap_state") return current
              if (command === "desktop_updater_state") return currentUpdater
              if (command === "desktop_install_update") {
                currentUpdater = {
                  ...currentUpdater,
                  state: "installing",
                  surfaceVisible: true,
                  canInstall: false,
                  canDismiss: false,
                }
                return
              }
              if (command === "desktop_select_connection_provider") {
                const provider = (args as { provider: string | null }).provider
                current = {
                  state: "needsSelection",
                  provider,
                  defaultPath: "/Users/test/Worktable",
                  savedConnections: [],
                }
                return
              }
              if (command === "desktop_choose_workspace_folder") {
                return "/Users/test/Existing"
              }
              if (command === "desktop_inspect_workspace") {
                return {
                  outcome: "valid",
                  workspace: {
                    id: "ws_existing",
                    name: "Existing",
                    path: "/Users/test/Existing",
                  },
                }
              }
              if (
                command === "desktop_start_local_connection" ||
                command === "desktop_start_self_hosted_connection"
              ) {
                current = { state: "ready", provider: "local" }
                return
              }
              if (command === "desktop_start_cloud_connection") {
                current = {
                  state: "authenticatingCloud",
                  provider: "cloud",
                  message: "Finish signing in through your system browser.",
                }
                return
              }
              return false
            },
          },
        },
      })
    },
    {
      status: initialStatus,
      updaterStatus: initialUpdaterStatus,
    }
  )
}

async function desktopCalls(
  page: Page
): Promise<Array<{ command: string; args: unknown }>> {
  return page.evaluate(
    () =>
      (
        window as typeof window & {
          __desktopCalls: Array<{ command: string; args: unknown }>
        }
      ).__desktopCalls
  )
}

test("selects and opens an existing local workspace through the Tauri boundary", async ({
  page,
}) => {
  await installTauriBoundary(page, {
    state: "needsSelection",
    provider: null,
    savedConnections: [],
  })
  await page.goto("/")
  await expect(page.locator("body")).toHaveAttribute(
    "data-native-boundary",
    "verified"
  )
  expect(await desktopCalls(page)).toContainEqual({
    command: "desktop_mark_shell_ready",
    args: undefined,
  })

  await page.getByRole("button", { name: /On this Mac/ }).click()
  await expect(
    page.getByRole("heading", { name: "Set up Worktable" })
  ).toBeVisible()
  await page.getByRole("button", { name: "Change location" }).click()
  await expect(
    page.getByRole("button", { name: "Open Worktable" })
  ).toBeVisible()
  await page.getByRole("button", { name: "Open Worktable" }).click()

  await expect
    .poll(async () =>
      (await desktopCalls(page)).some(
        ({ command }) => command === "desktop_start_local_connection"
      )
    )
    .toBe(true)
  expect(await desktopCalls(page)).toContainEqual({
    command: "desktop_start_local_connection",
    args: { intent: "open", path: "/Users/test/Existing" },
  })
})

test("starts native Cloud sign-in only through the trusted Tauri boundary", async ({
  page,
}) => {
  await installTauriBoundary(page, {
    state: "needsSelection",
    provider: null,
    savedConnections: [],
  })
  await page.goto("/")

  await page.getByRole("button", { name: /Worktable Cloud/ }).click()
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible()
  await expect(page.getByText("Continue in your browser.")).toBeVisible()
  await page.getByRole("button", { name: "Sign in", exact: true }).click()

  expect(await desktopCalls(page)).toContainEqual({
    command: "desktop_start_cloud_connection",
    args: { workspaceId: null },
  })
  await expect(page.locator("body")).toHaveAttribute("data-view", "progress")
  await expect(
    page.getByText("Finish signing in through your system browser.")
  ).toBeVisible()
})

test("restarts to update only after explicit approval", async ({ page }) => {
  await installTauriBoundary(
    page,
    {
      state: "ready",
      provider: "local",
    },
    {
      state: "ready",
      currentVersion: "0.0.45",
      availableVersion: "0.0.46",
      message: "Restart now to finish updating to 0.0.46.",
      notes: "Added\n\n• Signed Desktop updates.",
      canInstall: true,
      canDismiss: true,
    }
  )
  await page.goto("/")
  expect(await desktopCalls(page)).not.toContainEqual({
    command: "desktop_install_update",
    args: undefined,
  })
  await page.getByRole("button", { name: "Restart now" }).click()

  expect(await desktopCalls(page)).toContainEqual({
    command: "desktop_install_update",
    args: undefined,
  })
  await expect(
    page.getByRole("heading", { name: "Update Worktable" })
  ).toBeVisible()
  await expect(
    page.getByRole("progressbar", { name: "Update download" })
  ).not.toHaveAttribute("aria-valuenow")
})
