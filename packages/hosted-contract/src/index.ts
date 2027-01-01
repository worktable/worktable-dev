import { z } from "zod"
import { ShareName } from "./share-names.ts"
import { ShareTicket } from "./linked-access.ts"
import { LISTED_MARK_FIELDS } from "./listed-mark.ts"
import {
  AGENT_PERMISSION_GROUP_SCOPES,
  type AgentPermissionGroup,
} from "@worktable/types/agent-connections"
import { installAllowed } from "@worktable/types/agent-platforms"

export * from "@worktable/types/analytics"
/** Gateway-owned context; it conveys no authorization to product APIs. */
export const ANALYTICS_HEADER = "x-worktable-analytics"

// ============================================================
// Worktable Cloud billing contract
// ============================================================

import {
  CLOUD_PLAN_IDS,
  PAID_CLOUD_PLAN_IDS,
  PLAN_TERMS,
  type CloudPlanId as CloudPlanIdValue,
} from "./plans.ts"

export {
  CLOUD_PLAN_IDS,
  CLOUD_PLAN_PRODUCT_NAMES,
  CLOUD_PLANS,
  nextCloudPlan,
  PAID_CLOUD_PLAN_IDS,
  type PaidCloudPlanId,
} from "./plans.ts"
export const CloudPlanId = z.enum(CLOUD_PLAN_IDS)
export type CloudPlanId = CloudPlanIdValue

/** A locked Worktable is deleted this many days after it locks. */
export const LOCKED_RETENTION_DAYS = 30

/**
 * The retired early-access offer. Entitlements recorded under it read as
 * Team; nothing new is sold under it.
 */
export const CLOUD_PERSONAL_PLAN = {
  id: "personal",
  name: "Worktable Cloud Early Access",
  amount: 799,
  ...PLAN_TERMS,
} as const

export const PublicPlanDetails = z.object({
  id: CloudPlanId,
  name: z.string().min(1),
  amount: z.number().int().nonnegative(),
  currency: z.literal(PLAN_TERMS.currency),
  interval: z.literal(PLAN_TERMS.interval),
  peopleLimit: z.number().int().positive(),
  /** What the Worktable's files may take, in bytes; older control planes send none. */
  storageBytes: z.number().int().positive().optional(),
  linkedDevices: z.number().int().positive(),
  initialRefundDays: z.literal(PLAN_TERMS.initialRefundDays),
  pastDueGraceDays: z.literal(PLAN_TERMS.pastDueGraceDays),
  supportEmail: z.literal(PLAN_TERMS.supportEmail),
})
export type PublicPlanDetails = z.infer<typeof PublicPlanDetails>

export const BillingAccess = z.enum([
  "payment_required",
  "active",
  "grace",
  "locked",
  "complimentary",
])
export type BillingAccess = z.infer<typeof BillingAccess>

export const BillingSubscription = z.object({
  status: z.string().min(1),
  currentPeriodEnd: z.number().int().nonnegative().optional(),
  cancelAtPeriodEnd: z.boolean(),
  graceEndsAt: z.number().int().nonnegative().optional(),
})
export type BillingSubscription = z.infer<typeof BillingSubscription>

export const BillingStatus = z.object({
  plan: PublicPlanDetails,
  access: BillingAccess,
  subscription: BillingSubscription.optional(),
  canCheckout: z.boolean(),
  canManageBilling: z.boolean(),
  canExport: z.boolean(),
  /** The paid plans this Worktable can move to now, smallest first. */
  canChangeTo: z.array(z.enum(PAID_CLOUD_PLAN_IDS)).default([]),
  /** When a locked Worktable will be deleted. */
  deletesAt: z.number().int().nonnegative().optional(),
})
export type BillingStatus = z.infer<typeof BillingStatus>

/**
 * What a hosted Worktable knows about its own plan. The gateway sends it on
 * every request it admits, so a plan change applies on the next request.
 * The tenant believes it only on requests the gateway admitted.
 */
export const BILLING_HEADER = "x-worktable-billing"

export const TenantBilling = z.object({
  plan: CloudPlanId,
  /** People the plan holds: members plus pending invitations. Null is no limit. */
  peopleLimit: z.number().int().positive().nullable(),
  /** What the Worktable's files may take, in bytes; unset leaves the server's limit. */
  storageLimitBytes: z.number().int().positive().optional(),
  access: BillingAccess,
  graceEndsAt: z.number().int().nonnegative().optional(),
  deletesAt: z.number().int().nonnegative().optional(),
  /** Who pays: their sign-in subject, and their name for messages. */
  payer: z
    .object({ subject: z.string().min(1).max(200), name: z.string().max(200) })
    .optional(),
})
export type TenantBilling = z.infer<typeof TenantBilling>

/**
 * A member tried to invite someone and the plan was full. The tenant tells
 * the control plane, which tells the payer; the tenant sends only a name.
 */
export const PLAN_FULL_NOTICE_PATH = "/runtime/plan-full"

export const PlanFullNotice = z
  .object({ memberName: z.string().trim().min(1).max(100) })
  .strict()
export type PlanFullNotice = z.infer<typeof PlanFullNotice>

function base64UrlEncode(text: string): string {
  let binary = ""
  for (const byte of new TextEncoder().encode(text))
    binary += String.fromCharCode(byte)
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "")
}

function base64UrlDecode(value: string): string {
  const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/"))
  return new TextDecoder().decode(
    Uint8Array.from(binary, (char) => char.charCodeAt(0))
  )
}

export function encodeTenantBilling(billing: TenantBilling): string {
  return base64UrlEncode(JSON.stringify(TenantBilling.parse(billing)))
}

