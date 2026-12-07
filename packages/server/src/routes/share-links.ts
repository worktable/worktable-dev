import {
  CreateShareLinkInputSchema,
  LinkGrantSchema,
  ShareLinkKindSchema,
  ShareLinkLevelSchema,
  ShareTargetSchema,
  UpdateShareLinkInputSchema,
  type CreatedShareLink,
  type DocumentShareLinks,
  type ShareLink,
  type ShareLinksPage,
  type SharerPolicy,
  type SharingPolicy,
  type ShareTarget,
  type LinkGrant,
} from "@worktable/types"
import { Hono, type Context } from "hono"
import { z } from "zod"
import {
  hashSharePassword,
  SharePasswordBusy,
} from "../share-link-credentials.ts"
import {
  visitorCommentNamespace,
  visitorNamespaceStillCurrent,
  notifyVisitorComments,
  commentPausesForLinks,
} from "../visitor-comment-access.ts"
import { pauseVisitorComments } from "../visitor-comment-store.ts"
import {
  prepareShareLinkAccess,
  toolReadCollections,
} from "../link-sharing-access.ts"
import {
  linkDocumentGeneration,
  linkSpaceSchemaGeneration,
} from "../link-schema-generation.ts"
import { readSharingPolicy } from "../share-links-store.ts"
import {
  shareViewsReported,
  shareViewSummaries,
  type ShareViewSummary,
} from "../share-views.ts"
import { countsViews } from "./public-share-views.ts"
import { readLinkGrantSchemas, validateLinkGrant } from "../link-grant.ts"
import { mapWithConcurrency } from "../bounded-concurrency.ts"
import { getWorkspaceCollaborationEpoch } from "../collaboration-epoch.ts"
import { publicShareKind } from "../document-page-service.ts"
import {
  readDocumentIdentities,
  useResolvedDocumentHandle,
} from "../document-query.ts"
import { getDocumentSharingConfig } from "../linked-sharing.ts"
import {
  createShareLink,
  getShareLink,
  listDocumentShareLinks,
  listShareLinks,
  readShareLinkTokens,
  shortCodeForShareToken,
  revokeShareLink,
  ShareLinksStoreError,
  updateShareLink,
  type StoredShareLink,
} from "../share-links-store.ts"
import {
  authorizeShareAction,
  currentSharingPolicy,
  effectiveExpiresAt,
  expiryAllowed,
  linkBlockedBy,
  sharerOf,
  type ShareDecision,
} from "../share-policy.ts"
import { ShareArtifactInput } from "../shared-artifact.ts"
import { completeHelpEvidence, setupKeyForIdentity } from "../personal-setup.ts"
import { getSpaceArchiveInfo, listSpaces, readSpace } from "../store.ts"
import { teamsEnabled } from "../team-database.ts"
import { canAccessSpace } from "../team-policy.ts"
import type { TokenIdentity } from "../token-store.ts"

// Share links. Mounted inside the shares router, which admits only people:
// the Worktable owner, or in Teams a member.

export const shareLinksRouter = new Hono()

const PAGE_SIZE = 100
const SPACE_READS_AT_ONCE = 4

shareLinksRouter.onError((error, c) => {
  if (error instanceof SharePasswordBusy) {
    c.header("Retry-After", "1")
    return c.json({ error: "Try again shortly", code: "BUSY" }, 503)
  }
  // A store from a later version stays closed to this one.
  if (error instanceof ShareLinksStoreError) {
    return c.json(
      { error: "Share links are unavailable", code: error.code },
      503
    )
  }
  throw error
})

type Place = { path: string; title: string } | null

function iso(time: number | null): string | null {
  return time === null ? null : new Date(time).toISOString()
}

type SharingConfig = NonNullable<ReturnType<typeof getDocumentSharingConfig>>

/**
 * A page's name as words for its short address: plain letters and digits
 * joined by hyphens, at most 40 characters. Empty when nothing is left, such
 * as for a name in a script with no Latin letters. The gateway ignores the
 * words, so they never have to match the page's current name.
 */
