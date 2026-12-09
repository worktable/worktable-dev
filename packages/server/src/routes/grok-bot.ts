import { Hono } from "hono"
import { requireAgentManager } from "../auth.ts"
import { z } from "zod"
import { GrokBotEmailAddress } from "@worktable/hosted-contract"
import { messageAsks } from "@worktable/types"
import { GROK_BOT_SHORTCUT_MESSAGE, isGrokBotShortcut } from "@worktable/types"
import { listAgentConnections } from "../agent-connection-store.ts"
import { hasScope } from "../token-store.ts"
import { visibleGrokBotCandidates } from "../grok-bot-connections.ts"
import {
  GrokBotConfigurationError,
  applyGrokBotIdentityDefaults,
  readGrokBots,
  removeGrokBot,
  saveGrokBot,
  signalGrokBotChange,
  updateGrokBot,
  validateGrokWebhook,
} from "../grok-bot-store.ts"
import {
  grokBotDeliveries,
  isRetiredThreadDelivery,
  retryGrokBotDelivery,
} from "../thread-delivery-store.ts"
import {
  commentRequestOpen,
  postThreadMessageWithStored,
  readThreadMessage,
} from "../thread-service.ts"
import { notifyWorkspaceChange } from "../workspace-events.ts"
import { assertSpaceAccess, canAccessWorktableThreads } from "../team-policy.ts"
import { DEFAULT_EXECUTION_DEADLINE_MINUTES } from "../thread-delivery-store.ts"

export const grokBotRouter = new Hono()
grokBotRouter.use("*", requireAgentManager())
const saveSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    webhookUrl: z.string().max(2048).optional(),
    webhookKey: z.string().min(1).max(4096).regex(/^\S+$/).optional(),
    wakeMethod: z.enum(["webhook", "email"]).optional(),
    emailAddress: GrokBotEmailAddress.optional(),
    enabled: z.boolean().default(true),
    executionMinutes: z.number().int().min(1).max(120).default(DEFAULT_EXECUTION_DEADLINE_MINUTES),
  })
  .strict()