/** The header's billing, or null when it is missing or malformed. */
export function decodeTenantBilling(
  value: string | null | undefined
): TenantBilling | null {
  if (!value || value.length > 4096) return null
  try {
    const parsed = TenantBilling.safeParse(JSON.parse(base64UrlDecode(value)))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** Stable browser-facing billing failures shared by gateway and control plane. */
export const BILLING_ERROR_CODES = {
  REQUIRED: "BILLING_REQUIRED",
  LOCKED: "BILLING_LOCKED",
  UNAVAILABLE: "BILLING_UNAVAILABLE",
  CHECKOUT_IN_PROGRESS: "CHECKOUT_IN_PROGRESS",
  CUSTOMER_IDENTITY_CONFLICT: "CUSTOMER_IDENTITY_CONFLICT",
} as const

// ============================================================
// Hosted tenant contract
// ============================================================
//
// The single source of truth for what a Worktable Cloud tenant instance
// expects in its environment. The control-plane provisioner PRODUCES this
// env; the core server (packages/server) CONSUMES it. They live in one
// repo precisely so this contract cannot drift: change a name or a shape
// here and both sides move together under the typechecker.
//
// Dependency direction is one-way: control-plane and (optionally) core may
// import this package; this package imports neither. It carries no secrets
// and no runtime — just names, shapes, and pure derivations.

/** Env var names the tenant server reads. Mirror of packages/server usage. */
export const ENV = {
  /** Bind host — always 0.0.0.0 inside the sprite, behind the gateway. */
  HOST: "HOST",
  /** Listen port — the sprite service's http_port. */
  PORT: "PORT",
  /** Forces the exposed-surface posture on regardless of bind (PR #100). */
  HOSTED: "WORKTABLE_HOSTED",
  /** Machine-local app data root (tokens, caches, Yjs state). */
  APP_DIR: "WORKTABLE_APP_DIR",
  /** Portable workspace root (the user's files: docs, records, ...). */
  WORKSPACE: "WORKTABLE_WORKSPACE",
  /** Built web client served as static assets. */
  STATIC_DIR: "WORKTABLE_STATIC_DIR",
  /** Fleet updates ship as new images, never the in-instance updater. */
  NO_UPDATE_CHECK: "WORKTABLE_NO_UPDATE_CHECK",
  /** The server release baked into the sprite image. */
  VERSION: "WORKTABLE_VERSION",
  /** OAuth authorization server (WorkOS AuthKit). Switches on M1 auth. */
  AUTH_SERVER_URL: "WORKTABLE_AUTH_SERVER_URL",
  /** This tenant's canonical MCP resource URL; AS tokens bind to it. */
  RESOURCE_URL: "WORKTABLE_RESOURCE_URL",
  /** The shared `/api/mcp` resource the gateway routes only to an account's default Worktable. */
  LEGACY_RESOURCE_URL: "WORKTABLE_LEGACY_RESOURCE_URL",
  /** The AS subject (WorkOS user id) that owns this instance. */
  OWNER_SUBJECT: "WORKTABLE_OWNER_SUBJECT",
  /** The name Cloud gave the Worktable, which it goes by until its team begins. */
  INITIAL_NAME: "WORKTABLE_INITIAL_NAME",
  /** Stable control-plane workspace identity used by browser assertions. */
  CLOUD_WORKSPACE_ID: "WORKTABLE_CLOUD_WORKSPACE_ID",
  /** JSON keyring used only to verify gateway-minted browser assertions. */
  BROWSER_ASSERTION_KEYRING: "WORKTABLE_BROWSER_ASSERTION_KEYRING",
  /** Per-tenant gateway admission secret (see GATEWAY_HEADER). */
  GATEWAY_SECRET: "WORKTABLE_GATEWAY_SECRET",
  ANALYTICS_ENABLED: "WORKTABLE_ANALYTICS_ENABLED",
  ANALYTICS_TOKEN: "POSTHOG_PROJECT_TOKEN",
  ANALYTICS_HOST: "POSTHOG_API_HOST",
  ANALYTICS_CONSENT_URL: "WORKTABLE_ANALYTICS_CONSENT_URL",
  ANALYTICS_RUNTIME_ID: "WORKTABLE_ANALYTICS_RUNTIME_ID",
  BACKUP_REPORT_URL: "WORKTABLE_BACKUP_REPORT_URL",
  BACKUP_RUNTIME_ID: "WORKTABLE_BACKUP_RUNTIME_ID",
  BACKUP_PROVIDER_ID: "WORKTABLE_BACKUP_PROVIDER_ID",
  /** Control-plane endpoint that emails team invitations. Unset outside Cloud. */
  INVITATION_MAIL_URL: "WORKTABLE_INVITATION_MAIL_URL",
  /** Registry id the tenant presents with its gateway secret to that endpoint. */
  INVITATION_MAIL_RUNTIME_ID: "WORKTABLE_INVITATION_MAIL_RUNTIME_ID",
  /** Public origin where unlisted document links are opened. */
  SHARE_NAME: "WORKTABLE_SHARE_NAME",
  SHARE_BASE_URL: "WORKTABLE_SHARE_BASE_URL",
  /** Separate, disposable origin used only for executable shared HTML. */
  HTML_SHARE_BASE_URL: "WORKTABLE_HTML_SHARE_BASE_URL",
  /**
   * The most this Worktable may take on disk, in bytes: its plan's storage.
   * Unset means the server's default. Outside Cloud an operator may set it
   * too, up to the server's ceiling.
   */
  STORAGE_LIMIT_BYTES: "WORKTABLE_STORAGE_LIMIT_BYTES",
} as const

/**
 * The header the cloud gateway injects to prove a request came through the
 * front door. Admission control, NOT authentication: identity is still the
 * AS-issued bearer. Without it, anyone holding a valid token could reach a
 * tenant's public sprite URL directly and skip the gateway — which is also
 * how a past-due tenant would evade billing enforcement.
 *
 * Mirrors GATEWAY_HEADER in packages/server/src/hosted.ts; they live in one
 * repo so the two sides cannot drift.
 */
export const GATEWAY_HEADER = "x-worktable-gateway"

/**
 * Capability forwarded privately after the gateway strips it from the URL:
 * the link token, or on a frame request the frame ticket.
 */
export const SHARE_CAPABILITY_HEADER = "x-worktable-share-capability"

/**
 * A password link's unlock ticket, a ShareTicket the gateway forwards from
 * the link's cookie without reading it.
 */
export const SHARE_UNLOCK_HEADER = "x-worktable-share-unlock"

/** A bounded continuation marker on a visitor-comment GET, never a grant. */
export const SHARE_COMMENT_CURSOR_HEADER = "x-worktable-comment-cursor"

/**
 * A commenting visitor, as ShareVisitor describes. Set only by the gateway;
 * a Worktable reads them only on requests the gateway admitted.
 */
export const VISITOR_HEADERS = {
  /** `1` when the gateway checked the visitor is a person. */
  VERIFIED: "x-worktable-visitor-verified",
  KEY: "x-worktable-visitor-key",
  CLIENT: "x-worktable-visitor-client",
} as const

/**
 * The statuses a Worktable answers share requests with, which the gateway
 * turns into its own pages. Every unknown, revoked or unavailable link gets
 * the same bodiless 404, so no answer says whether a link existed.
 */
export const PUBLIC_SHARE_STATUS = {
  UNAVAILABLE: 404,
  /** A password link without a valid unlock ticket. */
  PASSWORD_REQUIRED: 401,
  /** A link that worked until it expired. */
  EXPIRED: 410,
  /** Over a limit for the link or the visitor; `Retry-After` says when to retry. */
  RATE_LIMITED: 429,
  /** Too busy to answer now; `Retry-After` says when to retry. */
  BUSY: 503,
} as const

/**
 * What the gateway knows about a view of a shared page, sent to the
 * Worktable's `POST /public/share/visit` beside a ShareViewMessage. Set only
 * by the gateway, never copied from the visitor's headers; SCROLL, SOURCE and
 * SCREEN pass on what the page's message said. A Worktable reads them only on
 * requests the gateway admitted. None carries an address or a full user
 * agent.
 */
export const SHARE_VIEW_HEADERS = {
  /** The visitor key's digest, bound to the link, where a key may be kept. */
  VISITOR: "x-worktable-view-visitor",
  /** A digest for one link and UTC day, for views without a key. */
  DAY: "x-worktable-view-day",
  /** Two-letter country code. */
  COUNTRY: "x-worktable-view-country",
  /** `cloud` when the request came from a hosting or security network. */
  NETWORK: "x-worktable-view-network",
  /** A browser family from SHARE_VIEW_BROWSERS. */
  BROWSER: "x-worktable-view-browser",
  /** `phone` or `desktop`. */
  DEVICE: "x-worktable-view-device",
  /** The region or state within the country: ISO 3166-2's part after the dash. */
  REGION: "x-worktable-view-region",
  /** An operating system from SHARE_VIEW_SYSTEMS. */
  SYSTEM: "x-worktable-view-system",
  /** The browser's first language, as its primary subtag ("en"). */
  LANGUAGE: "x-worktable-view-language",
  /**
   * The network's organization name, percent-encoded. Never sent for a
   * consent region, after a Decline, or with Do Not Track or GPC.
   */
  ORGANIZATION: "x-worktable-view-organization",
  /** How far down the page was read, 0 to 100. */
  SCROLL: "x-worktable-view-scroll",
  /** Where the visitor came from, from SHARE_VIEW_SOURCES. */
  SOURCE: "x-worktable-view-source",
  /** The screen's size class, from SHARE_VIEW_SCREENS. */
  SCREEN: "x-worktable-view-screen",
  /**
   * The app whose link preview fetched the page, from SHARE_PREVIEW_APPS: on
   * a preview message, and on the page fetch itself so it isn't noted as a
   * use.
   */
  PREVIEW: "x-worktable-view-preview",
} as const

export const SHARE_VIEW_BROWSERS = [
  "chrome",
  "safari",
  "firefox",
  "edge",
  "other",
] as const
export const SHARE_PREVIEW_APPS = [
  "slack",
  "teams",
  "discord",
  "whatsapp",
] as const
export const SHARE_VIEW_NETWORKS = ["cloud", "other"] as const
export const SHARE_VIEW_DEVICES = ["phone", "desktop"] as const
export const SHARE_VIEW_SYSTEMS = [
  "ios",
  "android",
  "macos",
  "windows",
  "linux",
  "chromeos",
  "other",
] as const
/** From the referrer's site, never its address; no referrer is `direct`. */
export const SHARE_VIEW_SOURCES = [
  "linkedin",
  "email",
  "direct",
  "other",
] as const
export const SHARE_VIEW_SCREENS = ["phone", "tablet", "desktop"] as const
/** The longest organization name kept, in characters. */
export const SHARE_VIEW_ORGANIZATION_MAX = 80

/** One page load, named by a random id the page keeps only in memory. */
const ShareViewLoad = z.string().regex(/^[A-Za-z0-9_-]{16,32}$/)
const ShareViewMeasure = {
  load: ShareViewLoad,
  /** Seconds the page has been visible since it loaded. */
  visible: z.number().int().min(0).max(24 * 60 * 60),
  /** Whether the visitor has pointed, tapped, typed or scrolled with a wheel. */
  input: z.boolean(),
  /** What `navigator.webdriver` reported. */
  webdriver: z.boolean(),
  /**
   * The page's own measures, which the gateway passes on as headers. A page
   * from before them leaves them out.
   */
  scroll: z.number().int().min(0).max(100).optional(),
  source: z.enum(SHARE_VIEW_SOURCES).optional(),
  screen: z.enum(SHARE_VIEW_SCREENS).optional(),
}

/**
 * A page's report of its own view, as the gateway forwards it, or the
 * gateway's own note of a link preview. `start` is sent once the page has
 * been visible for a few seconds; `update` carries the running totals when
 * the tab hides. Either may arrive first, more than once, or not at all.
 */
export const ShareViewMessage = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("start"), ...ShareViewMeasure }),
  z.strictObject({ kind: z.literal("update"), ...ShareViewMeasure }),
  z.strictObject({ kind: z.literal("preview") }),
])
export type ShareViewMessage = z.infer<typeof ShareViewMessage>

