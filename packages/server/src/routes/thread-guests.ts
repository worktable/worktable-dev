import { Hono, type Context } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"
import {
  ThreadFileId,
  THREAD_FILE_LIMIT,
  type GuestPanel,
  type ThreadLocation,
} from "@worktable/types"
import {
  SHARE_CAPABILITY_HEADER,
  ShareLinkToken,
  guestThreadPage,
} from "@worktable/hosted-contract"
import { isHumanWorkspaceOwner, publicSurfaceAuthRequired } from "../auth.ts"
import { cameThroughGateway, isHosted } from "../hosted.ts"
import { labEnabled } from "../labs.ts"
import { getDocumentSharingConfig } from "../linked-sharing.ts"
import { getThreadActivities } from "../thread-delivery-store.ts"
import { readThread } from "../thread-store.ts"
import { currentSharingPolicy } from "../share-policy.ts"
import { guestDatabase } from "../visitor-comment-store.ts"
import {
  visitorCommentNamespace,
  visitorNamespaceStillCurrent,
} from "../visitor-comment-access.ts"
import { participantKey } from "../participant-store.ts"
import { teamsEnabled } from "../team-database.ts"
import { requireTeamHuman, runWithTeamIdentity } from "../team-policy.ts"
import { writtenInAppByPerson } from "../written-in-app.ts"
import { SharePasswordLimited } from "../share-link-credentials.ts"
import {
  byCapability,
  check,
  digest,
  GuestError,
  hasInvite,
  invites,
  saveInvite,
  secret,
  serialized,
  waitForGuestChange,
} from "../thread-guest-store.ts"
import {
  candidates,
  reviewer,
  canInvite,
  configure,
  deliver,
  sendOwnerMessage,
  download,
  eligibleAgents,
  ended,
  guestInput,
  newInvite,
  passwordInput,
  project,
  settings,
  validateAccess,
  visit,
} from "../thread-guests.ts"

