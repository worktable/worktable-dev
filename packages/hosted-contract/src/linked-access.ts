import { z } from "zod"
import { ShareCode, ShareName } from "./share-names.ts"
import { ANALYTICS_CLIENTS } from "@worktable/types/analytics"
import { LISTED_MARK_FIELDS } from "./listed-mark.ts"
import {
  SpaceGuestCall,
  SpaceGuestPerson,
  SpaceInviteToken,
  SpaceShareId,
} from "./space-guests.ts"

/** Separate from browser assertions and from the local owner's credentials. */
export const LINKED_ASSERTION_HEADER = "x-worktable-linked-assertion"
export const LINKED_ASSERTION_TYPE = "worktable-linked-request+jwt"
export const LINKED_ASSERTION_ISSUER = "worktable-cloud-linked-access"
export const LINKED_ASSERTION_TTL_SECONDS = 60
export const LINKED_REQUEST_MAX_BYTES = 8 * 1024 * 1024

/**
 * A linked Worktable's address in the account's directory, served at
 * `/api/mcp/w/<id>` like a hosted one. The prefix keeps it apart from hosted
 * ids, which never contain an underscore.
 */
export const LINKED_WORKTABLE_ID = /^wl_[a-f0-9]{32}$/
export const isLinkedWorktableId = (id: string): boolean =>
  LINKED_WORKTABLE_ID.test(id)
/** A new linked Worktable takes its first device's destination as its id. */
export const linkedWorktableIdFor = (destinationId: string): string =>
  `wl_${destinationId}`

export const LinkedEnrollment = z
  .object({
    controlHash: z.string().regex(/^[a-f0-9]{64}$/),
    workspaceEpoch: z.string().min(1).max(256),
    label: z.string().trim().min(1).max(80),
    /**
     * The folder's own id from its manifest. Relinking the same folder keeps
     * its directory entry and address. Devices released before it send none.
     */
    localWorkspaceId: z
      .string()
      .regex(/^ws_[A-Za-z0-9_-]{1,128}$/)
      .optional(),
    /** The folder's Worktable name, for the account's list of Worktables. */
    localWorkspaceName: z.string().trim().min(1).max(100).optional(),
  })
  .strict()

/** Chat apps a person can set up from a linked Worktable. */
export const APP_FAMILIES = ["chatgpt", "claude", "grok", "muse"] as const
export type AppFamily = (typeof APP_FAMILIES)[number]

/**
 * The families a list of apps names. A Worktable refuses a whole list naming
 * one it doesn't know, so an app added later goes as null, and the Worktable
 * reads which one it is from its name.
 */
const LISTED_FAMILIES = ["chatgpt", "claude", "grok"] as const
export type ListedFamily = (typeof LISTED_FAMILIES)[number]

/**
 * The chat app an OAuth client's name names, read as the Apps page reads it.
 * The same makers' coding agents (Codex, Claude Code, Muse Code) are not
 * those apps.
 */
export function appFamily(name: string): AppFamily | null {
  if (/codex|(?:claude|muse)[\s-]*code/i.test(name)) return null
  if (/chatgpt|openai/i.test(name)) return "chatgpt"
  if (/claude/i.test(name)) return "claude"
  if (/grok/i.test(name)) return "grok"
  if (/\bmuse\b/i.test(name)) return "muse"
  return null
}

/**
 * Where each app the person connected at the shared address works, as
 * Settings → Agents shows it in one Worktable. `here` marks the Worktable
 * asking: the one open on Cloud, or a linked device's own. A device asks
 * through its Link session with `{action: "apps", enrollment}`, and moves an
 * app to itself with `{action: "choose", enrollment, clientId}`; the browser
 * on Cloud uses `/api/app-choices` in its Worktable. Older Clouds answer 400
 * or 404, and Settings then shows the setup steps without them.
 */
export const AppChoice = z
  .object({
    clientId: z.string().min(1).max(512),
    name: z.string().max(200),
    family: z.enum(LISTED_FAMILIES).nullable(),
    /** Cloud's page that changes where this app works. */
    changeUrl: z.string().url().max(2048),
    /** Null until the person has a Worktable the app can work in. */
    worktable: z
      .object({
        id: z.string().min(1).max(200),
        name: z.string().max(200),
        /** The device a linked Worktable is on. */
        device: z.string().max(200).optional(),
        here: z.boolean(),
      })
      .nullable(),
  })
  .strip()
