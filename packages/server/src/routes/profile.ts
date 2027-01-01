import { getTeamAuth } from "../team-auth.ts";
import { requireTeamDatabase, currentTeamWorktable } from "../team-database.ts";
import { resolveWorkspaceOriginForRequest } from "../workspace-origin.ts";
import { Hono } from "hono"
import type { Context } from "hono"
import { isImageHash, IsoTimestampSchema } from "@worktable/types"
import {
  acceptIdentityImage,
  identityImageResponse,
  IdentityImageError,
  readImageBody,
} from "../identity-images.ts"
import {
  isParticipantId,
  readParticipantPhoto,
  removeParticipantPhoto,
  setParticipantPhoto,
} from "../participant-photos.ts"
import { hasScope } from "../token-store.ts"
import { z } from "zod"
import {
  HELP_EVENTS,
  HELP_ID_PATTERN,
  LIBRARY_SKILL_MODES,
  SELF_REPORTED_HELP_EVIDENCE_IDS,
  SELF_REPORTED_SETUP_ITEM_IDS,
  SKIPPABLE_SETUP_ITEM_IDS,
} from "@worktable/types/setup"
import { canManageUserSettings } from "../auth.ts"
import { resolveParticipant } from "../participant-store.ts"
import { teamsEnabled } from "../team-database.ts"
import { requireTeamHuman } from "../team-policy.ts"
import {
  PersonalNavigationSchema,
  personalNavigationProblem,
} from "@worktable/types"
import { canReadSpaceFor, personalPreferencesKey } from "../personal-identity.ts"
import {
  PreferencesUnreadableError,
  savePersonalNavigation,
} from "../personal-navigation-store.ts"
import { occupiedSpaceIds } from "../store.ts"
import {
  changeSetup,
  noteAgentRulesForSetup,
  setupKeyForIdentity,
  setupKeyForPerson,
  withHelpEvent,
  withHelpReset,
  withSetupItem,
} from "../personal-setup.ts"
import { openShares, updateShare } from "../space-share-store.ts"
import { wsManager } from "../ws.ts"

export const profileRouter = new Hono()

const MAX_NAME_LENGTH = 100

function forbidden() {
  return { error: "Forbidden", required: "owner" }
}

profileRouter.get("/", async (c) => {
  const identity = c.get("identity");
  // A chat app's panel asks who it shows pages to, and changes nothing here.
  if (!identity.through) {
    if (teamsEnabled()) requireTeamHuman(identity)
    else if (!canManageUserSettings(c)) return c.json(forbidden(), 403)
  }
  const { participant } = await resolveParticipant(identity, teamsEnabled() ? { initialName: identity.principal.displayName } : {})
  return c.json({ id: participant.id, name: participant.name })
})

profileRouter.put("/", async (c) => {
  if (teamsEnabled()) requireTeamHuman(c.get("identity"))
  else if (!canManageUserSettings(c)) return c.json(forbidden(), 403)
  const body = (await c.req.json().catch(() => null)) as {
    name?: unknown
  } | null
  const name = typeof body?.name === "string" ? body.name.trim() : ""
  if (!name) return c.json({ error: "name must not be empty" }, 400)
  if (name.length > MAX_NAME_LENGTH) {
    return c.json(
      { error: `name must be at most ${MAX_NAME_LENGTH} characters` },
      400
    )
  }
  if (teamsEnabled()) {
    const member = requireTeamHuman(c.get("identity"));
    const auth = await getTeamAuth(resolveWorkspaceOriginForRequest(c.req.raw).origin);
    const context = await auth.$context;
    await context.internalAdapter.updateUser(member.userId, { name });
    requireTeamDatabase().query("UPDATE wt_actors SET name = ? WHERE worktable_id = ? AND user_id = ?").run(name, currentTeamWorktable()!.id, member.userId);
  }
  const { participant } = await resolveParticipant(c.get("identity"), {
    name,
  })
  // Guests of a shared Space know the owner by the same name.
  for (const { spaceId, ownerName } of openShares())
    if (ownerName !== name) await updateShare(spaceId, { ownerName: name })
  return c.json({ id: participant.id, name: participant.name })
})