export function shareLinkWords(title: string): string {
  const words = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  let out = ""
  for (const word of words) {
    const next = out ? `${out}-${word}` : word
    if (next.length > 40) break
    out = next
  }
  return out || (words[0]?.slice(0, 40) ?? "")
}

function shareUrl(
  config: SharingConfig,
  token: string,
  short: boolean,
  /** The page's name, when the link carries it. */
  title?: string | null
): string {
  if (short && config.shareName) {
    const words = title ? shareLinkWords(title) : ""
    const code = shortCodeForShareToken(token)
    return `${config.shareOrigin}/${config.shareName}/${words ? `${words}-${code}` : code}`
  }
  return `${config.shareOrigin}/s/${encodeURIComponent(config.workspaceId)}/${token}`
}

/**
 * The URLs of the links the reader may manage, in one read. Nobody else is
 * given one, and a revoked link has none.
 */
function manageableUrls(
  links: ReadonlyArray<{
    link: StoredShareLink
    canManage: boolean
    title?: string | null
  }>
): Map<string, string> {
  const config = getDocumentSharingConfig()
  const manageable = new Map(
    links
      .filter(({ link, canManage }) => canManage && link.revokedAt === null)
      .map(({ link, title }) => [
        link.id,
        { link, title: link.pageNameInLink ? title : null },
      ])
  )
  const ids = [...manageable.keys()]
  if (!config || ids.length === 0) return new Map()
  return new Map(
    [...readShareLinkTokens(ids)].map(([id, token]) => [
      id,
      shareUrl(
        config,
        token,
        manageable.get(id)?.link.hasShortCode === true,
        manageable.get(id)?.title
      ),
    ])
  )
}

function publicLink(
  link: StoredShareLink,
  place: Place,
  canManage: boolean,
  policy: SharingPolicy,
  now = Date.now(),
  autoPaused = false,
  url?: string,
  views?: ShareViewSummary | null
): ShareLink {
  const level = ShareLinkLevelSchema.safeParse(link.level)
  const blockedBy =
    link.revokedAt === null ? linkBlockedBy(link, policy, now) : null
  const status: ShareLink["status"] =
    link.revokedAt !== null
      ? "revoked"
      : link.expiresAt !== null && link.expiresAt <= now
        ? "expired"
        : blockedBy
          ? "blocked"
          : "active"
  return {
    id: link.id,
    spaceId: link.spaceId,
    documentId: link.documentId,
    kind: ShareLinkKindSchema.catch("doc").parse(link.kind),
    path: place?.path ?? null,
    title: place?.title ?? null,
    label: link.label,
    level: level.success ? level.data : "view",
    createdBy: { id: link.createdById, name: link.createdByName },
    createdAt: iso(link.createdAt)!,
    expiresAt: iso(effectiveExpiresAt(link, policy)),
    hasPassword: link.hasPassword,
    ...(link.grant ? { grant: link.grant } : {}),
    lastUsedAt: iso(link.lastUsedAt),
    ...(views !== undefined
      ? {
          views: {
            count: views?.views ?? 0,
            people: views?.people ?? 0,
            lastViewAt: iso(views?.lastViewAt ?? null),
            returning: views?.returning ?? 0,
            latest: views?.latest ?? null,
          },
        }
      : {}),
    status,
    ...(status === "blocked" && blockedBy ? { blockedBy } : {}),
    tokenHint: link.tokenHint,
    ...(canManage && url ? { url } : {}),
    canManage,
    previewImage: link.previewImage,
    pageNameInLink: link.pageNameInLink,
    comments: { ...link.comments, autoPaused },
  }
}

/**
 * Each link's views, for links that count them, in one read. A counting link
 * with no views yet maps to null; links that don't count views are absent.
 */
function viewsOf(
  links: readonly StoredShareLink[]
): Map<string, ShareViewSummary | null> {
  // Until a gateway that reports views is in front, links keep Last opened.
  const counting = shareViewsReported() ? links.filter(countsViews) : []
  const summaries = shareViewSummaries(counting.map((link) => link.id))
  return new Map(
    counting.map((link) => [link.id, summaries.get(link.id) ?? null])
  )
}

