/** Content-free analytics contract. This module must remain runtime independent. */
export const ANALYTICS_SCHEMA_VERSION = 3 as const
export const ANALYTICS_CONSENT_VERSION = 1 as const
export const ANALYTICS_CONSENT_COOKIE = "wt_analytics"
export const ANALYTICS_GRANT_TTL_MS = 60_000

export interface AnalyticsPreference {
  version: typeof ANALYTICS_CONSENT_VERSION
  enabled: boolean
  updatedAt: number
}

export function parseAnalyticsPreference(
  value: unknown
): AnalyticsPreference | null {
  if (typeof value !== "object" || value === null) return null
  const preference = value as Record<string, unknown>
  if (
    preference.version !== ANALYTICS_CONSENT_VERSION ||
    typeof preference.enabled !== "boolean" ||
    typeof preference.updatedAt !== "number" ||
    !Number.isSafeInteger(preference.updatedAt) ||
    preference.updatedAt < 0
  )
    return null
  return {
    version: ANALYTICS_CONSENT_VERSION,
    enabled: preference.enabled,
    updatedAt: preference.updatedAt,
  }
}

export function parseAnalyticsCookie(
  cookie: string
): AnalyticsPreference | null {
  const value = cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${ANALYTICS_CONSENT_COOKIE}=`))
    ?.slice(ANALYTICS_CONSENT_COOKIE.length + 1)
  if (!value || value.length > 512) return null
  try {
    return parseAnalyticsPreference(JSON.parse(decodeURIComponent(value)))
  } catch {
    return null
  }
}

export type AnalyticsActorType = "human" | "agent" | "multiple"

/** The app an agent connects through, read from its verified OAuth client. */
export const ANALYTICS_CLIENTS = [
  "chatgpt",
  "claude",
  "claude_code",
  "codex",
  "cursor",
  "grok",
  "hermes",
  "muse",
  "openclaw",
  "other",
] as const
export type AnalyticsClient = (typeof ANALYTICS_CLIENTS)[number]
export const ANALYTICS_CLIENT_NAMES: Readonly<Record<AnalyticsClient, string>> =
  {
    chatgpt: "ChatGPT",
    claude: "Claude",
    claude_code: "Claude Code",
    codex: "Codex",
    cursor: "Cursor",
    grok: "Grok",
    hermes: "Hermes",
    muse: "Muse",
    openclaw: "OpenClaw",
    other: "Other",
  }
export function isAnalyticsClient(value: unknown): value is AnalyticsClient {
  return (ANALYTICS_CLIENTS as readonly unknown[]).includes(value)
}
export type AnalyticsSurface = "web" | "desktop_cloud" | "mcp" | "api"
export interface AnalyticsGrant {
  /** Verified principal, never a browser supplied analytics ID. */
  distinctId: string
  consentSubject: string
  actorType: "human" | "agent"
  expiresAt: number
  surface: AnalyticsSurface
  trafficType?: "internal" | "verification"
  /** The app an agent connects through; people have none. */
  client?: AnalyticsClient
  /**
   * On an MCP request whose events the gateway sends: the Worktable reports
   * them in ANALYTICS_REPORT_HEADER and sends none of them itself.
   */
  sender?: "gateway"
}

/**
 * What an MCP request did, on its response from a hosted Worktable to the
 * gateway, when the request's grant named the gateway as sender. The gateway
 * sends the events and removes the header.
 */
export const ANALYTICS_REPORT_HEADER = "x-worktable-analytics-report"
/** At most this many calls, and this many saves, per report. */
export const ANALYTICS_REPORT_MAX = 20
export const ANALYTICS_OUTCOMES = ["success", "error", "denied"] as const
/** Never use an exception message, client input or arbitrary error code here. */
export const ANALYTICS_FAILURE_REASONS = [
  "validation",
  "permission",
  "approval_pending",
  "wrong_worktable",
  "getting_started",
  "space_unavailable",
  "skill_not_found",
  "skill_ambiguous",
  "skill_invalid",
  "html_validation",
  "document_admission",
  "storage_limit",
  "write_failed",
  "invalid_output",
  "unknown",
] as const
export type AnalyticsFailureReason = (typeof ANALYTICS_FAILURE_REASONS)[number]
export function isAnalyticsFailureReason(value: unknown): value is AnalyticsFailureReason {
  return (ANALYTICS_FAILURE_REASONS as readonly unknown[]).includes(value)
}
export const ANALYTICS_CONTENT_TYPES = ["document", "html", "record"] as const

/** Names, outcomes and timings only: never arguments, results or content. */
export interface AnalyticsReport {
  calls: Array<{
    tool: string
    operation: string
    outcome: (typeof ANALYTICS_OUTCOMES)[number]
    failureReason?: AnalyticsFailureReason
    durationMs: number
  }>
  saved: Array<(typeof ANALYTICS_CONTENT_TYPES)[number]>
  protocolVersion?: string
  release?: string
}

export function analyticsTrafficType(
  subject: string,
  internalSubjects = "",
  verificationSubjects = ""
): "internal" | "verification" | undefined {
  if (verificationSubjects.split(",").some((value) => value.trim() === subject))
    return "verification"
  if (internalSubjects.split(",").some((value) => value.trim() === subject))
    return "internal"
  return undefined
}

export const PRODUCT_ANALYTICS_EVENTS = [
  "account:created",
  "account:entry_grant_observed",
  "account:app_signup_started",
  "worktable:created",
  "worktable:ready",
  "worktable:agent_connected",
  "product:opened",
  "product:screen_viewed",
  "product:setup_step",
  "product:work_saved",
  "$mcp_tool_call",
  "billing:subscription_changed",
  "billing:payment_succeeded",
] as const
export type ProductAnalyticsEvent = (typeof PRODUCT_ANALYTICS_EVENTS)[number]

/** No arbitrary strings or content may be added to this envelope. */
export interface ProductAnalyticsProperties {
  worktable_id?: string
  actor_type: AnalyticsActorType
  surface?: AnalyticsSurface
  content_type?: (typeof ANALYTICS_CONTENT_TYPES)[number]
  operation?: string
  tool?: string
  outcome?: (typeof ANALYTICS_OUTCOMES)[number]
  failure_reason?: AnalyticsFailureReason
  duration_ms?: number
  plan?: "solo" | "team" | "business"
  hosting?: "hosted" | "linked"
  change?: "activated" | "plan_changed" | "cancellation_requested" | "ended"
  amount?: number
  currency?: "usd"
  transaction_id?: string
  traffic_type?: "verification" | "internal"
  /** account:created: how the account first reached Worktable. */
  entry?: "web" | "desktop" | "agent"
  entry_client?: AnalyticsClient
  /** First admitted hosted request from a particular agent. */
  agent_client?: AnalyticsClient
  /** product:screen_viewed: which kind of screen, never which item. */
  screen?: AppScreen
  setup_step?: SetupStep | WelcomeSetupStep
  welcome_role?: WelcomePath
  welcome_version?: typeof WELCOME_VERSION
  welcome_revisit?: boolean
  setup_source?: SetupSource
  /** App chosen in setup, independent of the verified OAuth client. */
  selected_client?: AnalyticsClient
}

const SETUP_SOURCES = ["checklist", "onboarding", "settings"] as const
export type SetupSource = (typeof SETUP_SOURCES)[number]
export function isSetupSource(value: unknown): value is SetupSource {
  return (SETUP_SOURCES as readonly unknown[]).includes(value)
}

const SETUP_STEPS = [
  "checklist_opened", "picker_shown", "picker_failed", "app_selected",
  "app_link_clicked", "app_tab_returned",
  "grant_lookup_unavailable", "grant_not_listed", "grant_no_destination",
  "grant_routed_here", "grant_routed_elsewhere",
  "grant_multi_worktable",
  "existing_agents_shown", "existing_apps_shown", "existing_here_shown",
  "agents_added", "agents_add_failed", "app_moved", "app_move_failed",
  "connection_seen", "connection_failed", "connection_skipped",
  "auto_reply_shown", "auto_reply_copied",
  "instructions_shown", "instructions_copied", "instructions_confirmed",
  "task_shown", "task_copied",
] as const
export type SetupStep = (typeof SETUP_STEPS)[number]
export function isSetupStep(value: unknown): value is SetupStep {
  return (SETUP_STEPS as readonly unknown[]).includes(value)
}

// Bump when the first-run story changes. The screen numbers follow presentation
// order, since the same picture appears at different points for each role.
export const WELCOME_VERSION = 1
export const WELCOME_SCREENS = ["welcome_1_shown", "welcome_2_shown", "welcome_3_shown"] as const
export type WelcomePath = "owner" | "joiner"
export type WelcomeSetupStep = (typeof WELCOME_SCREENS)[number] | "welcome_finished"
export function isWelcomeSetupStep(value: unknown): value is WelcomeSetupStep {
  return value === "welcome_finished" || (WELCOME_SCREENS as readonly unknown[]).includes(value)
}

export type AppActivity =
  | {
      setupStep: WelcomeSetupStep
      source: "onboarding"
      welcomeRole: WelcomePath
      welcomeVersion: typeof WELCOME_VERSION
      welcomeRevisit?: boolean
      at: number
    }
  | { screen: AppScreen; at: number }
  | { setupStep: SetupStep; source: SetupSource; selectedClient?: AnalyticsClient; at: number }

/** The app's screens as analytics names them: a kind, never a path or item. */
export const APP_SCREENS = [
  "home",
  "activity",
  "connect",
  "space",
  "doc",
  "document",
  "records",
  "record",
  "threads",
  "space_threads",
  "widget",
  "settings",
] as const
export type AppScreen = (typeof APP_SCREENS)[number]
export function isAppScreen(value: unknown): value is AppScreen {
  return (APP_SCREENS as readonly unknown[]).includes(value)
}
/** Where a Cloud app page sends the screens it showed; the gateway answers. */
export const SCREEN_VIEWS_PATH = "/api/analytics/screens"
/** At most this many screens per send. */
export const SCREEN_VIEWS_MAX = 50