/** A Worktable's answer: whether this message counted a new view, and whether it was the link's first. */
export const ShareViewReply = z.strictObject({
  counted: z.boolean(),
  first: z.boolean(),
})
export type ShareViewReply = z.infer<typeof ShareViewReply>

/**
 * What the gateway sends a Worktable's `POST /public/share/unlock`, with the
 * link token in SHARE_CAPABILITY_HEADER.
 */
export const ShareUnlockRequest = z
  .object({ password: z.string().min(1).max(1024) })
  .strict()
export type ShareUnlockRequest = z.infer<typeof ShareUnlockRequest>

/**
 * A Worktable's answer to the right password: the unlock ticket, which the
 * gateway keeps in a cookie scoped to the link, and its lifetime in seconds.
 * A wrong password is a PASSWORD_REQUIRED status instead.
 */
export const ShareUnlockReply = z
  .object({
    ticket: ShareTicket,
    maxAge: z
      .number()
      .int()
      .min(1)
      .max(12 * 60 * 60),
  })
  .strict()
export type ShareUnlockReply = z.infer<typeof ShareUnlockReply>

/** An invitation id the gateway asks a Worktable about before sign-in. */
export const INVITATION_HEADER = "x-worktable-invitation"

/**
 * Correlates one request across the Cloud gateway and the tenant's request
 * log. The gateway generates a random id for every request it proxies and
 * replaces any value a client sent, so it never carries client data.
 */
