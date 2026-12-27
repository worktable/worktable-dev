import { Hono } from "hono"
import type { Context } from "hono"
import { deleteCookie, getCookie, setCookie } from "hono/cookie"
import { z } from "zod"
import { isHosted } from "../hosted.ts"
import { participantKey } from "../participant-store.ts"
import { addPhone, hasPhones, pushKeys, removePhones } from "../phone-store.ts"
import { ownerSignIn } from "../session-store.ts"
import { teamsEnabled } from "../team-database.ts"
import { isPushPublicKey } from "../web-push.ts"
import { writtenInAppByPerson } from "../written-in-app.ts"
import { wsManager } from "../ws.ts"

// How a phone signs up for notifications (phone-store.ts), for the person
// signed in on it and nobody else.

export const pushRouter = new Hono()

/** Google's push service, the only address this server will send to. */
const PUSH_ORIGIN = "https://fcm.googleapis.com"
/** Names this phone, so signing out on it lets go of it. */
const PHONE_COOKIE = "wt_phone"

const base64url = z.string().regex(/^[A-Za-z0-9_-]+$/)
const EndpointSchema = z
  .url()
  .max(1_000)
  .refine((value) => {
    const url = new URL(value)
    return url.origin === PUSH_ORIGIN && !url.username && !url.password
  })
const PhoneSchema = z.object({
  endpoint: EndpointSchema,
  p256dh: base64url.max(100).refine(isPushPublicKey),
  auth: base64url
    .max(30)
    .refine((value) => Buffer.from(value, "base64url").length === 16),
})

pushRouter.use(async (c, next) => {
  if (isHosted()) return c.json({ error: "Not found", code: "NOT_FOUND" }, 404)
  // Only the app itself, signed in: never a token, even one a person holds.
  if (
    c.req.header("Authorization") !== undefined ||
    !writtenInAppByPerson(c.get("identity"))
  )
    return c.json({ error: "Forbidden", code: "FORBIDDEN" }, 403)
  c.header("Cache-Control", "no-store")
  return next()
})

pushRouter.get("/", async (c) =>
  c.json({ publicKey: (await pushKeys()).publicKey })
)

pushRouter.put("/phone", async (c) => {
  const parsed = PhoneSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success)
    return c.json(
      {
        error: "That isn't a phone this server can reach",
        code: "VALIDATION_ERROR",
      },
      400
    )
  const identity = c.get("identity")
  const session = identity.sessionId
  const memberId = identity.team?.memberId
  if (teamsEnabled() && !(session && memberId))
    return c.json({ error: "Forbidden", code: "FORBIDDEN" }, 403)
  const person = participantKey(identity)
  const first = !hasPhones(person)
  const phone = await addPhone({
    ...parsed.data,
    person,
    ...(session && memberId
      ? { member: { id: memberId, sessionId: session } }
      : { signIn: await ownerSignIn() }),
  })
  // Threads they have open read again, to say from now on what was read there.
  if (first) wsManager.sendToPerson(person, { type: "thread_update" })
  setCookie(c, PHONE_COOKIE, phone.id, {
    httpOnly: true,
    sameSite: "Lax",
    secure: new URL(c.req.url).protocol === "https:",
    path: "/",
    maxAge: 400 * 24 * 60 * 60,
  })
  // The phone checks this against the key it registered with.
  return c.json({ publicKey: (await pushKeys()).publicKey })
})

pushRouter.delete("/phone", async (c) => {
  await forgetThisPhone(c)
  return c.json({ ok: true })
})

/** Signing out on a phone, or turning its notifications off. */
export async function forgetThisPhone(c: Context): Promise<void> {
  const id = getCookie(c, PHONE_COOKIE)
  if (!id) return
  await removePhones((phone) => phone.id === id)
  deleteCookie(c, PHONE_COOKIE, { path: "/" })
}