/** Where each link's document is now, one snapshot read per Space. */
async function placesOf(
  links: readonly StoredShareLink[]
): Promise<Map<string, Place>> {
  const places = new Map<string, Place>()
  // Through each Space's read-model snapshot, as Recent and search rows are:
  // a current snapshot costs no file reads, and a Space read cold publishes
  // its snapshot for the next reader. A few Spaces at a time.
  await mapWithConcurrency(
    [...new Set(links.map((link) => link.spaceId))],
    SPACE_READS_AT_ONCE,
    async (spaceId) => {
      let current: ReadonlyMap<string, { path: string; title: string }>
      try {
        current = (await readDocumentIdentities(spaceId)).identities.current
      } catch {
        current = new Map()
      }
      for (const link of links) {
        if (link.spaceId === spaceId) {
          places.set(link.id, current.get(link.documentId) ?? null)
        }
      }
    }
  )
  return places
}

/** The owner policy as it limits the share dialog. */
function sharerPolicy(policy: SharingPolicy): SharerPolicy {
  return {
    requirePassword: policy.requirePassword,
    maxExpiryDays: policy.maxExpiryDays,
    levels: policy.levels,
    liveLinks: policy.liveLinks,
    records: policy.records,
    recordsDefaultExpiryDays: policy.recordsDefaultExpiryDays,
    allowComments: policy.allowComments,
  }
}

type Denied = Exclude<ShareDecision, { allowed: true }>

const DENIED: Record<Denied["code"], string> = {
  FORBIDDEN: "Forbidden",
  LEVEL_NOT_AVAILABLE: "Links can't have that access here",
  SHARING_PAUSED: "Links are paused for this Worktable",
  SPACE_NOT_ALLOWED: "Links aren't allowed in this Space",
}

function denied(c: Context, decision: Denied) {
  return c.json(
    { error: DENIED[decision.code], code: decision.code },
    decision.status
  )
}

/** A new expiry past the owner policy's longest one. */
function expiryTooLong(c: Context, policy: SharingPolicy) {
  return c.json(
    {
      error: `Links here expire within ${policy.maxExpiryDays} days`,
      code: "EXPIRY_TOO_LONG",
    },
    400
  )
}

function invalid(c: Context, message: string, code = "VALIDATION_ERROR") {
  return c.json({ error: message, code }, 400)
}

function notFound(c: Context) {
  return c.json({ error: "Not found", code: "NOT_FOUND" }, 404)
}

/** An expiry in the future, in ms, or an error message. */
function expiryOf(value: string | null | undefined): number | null | string {
  if (value === null || value === undefined) return null
  const at = Date.parse(value)
  return at > Date.now() ? at : "A link must expire in the future"
}

/** The document paths a link may name, for each kind. */
function safeTarget(target: ShareTarget): boolean {
  return ShareArtifactInput.safeParse({
    kind: target.kind,
    spaceId: target.spaceId,
    artifactKey: target.path,
  }).success
}

function identityOf(c: Context): TokenIdentity | undefined {
  return c.get("identity")
}

