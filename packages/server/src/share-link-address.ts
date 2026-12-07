import { getDocumentSharingConfig } from "./linked-sharing.ts"
import {
  readShareLinkTokens,
  shortCodeForShareToken,
  type StoredShareLink,
} from "./share-links-store.ts"

// A share link's address: `<share origin>/<name>/<code>` once Cloud has given
// the Worktable a short name, optionally with the page's name as words before
// the code, else the full `<share origin>/s/<Worktable>/<token>`.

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

export function shareUrl(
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
 * One link's address as its owner copies it, or null when it can't be shown:
 * sharing is off, the link was revoked, or it predates kept addresses.
 */
export function shareLinkAddress(
  link: StoredShareLink,
  title: string | null
): string | null {
  const config = getDocumentSharingConfig()
  if (!config || link.revokedAt !== null) return null
  const token = readShareLinkTokens([link.id]).get(link.id)
  if (!token) return null
  return shareUrl(
    config,
    token,
    link.hasShortCode,
    link.pageNameInLink ? title : null
  )
}