const operation = z.object({
  op: z.enum([
    "list",
    "preview",
    "create",
    "update",
    "pause",
    "resume",
    "revoke",
    "approve",
    "reset",
    "send",
    "decline",
    "release",
    "private",
    "reply",
    "message",
    "file",
    "view",
    "choices",
    "publish",
  ]),
  message: z
    .object({
      key: z.string().min(1).max(200),
      body: z.string().trim().min(1).max(100000),
      agent: z.string().min(1).max(100).optional(),
      attachmentIds: z.array(ThreadFileId).max(THREAD_FILE_LIMIT).default([]),
      inReplyTo: z.string().max(100).optional(),
    })
    .optional(),
  settings: settings.optional(),
  password: passwordInput.nullable().optional(),
  note: z.string().max(12000).default(""),
  history: z.boolean().default(false),
  fingerprint: z.string().optional(),
  inReplyTo: z.string().min(1).max(100).optional(),
  reviewId: z.string().min(1).max(100).optional(),
  id: z.string().optional(),
  version: z.number().optional(),
  ids: z.array(z.string()).max(20).default([]),
  body: z.string().trim().max(12000).optional(),
})
function permitted(c: Context) {
  const identity = c.get("identity")
  if (
    !identity ||
    !writtenInAppByPerson(identity) ||
    identity.operatorVerification
  )
    return false
  if (!teamsEnabled()) return isHumanWorkspaceOwner(c)
  try {
    return !!requireTeamHuman(identity)
  } catch {
    return false
  }
}
export async function hasInvitations(c: Context, thread: string) {
  if (!labEnabled("sharedThreads") || !permitted(c)) return false
  try {
    return (
      !!guestDatabase() &&
      hasInvite(
        await visitorCommentNamespace(),
        thread,
        participantKey(c.get("identity"))
      )
    )
  } catch {
    return false
  }
}
export async function manageGuests(
  c: Context,
  location: ThreadLocation,
  threadId: string
) {
  c.header("Cache-Control", "private, no-store")
  if (!permitted(c))
    return c.json({ error: "Only people can manage guests." }, 403)
  if (!labEnabled("sharedThreads"))
    return c.json({ error: "Turn on Shared threads in Labs first." }, 403)
  const parsed = operation.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success)
    return c.json({ error: "Check the invitation settings." }, 400)
  const input = parsed.data
  const identity = c.get("identity")
  try {
    return await serialized(threadId, async () => {
      const ns = await visitorCommentNamespace()
      let thread = await readThread(location, threadId)
      const policy = currentSharingPolicy()
      const config = getDocumentSharingConfig()
      const available =
        canInvite(identity, location) &&
        !!(config || (!isHosted() && publicSurfaceAuthRequired()))
      const agents = available ? await eligibleAgents(identity, thread) : []
      const mine = invites(ns, threadId).filter(
        (i) =>
          i.personKey === participantKey(identity) &&
          digest(i.location) === digest(location)
      )
      const panel: GuestPanel = {
        available,
        agents,
        participation: canInvite(identity, location, "participate"),
        maxDays: policy.maxExpiryDays ?? 365,
        requiresPassword: policy.requirePassword,
        invitations: [],
      }
      if (input.op === "preview" || input.op === "create") {
        check(
          available && input.settings,
          "Enable sharing or connect Worktable Link first."
        )
        const inv = newInvite(
          thread,
          identity,
          input.settings,
          input.history,
          input.note
        )
        check(
          input.settings.access !== "ask" ||
            input.settings.agents.every((id) =>
              agents.some((a) => a.id === id)
            ),
          "Refresh the available agents."
        )
        const preview = project(inv, thread, agents).view
        const fingerprint = digest([
          thread.revision,
          preview.title,
          preview.agents,
          preview.reviewer,
          preview.posts.filter((p) => p.id !== inv.id),
          input.history,
          input.settings,
          input.note,
        ])
        if (input.op === "preview") {
          panel.preview = preview
          panel.fingerprint = fingerprint
        } else {
          check(
            input.fingerprint === fingerprint,
            "The thread changed. View the guest preview again."
          )
          await configure(inv, input.settings, agents, identity, input.password)
          const token = secret()
          await saveInvite(ns, inv, token)
          panel.link =
            (config
              ? config.shareOrigin + "/s/" + config.workspaceId + "/thread"
              : "/public/share/thread") +
            "#" +
            token
          mine.push(inv)
        }
      } else if (input.op !== "list") {
        const inv = mine.find((i) => i.id === input.id)
        check(
          inv && inv.version === input.version,
          "The invitation changed. Refresh and try again."
        )
        if (input.op === "file") {
          // The inviter can still open saved files in their own conversation
          // after guest access ends. Resolve only files in this invitation.
          const { view } = project(inv, thread, agents)
          panel.data = await download(inv, thread, view, input.ids[0])
        } else if (input.op === "revoke") {
          inv.closed = true
          delete inv.device
          for (const p of inv.posts)
            if (p.request && !p.decision) p.decision = "declined"
        } else {
          check(!ended(inv))
          if (input.op === "update") {
            check(input.settings)
            await configure(
              inv,
              input.settings,
              agents,
              identity,
              input.password
            )
          } else if (input.op === "pause" || input.op === "resume")
            inv.paused = input.op === "pause"
          else if (input.op === "reset") {
            delete inv.device
            inv.waiting = false
          } else {
            validateAccess(inv, identity, thread)
            const { view, panel: current } = project(inv, thread, agents)
            if (input.op === "choices")
              panel.candidates = candidates(inv, thread)
            if (input.op === "publish") {
              const post = candidates(inv, thread).find(
                (p) => p.id === input.ids[0]
              )
              check(
                post && post.version === input.fingerprint,
                "This message changed. Review it again."
              )
              inv.history[post.id] = post.version
            }
            if (input.op === "approve") {
              check(inv.waiting)
              inv.waiting = false
            }
            if (input.op === "view") panel.preview = view
            if (input.op === "message") {
              check(input.message)
              thread = await sendOwnerMessage(
                ns,
                inv,
                identity,
                thread,
                view,
                input.message
              )
            }
            if (input.op === "reply") {
              check(
                input.body &&
                  input.ids[0] &&
                  z.string().uuid().safeParse(input.ids[0])
              )
              if (input.inReplyTo)
                check(
                  view.posts.some((p) => p.id === input.inReplyTo),
                  "This message is no longer shared."
                )
              if (!inv.posts.some((p) => p.id === input.ids[0]))
                inv.posts.push({
                  id: input.ids[0],
                  name: inv.owner.name,
                  kind: "person",
                  inReplyTo: input.inReplyTo,
                  body: input.body,
                  at: Date.now(),
                  files: [],
                })
            }
            // A personal answer settles just the review it was written from.
            // Save both changes together so a stale review cannot send the reply.
            const reviewing = input.op === "reply" ? input.reviewId : undefined
            const questionReview = reviewing && !input.fingerprint
            if (input.op === "decline" || questionReview) {
              const ids = reviewing ? [reviewing] : input.ids
              const pending = inv.posts.filter(
                (p) => ids.includes(p.id) && p.request && !p.decision
              )
              if (reviewing)
                check(
                  pending.length === 1,
                  "This question has already been reviewed."
                )
              for (const p of pending) {
                p.decision = "declined"
                p.decidedAt = Date.now()
              }
            }
            if (input.op === "send") {
              await deliver(ns, inv, identity, input.ids)
              thread = await readThread(location, threadId)
            }
            if (
              input.op === "release" ||
              input.op === "private" ||
              (reviewing && !questionReview)
            ) {
              const question = current.posts.find(
                (p) => p.reply?.id === (reviewing ?? input.ids[0])
              )
              if (input.op === "release")
                check(
                  agents.some((a) => a.id === question?.request),
                  "You can no longer share replies from this agent."
                )
              const reply = question?.reply
              check(
                reply &&
                  (!reply.decision ||
                    (input.op === "release" && reply.decision === "private")) &&
                  input.fingerprint === reply.version,
                "The answer changed. Review it again."
              )
              if (inv.awaiting) delete inv.awaiting[reply.id]
              inv.answers[reply.id] = {
                version: reply.version,
                decision: input.op === "release" ? "released" : "private",
                at: Date.now(),
              }
            }
          }
        }
        if (!["view", "file", "send", "choices", "message"].includes(input.op))
          await saveInvite(ns, inv)
      }
      const activity = mine.some((i) => i.posts.some((p) => p.forwarded))
        ? await getThreadActivities(thread.location, thread.id)
        : []
      panel.invitations = mine.map(
        (i) => project(i, thread, agents, activity).panel
      )
      return c.json(panel)
    })
  } catch (error) {
    return c.json(
      {
        error:
          error instanceof GuestError
            ? error.message
            : "Couldn’t update guest access. Refresh and try again.",
      },
      409
    )
  }
}