shareLinksRouter.get("/", async (c) => {
  const target = ShareTargetSchema.safeParse({
    kind: c.req.query("kind"),
    spaceId: c.req.query("spaceId"),
    path: c.req.query("path"),
  })
  if (!target.success) return invalid(c, target.error.message)
  if (!safeTarget(target.data)) return invalid(c, "Invalid document path")
  const { spaceId, path, kind } = target.data
  const identity = identityOf(c)
  const read = authorizeShareAction(identity, "read", spaceId)
  if (!read.allowed) return denied(c, read)

  const resolution = await useResolvedDocumentHandle(
    { spaceId, path, snapshot: true },
    async (handle) => ({
      documentId: handle.documentId,
      place: { path: handle.document.path, title: handle.document.title },
      shareable: (await publicShareKind(handle)) === kind,
    })
  )
  if (!("documentId" in resolution)) return notFound(c)
  const { data: space } = await readSpace(spaceId)
  const links = listDocumentShareLinks(spaceId, resolution.documentId)
  const pauses = await commentPausesForLinks(links)
  const stillRead = authorizeShareAction(identity, "read", spaceId)
  if (!stillRead.allowed) return denied(c, stillRead)
  const policy = currentSharingPolicy()
  const create = authorizeShareAction(identity, "create", spaceId, { policy })
  const canCreate =
    create.allowed &&
    resolution.shareable &&
    Boolean(space && !getSpaceArchiveInfo(space))
  const now = Date.now()
  const managed = links.map((link) => ({
    link,
    title: resolution.place.title,
    canManage: authorizeShareAction(identity, "manage", spaceId, {
      policy,
      creatorId: link.createdById,
    }).allowed,
  }))
  const urls = manageableUrls(managed)
  const views = viewsOf(links)
  const { collections: toolReads, any: toolReadsAny } =
    kind === "html" && resolution.shareable
      ? await toolReadCollections(spaceId, path).catch(() => ({
          collections: [],
          any: false,
        }))
      : { collections: [], any: false }
  const body: DocumentShareLinks = {
    links: managed.map(({ link, canManage }) =>
      publicLink(
        link,
        resolution.place,
        canManage,
        policy,
        now,
        pauses.get(link.id) === "spike",
        urls.get(link.id),
        views.get(link.id)
      )
    ),
    canCreate,
    ...(!create.allowed && create.blockedBy
      ? { createBlockedBy: create.blockedBy }
      : {}),
    policy: sharerPolicy(policy),
    ...(toolReads.length ? { toolReads } : {}),
    ...(toolReadsAny ? { toolReadsAny: true as const } : {}),
  }
  return c.json(body)
})

async function checkGrant(
  c: Context,
  grant: LinkGrant,
  spaceId: string,
  kind: string,
  policy: SharingPolicy
): Promise<Response | null> {
  if (!policy.liveLinks || kind !== "html")
    return invalid(c, "Live links aren't allowed here", "LIVE_NOT_AVAILABLE")
  if (Buffer.byteLength(JSON.stringify(grant)) > 256 * 1024)
    return invalid(c, "The link's access is too large", "LINK_GRANT_INVALID")
  const issues = validateLinkGrant(
    grant,
    await readLinkGrantSchemas(spaceId, grant)
  )
  return issues.length
    ? c.json(
        {
          error: "This access doesn't fit the collections it names",
          code: "LINK_GRANT_INVALID",
          issues,
        },
        400
      )
    : null
}

function grantGeneration(spaceId: string, path: string) {
  const document = linkDocumentGeneration(spaceId, path)
  const schema = linkSpaceSchemaGeneration(spaceId)
  return () => document === linkDocumentGeneration(spaceId, path) &&
    schema === linkSpaceSchemaGeneration(spaceId)
}

function accessChanged(c: Context): Response {
  return c.json({
    error: "The tool or sharing settings changed. Check its access again.",
    code: "LINK_PREVIEW_CHANGED",
  }, 503)
}

const LinkIdSchema = z.string().regex(/^lnk_[A-Za-z0-9_-]{22}$/)

const AccessInput = z.strictObject({
  target: ShareTargetSchema,
  linkId: LinkIdSchema.optional(),
  grant: LinkGrantSchema.optional(),
  observe: z.boolean().default(false),
})