export type AppChoice = z.infer<typeof AppChoice>
/**
 * One of the person's agents, for a new Worktable's setup, when Cloud lets
 * agents work in several Worktables: where it works now, and whether here.
 * A Worktable asks with `/api/app-choices?agents=1` and adds some here by
 * posting `{add: [key, ...]}`; they join at Edit.
 */
export const SetupAgent = z
  .object({
    key: z.string().min(1).max(512),
    name: z.string().max(200),
    family: z.enum(LISTED_FAMILIES).nullable(),
    /** The computer a coding agent runs on. */
    machine: z.string().max(200).optional(),
    /** The other Worktables it works in, by name. */
    worktables: z.array(z.string().max(200)).max(200),
    here: z.boolean(),
  })
  .strip()
export type SetupAgent = z.infer<typeof SetupAgent>
export const AppChoices = z
  .object({
    apps: z.array(AppChoice).max(200),
    /** Cloud's Apps page, which lists every app and moves one anywhere. */
    appsUrl: z.string().url().max(2048),
    /** Asked for with `?agents=1`, from a Cloud with the agent router. */
    agents: z.array(SetupAgent).max(200).optional(),
  })
  .strip()
export type AppChoices = z.infer<typeof AppChoices>

/**
 * The person turned on Link from a chat app's setup steps in this linked
 * Worktable, so the app works in it: sent once per such action by the device
 * with its owner's Cloud session. Viewing the steps sends nothing. Cloud
 * versions without it answer 404.
 */
export const LOCAL_APP_INTENT_PATH = "/gateway/local/app-intent"
export const LocalAppIntent = z
  .object({ app: z.enum(APP_FAMILIES), enrollment: LinkedEnrollment })
  .strict()
export type LocalAppIntent = z.infer<typeof LocalAppIntent>

/**
 * The owner chose Add to Your Worktables for an agent connected straight to
 * this linked Worktable (agent-router preview): its next sign-in to Cloud
 * from the same app, within a day, is that agent. Sent by the device with its
 * owner's Cloud session. Cloud versions without it answer 404.
 */
export const LOCAL_AGENT_MOVE_PATH = "/gateway/local/agent-move"
export const LocalAgentMove = z
  .object({
    enrollment: LinkedEnrollment,
    /** Its connection id here, as the heartbeat reports it. */
    connectionId: z.string().min(1).max(128),
    platform: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
    /** The app's OAuth client, when it signed in here with one. */
    clientId: z.string().min(1).max(512).nullable(),
  })
  .strict()
export type LocalAgentMove = z.infer<typeof LocalAgentMove>

/**
 * Share requests a device serves beyond the original contract. Each request
 * that needs one goes only to a device whose current boot named it in its
 * heartbeat. Older devices name none and reject the newer claims outright,
 * so a request sent without checking fails closed.
 */