export const REQUEST_ID_HEADER = "x-worktable-request-id"

/** The shape a tenant accepts before logging an id. */
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/

const publicSourceUrl = z
  .string()
  .url()
  .refine((value) => {
    try {
      const url = new URL(value)
      return url.protocol === "https:" && !url.username && !url.password
    } catch {
      return false
    }
  }, "Expected an HTTPS source URL without credentials")

/** How the share page offers comments, on links that take them. */
export const PublicShareComments = z
  .object({
    /** False while the link, or the whole Worktable, has comments paused. */
    accepting: z.boolean(),
    /** Visitors may comment without a name; otherwise a name is required. */
    anonymousAllowed: z.boolean(),
    /** Visitors see only their own comments, or every comment on the link. */
    visitorsSee: z.enum(["own", "all"]),
  })
  .strict()
export type PublicShareComments = z.infer<typeof PublicShareComments>

/** A live HTML link: the tool runs on the link's data through the bridge. */
export const PublicShareLive = z
  .object({
    /** The tool's revision, which the frame URL and its caches carry. */
    rev: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
    /** Seconds between checks for changes while a visitor uses the tool. */
    poll: z.number().int().min(5).max(3600),
  })
  .strict()
export type PublicShareLive = z.infer<typeof PublicShareLive>

/** Optional upstream card metadata. Older gateways ignore the header. */
export const SHARE_PREVIEW_CARD_HEADER = "x-worktable-share-preview-card"

/** A link's own preview picture: a short-lived ticket and its revision. */
export const PublicSharePreviewCard = z
  .object({
    ticket: ShareTicket,
    rev: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  })
  .strict()
export type PublicSharePreviewCard = z.infer<typeof PublicSharePreviewCard>

/**
 * Scriptless document projection returned by a tenant to the Cloud gateway.
 * The gateway owns the public viewer chrome and constructs the HTML-content
 * origin, so neither presentation assets nor the capability URL cross into
 * the tenant contract.
 *
 * The gateway parses this strictly, so it must accept any new field before a
 * Worktable sends it.
 */
export const PublicShareProjection = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("doc"),
      sourceUrl: publicSourceUrl.optional(),
      format: z.enum(["blocknote", "markdown"]),
      title: z.string(),
      projectionHtml: z.string(),
      comments: PublicShareComments.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("html"),
      sourceUrl: publicSourceUrl.optional(),
      title: z.string(),
      /**
       * The frame ticket for this view. The frame URL carries it in place of
       * the link token, so a tool never sees its own link.
       */
      contentTicket: ShareTicket.optional(),
      live: PublicShareLive.optional(),
      previewCard: PublicSharePreviewCard.optional(),
      comments: PublicShareComments.optional(),
    })
    .strict()
    .refine(
      (projection) =>
        !projection.live || projection.contentTicket !== undefined,
      "A live frame takes a ticket, never the link token"
    ),
])
export type PublicShareProjection = z.infer<typeof PublicShareProjection>

/** Trusted actor context injected only after gateway JWT verification. */
export const ACTOR_HEADERS = {
  ID: "x-worktable-actor-id",
  TYPE: "x-worktable-actor-type",
  NAME: "x-worktable-actor-name",
  AUTHORIZED_BY: "x-worktable-actor-authorized-by",
  /** JSON array of exact scopes, applied only as a ceiling to the bearer. */
  SCOPES: "x-worktable-actor-scopes",
  /**
   * JSON array of the agent's permission groups. When present it replaces
   * SCOPES: the Worktable expands each group with its own table, so a scope
   * added to a group reaches every agent that has the group.
   */
  PERMISSION_GROUPS: "x-worktable-actor-permission-groups",
  /**
   * When this agent's sign-in crossed a disconnect fence with a new
   * authorization, the fence's time in milliseconds. A disconnected agent
   * reconnects on its own only after a fence set after its disconnect.
   */
  REAUTHORIZED_AT: "x-worktable-actor-reauthorized-at",
} as const