shareLinksRouter.post("/access", async (c) => {
  const body: unknown = await c.req.json().catch(() => null)
  if (Buffer.byteLength(JSON.stringify(body)) > 256 * 1024)
    return invalid(c, "This access is too large")
  const parsed = AccessInput.safeParse(body)
  if (!parsed.success) return invalid(c, parsed.error.message)
  const { target, grant, observe, linkId } = parsed.data
  if (target.kind !== "html" || !safeTarget(target)) return notFound(c)
  const identity = identityOf(c)
  const revision = readSharingPolicy().revision
  const policy = currentSharingPolicy()
  const link = linkId ? getShareLink(linkId) : null
  if (
    linkId &&
    (!link ||
      link.revokedAt !== null ||
      link.kind !== "html" ||
      link.spaceId !== target.spaceId)
  )
    return notFound(c)
  const action = link ? "manage" : "create"
  const decision = authorizeShareAction(identity, action, target.spaceId, {
    policy,
    ...(link ? { creatorId: link.createdById } : {}),
  })
  if (!decision.allowed) return denied(c, decision)
  const source = linkDocumentGeneration(target.spaceId, target.path)
  const schema = linkSpaceSchemaGeneration(target.spaceId)
  if (
    link &&
    (await useResolvedDocumentHandle(
      { spaceId: target.spaceId, path: target.path, snapshot: true },
      async (handle) =>
        handle.documentId === link.documentId &&
        (await publicShareKind(handle)) === "html"
    )) !== true
  )
    return notFound(c)
  if (!policy.liveLinks)
    return invalid(c, "Live links aren't allowed here", "LIVE_NOT_AVAILABLE")
  const access = await prepareShareLinkAccess({
    ...target,
    grant,
    observe,
    policy,
    scopes: identity?.scopes ?? [],
    signal: c.req.raw.signal,
  })
  if (!access) return notFound(c)
  const currentLink = linkId ? getShareLink(linkId) : null
  if (
    link &&
    (!currentLink ||
      currentLink.revokedAt !== null ||
      currentLink.spaceId !== link.spaceId ||
      currentLink.documentId !== link.documentId ||
      currentLink.kind !== link.kind)
  )
    return notFound(c)
  const latest = currentSharingPolicy()
  const allowed = authorizeShareAction(identity, action, target.spaceId, {
    policy: latest,
    ...(currentLink ? { creatorId: currentLink.createdById } : {}),
  })
  if (!allowed.allowed) return denied(c, allowed)
  if (!latest.liveLinks) return notFound(c)
  if (
    readSharingPolicy().revision !== revision ||
    linkDocumentGeneration(target.spaceId, target.path) !== source ||
    linkSpaceSchemaGeneration(target.spaceId) !== schema
  )
    return accessChanged(c)
  c.header("Cache-Control", "no-store")
  return c.json(access)
})

