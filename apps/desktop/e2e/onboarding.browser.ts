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
  },
  { failFirstListen = false }: { failFirstListen?: boolean } = {}
): Promise<void> {
  await page.addInitScript(
    ({ status, updaterStatus, failFirstListen }) => {
      let listenFailures = failFirstListen ? 1 : 0
      const calls: Array<{ command: string; args: unknown }> = []
      const cspViolations: string[] = []
      document.addEventListener("securitypolicyviolation", (event) => {
        cspViolations.push(`${event.violatedDirective} ${event.blockedURI}`)
      })
      const shellStateListeners: Array<() => void> = []
      let failStatusReads = false
      let current = status
      let currentUpdater = {
        ...updaterStatus,
        surfaceVisible:
          updaterStatus.surfaceVisible ?? updaterStatus.state !== "idle",
      }
      Object.assign(window, {
        __desktopCalls: calls,
        __cspViolations: cspViolations,
        // Stands in for native: replaces the bootstrap status and announces it.
        __pushBootstrapStatus: (next: typeof status) => {
          current = next
          for (const listener of shellStateListeners) listener()
        },
        // Stands in for native status that can't be read, then announces it.
        __failStatusReads: () => {
          failStatusReads = true
          for (const listener of shellStateListeners) listener()
        },
        __TAURI__: {
          event: {
            listen: async (event: string, handler: () => void) => {
              calls.push({ command: "listen", args: event })
              if (listenFailures > 0) {
                listenFailures -= 1
                throw new Error("event.listen not allowed")
              }
              if (event === "desktop://shell-state")
                shellStateListeners.push(handler)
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
              if (command === "desktop_bootstrap_state") {
                if (failStatusReads)
                  throw new Error("Desktop status unavailable")
                return current
              }
              if (command === "desktop_updater_state") return currentUpdater
              if (command === "desktop_dismiss_update") {
                currentUpdater = {
                  state: "idle",
                  surfaceVisible: false,
                  currentVersion: currentUpdater.currentVersion,
                }
                return
              }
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
              if (command === "desktop_cancel_cloud_connection") {
                current = {
                  state: "needsSelection",
                  provider: "cloud",
                  message: "Cloud sign-in was cancelled.",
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
      failFirstListen,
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

test("requires explicit confirmation before an HTTP self-hosted connection", async ({
  page,
}) => {
  await installTauriBoundary(page, {
    state: "needsSelection",
    provider: null,
    savedConnections: [],
  })
  await page.goto("/")
  await page.getByRole("button", { name: /Self-hosted/ }).click()
  const address = page.getByLabel("Worktable address")
  await address.fill("http://worktable.example.test")
  const connect = page.getByRole("button", { name: "Connect", exact: true })
  await expect(connect).toBeDisabled()
  await page
    .getByRole("checkbox", { name: /Continue with this address/ })
    .check()
  await connect.click()

  expect(await desktopCalls(page)).toContainEqual({
    command: "desktop_start_self_hosted_connection",
    args: {
      origin: "http://worktable.example.test",
      allowInsecureHttp: true,
    },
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

test("can cancel an active native Cloud connection without leaving the trusted shell", async ({
  page,
}) => {
  await installTauriBoundary(page, {
    state: "authenticatingCloud",
    provider: "cloud",
    message: "Continue signing in through your browser.",
    savedConnections: [],
  })
  await page.goto("/")

  await page.getByRole("button", { name: "Cancel", exact: true }).click()

  expect(await desktopCalls(page)).toContainEqual({
    command: "desktop_cancel_cloud_connection",
    args: undefined,
  })
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible()
  await expect(page.getByText("Cloud sign-in was cancelled.")).toBeVisible()
})

test("removes a saved Cloud profile only after confirming in the app", async ({
  page,
}) => {
  const cloudSelection = {
    state: "needsSelection",
    provider: "cloud",
    message: "Sign in to reopen this workspace.",
    connectionProfileId: "cloud:user_owner",
    canRemoveConnection: true,
    savedConnections: [],
  }
  await installTauriBoundary(page, cloudSelection)
  // A native confirm would block the shell; it must never be used.
  page.on("dialog", (dialog) => {
    throw new Error(`Unexpected native dialog: ${dialog.message()}`)
  })
  await page.goto("/")

  const remove = page.getByRole("button", { name: "Remove connection" })
  await remove.click()
  const confirm = page.getByRole("dialog")
  await expect(confirm).toBeVisible()
  await confirm.getByRole("button", { name: "Cancel" }).click()
  await expect(confirm).toBeHidden()

  // A question closes once its screen is gone, here after Change
  // Connection, even though the state itself is unchanged.
  await remove.click()
  await expect(confirm).toBeVisible()
  const pushBootstrapStatus = (status: unknown) =>
    page.evaluate(
      (next) =>
        (
          window as typeof window & {
            __pushBootstrapStatus: (status: unknown) => void
          }
        ).__pushBootstrapStatus(next),
      status
    )
  await pushBootstrapStatus({
    state: "needsSelection",
    provider: null,
    savedConnections: [],
  })
  await expect(confirm).toBeHidden()
  await expect(page.getByRole("heading", { name: "Get started" })).toBeVisible()
  await pushBootstrapStatus(cloudSelection)

  await remove.click()
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Remove", exact: true })
    .click()

  await expect
    .poll(async () =>
      (await desktopCalls(page)).filter(
        ({ command }) => command === "desktop_remove_connection"
      )
    )
    .toEqual([
      {
        command: "desktop_remove_connection",
        args: { profileId: "cloud:user_owner" },
      },
    ])

  // On a recovery screen, status that can no longer be read keeps the same
  // screen, provider and profile, but the screen turns into an error; the
  // question closes rather than staying confirmable.
  await pushBootstrapStatus({
    ...cloudSelection,
    state: "recovery",
    errorCode: "AUTH_REFRESH_FAILED",
    message: "Sign in to Worktable Cloud on this Mac.",
    canRetry: true,
  })
  await page.getByRole("button", { name: "Remove Cloud connection" }).click()
  await expect(confirm).toBeVisible()
  await page.evaluate(() =>
    (
      window as typeof window & { __failStatusReads: () => void }
    ).__failStatusReads()
  )
  await expect(confirm).toBeHidden()
  await expect(
    page.getByRole("heading", { name: "Could not open Worktable" })
  ).toBeVisible()
})

test("follows native status as it is pushed, without polling", async ({
  page,
}) => {
  await page.clock.install()
  await installTauriBoundary(page, {
    state: "startingHost",
    provider: "local",
    message: "Starting Worktable…",
  })
  await page.goto("/")
  await expect(page.getByText("Starting Worktable…")).toBeVisible()

  const statusReads = async () =>
    (await desktopCalls(page)).filter(
      ({ command }) => command === "desktop_bootstrap_state"
    ).length
  const readsWhileIdle = await statusReads()
  await page.clock.runFor(10_000)
  expect(await statusReads()).toBe(readsWhileIdle)

  await page.evaluate(() =>
    (
      window as typeof window & {
        __pushBootstrapStatus: (status: unknown) => void
      }
    ).__pushBootstrapStatus({
      state: "error",
      provider: "local",
      message: "The local Worktable service stopped unexpectedly.",
      errorCode: "HOST_START_FAILED",
      canRetry: true,
    })
  )
  await expect(
    page.getByRole("heading", { name: "Could not open Worktable" })
  ).toBeVisible()
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible()
})

test("offers Try again when it can't follow native status", async ({
  page,
}) => {
  await installTauriBoundary(
    page,
    { state: "needsSelection", provider: null, savedConnections: [] },
    undefined,
    { failFirstListen: true }
  )
  await page.goto("/")

  await expect(
    page.getByRole("heading", { name: "Could not open Worktable" })
  ).toBeVisible()
  await page.getByRole("button", { name: "Try again" }).click()

  await expect(page.getByRole("heading", { name: "Get started" })).toBeVisible()
  expect(
    (await desktopCalls(page)).filter(({ command }) => command === "listen")
  ).toHaveLength(2)
})

test("routes the public production Cloud origin away from self-hosted setup", async ({
  page,
}) => {
  await installTauriBoundary(page, {
    state: "needsSelection",
    provider: "selfHosted",
    savedConnections: [],
  })
  await page.goto("/")
  const address = page.getByLabel("Worktable address")

  await address.fill("https://app.worktable.cloud")
  await expect(page.getByText(/Use the Worktable Cloud option/)).toBeVisible()
  await expect(
    page.getByRole("button", { name: "Connect", exact: true })
  ).toBeDisabled()
})

test("keeps terminal Cloud failures fail-closed while allowing removal", async ({
  page,
}) => {
  await installTauriBoundary(page, {
    state: "error",
    provider: "cloud",
    message: "This Desktop client does not match Worktable Cloud.",
    errorCode: "CLOUD_CONFIGURATION_INVALID",
    origin: "https://app.worktable.cloud",
    connectionProfileId: "cloud:user_owner",
    canRetry: false,
    canRemoveConnection: true,
  })
  await page.goto("/")

  await expect(
    page.getByRole("heading", { name: "Could not sign in" })
  ).toBeVisible()
  await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0)
  await expect(
    page.getByRole("button", { name: "Change connection" })
  ).toBeVisible()
  await expect(
    page.getByRole("button", { name: "Remove Cloud connection" })
  ).toBeVisible()
})

test("offers native reauthentication after a rejected Cloud refresh", async ({
  page,
}) => {
  await installTauriBoundary(page, {
    state: "recovery",
    provider: "cloud",
    message: "Sign in to Worktable Cloud on this Mac.",
    errorCode: "AUTH_REFRESH_FAILED",
    origin: "https://app.worktable.cloud",
    connectionProfileId: "cloud:user_owner",
    canRetry: true,
    canRemoveConnection: true,
  })
  await page.goto("/")

  await page.getByRole("button", { name: "Sign in", exact: true }).click()

  expect(await desktopCalls(page)).toContainEqual({
    command: "desktop_retry_connection",
    args: undefined,
  })
})

test("offers native reauthentication after a rejected Cloud session", async ({
  page,
}) => {
  await installTauriBoundary(page, {
    state: "recovery",
    provider: "cloud",
    message: "Desktop authentication is required.",
    errorCode: "UNAUTHORIZED",
    origin: "https://app.worktable.cloud",
    connectionProfileId: "cloud:user_owner",
    canRetry: true,
    canRemoveConnection: true,
  })
  await page.goto("/")

  await page.getByRole("button", { name: "Sign in", exact: true }).click()

  expect(await desktopCalls(page)).toContainEqual({
    command: "desktop_retry_connection",
    args: undefined,
  })
})

test("keeps local recovery utilities behind More options", async ({ page }) => {
  await installTauriBoundary(page, {
    state: "error",
    provider: "local",
    message: "The local Worktable service stopped unexpectedly.",
    errorCode: "HOST_START_FAILED",
    canRetry: true,
    canOpenLogs: true,
  })
  await page.goto("/")

  const logs = page.getByRole("button", { name: "Open logs" })
  await expect(logs).toBeHidden()
  await page.getByText("More options").click()
  await logs.click()
  await expect
    .poll(async () =>
      (await desktopCalls(page)).some(
        ({ command }) => command === "desktop_open_local_logs"
      )
    )
    .toBe(true)

  await page.getByText("More options").click()
  await expect(logs).toBeHidden()
})

test("offers upgrade-only recovery for a newer local-authority schema", async ({
  page,
}) => {
  await installTauriBoundary(page, {
    state: "error",
    provider: "local",
    message: "Update Worktable Desktop to continue.",
    errorCode: "LOCAL_RUNTIME_SCHEMA_UNSUPPORTED",
    canRepair: false,
    canRetry: false,
    canRestart: false,
    canOpenLogs: false,
    canLocateWorkspace: false,
    canRemoveConnection: false,
  })
  await page.goto("/")

  await expect(
    page.getByRole("heading", { name: "Could not open Worktable" })
  ).toBeVisible()
  await expect(page.getByRole("alert")).toContainText(
    "Update Worktable Desktop"
  )
  await expect(
    page.getByRole("button", { name: /Repair|Try again|Choose another/ })
  ).toHaveCount(0)

  await page.getByRole("button", { name: "Check for updates" }).click()
  await expect
    .poll(async () =>
      (await desktopCalls(page)).some(
        ({ command }) => command === "desktop_check_for_updates"
      )
    )
    .toBe(true)
})

test("retries an interrupted update and offers the release it started from", async ({
  page,
}) => {
  await installTauriBoundary(
    page,
    { state: "ready", provider: "local" },
    {
      state: "recovery",
      currentVersion: "0.0.44",
      message: "Could not finish updating from 0.0.45 to 0.0.46.",
      canCheck: true,
      canDismiss: true,
      recovery: { fromVersion: "0.0.45", toVersion: "0.0.46" },
    }
  )
  await page.goto("/")

  await expect(
    page.getByRole("heading", { name: "Recover Worktable" })
  ).toBeVisible()
  await expect(
    page.getByRole("button", { name: "Download Worktable 0.0.45" })
  ).toBeVisible()
  await page.getByRole("button", { name: "Try again" }).click()
  await expect
    .poll(async () =>
      (await desktopCalls(page)).some(
        ({ command }) => command === "desktop_check_for_updates"
      )
    )
    .toBe(true)
})

test("offers a downloaded update until the person restarts", async ({
  page,
}) => {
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
      notes: "Native Worktable Cloud.",
      message: "Restart now to finish updating to 0.0.46.",
      downloadedBytes: 0,
      totalBytes: null,
      canCheck: false,
      canInstall: true,
      canDismiss: true,
    }
  )
  await page.goto("/")

  await expect(
    page.getByRole("heading", { name: "Update ready" })
  ).toBeVisible()
  await expect(page.getByText("0.0.45 → 0.0.46")).toBeVisible()
  await expect(page.getByText("Native Worktable Cloud.")).toBeVisible()
  await expect(page.getByRole("button", { name: "Try again" })).toBeHidden()
  await expect(
    page.getByRole("button", { name: "Download Worktable" })
  ).toBeHidden()
  expect(await desktopCalls(page)).not.toContainEqual({
    command: "desktop_install_update",
    args: undefined,
  })

  await page.getByRole("button", { name: "Later" }).click()
  await expect
    .poll(async () =>
      (await desktopCalls(page)).some(
        ({ command }) => command === "desktop_dismiss_update"
      )
    )
    .toBe(true)
  expect(await desktopCalls(page)).toContainEqual({
    command: "desktop_dismiss_update",
    args: undefined,
  })
})

test("keeps a silent startup update check behind the ready workspace", async ({
  page,
}) => {
  await installTauriBoundary(
    page,
    {
      state: "ready",
      provider: "local",
    },
    {
      state: "checking",
      surfaceVisible: false,
      currentVersion: "0.0.45",
      message: "",
      canDismiss: false,
    }
  )
  await page.goto("/")

  await expect(page.locator("body")).toHaveAttribute("data-view", "ready")
  await expect(
    page.getByRole("heading", { name: "Checking for updates" })
  ).toBeHidden()
})

test("does not allow a manual check to be dismissed while in flight", async ({
  page,
}) => {
  await installTauriBoundary(
    page,
    {
      state: "ready",
      provider: "local",
    },
    {
      state: "checking",
      surfaceVisible: true,
      currentVersion: "0.0.45",
      message: "",
      canDismiss: false,
    }
  )
  await page.goto("/")

  await expect(
    page.getByRole("heading", { name: "Checking for updates" })
  ).toBeVisible()
  await expect(
    page.getByRole("button", { name: "Return to Worktable" })
  ).toBeHidden()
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
