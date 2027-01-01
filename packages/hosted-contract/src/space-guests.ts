import { z } from "zod"

/**
 * A Space shared by link, between Cloud and the linked Worktable that holds
 * it. The Worktable is the authority: it alone knows the link, who joined and
 * what a guest may do. Cloud signs who a guest is, remembers which Spaces an
 * account joined, and carries their requests.
 */

/** One sharing of one Space. A Space shared again after it stopped has another. */
export const SpaceShareId = z.string().regex(/^sps_[A-Za-z0-9_-]{22}$/)

/** The secret in the link: 32 random bytes, base64url. */
export const SpaceInviteToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/)

/**
 * A guest's page for a Space: `<Cloud>/shared/<share>`, and in its hash the
 * page they are on, as Worktable's own addresses name it.
 */
export const SHARED_SPACE_PATH = "/shared"

/** The link a person sends: `<Cloud>/space/<destination>.<token>`. */
export const SPACE_LINK_PATH = "/space"
export const spaceLinkPath = (destinationId: string, token: string): string =>
  `${SPACE_LINK_PATH}/${destinationId}.${token}`

/** A guest's Cloud account, as Cloud signed it in. Never taken from a request. */
export const SpaceGuestPerson = z
  .object({
    subject: z.string().min(1).max(256),
    name: z.string().trim().min(1).max(100),
    /** Shown to the person who shared the Space, so they know who joined. */
    email: z.string().max(320).optional(),
  })
  .strict()
export type SpaceGuestPerson = z.infer<typeof SpaceGuestPerson>

/** Whom an MCP request works for, when that is a guest of one Space. */
export const SpaceGuestCall = SpaceGuestPerson.extend({
  share: SpaceShareId,
  /** The guest on Cloud's page for the Space, or one of their agents. */
  via: z.enum(["page", "agent"]),
}).strict()
export type SpaceGuestCall = z.infer<typeof SpaceGuestCall>

/** A Worktable's handle, 8 characters of Crockford's base32. */
const Handle = z.string().regex(/^[0-9a-hjkmnp-tv-z]{8}$/)

/**
 * How a joined Space is named to agents that work in several Worktables. The
 * ids made in it carry its Worktable's own handle, so both are given.
 */
const SharedSpaceHandles = z.object({ space: Handle, ids: Handle })

/** What a Space looks like in lists. */
const SharedSpaceLook = z.object({
  name: z.string().min(1).max(200),
  icon: z.string().max(64).nullable(),
  color: z.string().max(64).nullable(),
})

/** `POST /linked/space-invites` with a `space-invite` grant. */
export const SPACE_INVITES_PATH = "/linked/space-invites"
export const SpaceInviteRequest = z
  .object({ action: z.enum(["look", "join"]) })
  .strict()

/**
 * What a link opens. `person` says where the signed-in account stands, and is
 * absent when nobody is signed in: `new` has yet to join, `waiting` waits for
 * the owner's OK, `owner` shared it. A person the owner took out is told the
 * link ended.
 */
export const SpaceInviteReply = z
  .object({
    share: SpaceShareId,
    space: SharedSpaceLook.extend({
      /** Once joined, and for the person who shared it. */
      id: z.string().min(1).max(200).optional(),
    }),
    /** Once joined. */
    handles: SharedSpaceHandles.optional(),
    owner: z.object({ name: z.string().min(1).max(100) }),
    person: z.enum(["new", "waiting", "joined", "owner"]).optional(),
  })
  .strip()
export type SpaceInviteReply = z.infer<typeof SpaceInviteReply>

/**
 * `/linked/space-guests` with a `space-guest` grant: `GET` where a guest
 * stands, `POST` which of their agents answers in the Space, `DELETE` leaves.
 */
export const SPACE_GUESTS_PATH = "/linked/space-guests"
/** The agent that answers there: Cloud's key for it, as in its MCP grants. */
export const SpaceGuestAgent = z
  .object({
    key: z.string().min(1).max(512),
    name: z.string().trim().min(1).max(100),
  })
  .strict()
export const SpaceGuestChange = z
  .object({ answers: SpaceGuestAgent.nullable() })
  .strict()
export const SpaceGuestReply = z
  .object({
    share: SpaceShareId,
    status: z.enum(["waiting", "joined"]),
    space: SharedSpaceLook.extend({ id: z.string().min(1).max(200) }),
    handles: SharedSpaceHandles,
    owner: z.object({ name: z.string().min(1).max(100) }),
    answers: SpaceGuestAgent.nullable(),
  })
  .strip()
export type SpaceGuestReply = z.infer<typeof SpaceGuestReply>

/**
 * Why a guest's request was refused, as `code` in the answer's body. `ENDED`
 * comes with 410: sharing stopped, or this person left or was taken out, so
 * Cloud drops the Space from their account.
 */
export const SPACE_GUEST_REFUSALS = {
  ENDED: "SPACE_SHARE_ENDED",
  WAITING: "SPACE_SHARE_WAITING",
  FULL: "SPACE_SHARE_FULL",
} as const

/**
 * `POST /linked/space-notices`: a linked Worktable tells Cloud, with its own
 * credential, something a guest who isn't there should know. Cloud sends them
 * an email and writes every word of it but the names.
 *
 * `joined`: the owner let in someone who waited. Cloud asks the Worktable
 * before it believes it, as it does when that person opens the link again.
 * `asked`: someone asks them something in the Space.
 */
export const SPACE_NOTICES_PATH = "/linked/space-notices"
export const SpaceNotice = z.discriminatedUnion("about", [
  z
    .object({
      about: z.literal("joined"),
      share: SpaceShareId,
      subject: SpaceGuestPerson.shape.subject,
    })
    .strict(),
  z
    .object({
      about: z.literal("asked"),
      share: SpaceShareId,
      subject: SpaceGuestPerson.shape.subject,
      /** Who asks. */
      from: z.string().trim().min(1).max(200),
      /** Where, as Worktable's own addresses name it. */
      path: z
        .string()
        .max(1000)
        .regex(/^\/spaces\/[\w~!$&'()*+,;=:@%.?/#-]+$/),
    })
    .strict(),
])
export type SpaceNotice = z.infer<typeof SpaceNotice>
/** Sent by the device's live boot only, as its other requests are. */
export const LinkedSpaceNotice = z
  .object({
    workspaceEpoch: z.string().min(1).max(256),
    bootSequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    notice: SpaceNotice,
  })
  .strict()
export type LinkedSpaceNotice = z.infer<typeof LinkedSpaceNotice>

/** The most guests one Space takes. */
export const SPACE_GUESTS_MAX = 5
