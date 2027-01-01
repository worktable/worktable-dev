import { Hono, type Context } from "hono"
import { z } from "zod"
import { requireHumanWorkspaceOwner } from "../auth.ts"
import { isHosted } from "../hosted.ts"
import {
  decideSpaceGuest,
    sharedSpaceContents,
  shareSpace,
  spaceSharing,
  SpaceSharingError,
  stopSharingSpace,
  updateSpaceSharing,
} from "../space-sharing.ts"
import { guestIdOf, onSpaceShareChange } from "../space-share-store.ts"
import { teamsEnabled } from "../team-database.ts"
import { wsManager } from "../ws.ts"

// Whoever has it open hears who joined or waits. Guests hear nothing of it.
onSpaceShareChange((spaceId) =>
  wsManager.sendToPeople((identity) => guestIdOf(identity) === null, {
    type: "space_sharing_changed",
    spaceId,
  })
)

/** Sharing one Space by link, for the person whose Worktable it is. */
export const spaceSharingRouter = new Hono()

spaceSharingRouter.use("*", requireHumanWorkspaceOwner())
spaceSharingRouter.use("*", async (c, next) => {
  if (isHosted() || teamsEnabled())
    return c.json({ error: "Not found", code: "NOT_FOUND" }, 404)
  c.header("Cache-Control", "no-store")
  return next()
})

const spaceOf = (c: Context) => c.req.param("spaceId") ?? ""

async function answer(c: Context, run: () => Promise<object>) {
  try {
    return c.json(await run())
  } catch (error) {
    if (error instanceof SpaceSharingError)
      return c.json({ error: error.message }, error.status)
    throw error
  }
}

async function input<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) throw new SpaceSharingError(400, "Invalid request")
  return parsed.data
}

const Answers = z.string().min(1).max(200).nullable()
const Start = z.object({
  answers: Answers,
  name: z.string().trim().max(100).optional(),
})
const Update = z.object({
  answers: Answers.optional(),
  keep: z.literal(true).optional(),
})
const Decision = z.object({ status: z.enum(["joined", "removed"]) })

spaceSharingRouter.get("/", (c) => answer(c, () => spaceSharing(spaceOf(c))))
spaceSharingRouter.get("/contents", (c) =>
  answer(c, () => sharedSpaceContents(spaceOf(c)))
)
spaceSharingRouter.post("/", (c) =>
  answer(c, async () => shareSpace(spaceOf(c), await input(c, Start)))
)
spaceSharingRouter.patch("/", (c) =>
  answer(c, async () =>
    updateSpaceSharing(spaceOf(c), await input(c, Update))
  )
)
spaceSharingRouter.delete("/", (c) =>
  answer(c, () => stopSharingSpace(spaceOf(c)))
)
spaceSharingRouter.post("/guests/:guestId", (c) =>
  answer(c, async () =>
    decideSpaceGuest(
      spaceOf(c),
      c.req.param("guestId"),
      (await input(c, Decision)).status
    )
  )
)