grokBotRouter.use("/:id/*", async (c, next) => {
  const connections = await listAgentConnections()
  const candidates = await visibleGrokBotCandidates(connections)
  if (!candidates.some((candidate) => candidate.id === c.req.param("id"))) {
    return c.json(
      { error: "Authenticated connection not found", code: "NOT_FOUND" },
      404
    )
  }
  return next()
})
grokBotRouter.put("/:id/configuration", async (c) => {
  const parsed = saveSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success)
    return c.json(
      {
        error: "Check the Bot name, notification settings and run timeout",
        code: "BAD_REQUEST",
      },
      400
    )
  const connections = await listAgentConnections()
  const candidates = await visibleGrokBotCandidates(connections)
  if (isGrokBotShortcut(parsed.data.webhookKey ?? ""))
    return c.json(
      { error: GROK_BOT_SHORTCUT_MESSAGE, code: "BAD_REQUEST" },
      400
    )
  const candidate = candidates.find(
    (candidate) => candidate.id === c.req.param("id")
  )!
  const agent = connections.find(
    (connection) => connection.participant?.id === candidate.participantId
  )
  if (agent && !hasScope(agent.scopes, "threads:write"))
    return c.json(
      {
        error:
          "Give this agent Edit or Read and Reply access before connecting Grok Bot",
        code: "BAD_REQUEST",
      },
      400
    )
  const previous = (await readGrokBots()).find(
    (entry) => entry.connectionId === candidate.id
  )
  const wakeMethod = parsed.data.wakeMethod ?? previous?.wakeMethod ?? "webhook"
  let webhookUrl = ""
  let webhookKey = ""
  let emailAddress: string | undefined
  try {
    if (wakeMethod === "email") {
      const email = GrokBotEmailAddress.safeParse(
        parsed.data.emailAddress ?? previous?.emailAddress
      )
      if (!email.success)
        throw new Error("Enter your Bot's mail.grokbot.com address")
      emailAddress = email.data
    } else {
      webhookUrl = validateGrokWebhook(
        parsed.data.webhookUrl ?? previous?.webhookUrl ?? ""
      )
      webhookKey = parsed.data.webhookKey ?? previous?.webhookKey ?? ""
      if (!webhookKey) throw new Error("Enter the routine's webhook key")
    }
  } catch (error) {
    return c.json({ error: (error as Error).message, code: "BAD_REQUEST" }, 400)
  }
  const changed =
    previous?.wakeMethod !== wakeMethod ||
    previous?.webhookUrl !== webhookUrl ||
    previous?.webhookKey !== webhookKey ||
    previous?.emailAddress !== emailAddress
  if (
    previous &&
    !previous.removed &&
    !changed &&
    parsed.data.name &&
    previous.enabled === parsed.data.enabled &&
    previous.executionMinutes === parsed.data.executionMinutes
  ) {
    await applyGrokBotIdentityDefaults(previous, parsed.data.name)
    notifyWorkspaceChange({ type: "participants" })
    return c.json({ ok: true })
  }
  try {
    await saveGrokBot(
      {
        connectionId: candidate.id,
        principalId: candidate.principalId,
        participantId: candidate.participantId,
        participantKey: candidate.participantKey,
        webhookUrl,
        webhookKey,
        wakeMethod,
        ...(emailAddress ? { emailAddress } : {}),
        executionMinutes: parsed.data.executionMinutes,
        enabled: parsed.data.enabled,
        ...(!changed && previous?.verifiedAt
          ? { verifiedAt: previous.verifiedAt }
          : {}),
        ...(!changed && previous?.probe ? { probe: previous.probe } : {}),
      },
      parsed.data.name
    )
  } catch (error) {
    if (error instanceof GrokBotConfigurationError)
      return c.json({ error: error.message, code: "CONFLICT" }, 409)
    throw error
  }
  notifyWorkspaceChange({ type: "participants" })
  return c.json({ ok: true })
})
grokBotRouter.delete("/:id/configuration", async (c) => {
  await removeGrokBot(c.req.param("id"), {
    forgetIdentity: c.req.query("disconnect") === "1",
  })
  notifyWorkspaceChange({ type: "participants" })
  return c.json({ ok: true })
})
grokBotRouter.post("/:id/check", async (c) => {
  const connection = (await readGrokBots()).find(
    (entry) => entry.connectionId === c.req.param("id")
  )
  if (!connection?.enabled)
    return c.json(
      { error: "Save and enable the routine first", code: "BAD_REQUEST" },
      400
    )
  if (connection.probe) return c.json({ ok: true, probe: connection.probe })
  const agent = (await listAgentConnections()).find(
    (a) => a.participant?.id === connection.participantId
  )
  const spaceId = agent?.spaceIds?.[0]
  const { result, message } = await postThreadMessageWithStored(
    c.get("identity"),
    {
      location: spaceId ? { kind: "space", spaceId } : { kind: "worktable" },
      title: `Grok Bot connection check ${connection.generation.slice(0, 8)}`,
      to: connection.participantId,
      body: "Worktable connection check. Accept this delivery, then reply on this thread with: Grok Bot is connected. Do not use other connected apps or change any files. Include this message's responseTo and the current deliveryLeaseId.",
      idempotencyKey: `grok-check:${connection.generation}`,
      expectsReply: true,
    }
  )
  const probe = {
    location: result.location,
    threadId: result.threadId,
    messageId: result.messageId,
    identityId: message.responseRequest!.identityId,
  }
  if (
    !(await updateGrokBot(connection, {
      probe,
      error: undefined,
      wake: undefined,
    }))
  ) {
    return c.json(
      {
        error: "The connection changed; start the check again",
        code: "CONFLICT",
      },
      409
    )
  }
  signalGrokBotChange()
  notifyWorkspaceChange({ type: "participants" })
  return c.json({ ok: true, probe })
})
async function threadRequestOpen(
  identity: Parameters<typeof readThreadMessage>[0],
  delivery: Parameters<typeof readThreadMessage>[1] & { identityId: string }
): Promise<boolean> {
  const { thread, message } = await readThreadMessage(identity, delivery)
  return messageAsks(thread, message).some(
    (ask) => ask.status === "open" && ask.identityId === delivery.identityId
  )
}

grokBotRouter.post("/:id/retry", async (c) => {
  const connection = (await readGrokBots()).find(
    (entry) => entry.connectionId === c.req.param("id")
  )
  if (!connection?.enabled)
    return c.json(
      { error: "Enable the routine first", code: "BAD_REQUEST" },
      400
    )
  const deliveries = await grokBotDeliveries(connection.participantId)
  const uncertain =
    deliveries.find((d) => d.error?.code === "REMOTE_EXECUTION_UNCONFIRMED") ??
    deliveries.find((d) => d.state === "failed" && !isRetiredThreadDelivery(d))
  if (uncertain) {
    if (uncertain.location.kind === "space")
      assertSpaceAccess(uncertain.location.spaceId, "edit")
    else if (!canAccessWorktableThreads("edit"))
      return c.json({ error: "Forbidden", code: "FORBIDDEN" }, 403)
    if (
      uncertain.comment
        ? uncertain.location.kind !== "space" ||
          !(await commentRequestOpen(
            uncertain.location.spaceId,
            uncertain.threadId,
            uncertain.messageId,
            connection.participantId
          ))
        : !(await threadRequestOpen(c.get("identity"), uncertain))
    ) {
      return c.json(
        { error: "This assignment is no longer open", code: "CONFLICT" },
        409
      )
    }
    await retryGrokBotDelivery({
      ...uncertain,
      participantId: connection.participantId,
    })
  }
  const missingProbe = deliveries.some(
    (d) =>
      d.messageId === connection.probe?.messageId && isRetiredThreadDelivery(d)
  )
  await updateGrokBot(connection, {
    error: undefined,
    wake: undefined,
    ...(missingProbe ? { probe: undefined } : {}),
  })
  signalGrokBotChange()
  notifyWorkspaceChange({ type: "participants" })
  return c.json({ ok: true })
})