export const LINKED_CAPABILITIES = {
  /**
   * `POST /public/share/unlock`, `unlock` on share grants, and a frame ticket
   * in place of the link token on `/public/share/content`.
   */
  SHARE_TICKETS: "share-tickets",
  /** `POST /public/share/bridge`. */
  SHARE_BRIDGE: "share-bridge",
  /** Signed client digests and conditional revisions on share reads. */
  SHARE_READ_HINTS: "share-read-hints",
  /** `GET` and `POST /public/share/comments`, and `visitor` on share grants. */
  SHARE_COMMENTS: "share-comments",
  SHARE_THREADS: "share-threads",
  /** `GET` and `HEAD /public/share/card`, with a preview ticket. */
  SHARE_CARD: "share-card",
  SHARE_SHORT: "share-short",
  /** Signed continuation markers on visitor-comment reads. */
  SHARE_COMMENT_PAGES: "share-comment-pages",
  /**
   * File links in pieces: `POST /linked/file-links/upload` and
   * `GET /linked/file-links/download`, with `file-link` grants.
   */
  FILE_LINKS: "file-links",
  /** `headers` on MCP grants, so the device serves MCP 2026-07-28. */
  MCP_HEADERS: "mcp-headers",
  /**
   * `analytics` on MCP grants: the device reports the request's tool calls
   * and saves on its answer, and Cloud sends them.
   */
  ANALYTICS_REPORT: "analytics-report",
  /**
   * `POST` and `DELETE /linked/direct-agents` with `direct-agent` grants:
   * the owner changes or removes an agent connected straight to the device
   * from Cloud's agent list.
   */
  DIRECT_AGENTS: "direct-agents",
  /**
   * `replaces` on MCP grants: the agent's first request through Cloud after
   * Add to Your Worktables names the direct connection it takes over.
   */
  AGENT_MOVES: "agent-moves",
  /**
   * `replaces` on the heartbeat reply's members: an agent that signed in to
   * take over a direct connection here, before its first request lands it.
   */
  MEMBER_REPLACES: "member-replaces",
  /**
   * Spaces shared by link: `space-invite` and `space-guest` grants, and
   * `guest` on MCP grants.
   */
  SPACE_GUESTS: "space-guests",
} as const

/**
 * The MCP request headers a client sent that cross Link, by the name each
 * has in a grant. MCP 2026-07-28 requires them to match the body, so the
 * device can't serve that revision without them. No other client header
 * crosses: the device builds the rest itself.
 */
export const LINKED_MCP_HEADERS = {
  protocolVersion: "MCP-Protocol-Version",
  method: "Mcp-Method",
  name: "Mcp-Name",
} as const

/** A header value: visible ASCII, inner spaces allowed. */
const headerValue = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/)

export const LinkedMcpHeaders = z
  .object({
    protocolVersion: headerValue(64),
    method: headerValue(128),
    // A tool's name, a resource's address or a task's id.
    name: headerValue(2048),
  })
  .partial()
  .strict()
export type LinkedMcpHeaders = z.infer<typeof LinkedMcpHeaders>

/**
 * What a Worktable tells Cloud so its agent router can route to it: its
 * handle, name, kind, release and Spaces. A hosted Worktable posts it to
 * `/runtime/worktable-profile`; a linked one sends it in its heartbeat once
 * Cloud says it takes profiles. Spaces only route: what an agent sees still
 * comes from the Worktable's own answer to it.
 */
export const WorktableProfileReport = z
  .object({
    handle: z.string().regex(/^[0-9a-hjkmnp-tv-z]{8}$/),
    name: z.string().max(200),
    kind: z.enum(["personal", "team"]),
    version: z.string().min(1).max(64),
    spaces: z
      .array(z.object({ id: z.string().min(1).max(200), name: z.string().max(200) }).strict())
      .max(1000),
  })
  .strict()
export type WorktableProfileReport = z.infer<typeof WorktableProfileReport>

/** The most a heartbeat's profile may take; a device leaves out Spaces past it. */
export const LINKED_PROFILE_MAX_BYTES = 32 * 1024

/** A calendar day, `2026-12-13`. */
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

/**
 * One of the owner's agents connected straight to a linked Worktable, as it
 * reports them once Cloud keeps the one agent list (agent-router preview).
 * Cloud lists it beside the agents that reach the Worktable through Cloud.
 */
export const LinkedDirectAgent = z
  .object({
    /** Its connection id on the Worktable. */
    id: z.string().min(1).max(128),
    name: z.string().trim().min(1).max(100),
    platform: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
    machine: z.string().max(100).nullable(),
    access: z.enum(["edit", "read-reply", "read-only", "custom"]).nullable(),
    addedOn: day.nullable(),
    lastUsedOn: day.nullable(),
    /**
     * An OpenClaw or Hermes install, hashed, so Cloud shows one install
     * paired with several Worktables as one agent.
     */
    install: z.string().regex(/^[a-f0-9]{32}$/).optional(),
  })
  .strict()
export type LinkedDirectAgent = z.infer<typeof LinkedDirectAgent>

/** The most direct agents a heartbeat reports: the most recently used. */
export const LINKED_DIRECT_AGENTS_MAX = 50