/**
 * Set only by the gateway, on requests it admits for a workspace. The tenant
 * reads them only on an admitted request, and the gateway strips any a client
 * sends.
 */
export const AGENT_ROUTE_HEADERS = {
  /** This workspace's agent address, such as `https://app.worktable.cloud/w/<id>`. */
  BASE: "x-worktable-agent-base",
  /**
   * `worktable` on the per-workspace agent route: the bearer is a credential
   * the workspace issued at pairing, and the workspace verifies it itself.
   */
  CREDENTIAL: "x-worktable-agent-credential",
  /**
   * The address an anonymous request came from, as the gateway saw it, so the
   * workspace can limit each sender on its own. Set only by the gateway.
   */
  CLIENT_ADDRESS: "x-worktable-client-address",
  /**
   * Where this workspace's file links are reached, such as
   * `https://app.worktable.cloud/w/<id>`: the gateway forwards
   * `<base>/api/file-links/<token>` to the workspace without sign-in, since
   * the token is the credential. Set on every admitted request.
   */
  FILE_LINK_BASE: "x-worktable-file-link-base",
} as const

/** The workspace segment of the gateway's agent route: `/w/<id>/…`. */
export const AGENT_ROUTE_PREFIX = "/w/"

/**
 * Self-presentation an agent adapter may send. Nothing reads it since Agent
 * Registration was retired; the gateway still strips these so a workspace
 * never takes a caller's word for them.
 */
export const AGENT_PRESENTATION_HEADERS = {
  ADAPTER: "x-worktable-agent-adapter",
  INSTALLATION: "x-worktable-agent-installation",
  LABEL: "x-worktable-agent-label",
  MACHINE: "x-worktable-agent-machine",
} as const

export type AuthorizationServerMetadataName =
  | "oauth-authorization-server"
  | "openid-configuration"

/** Issuer equality is exact except for an optional trailing slash. */
export function sameAuthorizationServerIssuer(a: string, b: string): boolean {
  return a.replace(/\/+$/, "") === b.replace(/\/+$/, "")
}

/**
 * Candidate discovery URLs in each specification's preferred order.
 * RFC 8414 inserts the well-known segment before an issuer path, while OIDC
 * appends it. Trying both keeps every hosted auth consumer in parity.
 */
export function authorizationServerMetadataCandidates(
  authorizationServer: string,
  name: AuthorizationServerMetadataName
): URL[] {
  const issuer = new URL(authorizationServer)
  const path = issuer.pathname.replace(/\/+$/, "")
  const inserted = new URL(`/.well-known/${name}${path}`, issuer.origin)
  if (!path) return [inserted]
  const appended = new URL(`${path}/.well-known/${name}`, issuer.origin)
  return name === "openid-configuration"
    ? [appended, inserted]
    : [inserted, appended]
}

/**
 * Exact hosted agent vocabulary used to intersect an AS bearer with the
 * gateway's per-connection ceiling. Keep this explicit: intersecting wildcard
 * strings directly can accidentally turn a narrow ceiling into broad access.
 */
export const HOSTED_AGENT_SCOPES = [
  "annotations:read",
  "annotations:reply",
  "annotations:write",
  "documents:read",
  "documents:write",
  "docs:read",
  "docs:write",
  "records:read",
  "records:write",
  "search:read",
  "threads:participate",
  "threads:read",
  "threads:write",
  "widgets:read",
  "widgets:write",
  "workspace:export",
] as const

/** One table for Cloud and local Worktables; see AGENT_PERMISSION_GROUP_SCOPES. */
export const HOSTED_AGENT_PERMISSION_SCOPES = AGENT_PERMISSION_GROUP_SCOPES

export type HostedAgentPermissionGroup = AgentPermissionGroup

/** The groups in a list that this build knows, in table order. Unknown names grant nothing. */
export function knownHostedPermissionGroups(
  groups: readonly unknown[]
): HostedAgentPermissionGroup[] {
  return (
    Object.keys(HOSTED_AGENT_PERMISSION_SCOPES) as HostedAgentPermissionGroup[]
  ).filter((group) => groups.includes(group))
}

export function scopesForHostedPermissionGroups(
  groups: readonly HostedAgentPermissionGroup[]
): string[] {
  return [
    ...new Set(
      groups.flatMap((group) => HOSTED_AGENT_PERMISSION_SCOPES[group])
    ),
  ]
}

/** Fixed hosted ceiling shared by admission, inventory, and audit records. */
export const HOSTED_OAUTH_PERMISSION_GROUPS = [
  "workspace-read",
  "workspace-write",
  "conversations",
  "export",
] as const satisfies readonly HostedAgentPermissionGroup[]

export const HOSTED_OAUTH_SCOPES = scopesForHostedPermissionGroups(
  HOSTED_OAUTH_PERMISSION_GROUPS
)

/**
 * Stable OAuth principal key shared by gateway attribution and revocation. A
 * coding agent that signed in at its own install address (the token's
 * audience ends `/i/<install>`) is one member per install, so its key ends
 * `:i:<install>`; any other client keeps the key it has at the shared
 * addresses. Cloud adds `:w:`/`:d:` after this for linked Worktables.
 */
export function hostedOAuthPrincipalId(
  clientId: string,
  ownerSubject: string,
  install?: string | null
): string {
  return `oauth:${clientId}:${ownerSubject}${install && installAllowed(clientId) ? `:i:${install}` : ""}`
}

/** An install id, as Worktable's Add step makes it. */
export const INSTALL_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/