shareLinksRouter.post("/", async (c) => {
  const input = CreateShareLinkInputSchema.safeParse(
    await c.req.json().catch(() => null)
  )
  if (!input.success) return invalid(c, input.error.message)
  const { target, label, level, comments } = input.data
  const grant = input.data.grant ?? null
  const grantCurrent = grant ? grantGeneration(target.spaceId, target.path) : null
  if (!safeTarget(target)) return invalid(c, "Invalid document path")
  const identity = identityOf(c)
  const policy = currentSharingPolicy()
  const decision = authorizeShareAction(identity, "create", target.spaceId, {
    level,
    policy,
  })
  if (!decision.allowed) return denied(c, decision)
  if (grant) {
    const problem = await checkGrant(
      c,
      grant,
      target.spaceId,
      target.kind,
      policy
    )
    if (problem) return problem
  }
  const expiryDays =
    policy.recordsDefaultExpiryDays === null
      ? policy.maxExpiryDays
      : Math.min(
          policy.recordsDefaultExpiryDays,
          policy.maxExpiryDays ?? Infinity
        )
  const defaultExpiry =
    grant &&
    Object.keys(grant.collections).length &&
    input.data.expiresAt === undefined &&
    expiryDays !== null
      ? new Date(Date.now() + expiryDays * 86_400_000).toISOString()
      : input.data.expiresAt
  const expiresAt = expiryOf(defaultExpiry)
  if (typeof expiresAt === "string") return invalid(c, expiresAt)
  if (!expiryAllowed(expiresAt, policy)) return expiryTooLong(c, policy)
  const { data: space } = await readSpace(target.spaceId)
  if (!space || getSpaceArchiveInfo(space)) return notFound(c)

  if (policy.requirePassword && !input.data.password)
    return invalid(c, "A password is required", "PASSWORD_REQUIRED")
  const passwordHash =
    input.data.password === undefined
      ? undefined
      : await hashSharePassword(input.data.password)
  const workspaceEpoch = await getWorkspaceCollaborationEpoch()
  // The id is made durable first, as comments do, so the link follows the
  // document through renames and moves. Creating under the document's path
  // lock orders it against an archive or delete of the same document.
  const created = await useResolvedDocumentHandle(
    { spaceId: target.spaceId, path: target.path, materializeIdentity: true },
    async (handle) => {
      if ((await publicShareKind(handle)) !== target.kind) return null
      // Sharing can stop while this request waits, as when Link disconnects;
      // a link nobody can be given is never made.
      const config = getDocumentSharingConfig()
      if (!config) return null
      // Policy and membership may change during document resolution. Nothing
      // asynchronous separates this final authorization from the insert.
      const latestPolicy = currentSharingPolicy()
      if (grant && !latestPolicy.liveLinks)
        return { grantDenied: true }
      if (latestPolicy.requirePassword && !passwordHash)
        return { passwordDenied: true }
      const latestDecision = authorizeShareAction(
        identity,
        "create",
        target.spaceId,
        {
          level,
          policy: latestPolicy,
        }
      )
      if (!latestDecision.allowed) return { denied: latestDecision }
      if (!expiryAllowed(expiresAt, latestPolicy))
        return { expiryPolicy: latestPolicy }
      if (grantCurrent && !grantCurrent()) return { grantChanged: true }
      return {
        config,
        ...createShareLink({
          workspaceEpoch,
          issueShortCode: Boolean(config.shareName),
          spaceId: target.spaceId,
          documentId: handle.documentId,
          kind: target.kind,
          label,
          level: level as "view" | "comment",
          createdBy: sharerOf(identity!),
          expiresAt,
          comments,
          ...(input.data.previewImage !== undefined
            ? { previewImage: input.data.previewImage }
            : {}),
          ...(passwordHash ? { passwordHash } : {}),
          ...(grant ? { grant } : {}),
        }),
        place: { path: handle.document.path, title: handle.document.title },
      }
    }
  )
  if (created && "grantChanged" in created) return accessChanged(c)
  if (created && "grantDenied" in created)
    return invalid(c, "Live links aren't allowed here", "LIVE_NOT_AVAILABLE")
  if (created && "passwordDenied" in created)
    return invalid(c, "A password is required", "PASSWORD_REQUIRED")
  if (created && "denied" in created && created.denied)
    return denied(c, created.denied)
  if (created && "expiryPolicy" in created && created.expiryPolicy)
    return expiryTooLong(c, created.expiryPolicy)
  if (!created || !("token" in created)) return notFound(c)
  // Archiving or removing a Space changes it before revoking its links, so a
  // link made while that ran is caught here.
  const { data: after } = await readSpace(target.spaceId)
  if (!after || getSpaceArchiveInfo(after)) {
    revokeShareLink(
      created.link.id,
      "system",
      after ? "space-archived" : "space-removed"
    )
    return notFound(c)
  }
  const url = shareUrl(created.config, created.token, created.link.hasShortCode)
  const body: CreatedShareLink = {
    link: publicLink(
      created.link,
      created.place,
      true,
      currentSharingPolicy(),
      Date.now(),
      false,
      url,
      viewsOf([created.link]).get(created.link.id)
    ),
    url,
  }
  if (created.link.level === "comment")
    notifyVisitorComments(
      created.link.spaceId,
      created.link.documentId,
      created.link.id
    )
  // The person's first link finishes Try Next's Share a Link.
  void completeHelpEvidence(setupKeyForIdentity(identity), "link-made", {
    spaceId: target.spaceId,
    path: created.place.path,
  })
  return c.json(body, 201)
})

function linkFor(c: Context): StoredShareLink | null {
  const id = LinkIdSchema.safeParse(c.req.param("linkId"))
  return id.success ? getShareLink(id.data) : null
}