export function publicThreadRouter(
  link = false,
  sharingOrigin?: () => string | null
) {
  const router = new Hono()
  router.get("/", (c) =>
    !link &&
    !isHosted() &&
    publicSurfaceAuthRequired() &&
    labEnabled("sharedThreads")
      ? guestThreadPage("local")
      : c.notFound()
  )
  router.post("/", bodyLimit({ maxSize: 6 * 1024 * 1024 }), async (c) => {
    c.header("Cache-Control", "private, no-store")
    try {
      check(labEnabled("sharedThreads"))
      check(
        link
          ? !!sharingOrigin?.()
          : isHosted()
            ? !!sharingOrigin?.() && cameThroughGateway(c.req.raw)
            : publicSurfaceAuthRequired()
      )
      const token = ShareLinkToken.parse(c.req.header(SHARE_CAPABILITY_HEADER))
      const input = guestInput.parse(await c.req.json())
      const ns = await visitorCommentNamespace()
      const first = byCapability(ns, token)
      const request = () =>
        serialized(first.thread, async () => {
          const inv = byCapability(ns, token)
          const identity = reviewer(inv)
          return runWithTeamIdentity(identity, () =>
            visit(ns, inv, identity, input)
          )
        })
      async function response(
        result: Awaited<ReturnType<typeof request>>,
        retry = true
      ): Promise<Response> {
        if (!result.view) return c.json(result)
        const { renderedGuestView } =
          await import("../thread-guest-markdown.ts")
        const view =
          result.data === undefined
            ? await renderedGuestView(result.view)
            : undefined
        // Rendering can yield. Do not return an old grant after revocation.
        check(await visitorNamespaceStillCurrent(ns))
        if (link || isHosted()) check(sharingOrigin?.())
        const current = byCapability(ns, token)
        if (
          retry &&
          current.version !== result.version &&
          input.op !== "file"
        ) {
          const fresh = await serialized(first.thread, () => {
            const latest = byCapability(ns, token)
            const identity = reviewer(latest)
            return runWithTeamIdentity(identity, () =>
              visit(ns, latest, identity, { ...input, op: "read" })
            )
          })
          return response(fresh, false)
        }
        check(
          current.version === result.version &&
            canInvite(reviewer(current), current.location, current.access) &&
            !current.paused &&
            !ended(current) &&
            current.device === digest(input.device) &&
            !current.waiting
        )
        return c.json(
          view ? { cursor: result.cursor, view } : { data: result.data }
        )
      }
      const result = await request()
      if (
        input.op === "wait" &&
        input.cursor &&
        result.cursor === input.cursor
      ) {
        const pending = waitForGuestChange(first, c.req.raw.signal)
        if (byCapability(ns, token).version === first.version) await pending
        const fresh = await request()
        return fresh.cursor === input.cursor
          ? c.json({ unchanged: true })
          : await response(fresh)
      }
      return await response(result)
    } catch (error) {
      if (error instanceof SharePasswordLimited)
        return c.json({ error: "Too many attempts. Try again later." }, 429)
      return c.json(
        {
          error:
            error instanceof GuestError
              ? error.message
              : "This invitation is unavailable.",
        },
        400
      )
    }
  })
  return router
}