/** Which list of members a Worktable holds; opaque to it. */
export const LinkedMembersRevision = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)

/**
 * An agent that reaches a linked Worktable through Cloud, as Cloud lists it
 * in a heartbeat's reply. The Worktable lists these in place of the apps it
 * has seen call it, so an agent shows before its first call and goes once
 * Cloud removes it.
 */
export const LinkedMember = z
  .object({
    /** Cloud's agent key; a call from it comes as this, or `<key>:w:<id>`. */
    key: z.string().min(1).max(512),
    name: z.string().trim().min(1).max(100),
    platform: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
    machine: z.string().max(100).nullable(),
    /** The owner's Worktables it works in, this one first. */
    worktables: z.array(z.string().max(100)).min(1).max(20),
    lastUsedAt: z.string().datetime().nullable(),
    /** Its page on Cloud, where it's managed for all of them. */
    url: z.string().url().max(2048),
    /**
     * The direct connection here it is taking over (Add to Your Worktables):
     * the Worktable lists the agent once, as this member. Only to a device
     * that reported `member-replaces`.
     */
    replaces: z.string().min(1).max(128).optional(),
  })
  .strict()
export type LinkedMember = z.infer<typeof LinkedMember>

export const LinkedHeartbeat = z
  .object({
    workspaceEpoch: z.string().min(1).max(256),
    bootSequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    bootNonce: z.string().min(1).max(256),
    port: z.number().int().min(1024).max(65535),
    connected: z.boolean(),
    /**
     * Names from LINKED_CAPABILITIES. Names Cloud doesn't know yet are
     * accepted and ignored, so a device can be newer than the gateway.
     */
    capabilities: z
      .array(z.string().regex(/^[a-z][a-z0-9-]{0,63}$/))
      .max(32)
      .optional(),
    /**
     * Where the owner opens this Worktable on its device: the Workspace URL
     * from Settings, else the local address. Cloud links to it; it is never
     * a route into the Worktable.
     */
    openUrl: z
      .string()
      .max(2048)
      .url()
      .refine((value) => /^https?:\/\//.test(value))
      .optional(),
    /**
     * How this Worktable looks in lists, sent once Cloud says it takes marks
     * and again only when it changes. Absent means unchanged.
     */
    mark: z
      .object({
        name: z.string().trim().min(1).max(100).optional().catch(undefined),
        ...LISTED_MARK_FIELDS,
      })
      .strict()
      .optional()
      .catch(undefined),
    /**
     * Sent once Cloud says it takes profiles, and again only when it
     * changes. Absent means unchanged.
     */
    profile: WorktableProfileReport.optional().catch(undefined),
    /**
     * The owner's direct agents, sent once Cloud says it takes them and
     * again only when they change. Absent means unchanged.
     */
    directAgents: z
      .array(LinkedDirectAgent)
      .max(LINKED_DIRECT_AGENTS_MAX)
      .optional()
      .catch(undefined),
    /**
     * The members list the Worktable holds, sent once Cloud says it takes
     * direct agents; the reply carries the list only when Cloud's differs.
     */
    membersRevision: LinkedMembersRevision.optional().catch(undefined),
  })
  .strict()

const LinkedHostReplyBase = z.object({
  state: z.enum([
    "pending",
    "linked",
    "locked",
    "paused",
    "revoked",
    "superseded",
  ]),
  paused: z.boolean().optional(),
  installationId: z.string().optional(),
  destinationId: z
    .string()
    .regex(/^[a-f0-9]{32}$/)
    .optional(),
  /** Absent from Cloud versions before the directory; use `/d/` then. */
  worktableId: z.string().regex(LINKED_WORKTABLE_ID).optional(),
  ownerSubject: z.string().optional(),
  generation: z.number().int().positive().optional(),
  signingKey: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  tunnelToken: z.string().optional(),
  ready: z.boolean().default(false),
  publicOrigin: z.string().url(),
  /** Cloud takes a heartbeat's `mark`. */
  marks: z.boolean().optional(),
  /** Cloud saved the `mark` this heartbeat carried. */
  markSaved: z.boolean().optional(),
  /** Cloud takes a heartbeat's `profile`. */
  profiles: z.boolean().optional(),
  /** Cloud saved the `profile` this heartbeat carried. */
  profileSaved: z.boolean().optional(),
  shareName: ShareName.optional().catch(undefined),
  /**
   * Cloud keeps the one agent list for this Worktable's owner: it takes a
   * heartbeat's `directAgents` and `membersRevision`.
   */
  directAgents: z.boolean().optional(),
  /** Cloud saved the `directAgents` this heartbeat carried. */
  directAgentsSaved: z.boolean().optional(),
  /** Cloud's members list, by revision; `members` comes when it differs. */
  membersRevision: LinkedMembersRevision.optional().catch(undefined),
  members: z.array(LinkedMember).max(200).optional().catch(undefined),
  /** Cloud serves Spaces this Worktable's owner shares by link. */
  spaceGuests: z.boolean().optional(),
  /** Guests who left a shared Space while this Worktable was away. */
  spaceGuestsLeft: z
    .array(z.object({ share: SpaceShareId, subject: SpaceGuestPerson.shape.subject }))
    .max(100)
    .optional()
    .catch(undefined),
})
/** MCP-only deployments need no public document-sharing origins. */
export const LinkedHostReply = z.union([
  LinkedHostReplyBase.extend({
    sharingEnabled: z.literal(false).default(false),
  }),
  LinkedHostReplyBase.extend({
    sharingEnabled: z.literal(true),
    shareOrigin: z.string().url(),
    htmlShareOrigin: z.string().url(),
  }),
])

const identifier = z.string().min(1).max(256)

/** A link's token: 32 random bytes, base64url. */
export const ShareLinkToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/)

