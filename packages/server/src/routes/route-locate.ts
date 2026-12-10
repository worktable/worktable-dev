import { Hono } from "hono"
import { z } from "zod"
import { requireIdentity } from "../auth.ts"
import { cameThroughGateway, cloudRouted } from "../hosted.ts"
import { configuredMcpSurface } from "../mcp/surface.ts"
import { deliveryLeaseHolder } from "../thread-delivery-store.ts"
import { resolveParticipant } from "../participant-store.ts"
import { canAccessSpace, canAccessWorktableThreads } from "../team-policy.ts"
import { threadExists } from "../thread-store.ts"
import { hasScope } from "../token-store.ts"
import { worktableLabel } from "../worktable-handle.ts"

const LocateBody = z
  .object({ ids: z.array(z.string().min(1).max(200)).min(1).max(50) })
  .strict()

const THREAD_ID = /^thr_[A-Za-z0-9_-]{12,}$/
const LEASE_ID = /^lease_[A-Za-z0-9_-]{12,}$/
const MESSAGE_OR_COMMENT_ID = /^(msg|ann)_[A-Za-z0-9_-]{8,}$/

/**
 * Which of the given ids live in this Worktable, for a router that holds
 * an id without its Worktable. Each answer is a direct lookup, never a scan:
 * a thread is a stat of `threads/<id>.json` in each location the caller may
 * read, and a lease is looked up in the delivery state already kept in
 * memory. Messages and comments are kept inside their thread or Doc and
 * have no index of their own, so they come back unchecked: every call that
 * names one also names its thread or Space, which routes it.
 *
 * It takes the credentials /api/mcp takes, since the router calls it with
 * the agent's own, and answers only what that agent may read. Held with the
 * preview surface, and on Cloud open to the gateway's router (cloud-routed.ts).
 */
export const routeLocateRouter = new Hono()

routeLocateRouter.use("*", async (c, next) => {
  // On Cloud, the gateway's router asks it for any agent it routes.
  const routed = cloudRouted() && cameThroughGateway(c.req.raw)
  if (configuredMcpSurface() !== "preview" && !routed) return c.json({ error: "Not found" }, 404)
  return next()
})
routeLocateRouter.use("*", requireIdentity())

routeLocateRouter.post("/locate", async (c) => {
  const identity = c.get("identity")
  if (!hasScope(identity.scopes, "threads:read")) {
    return c.json({ error: "Locating ids needs Threads access.", code: "forbidden" }, 403)
  }
  const parsed = LocateBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    return c.json({ error: "Send ids: a list of 1 to 50 ids.", code: "invalid_request" }, 400)
  }
  const ids = [...new Set(parsed.data.ids)]
  let callerId: string | undefined
  // A lease is only ever the agent's own, in a thread it may still read:
  // anything else answers notHere, as an unknown id does.
  const leaseIsCallers = async (leaseId: string): Promise<boolean> => {
    const holder = await deliveryLeaseHolder(leaseId)
    if (!holder) return false
    callerId ??= (await resolveParticipant(identity)).participant.id
    if (holder.participantId !== callerId) return false
    return holder.location.kind === "space"
      ? canAccessSpace(holder.location.spaceId)
      : canAccessWorktableThreads("read")
  }
  const answers = await Promise.all(
    ids.map(async (id): Promise<"here" | "notHere" | "unchecked"> => {
      if (THREAD_ID.test(id)) return (await threadExists(id)) ? "here" : "notHere"
      if (LEASE_ID.test(id)) return (await leaseIsCallers(id)) ? "here" : "notHere"
      if (MESSAGE_OR_COMMENT_ID.test(id)) return "unchecked"
      return "notHere"
    })
  )
  const pick = (answer: string) => ids.filter((_, index) => answers[index] === answer)
  return c.json({
    worktable: worktableLabel(),
    here: pick("here"),
    notHere: pick("notHere"),
    unchecked: pick("unchecked"),
  })
})