/** A coding agent's own MCP address on a Worktable: its resource plus `/i/<install>`. */
export function installResourceUrl(resource: string, install: string): string {
  return `${resource.replace(/\/+$/, "")}/i/${encodeURIComponent(install)}`
}

/**
 * The install a token's audience names when it is `resource` plus
 * `/i/<install>`, or null.
 */
export function installForAudience(
  audience: unknown,
  resource: string
): string | null {
  const prefix = `${resource.replace(/\/+$/, "")}/i/`
  if (typeof audience !== "string" || !audience.startsWith(prefix)) return null
  const install = audience.slice(prefix.length)
  return INSTALL_ID_PATTERN.test(install) ? install : null
}

/**
 * The computer a coding agent was set up on, which the connector writes into
 * the agent's own MCP config for an install address. Not a credential: it only
 * names the machine beside the agent.
 */
export const INSTALL_MACHINE_HEADER = "x-worktable-machine"

// Fixed image contract — the layout baked into deploy/sprite (PR #100).
// Per-tenant values are the inputs below; these are constant across the fleet.
export const IMAGE = {
  /** Durable, object-storage-backed mount inside a Fly Sprite. */
  DATA_ROOT: "/data",
  WORKSPACE_DIR: "/data/workspace",
  APP_DIR: "/data/app",
  /** Static web assets shipped in the image (disposable, non-/data). */
  STATIC_DIR: "/app/web",
  /** The service's http port; the sprite proxy routes the public URL here. */
  PORT: 8080,
} as const

/**
 * The MCP endpoint path on a hosted tenant. NOT `/mcp`: the Fly Sprites
 * proxy reserves the literal `/mcp` path on every sprite URL for its own
 * feature and swallows non-POST methods there (found live in M1). Hosted
 * MCP lives at `/api/mcp`; the resource URL below is built from it.
 */
export const MCP_RESOURCE_PATH = "/api/mcp"

/** Browser assertions deliberately carry explicit content authority, never `*`. */
export const HOSTED_BROWSER_SCOPES = [
  "annotations:*",
  "docs:*",
  "records:*",
  "search:read",
  "system:*",
  "threads:*",
  "widgets:*",
  "workspace:*",
] as const

export const BROWSER_ASSERTION_TYPE = "wt-browser+jwt"
export const BROWSER_ASSERTION_TTL_SECONDS = 60

export const AssertionKey = z.object({
  kid: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9._-]+$/),
  /** A base64url-encoded, independently generated 32-byte secret. */
  secret: z
    .string()
    .length(43)
    .regex(/^[A-Za-z0-9_-]+$/),
  state: z.union([z.literal("signing"), z.literal("verify-only")]),
})
export type AssertionKey = z.infer<typeof AssertionKey>

export const AssertionKeyring = z
  .array(AssertionKey)
  .min(1)
  .max(2)
  .superRefine((keys, ctx) => {
    if (new Set(keys.map((key) => key.kid)).size !== keys.length) {
      ctx.addIssue({ code: "custom", message: "key ids must be unique" })
    }
    if (keys.filter((key) => key.state === "signing").length !== 1) {
      ctx.addIssue({ code: "custom", message: "exactly one key must sign" })
    }
    if (keys.filter((key) => key.state === "verify-only").length > 1) {
      ctx.addIssue({
        code: "custom",
        message: "at most one key may verify only",
      })
    }
    if (new Set(keys.map((key) => key.secret)).size !== keys.length) {
      ctx.addIssue({ code: "custom", message: "key secrets must be unique" })
    }
  })
export type AssertionKeyring = z.infer<typeof AssertionKeyring>

export const BrowserAssertionClaims = z.object({
  iss: z.string().url(),
  aud: z.string().min(1),
  sub: z.string().min(1),
  iat: z.number().int(),
  nbf: z.number().int(),
  exp: z.number().int(),
  jti: z.string().uuid(),
  wt: z.object({
    credential: z.literal("browser"),
    worktableName: z.string().trim().min(1).max(4096).optional(),
    /** The person's photo from their sign-in provider, when it has one. */
    // Never a reason to refuse a sign-in: one that can't be used is dropped.
    picture: z.string().url().max(2048).optional().catch(undefined),
    identity: z
      .object({
        issuer: z.string().url(),
        subject: z.string().min(1),
        email: z.string().email(),
        companyId: z.string().min(1).optional(),
      })
      .optional(),
    workspaceId: z.string().min(1),
    requestHash: z
      .string()
      .length(43)
      .regex(/^[A-Za-z0-9_-]+$/),
    scopes: z.array(z.string().min(1)),
    principal: z.object({
      id: z.string().min(1),
      type: z.literal("human"),
      displayName: z.string().min(1),
    }),
  }),
})
export type BrowserAssertionClaims = z.infer<typeof BrowserAssertionClaims>

export function browserAssertionIssuer(publicBaseUrl: string): string {
  return `${publicBaseUrl.replace(/\/+$/, "")}/_worktable/browser-assertions`
}

export function browserAssertionAudience(cloudWorkspaceId: string): string {
  return `urn:worktable:cloud:workspace:${cloudWorkspaceId}`
}

/** Exact input hashed by both gateway and tenant to bind an assertion to a request. */
export function browserRequestBinding(method: string, url: URL): string {
  return `${method.toUpperCase()}\n${url.pathname}${url.search}`
}

/**
 * The audience-bound MCP resource URL for a tenant.
 *
 * Built from the PUBLIC origin (the gateway), never the sprite: that is the
 * URL clients actually call, so it is what the token's audience must name and
 * what the 401 challenge must point at. Pointing it at the sprite would send a
 * re-authenticating client to a URL the gateway admission guard now blocks.
 *
 * Every tenant therefore shares one audience. That is safe only because the
 * tenant ALSO pins the token's `sub` to its owner (M1): audience alone cannot
 * isolate tenants on a shared authorization server, and never could.
 */