/**
 * A short-lived ticket a Worktable mints for one of its links and alone
 * verifies: a password link's unlock ticket, or the frame ticket that stands
 * in for the link token in an HTML link's frame URL. Otherwise opaque, it is
 * dot-separated base64url parts, so it is never mistaken for a link token and
 * is safe in a header, a cookie and a URL path segment.
 */
export const ShareTicket = z
  .string()
  .min(16)
  .max(256)
  .regex(/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$/)

const visitorDigest = z.string().regex(/^[a-f0-9]{32,64}$/)

/** Opaque to the gateway; only the Worktable interprets its comment cursor. */
export const ShareCommentCursor = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[A-Za-z0-9_-]+$/)

/**
 * What the gateway learned about a visitor commenting through a link. It is
 * the only party that sees the visitor's address or raw key; a Worktable
 * receives keyed digests of them.
 */
export const ShareVisitor = z
  .object({
    /** The gateway checked this visitor is a person, for this link. */
    verified: z.boolean(),
    /** Digest of the link and the visitor's own random key. */
    key: visitorDigest,
    /** Digest of the visitor's address and the day, for per-client limits. */
    client: visitorDigest.optional(),
  })
  .strict()
export type ShareVisitor = z.infer<typeof ShareVisitor>

/** A file link's token: 32 random bytes, base64url. */
export const FileLinkToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/)

/** The most a file link uploads, as the device allows: 64 MiB. */
export const LINKED_FILE_LINK_MAX_BYTES = 64 * 1024 * 1024

/**
 * A file link's bytes cross the relay in pieces of at most
 * LINKED_REQUEST_MAX_BYTES, each its own signed request. An upload piece
 * says where it starts and the file's whole size; a download piece asks
 * from where, and the device answers with up to one piece and the size.
 * A download streams from the device, so it may start anywhere in a file
 * of any size; an upload is held whole and stays within the limit.
 */
const FileLinkOffset = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const FileLinkUploadSize = z.number().int().min(0).max(LINKED_FILE_LINK_MAX_BYTES)

/**
 * The whole file's size, on every download piece. Each piece's ETag names
 * the file's content; a piece whose ETag differs from the first's ends the
 * download.
 */
export const LINKED_FILE_SIZE_HEADER = "x-worktable-file-size"

export const LinkedDestinationBinding = z
  .object({
    installationId: identifier,
    destinationId: identifier,
    ownerSubject: identifier,
    workspaceEpoch: identifier,
    generation: z.number().int().positive(),
    bootNonce: identifier,
  })
  .strict()
