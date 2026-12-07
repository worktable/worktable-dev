import { z } from "zod"

// Short share links: `https://share.worktable.cloud/<name>/<code>`. Cloud
// gives each Worktable a public share name; only the Worktable knows which
// link a code opens. Both use Crockford's base 32: digits and lower-case
// letters without i, l, o and u, so a link read aloud or typed from a slide
// doesn't go wrong.

const SYMBOL = "[0-9a-hjkmnp-tv-z]"

/** The letters names and codes are made of. */
export const SHORT_SHARE_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz"

/** A Worktable's public share name, never reused. Names start at 4 letters. */
export const ShareName = z.string().regex(new RegExp(`^${SYMBOL}{4,12}$`))
export type ShareName = z.infer<typeof ShareName>

/** The code part of a short link: 10 letters, about 50 bits. */
export const ShareCode = z.string().regex(new RegExp(`^${SYMBOL}{10}$`))
export type ShareCode = z.infer<typeof ShareCode>

/**
 * A name or code as it was typed or scanned: any case, I and L read as 1
 * and O as 0. Anything that still isn't in the alphabet stays, so it fails
 * the schema rather than becoming someone else's link.
 */
export function normalizeShortShareSegment(segment: string): string {
  return segment.toLowerCase().replace(/[il]/g, "1").replace(/o/g, "0")
}

/** The tenant path that answers which link a short code opens. */
export const SHARE_SHORT_PATH = "/public/share/short"

/** The code, on a hosted tenant's short-link request. */
export const SHARE_CODE_HEADER = "x-worktable-share-code"

/** A Worktable's answer: the link's own address, on its share origin. */
export const ShareShortReply = z.object({ url: z.string().url() })
export type ShareShortReply = z.infer<typeof ShareShortReply>