/** The caller's participant, resolved the way GET / resolves it. */
async function ownParticipant(c: Context) {
  const identity = c.get("identity")
  const { participant } = await resolveParticipant(
    identity,
    teamsEnabled() ? { initialName: identity.principal.displayName } : {}
  )
  return participant
}

function canChangeOwnProfile(c: Context): boolean {
  if (teamsEnabled()) {
    requireTeamHuman(c.get("identity"))
    return true
  }
  return canManageUserSettings(c)
}

/** Set your photo: the image's bytes, already cropped by the browser. */
profileRouter.put("/photo", async (c) => {
  if (!canChangeOwnProfile(c)) return c.json(forbidden(), 403)
  let image
  try {
    image = acceptIdentityImage(await readImageBody(c))
  } catch (error) {
    if (error instanceof IdentityImageError) {
      return c.json({ error: error.message }, 400)
    }
    throw error
  }
  const participant = await ownParticipant(c)
  await setParticipantPhoto(participant.id, image)
  return c.json({ id: participant.id, photo: image.hash })
})

profileRouter.delete("/photo", async (c) => {
  if (!canChangeOwnProfile(c)) return c.json(forbidden(), 403)
  const participant = await ownParticipant(c)
  await removeParticipantPhoto(participant.id, c.get("identity").picture)
  return c.json({ id: participant.id, photo: null })
})

/** A person's photo, for anyone who sees people in Threads here. */
profileRouter.get("/photos/:participantId/:hash", async (c) => {
  const identity = c.get("identity")
  if (!identity || !hasScope(identity.scopes, "threads:read")) {
    return c.json({ error: "Forbidden" }, 403)
  }
  const participantId = c.req.param("participantId")
  const hash = c.req.param("hash")
  if (!isParticipantId(participantId) || !isImageHash(hash)) {
    return c.json({ error: "Not found" }, 404)
  }
  const photo = await readParticipantPhoto(participantId, hash)
  return photo
    ? identityImageResponse(photo.bytes, photo.type)
    : c.json({ error: "Not found" }, 404)
})

const SaveNavigationSchema = PersonalNavigationSchema.omit({
  revision: true,
}).extend({
  expectedRevision: PersonalNavigationSchema.shape.revision,
  /** The Spaces the client could show; entries for others are kept. */
  knownSpaces: z.array(z.string().min(1).max(200)).max(5000),
})

// The person's own groups and pins. Reads arrive with the workspace summary.
profileRouter.put("/navigation", async (c) => {
  const person = personalPreferencesKey(c)
  if (!person) return c.json(forbidden(), 403)
  const parsed = SaveNavigationSchema.safeParse(
    await c.req.json().catch(() => null)
  )
  if (!parsed.success) return c.json({ error: "Invalid navigation" }, 400)
  const problem = personalNavigationProblem(parsed.data)
  if (problem) return c.json({ error: problem }, 400)
  const { expectedRevision, knownSpaces, ...next } = parsed.data
  let result
  try {
    result = await savePersonalNavigation(
      person,
      expectedRevision,
      next,
      knownSpaces,
      canReadSpaceFor(c),
      await occupiedSpaceIds()
    )
  } catch (error) {
    if (error instanceof PreferencesUnreadableError) {
      return c.json({ error: error.message, code: error.code }, 503)
    }
    throw error
  }
  if (!result.saved && "tooLarge" in result) {
    return c.json(
      {
        error: "Too many pins or grouped Spaces to save",
        code: "NAVIGATION_TOO_LARGE",
      },
      400
    )
  }
  if (!result.saved) {
    return c.json(
      {
        error: "Navigation changed since it was read",
        code: "NAVIGATION_CONFLICT",
        navigation: result.current,
      },
      409
    )
  }
  wsManager.sendToPerson(person, {
    type: "navigation_changed",
    data: { revision: result.navigation.revision },
  })
  return c.json({ navigation: result.navigation })
})