export type LinkedDestinationBinding = z.infer<typeof LinkedDestinationBinding>

/**
 * The consented account's analytics grant for an agent's MCP request, as the
 * gateway issues it. The device reports what the request did and sends
 * nothing itself.
 */
export const LinkedAnalyticsGrant = z
  .object({
    distinctId: z.string().min(1).max(512),
    consentSubject: identifier,
    actorType: z.literal("agent"),
    expiresAt: z.number().int().positive(),
    surface: z.literal("mcp"),
    trafficType: z.enum(["internal", "verification"]).optional(),
    client: z.enum(ANALYTICS_CLIENTS).optional(),
    sender: z.literal("gateway"),
  })
  .strict()
export type LinkedAnalyticsGrant = z.infer<typeof LinkedAnalyticsGrant>

export const LinkedRequestGrant = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("health") }).strict(),
  z
    .object({
      kind: z.literal("mcp"),
      principalId: identifier,
      displayName: z.string().min(1).max(256),
      credentialIssuedAt: z.number().int().positive().optional(),
      scopes: z.array(z.string().min(1).max(128)).max(128),
      /** Only to a device whose current boot reported `mcp-headers`. */
      headers: LinkedMcpHeaders.optional(),
      /** Only to a device whose current boot reported `analytics-report`. */
      analytics: LinkedAnalyticsGrant.optional(),
      /**
       * Only to a device whose current boot reported `agent-moves`: the
       * direct connection this agent takes over, from Add to Your Worktables.
       */
      replaces: z.string().min(1).max(128).optional(),
      /**
       * Only to a device whose current boot reported `space-guests`: the call
       * is a guest's, not the owner's, and reaches one shared Space.
       */
      guest: SpaceGuestCall.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("space-invite"),
      token: SpaceInviteToken,
      /** Who is signed in, when anyone is. */
      person: SpaceGuestPerson.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("space-guest"),
      share: SpaceShareId,
      person: SpaceGuestPerson,
    })
    .strict(),
  z
    .object({
      kind: z.literal("share"),
      /** The link token, or on a frame request the frame ticket. */
      capability: z.union([ShareLinkToken, ShareTicket]),
      /** A password link's unlock ticket. */
      unlock: ShareTicket.optional(),
      clientAddress: z
        .string()
        .regex(/^[a-f0-9]{32}$/)
        .optional(),
      contentRevision: z
        .string()
        .regex(/^[A-Za-z0-9_-]{43}$/)
        .optional(),
      visitor: ShareVisitor.optional(),
      /** Only on a comment GET/HEAD, with a pagination-capable current boot. */
      commentCursor: ShareCommentCursor.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("share-code"),
      code: ShareCode,
    })
    .strict(),
  z
    .object({
      kind: z.literal("direct-agent"),
      /** Its connection id on the device, as the heartbeat reported it. */
      id: z.string().min(1).max(128),
      /** On a `POST`, the access the owner chose; a `DELETE` removes it. */
      access: z.enum(["edit", "read-reply", "read-only"]).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("file-link"),
      capability: FileLinkToken,
      offset: FileLinkOffset,
      /** On an upload piece, the whole file's size. */
      total: FileLinkUploadSize.optional(),
    })
    .strict(),
])
export type LinkedRequestGrant = z.infer<typeof LinkedRequestGrant>

export const LinkedRequestClaims = z
  .object({
    binding: LinkedDestinationBinding,
    grant: LinkedRequestGrant,
    method: z.enum(["GET", "HEAD", "POST", "DELETE"]),
    path: z.enum([
      "/api/mcp",
      "/public/share",
      "/public/share/content",
      "/public/share/unlock",
      "/public/share/bridge",
      "/public/share/thread",
      "/public/share/comments",
      "/public/share/card",
      "/public/share/short",
      "/linked/health",
      "/linked/file-links/upload",
      "/linked/file-links/download",
      "/linked/direct-agents",
      "/linked/space-invites",
      "/linked/space-guests",
    ]),
    bodyDigest: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict()
export type LinkedRequestClaims = z.infer<typeof LinkedRequestClaims>
