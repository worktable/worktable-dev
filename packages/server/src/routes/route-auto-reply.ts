import { ENV } from "@worktable/hosted-contract"
import { Hono } from "hono"
import { z } from "zod"
import { gatewayAgentIdentity } from "../auth.ts"
import { cameThroughGateway, cloudRouted } from "../hosted.ts"
import {
  EventsError,
  ITEM_SENT_EVENT,
  subscribe,
  unsubscribe,
  type EventsTransport,
} from "../mcp-events.ts"

// ============================================================
// Cloud keeping an agent's Auto-reply subscribed
// ============================================================
//
// A person sets a claude.ai agent's Auto-reply up once, on Cloud, and Cloud
// fires it for whatever is sent to the agent in any of its Worktables. To
// hear about it, Cloud's agent router keeps a subscription in each Worktable
// the agent is in, delivered to its own relay address. The agent isn't
// connected between runs, so it can't renew one with its own sign-in: on a
// Cloud Worktable the router asks here, with the gateway's secret and the
// agent it names (auth.ts gatewayAgentIdentity), and renews every hour. A
// linked Worktable takes the same subscription over Link instead
// (mcp-events.ts cloudSubscription). Every event is still checked for access
// when it is sent.

const Body = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("subscribe"),
      url: z.string().min(1).max(2048),
      secret: z.string().min(1).max(256),
    })
    .strict(),
  z
    .object({ action: z.literal("unsubscribe"), url: z.string().min(1).max(2048) })
    .strict(),
])

/** How the relay address is reached; tests stand in for the network. */
let transport: EventsTransport | undefined
export function setAutoReplyTransportForTests(value: EventsTransport | undefined): void {
  transport = value
}

export const routeAutoReplyRouter = new Hono()

routeAutoReplyRouter.post("/auto-reply", async (c) => {
  // Only the gateway, and only on a Cloud Worktable it routes to.
  if (!cloudRouted() || !cameThroughGateway(c.req.raw))
    return c.json({ error: "Not found" }, 404)
  const identity = gatewayAgentIdentity(c.req.raw)
  if (!identity)
    return c.json({ error: "No such agent here.", code: "unknown_agent" }, 403)
  const parsed = Body.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success)
    return c.json({ error: "Send action, url and secret.", code: "invalid_request" }, 400)
  const resource = process.env[ENV.RESOURCE_URL]?.trim()
  if (!resource) return c.json({ error: "Not found" }, 404)
  const caller = { identity, origin: new URL(resource).origin }
  const request = parsed.data
  const params = {
    name: ITEM_SENT_EVENT,
    arguments: {},
    delivery:
      request.action === "subscribe"
        ? { mode: "webhook" as const, url: request.url, secret: request.secret }
        : { mode: "webhook" as const, url: request.url },
  }
  try {
    return c.json(
      request.action === "subscribe"
        ? await subscribe(caller, params, transport, { cloud: true })
        : await unsubscribe(caller, params)
    )
  } catch (error) {
    if (error instanceof EventsError)
      return c.json({ error: error.message, code: error.code }, 400)
    throw error
  }
})