export function tenantResourceUrl(
  publicBaseUrl: string,
  worktableId?: string
): string {
  return `${publicBaseUrl.replace(/\/+$/, "")}${MCP_RESOURCE_PATH}${worktableId ? `/w/${encodeURIComponent(worktableId)}` : ""}`
}

const httpUrl = z.string().refine(
  (value) => {
    try {
      const u = new URL(value)
      return u.protocol === "https:" || u.protocol === "http:"
    } catch {
      return false
    }
  },
  { message: "must be an http(s) URL" }
)

/** The per-tenant inputs the provisioner resolves before building env. */
export const TenantProvisionInput = z
  .object({
    /** Stable Cloud workspace id. In v1 this is the Convex workspace row id. */
    cloudWorkspaceId: z.string().min(1),
    /** The sprite's public base URL, e.g. https://<name>-<shard>.sprites.app.
     *  Taken from the Sprites create response, never reconstructed. */
    spriteBaseUrl: httpUrl,
    /** The public origin clients actually call — the gateway
     *  (https://app.worktable.cloud). Drives the MCP resource URL. */
    publicBaseUrl: httpUrl,
    /** The AuthKit authorization-server domain. */
    authServerUrl: httpUrl,
    /** The WorkOS user id that owns this instance (JWT `sub` must match). */
    ownerSubject: z.string().min(1),
    /** The server release baked into the sprite image (e.g. "0.0.25"). */
    version: z.string().min(1),
    /**
     * Per-tenant gateway admission secret. Per-tenant, never fleet-wide: one
     * leaked secret must compromise exactly one instance. Generated by the
     * provisioner and stored on the instance's registry row so the gateway can
     * look it up when it resolves the tenant.
     */
    gatewaySecret: z.string().min(32),
    /** Independent assertion keys. Never derived from the admission secret. */
    browserAssertionKeyring: AssertionKeyring,
    /** Both sharing origins are optional together, keeping rollout disabled by default. */
    shareBaseUrl: httpUrl.optional(),
    htmlShareBaseUrl: httpUrl.optional(),
    shareName: ShareName.optional(),
    // Verification tenants return bounded MCP reports only. No collector credentials.
    analyticsVerification: z.literal(true).optional(),
    analytics: z.object({
      projectToken: z.string().min(1),
      apiHost: z.string().url().refine((value) => new URL(value).protocol === "https:"),
      consentUrl: z.string().url().refine((value) => new URL(value).protocol === "https:"),
      runtimeId: z.string().min(1),
    }).optional(),
    backupReporting: z
      .object({
        url: z
          .string()
          .url()
          .refine((value) => {
            const url = new URL(value)
            return url.protocol === "https:" && !url.username && !url.password
          }),
        runtimeId: z.string().min(1),
        providerId: z.string().min(1),
      })
      .optional(),
    invitationMail: z
      .object({
        url: z
          .string()
          .url()
          .refine((value) => {
            const url = new URL(value)
            return url.protocol === "https:" && !url.username && !url.password
          }),
        runtimeId: z.string().min(1),
      })
      .optional(),
    /** The plan's storage, in bytes; unset leaves the server's default. */
    storageLimitBytes: z.number().int().positive().optional(),
  })
  .superRefine((input, ctx) => {
    if (
      input.browserAssertionKeyring.some(
        (key) => key.secret === input.gatewaySecret
      )
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["browserAssertionKeyring"],
        message: "assertion keys must be independent from gateway admission",
      })
    }
    if (Boolean(input.shareBaseUrl) !== Boolean(input.htmlShareBaseUrl)) {
      ctx.addIssue({
        code: "custom",
        path: [input.shareBaseUrl ? "htmlShareBaseUrl" : "shareBaseUrl"],
        message: "both sharing origins must be configured together",
      })
    }
    if (input.shareBaseUrl && input.htmlShareBaseUrl) {
      const share = new URL(input.shareBaseUrl)
      const html = new URL(input.htmlShareBaseUrl)
      if (share.origin === html.origin) {
        ctx.addIssue({
          code: "custom",
          path: ["htmlShareBaseUrl"],
          message: "shared HTML projections must use a separate origin",
        })
      }
    }
  })
export type TenantProvisionInput = z.infer<typeof TenantProvisionInput>

/**
 * Build the exact environment a tenant service must run with. This is the
 * payload the provisioner hands to `sprite-env services create` (service
 * creation is guest-side over exec, not a REST route — the Sprites REST
 * `POST /services` returns 405). Deliberately sets NO static owner token:
 * M1 replaced the WORKTABLE_MCP_TOKEN bootstrap with AS-issued bearers on
 * both HTTP and the WS `?token=` gate, so a hosted tenant carries no
 * permanent owner-equivalent credential.
 */
