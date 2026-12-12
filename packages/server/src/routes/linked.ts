import { Hono } from "hono"
import { APP_FAMILIES, type AppFamily } from "@worktable/hosted-contract"
import { canOperateHost, trustedLocalIdentity } from "../auth.ts"
import { isHosted } from "../hosted.ts"
import {
  beginLink,
  disconnectLink,
  linkedAppChoices,
  linkedDeviceLabel,
  linkedStatus,
  linkOwner,
  noteAppSetup,
  setLinkEnabled,
} from "../linked-runtime.ts"
import {
  CloudLinkError,
  cloudAccountStatus,
  completeCloudSignIn,
  signOutCloudAccount,
  startCloudSignIn,
  linkedCloudOrigin,
  cloudLinkRequest,
  cloudWorktables,
} from "../cloud-account.ts"

export const cloudCallbackRouter = new Hono()
cloudCallbackRouter.get("/account/callback", async (c) => {
  if (isHosted()) return c.notFound()
  const signedIn = await completeCloudSignIn(c.req.raw)
  c.header("Cache-Control", "no-store")
  c.header("Referrer-Policy", "no-referrer")
  // No credentials in a page or redirect. The original Settings view polls status.
  return c.redirect(
    `${linkedCloudOrigin()}/gateway/local/auth/finished?result=${signedIn ? "connected" : "failed"}`,
    303
  )
})

export const linkedRouter = new Hono()
linkedRouter.use("*", trustedLocalIdentity())
linkedRouter.use("*", async (c, next) =>
  canOperateHost(c)
    ? next()
    : c.json({ error: "Operator authority is required" }, 403)
)
linkedRouter.use("*", async (c, next) => {
  if (isHosted()) return c.json({ error: "Not found" }, 404)
  c.header("Cache-Control", "no-store")
  return next()
})
linkedRouter.get("/", async (c) => {
  const owner = await linkOwner()
  return c.json({
    ...linkedStatus(),
    ...(owner ? { owner } : {}),
    account: await cloudAccountStatus(),
  })
})
linkedRouter.get("/subscriptions", async (c) => {
  try {
    return c.json(
      await cloudLinkRequest(linkedCloudOrigin(), { action: "subscriptions" })
    )
  } catch {
    return c.json({ error: "Could not load Cloud subscriptions" }, 503)
  }
})
// The person turned on Link from a chat app's setup steps here.
linkedRouter.post("/app-intent", async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    app?: unknown
  } | null
  if (!APP_FAMILIES.includes(body?.app as AppFamily))
    return c.json({ error: "Invalid request" }, 400)
  await noteAppSetup(body!.app as AppFamily)
  return c.json({ ok: true })
})
// The Worktable menu's list, asked for when it first opens. This device's
// name tells its own linked Worktables from those on other devices.
linkedRouter.get("/worktables", async (c) => {
  try {
    const directory = await cloudWorktables()
    return c.json(
      directory
        ? { signedIn: true, device: linkedDeviceLabel(), ...directory }
        : { signedIn: false }
    )
  } catch {
    return c.json({ error: "Could not load Worktables" }, 503)
  }
})
linkedRouter.post("/account", async (c) => {
  try {
    // The normal owner/Origin gate has already checked this request's browser origin.
    const origin = c.req.header("Origin") ?? new URL(c.req.url).origin
    return c.json(await startCloudSignIn(origin))
  } catch {
    return c.json({ error: "Could not start Cloud sign-in. Try again." }, 503)
  }
})
linkedRouter.delete("/account", async (c) => {
  await signOutCloudAccount()
  return c.json({ ok: true })
})
linkedRouter.patch("/", async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    enabled?: unknown
    workspaceId?: unknown
  } | null
  if (typeof body?.enabled !== "boolean")
    return c.json({ error: "Invalid request" }, 400)
  try {
    if (
      body.workspaceId !== undefined &&
      (typeof body.workspaceId !== "string" ||
        !body.workspaceId ||
        body.workspaceId.length > 256)
    )
      return c.json({ error: "Choose a plan" }, 400)
    return c.json(
      await setLinkEnabled(body.enabled, body.workspaceId as string | undefined)
    )
  } catch (error) {
    return c.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Could not update Worktable Link.",
        ...(error instanceof CloudLinkError ? { code: error.code } : {}),
      },
      503
    )
  }
})
linkedRouter.post("/", async (c) => {
  try {
    return c.json(await beginLink())
  } catch (error) {
    return c.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Could not enable Worktable Link.",
        ...(error instanceof CloudLinkError ? { code: error.code } : {}),
      },
      503
    )
  }
})
linkedRouter.delete("/", async (c) => {
  await disconnectLink()
  return c.json(linkedStatus())
})

/**
 * Settings → Agents: where the owner's Cloud apps work, and Move Here. Only
 * the owner, and never on Cloud, whose gateway answers this path itself.
 * Anything Cloud can't say is a 404, and Settings shows its steps without it.
 */
export const appChoicesRouter = new Hono()
appChoicesRouter.use("*", trustedLocalIdentity())
appChoicesRouter.use("*", async (c, next) =>
  canOperateHost(c)
    ? next()
    : c.json({ error: "Operator authority is required" }, 403)
)
appChoicesRouter.use("*", async (c, next) => {
  if (isHosted()) return c.json({ error: "Not found" }, 404)
  c.header("Cache-Control", "no-store")
  return next()
})
const appChoices = async (clientId?: string) => {
  try {
    const choices = await linkedAppChoices(clientId)
    return choices ?? { error: "Not found", status: 404 as const }
  } catch (error) {
    // Signed out, an older Cloud, or this device no longer linked.
    return error instanceof CloudLinkError &&
      error.code !== "LINKED_CAPACITY" &&
      error.code !== "AUTH_VERIFICATION_UNAVAILABLE"
      ? { error: "Not found", status: 404 as const }
      : { error: "Could not reach Worktable Cloud", status: 503 as const }
  }
}
appChoicesRouter.get("/", async (c) => {
  const answer = await appChoices()
  return "status" in answer
    ? c.json({ error: answer.error }, answer.status)
    : c.json(answer)
})
appChoicesRouter.post("/", async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    clientId?: unknown
  } | null
  const clientId = body?.clientId
  if (typeof clientId !== "string" || !clientId || clientId.length > 512)
    return c.json({ error: "Invalid request" }, 400)
  const answer = await appChoices(clientId)
  return "status" in answer
    ? c.json({ error: answer.error }, answer.status)
    : c.json(answer)
})
