import {
  SCREEN_VIEWS_MAX,
  WELCOME_VERSION,
  type WelcomePath,
  type WelcomeSetupStep,
  SCREEN_VIEWS_PATH,
  isAnalyticsClient,
  type AnalyticsClient,
  type AppActivity,
  type AppScreen,
  type SetupStep,
  type SetupSource,
} from "@worktable/types/analytics"
import type { FileRoutesById } from "@/routeTree.gen"
import { getBrowserAnalyticsPreference } from "@worktable/public-analytics/consent"
import { authenticatedFetch, BASE_URL } from "./http"

/**
 * Which screens a person moves through on Cloud. Held in memory and sent a
 * few at a time when the tab hides, so moving around the app costs no
 * request; the gateway counts them only for people with analytics on.
 */
const queue: AppActivity[] = []
let shown: AppScreen | null = null
let listening = false
const SEND_AT = 20

export function noteScreen(screen: AppScreen | null, at = Date.now()): void {
  if (screen === shown) return
  shown = screen
  if (!screen) return
  enqueue({ screen, at })
}

// A return means this tab hid soon after a link click and came back.
// The other tab and what happened there are unknown.
let handoff: { client: AnalyticsClient; source: SetupSource; clicked: number; hidden: boolean } | undefined

export function noteSetupStep(setupStep: SetupStep, source: SetupSource, app?: string): void {
  const client = app === "claude-code" ? "claude_code" : app === "grok-bot" ? "grok" : app
  const selectedClient = client && (isAnalyticsClient(client) ? client : "other")
  const at = Date.now()
  if (setupStep === "app_link_clicked" && selectedClient)
    handoff = { client: selectedClient, source, clicked: at, hidden: false }
  enqueue({ setupStep, source, ...(selectedClient ? { selectedClient } : {}), at })
}

export function noteWelcomeStep(setupStep: WelcomeSetupStep, welcomeRole: WelcomePath, revisit?: boolean): void {
  enqueue({
    setupStep, source: "onboarding", welcomeRole, welcomeVersion: WELCOME_VERSION,
    ...(revisit === undefined ? {} : { welcomeRevisit: revisit }),
    at: Date.now(),
  })
}

function enqueue(view: AppActivity): void {
  queue.push(view)
  if (queue.length >= SEND_AT) sendScreens()
  if (!listening && typeof document !== "undefined") {
    listening = true
    document.addEventListener("visibilitychange", () => noteTabVisibility(document.visibilityState))
    window.addEventListener("pagehide", sendScreens)
  }
}

export function noteTabVisibility(state: DocumentVisibilityState): void {
  if (state === "hidden") {
    if (handoff) handoff.hidden = Date.now() - handoff.clicked < 10_000
    sendScreens()
  } else if (handoff) {
    if (handoff.hidden && Date.now() - handoff.clicked < 30 * 60_000)
      noteSetupStep("app_tab_returned", handoff.source, handoff.client)
    handoff = undefined
  }
}

/** Failed sends in a row; after the last try the screens are let go. */
let failures = 0
let choice = 0

/** Never carry a handoff or a failed batch across a change of consent. */
export function discardActivity(): void {
  choice++
  queue.length = 0
  failures = 0
  handoff = undefined
  shown = null
}

const TRIES = 3

export function sendScreens(): void {
  if (queue.length === 0) return
  // Owner setup runs before the app shell migrates a browser-only refusal.
  // The gateway still decides account eligibility for every batch.
  if (typeof document !== "undefined" && getBrowserAnalyticsPreference()?.enabled === false) {
    discardActivity()
    return
  }
  const whenSent = choice
  const screens = queue.splice(0, SCREEN_VIEWS_MAX)
  // keepalive lets the send finish as the page closes.
  void authenticatedFetch(`${BASE_URL}${SCREEN_VIEWS_PATH}`, {
    method: "POST",
    keepalive: true,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ screens }),
  })
    .then((response) => response.ok)
    .catch(() => false)
    .then((sent) => {
      if (whenSent !== choice) return
      if (sent || ++failures >= TRIES) {
        failures = 0
        return
      }
      // Sent again with the next batch, never holding more than one send's worth.
      queue.unshift(...screens)
      queue.splice(SCREEN_VIEWS_MAX)
    })
}

/**
 * The screen each route shows, by route ID, never its path. A new route
 * fails the build until it is named here.
 */
const SCREENS: Record<Exclude<keyof FileRoutesById, "__root__">, AppScreen | null> = {
  "/": "home",
  "/activity": "activity",
  "/connect": "connect",
  // Preview only, until analytics names the screen.
  "/library/$": null,
  "/inbox": null,
  "/login": null,
  // Recent's list sits beside the page on a wide screen; until analytics
  // names it, its narrow-screen page goes unnamed.
  "/recent": null,
  "/settings": "settings",
  // The list of every Space, reached from Home on a phone; unnamed until
  // analytics names it.
  "/spaces/": null,
  "/spaces/$spaceId": "space",
  "/spaces/$spaceId/docs/$": "doc",
  "/spaces/$spaceId/documents/$": "document",
  // A wide screen opens a folder at its first document; until analytics
  // names a folder page, its narrow-screen list goes unnamed.
  "/spaces/$spaceId/folders/$": null,
  "/spaces/$spaceId/records/$": "records",
  "/spaces/$spaceId/records/$collectionId/$recordId": "record",
  "/spaces/$spaceId/threads/$": "space_threads",
  "/spaces/$spaceId/widgets/$": "widget",
  "/threads/$": "threads",
}

export function screenOfRoute(routeId: string | undefined): AppScreen | null {
  return routeId && Object.hasOwn(SCREENS, routeId)
    ? SCREENS[routeId as keyof typeof SCREENS]
    : null
}
