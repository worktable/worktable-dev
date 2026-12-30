import { Hono, type Context } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"
import {
  type GuestPanel,
  type GuestQuestion,
  type ThreadLocation,
} from "@worktable/types"
import {
  SHARE_CAPABILITY_HEADER,
  ShareLinkToken,
  guestThreadPage,
} from "@worktable/hosted-contract"
import { serveFile } from "../file-response.ts"
import { filesEnabled } from "../files-enabled.ts"
import { StagingLimitError } from "../staged-file.ts"
import { isHumanWorkspaceOwner, publicSurfaceAuthRequired } from "../auth.ts"
import { cameThroughGateway, isHosted } from "../hosted.ts"
import { labEnabled } from "../labs.ts"
import { getDocumentSharingConfig } from "../linked-sharing.ts"
import { getThreadActivities } from "../thread-delivery-store.ts"
import { readThread } from "../thread-store.ts"
import { currentSharingPolicy } from "../share-policy.ts"
import { isWorkspaceDraining } from "../workspace-request-lifecycle.ts"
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
  guestFile,
  eligibleAgents,
  ended,
  forgetBrowsers,
  guestInput,
  joinedWith,
  newInvite,
  passwordInput,
  project,
  settings,
  validateAccess,
  visit,
} from "../thread-guests.ts"

/** How long a guest's page waits for news before it asks again. */
const WAIT_MS = 18_000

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
    "refuse",
    "reply",
    "view",
    "choices",
    "publish",
  ]),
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
/**
 * A file a guest sent, for the person who invited them. They can still open
 * it after the guest's access ends.
 */
export async function openGuestFile(
  c: Context,
  location: ThreadLocation,
  threadId: string,
  invite: string,
  id: string
) {
  const missing = () => c.json({ error: "Attachment unavailable." }, 404)
  if (!permitted(c) || !labEnabled("sharedThreads") || !filesEnabled())
    return missing()
  const open = async () => {
    const ns = await visitorCommentNamespace()
    const inv = invites(ns, threadId).find(
      (i) =>
        i.id === invite &&
        i.personKey === participantKey(c.get("identity")) &&
        digest(i.location) === digest(location)
    )
    if (!inv?.posts.some((p) => p.files.some((f) => f.id === id)))
      return missing()
    const thread = await readThread(location, threadId)
    const { file, read } = await guestFile(inv, thread, id)
    const response = await serveFile(
      c,
      {
        fileName: file.name,
        size: file.size,
        // An id is given to one file's bytes, once.
        contentHash: id,
        read,
      },
      { cacheForGood: true }
    )
    response.headers.set("Vary", "Cookie, Authorization, X-Worktable-Member")
    return response
  }
  const unavailable = (error: unknown) => {
    if (error instanceof GuestError) return undefined
    throw error
  }
  // Letting a message through moves its files to the thread. One that moved
  // while it was being opened is found there the second time.
  return (
    (await open().catch(unavailable)) ??
    (await open().catch(unavailable)) ??
    missing()
  )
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
          await saveInvite(ns, inv, { token })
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
        if (input.op === "revoke") {
          inv.closed = true
          forgetBrowsers(inv)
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
            forgetBrowsers(inv)
            inv.waiting = false
          } else if (input.op === "refuse") {
            check(inv.asking)
            delete inv.asking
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
              check(inv.waiting || inv.asking)
              if (inv.waiting) inv.waiting = false
              else if (inv.asking) {
                inv.browsers = [...(inv.browsers ?? []), inv.asking.device]
                delete inv.asking
              }
            }
            if (input.op === "view") panel.preview = view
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
              const target = reviewing ?? input.ids[0]
              const question = current.posts.find((p) => p.reply?.id === target)
              if (question && input.op === "release")
                check(
                  agents.some((a) => a.id === question.request),
                  "You can no longer share replies from this agent."
                )
              // An answer to the inviter's own message is theirs to share.
              const reply: GuestQuestion["reply"] =
                question?.reply ?? current.held.find((m) => m.id === target)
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
        if (!["view", "send", "choices"].includes(input.op))
          await saveInvite(ns, inv)
      }
      const activity = mine.length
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
    !link && !isHosted() && publicSurfaceAuthRequired()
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
            joinedWith(current, digest(input.device)) &&
            !current.waiting
        )
        return c.json(
          view ? { cursor: result.cursor, view } : { data: result.data }
        )
      }
      if (input.op !== "wait") return await response(await request())
      // Much of what happens in a thread changes nothing the guest sees, such
      // as each step of an agent's progress. Answer only for what does: every
      // answer is another request, and the gateway counts them.
      const until = Date.now() + WAIT_MS
      const done = new AbortController()
      const signal = AbortSignal.any([c.req.raw.signal, done.signal])
      try {
        for (;;) {
          // Listen before reading, so a change in between isn't missed.
          const change = waitForGuestChange(
            byCapability(ns, token),
            signal,
            until - Date.now()
          )
          const result = await request()
          if (!input.cursor || result.cursor !== input.cursor)
            return await response(result)
          await change
          if (
            Date.now() >= until ||
            c.req.raw.signal.aborted ||
            isWorkspaceDraining()
          )
            return c.json({ unchanged: true })
        }
      } finally {
        done.abort()
      }
    } catch (error) {
      if (error instanceof SharePasswordLimited)
        return c.json({ error: "Too many attempts. Try again later." }, 429)
      if (error instanceof StagingLimitError)
        return c.json(
          { error: "There’s no room for these files right now." },
          400
        )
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