shareLinksRouter.patch("/:linkId", async (c) => {
  const input = UpdateShareLinkInputSchema.safeParse(
    await c.req.json().catch(() => null)
  )
  if (!input.success) return invalid(c, input.error.message)
  const link = linkFor(c)
  if (!link) return notFound(c)
  const identity = identityOf(c)
  const policy = currentSharingPolicy()
  const decision = authorizeShareAction(identity, "manage", link.spaceId, {
    ...(input.data.level ? { level: input.data.level } : {}),
    creatorId: link.createdById,
    policy,
  })
  if (!decision.allowed) return denied(c, decision)
  if (link.revokedAt !== null) {
    return c.json({ error: "This link was revoked", code: "LINK_REVOKED" }, 409)
  }
  const expiresAt =
    input.data.expiresAt === undefined
      ? undefined
      : expiryOf(input.data.expiresAt)
  if (typeof expiresAt === "string") return invalid(c, expiresAt)
  if (expiresAt !== undefined && !expiryAllowed(expiresAt, policy)) {
    return expiryTooLong(c, policy)
  }
  let grantCurrent: (() => boolean) | undefined
  if (input.data.grant) {
    const path = (await readDocumentIdentities(link.spaceId)).identities.current.get(link.documentId)?.path
    if (path === undefined) return notFound(c)
    grantCurrent = grantGeneration(link.spaceId, path)
    const problem = await checkGrant(
      c,
      input.data.grant,
      link.spaceId,
      link.kind,
      policy
    )
    if (problem) return problem
  }
  const passwordHash =
    input.data.password === undefined
      ? undefined
      : input.data.password === null
        ? null
        : await hashSharePassword(input.data.password)
  const commentContext =
    link.level === "comment" ||
    input.data.level === "comment" ||
    input.data.comments?.acceptComments === true
      ? await visitorCommentNamespace()
      : null
  if (commentContext && !(await visitorNamespaceStillCurrent(commentContext)))
    return notFound(c)
  const latest = getShareLink(link.id)
  if (!latest) return notFound(c)
  if (latest.revokedAt !== null)
    return c.json({ error: "This link was revoked", code: "LINK_REVOKED" }, 409)
  const latestPolicy = currentSharingPolicy()
  if (input.data.grant && !latestPolicy.liveLinks)
    return invalid(c, "Live links aren't allowed here", "LIVE_NOT_AVAILABLE")
  const latestDecision = authorizeShareAction(
    identity,
    "manage",
    latest.spaceId,
    {
      ...(input.data.level ? { level: input.data.level } : {}),
      creatorId: latest.createdById,
      policy: latestPolicy,
    }
  )
  if (!latestDecision.allowed) return denied(c, latestDecision)
  if (
    latestPolicy.requirePassword &&
    (passwordHash === null ||
      (passwordHash === undefined && !latest.hasPassword))
  )
    return invalid(c, "A password is required", "PASSWORD_REQUIRED")
  if (expiresAt !== undefined && !expiryAllowed(expiresAt, latestPolicy))
    return expiryTooLong(c, latestPolicy)
  if (grantCurrent && !grantCurrent()) return accessChanged(c)
  const updated = updateShareLink(link.id, {
    ...(input.data.level
      ? { level: input.data.level as "view" | "comment" }
      : {}),
    ...(input.data.grant !== undefined ? { grant: input.data.grant } : {}),
    ...(passwordHash !== undefined ? { passwordHash } : {}),
    ...(input.data.label !== undefined ? { label: input.data.label } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    ...(input.data.previewImage !== undefined
      ? { previewImage: input.data.previewImage }
      : {}),
    ...(input.data.pageNameInLink !== undefined
      ? { pageNameInLink: input.data.pageNameInLink }
      : {}),
    ...(input.data.comments ? { comments: input.data.comments } : {}),
  })
  if (!updated) return notFound(c)
  if (commentContext && input.data.comments?.acceptComments === true) {
    pauseVisitorComments(commentContext.worktableId, updated.id, false)
  }
  if (
    commentContext &&
    ((input.data.comments && Object.keys(input.data.comments).length > 0) ||
      input.data.level !== undefined)
  ) {
    notifyVisitorComments(updated.spaceId, updated.documentId, updated.id)
  }
  const places = await placesOf([updated])
  const pauses = await commentPausesForLinks([updated])
  return c.json({
    link: publicLink(
      updated,
      places.get(updated.id) ?? null,
      true,
      currentSharingPolicy(),
      Date.now(),
      pauses.get(updated.id) === "spike",
      manageableUrls([
        {
          link: updated,
          canManage: true,
          title: places.get(updated.id)?.title,
        },
      ]).get(updated.id),
      viewsOf([updated]).get(updated.id)
    ),
  })
})

shareLinksRouter.delete("/:linkId", async (c) => {
  const link = linkFor(c)
  if (!link) return notFound(c)
  const identity = identityOf(c)
  const policy = currentSharingPolicy()
  const decision = authorizeShareAction(identity, "manage", link.spaceId, {
    creatorId: link.createdById,
    policy,
  })
  if (!decision.allowed) return denied(c, decision)
  const revoked = revokeShareLink(link.id, sharerOf(identity!).id) ?? link
  if (revoked.level === "comment")
    notifyVisitorComments(revoked.spaceId, revoked.documentId, revoked.id)
  const places = await placesOf([revoked])
  return c.json({
    link: publicLink(revoked, places.get(revoked.id) ?? null, true, policy),
  })
})

const ListQuerySchema = z.strictObject({
  spaceId: z.string().min(1).max(256).optional(),
  status: z.enum(["active", "expired", "revoked"]).optional(),
  cursor: z.string().max(256).optional(),
})

shareLinksRouter.get("/all", async (c) => {
  const query = ListQuerySchema.safeParse(c.req.query())
  if (!query.success) return invalid(c, query.error.message)
  const identity = identityOf(c)
  const { spaceId, status, cursor } = query.data
  const everything = authorizeShareAction(identity, "oversee", null).allowed
  const visible = (await listSpaces()).filter(
    (space) =>
      everything ||
      (teamsEnabled() && canAccessSpace(space.id, "manage", identity))
  )
  if (spaceId) {
    const decision = authorizeShareAction(identity, "oversee", spaceId)
    if (!decision.allowed) return denied(c, decision)
  } else if (!everything && visible.length === 0) {
    return denied(c, { allowed: false, status: 403, code: "FORBIDDEN" })
  }
  const page = listShareLinks({
    spaceIds: spaceId
      ? [spaceId]
      : everything
        ? null
        : visible.map((s) => s.id),
    ...(status ? { status } : {}),
    cursor: cursor ?? null,
    limit: PAGE_SIZE,
  })
  const places = await placesOf(page.links)
  const pauses = await commentPausesForLinks(page.links)
  const stillEverything = authorizeShareAction(
    identity,
    "oversee",
    null
  ).allowed
  const stillVisible = visible.filter(
    (space) => authorizeShareAction(identity, "oversee", space.id).allowed
  )
  if (
    (spaceId && !authorizeShareAction(identity, "oversee", spaceId).allowed) ||
    (!spaceId && !stillEverything && stillVisible.length === 0)
  )
    return denied(c, { allowed: false, status: 403, code: "FORBIDDEN" })
  const visibleIds = new Set(stillVisible.map((space) => space.id))
  const policy = currentSharingPolicy()
  const now = Date.now()
  const managed = page.links
    .filter((link) => stillEverything || visibleIds.has(link.spaceId))
    .map((link) => ({
      link,
      title: places.get(link.id)?.title,
      canManage: authorizeShareAction(identity, "manage", link.spaceId, {
        policy,
        creatorId: link.createdById,
      }).allowed,
    }))
  const urls = manageableUrls(managed)
  const views = viewsOf(managed.map(({ link }) => link))
  const body: ShareLinksPage = {
    links: managed.map(({ link, canManage }) =>
      publicLink(
        link,
        places.get(link.id) ?? null,
        canManage,
        policy,
        now,
        pauses.get(link.id) === "spike",
        urls.get(link.id),
        views.get(link.id)
      )
    ),
    nextCursor: page.nextCursor,
    spaces: stillVisible.map((space) => ({ id: space.id, name: space.name })),
  }
  return c.json(body)
})