export function buildTenantEnv(
  input: TenantProvisionInput
): Record<string, string> {
  const parsed = TenantProvisionInput.parse(input)
  return {
    [ENV.HOST]: "0.0.0.0",
    [ENV.PORT]: String(IMAGE.PORT),
    [ENV.HOSTED]: "1",
    [ENV.APP_DIR]: IMAGE.APP_DIR,
    [ENV.WORKSPACE]: IMAGE.WORKSPACE_DIR,
    [ENV.STATIC_DIR]: IMAGE.STATIC_DIR,
    [ENV.NO_UPDATE_CHECK]: "1",
    [ENV.VERSION]: parsed.version,
    [ENV.AUTH_SERVER_URL]: parsed.authServerUrl,
    [ENV.RESOURCE_URL]: tenantResourceUrl(
      parsed.publicBaseUrl,
      parsed.cloudWorkspaceId
    ),
    [ENV.LEGACY_RESOURCE_URL]: tenantResourceUrl(parsed.publicBaseUrl),
    [ENV.OWNER_SUBJECT]: parsed.ownerSubject,
    [ENV.CLOUD_WORKSPACE_ID]: parsed.cloudWorkspaceId,
    [ENV.BROWSER_ASSERTION_KEYRING]: JSON.stringify(
      parsed.browserAssertionKeyring
    ),
    [ENV.GATEWAY_SECRET]: parsed.gatewaySecret,
    ...(parsed.analyticsVerification ? {
      [ENV.ANALYTICS_ENABLED]: "verification",
    } : parsed.analytics ? {
      [ENV.ANALYTICS_ENABLED]: "true",
      [ENV.ANALYTICS_TOKEN]: parsed.analytics.projectToken,
      [ENV.ANALYTICS_HOST]: parsed.analytics.apiHost,
      [ENV.ANALYTICS_CONSENT_URL]: parsed.analytics.consentUrl,
      [ENV.ANALYTICS_RUNTIME_ID]: parsed.analytics.runtimeId,
    } : {}),
    ...(parsed.backupReporting
      ? {
          [ENV.BACKUP_REPORT_URL]: parsed.backupReporting.url,
          [ENV.BACKUP_RUNTIME_ID]: parsed.backupReporting.runtimeId,
          [ENV.BACKUP_PROVIDER_ID]: parsed.backupReporting.providerId,
        }
      : {}),
    ...(parsed.invitationMail
      ? {
          [ENV.INVITATION_MAIL_URL]: parsed.invitationMail.url,
          [ENV.INVITATION_MAIL_RUNTIME_ID]: parsed.invitationMail.runtimeId,
        }
      : {}),
    ...(parsed.shareBaseUrl && parsed.htmlShareBaseUrl
      ? {
          [ENV.SHARE_BASE_URL]: new URL(parsed.shareBaseUrl).origin,
          [ENV.HTML_SHARE_BASE_URL]: new URL(parsed.htmlShareBaseUrl).origin,
          ...(parsed.shareName ? { [ENV.SHARE_NAME]: parsed.shareName } : {}),
        }
      : {}),
    ...(parsed.storageLimitBytes
      ? { [ENV.STORAGE_LIMIT_BYTES]: String(parsed.storageLimitBytes) }
      : {}),
  }
}
export * from "./linked-access.ts"
export * from "./space-guests.ts"
export * from "./share-names.ts"
export * from "./listed-mark.ts"
export * from "./grok-email.ts"

/** The control-plane route a tenant calls to email one team invitation. */
export const INVITATION_EMAIL_PATH = "/runtime/invitations/email"

/**
 * What a tenant may say about an invitation it wants emailed. The control
 * plane builds the join link itself and renders only these plain fields, so a
 * tenant can never place its own links or markup in an email.
 */
export const InvitationEmailRequest = z
  .object({
    invitationId: z.string().min(1).max(200),
    email: z.string().email().max(254),
    inviterName: z.string().trim().min(1).max(100),
    worktableName: z.string().trim().min(1).max(100),
    spaceName: z.string().trim().min(1).max(200).optional(),
    expiresAt: z.number().int().positive(),
  })
  .strict()
export type InvitationEmailRequest = z.infer<typeof InvitationEmailRequest>

/**
 * `sent`: the provider accepted it. `limited`: a sending limit applies.
 * `not_allowed`: this environment does not email that recipient. `unavailable`:
 * email is not configured. `failed`: the provider refused or did not answer.
 */
export const InvitationEmailStatus = z.enum([
  "sent",
  "limited",
  "not_allowed",
  "unavailable",
  "failed",
])
export type InvitationEmailStatus = z.infer<typeof InvitationEmailStatus>
export const InvitationEmailResult = z
  .object({ status: InvitationEmailStatus })
  .strict()
export type InvitationEmailResult = z.infer<typeof InvitationEmailResult>

export * from "./public-share-policy.ts"

export {
  CloudBackupStatus,
  type BackupWorkerDiagnostics,
  type BackupWorkerInput,
  type BackupWorkerResult,
  type BackupWorkerMaintainResult,
  type VisitorCommentsCheckpoint,
} from "./backups.ts"

/** A derived Cloud directory snapshot. It never grants access to runtime content. */
export const TeamDirectorySnapshot = z
  .object({
    workspaceId: z.string().min(1).max(128),
    name: z.string().trim().min(1).max(4096).optional(),
    /** Sent only when the reader's credential asks for marks (`marks: true`). */
    ...LISTED_MARK_FIELDS,
    portableWorkspaceId: z.string().min(1).max(128),
    epoch: z.string().regex(/^[a-f0-9]{64}$/),
    revision: z.number().int().nonnegative(),
    capturedAt: z.number().int().nonnegative(),
    members: z
      .array(
        z
          .object({
            subject: z.string().min(1).max(128),
            memberId: z.string().min(1).max(128),
            actorId: z.string().min(1).max(128),
            /** `admin` only when the reader's credential asks (`admins: true`). */
            role: z.enum(["owner", "admin", "member"]),
          })
          .strict()
      )
      .max(10000),
  })
  .strict()
export type TeamDirectorySnapshot = z.infer<typeof TeamDirectorySnapshot>

/** Bound tenant-controlled bytes before either shared Cloud service decodes them. */
export async function readTeamDirectorySnapshot(
  response: Response
): Promise<TeamDirectorySnapshot> {
  if (!response.body) throw new Error("Team directory has no body")
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 4 * 1024 * 1024) {
        await reader.cancel()
        throw new Error("Team directory too large")
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return TeamDirectorySnapshot.parse(
    JSON.parse(new TextDecoder().decode(bytes))
  )
}
export { guestThreadPage } from "./thread-guest-page.ts"