const SaveSetupSchema = z
  .object({
    librarySkillMode: z.enum(LIBRARY_SKILL_MODES).optional(),
    hidden: z.boolean().optional(),
    welcomed: z.boolean().optional(),
    skip: z.enum(SKIPPABLE_SETUP_ITEM_IDS).optional(),
    done: z.enum(SELF_REPORTED_SETUP_ITEM_IDS).optional(),
  })
  .strict()

const SaveHelpSchema = z
  .object({
    id: z.string().regex(HELP_ID_PATTERN).optional(),
    event: z.enum(HELP_EVENTS).optional(),
    version: z.number().int().min(0).max(1000).optional(),
    /** The close a showing follows, from the person's summary. */
    follows: IsoTimestampSchema.optional(),
    /** Show every tip again from the start. */
    resetAll: z.literal(true).optional(),
    /** Evidence only the browser sees, such as the rules line added. */
    evidence: z.enum(SELF_REPORTED_HELP_EVIDENCE_IDS).optional(),
    tryNextHidden: z.boolean().optional(),
  })
  .strict()
  .refine((body) => (body.id === undefined) === (body.event === undefined), {
    message: "id and event go together",
  })

// What the person has seen of the help, and what only their browser saw.
// Reads arrive with the workspace summary, like setup.
profileRouter.put("/help", async (c) => {
  const person = personalPreferencesKey(c)
  if (!person) return c.json(forbidden(), 403)
  const parsed = SaveHelpSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: "Invalid help" }, 400)
  const { id, event, version, follows, resetAll, evidence, tryNextHidden } =
    parsed.data
  // A tip shown or closed matters only to the window it was in, which gets
  // the result back; telling every window would make each reload its summary.
  const notify =
    resetAll === true || evidence !== undefined || tryNextHidden !== undefined
  try {
    const saved = await changeSetup(setupKeyForPerson(person), (current) => {
      let next = resetAll ? withHelpReset(current) : current
      if (id && event)
        next = withHelpEvent(next, id, event, version, undefined, follows)
      if (evidence && !next.helpEvidence?.[evidence])
        next = {
          ...next,
          helpEvidence: {
            ...next.helpEvidence,
            [evidence]: { at: new Date().toISOString() },
          },
        }
      if (tryNextHidden !== undefined) next = { ...next, tryNextHidden }
      return next
    }, { notify })
    return c.json({ setup: saved })
  } catch (error) {
    if (error instanceof PreferencesUnreadableError)
      return c.json({ error: error.message, code: error.code }, 503)
    throw error
  }
})

// Setup added Worktable to an agent's own rules file. Setup tells the
// Worktable with the agent's new key, or, on the computer Worktable runs on,
// as its owner, so this takes whichever identity the request carries.
profileRouter.post("/agent-rules", async (c) => {
  const key = setupKeyForIdentity(c.get("identity"))
  if (!key) return c.json(forbidden(), 403)
  await noteAgentRulesForSetup(key)
  return c.json({ ok: true })
})

// The person's own choices about their first steps, and the steps only their
// browser sees. Other progress is recorded by the server as things happen;
// reads arrive with the workspace summary.
profileRouter.put("/setup", async (c) => {
  const person = personalPreferencesKey(c)
  if (!person) return c.json(forbidden(), 403)
  const parsed = SaveSetupSchema.safeParse(
    await c.req.json().catch(() => null)
  )
  if (!parsed.success) return c.json({ error: "Invalid setup" }, 400)
  try {
    const { skip, done, ...choices } = parsed.data
    const saved = await changeSetup(setupKeyForPerson(person), (current) => {
      let next = { ...current, ...choices }
      if (skip) next = withSetupItem(next, skip, { skipped: true })
      if (done) next = withSetupItem(next, done)
      return next
    })
    return c.json({ setup: saved })
  } catch (error) {
    if (error instanceof PreferencesUnreadableError)
      return c.json({ error: error.message, code: error.code }, 503)
    throw error
  }
})
