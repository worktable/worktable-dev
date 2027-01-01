import { ENV } from "@worktable/hosted-contract"
import { documentReferenceHref } from "@worktable/types"
import { SHARED_SPACE_PATH } from "@worktable/hosted-contract"
import { isHosted } from "../hosted.ts"
import { guestById, guestIdOf } from "../space-share-store.ts"
import { currentRequestIdentity } from "../team-policy.ts"
import { sanitizeDocPath } from "../store.ts"
import type { ResultLinkKind } from "./operations.ts"

/** A linked device's content opens through Cloud's owner-only
 * `/linked/open/<destination>`, which sends the owner to the device's own
 * address at `to`. The agent already knows the path it carries.
 *
 * A guest of a shared Space has a page for it on Cloud instead, which reads
 * the path after `#`. */
export function mcpContentUrl(origin: string, path: string): string {
  const url = new URL(origin)
  const destination = /^\/api\/mcp\/d\/([a-f0-9]{32})$/.exec(url.pathname)?.[1]
  const share = destination && sharedWithReader()
  if (share) return `${url.origin}${SHARED_SPACE_PATH}/${share}#${path}`
  if (destination)
    return `${url.origin}/linked/open/${destination}?to=${encodeURIComponent(path)}`
  return new URL(`${cloudWorktablePrefix(url.origin)}${path}`, origin).href
}

/** The sharing this request's guest works in, if a guest makes it. */
function sharedWithReader(): string | null {
  const identity = currentRequestIdentity()
  const guest = identity ? guestIdOf(identity) : null
  return guest === null ? null : (guestById(guest)?.share ?? null)
}

/** On Cloud, links open in this Worktable's own `/t/<id>` address. */
function cloudWorktablePrefix(origin: string): string {
  if (!isHosted()) return ""
  try {
    const resource = new URL(process.env[ENV.RESOURCE_URL] ?? "")
    const worktable = /^\/api\/mcp\/w\/([A-Za-z0-9_-]+)$/.exec(resource.pathname)?.[1]
    return worktable && resource.origin === origin ? `/t/${worktable}` : ""
  } catch {
    return ""
  }
}

export function docUrlToSendInChat(
  origin: string,
  spaceId: string,
  docPath: string
): string {
  const path = sanitizeDocPath(docPath)
  return mcpContentUrl(origin, documentReferenceHref(spaceId, path))
}

export function widgetUrlToSendInChat(
  origin: string,
  spaceId: string,
  widgetId: string
): string {
  return mcpContentUrl(origin, documentReferenceHref(spaceId, widgetId))
}

export function recordUrlToSendInChat(
  origin: string,
  spaceId: string,
  collectionId: string,
  recordId: string
): string {
  return mcpContentUrl(
    origin,
    `/spaces/${encodeURIComponent(spaceId)}/records/${encodeURIComponent(collectionId)}/${encodeURIComponent(recordId)}`
  )
}

/**
 * Add an ephemeral, current-install URL only to MCP results that represent one
 * existing document. Durable identity remains docPath/widgetId; list and search
 * results deliberately stay path-only.
 */
export function addUrlToSendInChat(
  linkKind: ResultLinkKind,
  args: Record<string, unknown>,
  result: unknown,
  origin: string
): unknown {
  if (!result || typeof result !== "object" || Array.isArray(result))
    return result
  const record = result as Record<string, unknown>
  const spaceId = args["spaceId"]
  if (typeof spaceId !== "string") return result

  if (linkKind === "document") {
    if (record.previewOnly === true || typeof record.path !== "string")
      return result
    return {
      ...record,
      urlToSendInChat: docUrlToSendInChat(origin, spaceId, record.path),
    }
  }

  if (linkKind === "doc") {
    const docPath = record["docPath"]
    if (typeof docPath !== "string") return result
    return {
      ...record,
      urlToSendInChat: docUrlToSendInChat(origin, spaceId, docPath),
    }
  }

  if (linkKind === "renamed_doc") {
    const newPath = record["newPath"]
    if (typeof newPath !== "string") return result
    return {
      ...record,
      urlToSendInChat: docUrlToSendInChat(origin, spaceId, newPath),
    }
  }

  if (linkKind === "html") {
    const widgetId = record["widgetId"] ?? args["widgetId"]
    if (typeof widgetId !== "string") return result
    return {
      ...record,
      urlToSendInChat: widgetUrlToSendInChat(origin, spaceId, widgetId),
    }
  }

  return result
}
