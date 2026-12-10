import {
  createChannelPluginBase,
  createChatChannelPlugin,
  type OpenClawConfig,
} from "openclaw/plugin-sdk/channel-core"
import { getRuntimeConfig } from "openclaw/plugin-sdk/runtime-config-snapshot"
import {
  accessSettingsToKeep,
  memberId,
  sameAddress,
  type WorktableAccess,
} from "./access.js"
import {
  accountSection,
  channelSection,
  DEFAULT_ACCOUNT_ID,
  listAccountIds,
  mcpServerName,
  withAccountSection,
} from "./accounts.js"
import type {
  WorktableChannelAccount,
  WorktableClient,
  WorktableLabel,
  WorktableThreadSummary,
} from "./types.js"

const CHANNEL_ID = "worktable"

/** Each running account's Library skills, by account. */
const runningLibraries = new Map<string, { refresh(): Promise<boolean> }>()

export function resolveWorktableAccount(
  cfg: OpenClawConfig,
  accountId?: string | null
): WorktableChannelAccount {
  const id = accountId ?? DEFAULT_ACCOUNT_ID
  const section = accountSection(channelSection(cfg), id)
  const token = typeof section.token === "string" ? section.token : ""
  return {
    accountId: id,
    enabled: section.enabled !== false,
    server: typeof section.server === "string" ? section.server : "",
    token,
    needsReconnect:
      !token &&
      (section.authMode === "agent-registration" ||
        section.agentAuth !== undefined ||
        section.pendingAgentAuth !== undefined),
    participantName:
      typeof section.participantName === "string"
        ? section.participantName
        : undefined,
    defaultSpaceId:
      typeof section.defaultSpaceId === "string"
        ? section.defaultSpaceId
        : undefined,
    pendingPairingCode:
      typeof section.pendingPairingCode === "string"
        ? section.pendingPairingCode
        : undefined,
    ownerMemberId: memberId(section.ownerMemberId),
    // On unless the owner turned it off.
    trustOwnAgents: section.trustOwnAgents !== false,
    trustAllMembers: section.trustAllMembers === true,
    trustAllAgents: section.trustAllAgents === true,
    mcpServer: mcpServerName(id),
  }
}

/** Every Worktable this OpenClaw is connected to, enabled and with a token. */
export function connectedWorktableAccounts(
  cfg: OpenClawConfig
): WorktableChannelAccount[] {
  return listAccountIds(channelSection(cfg))
    .map((id) => resolveWorktableAccount(cfg, id))
    .filter((account) => account.enabled && accountIsConfigured(account))
}

/** Who this connection takes direction from, as its settings stand. */
export function worktableAccess(
  account: WorktableChannelAccount
): WorktableAccess {
  return {
    ownerMemberId: account.ownerMemberId,
    trustOwnAgents: account.trustOwnAgents,
    trustAllMembers: account.trustAllMembers,
    trustAllAgents: account.trustAllAgents,
  }
}

/**
 * The rule as saved now, read from storage for each message. The owner's
 * trust settings do not restart the channel, so a change, above all turning
 * one off, must hold for the very next message.
 */
export function savedWorktableAccess(accountId?: string): WorktableAccess {
  return worktableAccess(
    resolveWorktableAccount(
      getRuntimeConfig({ pin: false, skipPluginValidation: true }),
      accountId
    )
  )
}

/**
 * Whether a Worktable too old to say who connected its agents has one
 * person: it answers that it is not a Team Worktable. Then every person it
 * lists is its owner and every agent is the owner's. Anything else, an
 * unreachable Worktable included, is not known to be one person's.
 */
export async function isOnePersonWorktable(
  server: string,
  token: string
): Promise<boolean> {
  if (!server || !token) return false
  try {
    const response = await fetch(`${server.replace(/\/+$/, "")}/api/team`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) return false
    const team = (await response.json()) as { enabled?: unknown } | null
    return team?.enabled === false
  } catch {
    return false
  }
}

function accountIsConfigured(account: WorktableChannelAccount): boolean {
  return Boolean(account.server && account.token)
}

/**
 * What to do about a connection made with Agent Registration. Worktable
 * Cloud refuses its credential, so it has to be connected again.
 */
export function reconnectMessage(account: WorktableChannelAccount): string {
  return `This connection was made with Agent Registration, which Worktable no longer accepts. Connect again: openclaw worktable connect --server ${account.server || "<address>"}`
}

async function worktableClient(account: WorktableChannelAccount) {
  const { McpWorktableClient } = await import("./worktable-client.js")
  return new McpWorktableClient(account.server, account.token)
}

/**
 * Which Worktable an account reaches, as agent previews name it; null with
 * previews off, undefined when it couldn't be asked.
 */
async function worktableLabel(
  account: WorktableChannelAccount
): Promise<WorktableLabel | null | undefined> {
  const { McpWorktableClient } = await import("./worktable-client.js")
  const client = new McpWorktableClient(account.server, account.token)
  try {
    return await client.worktable(AbortSignal.timeout(10_000))
  } catch {
    return undefined
  } finally {
    await client.close()
  }
}

async function withClient<T>(
  account: WorktableChannelAccount,
  run: (client: WorktableClient) => Promise<T>
): Promise<T> {
  const client = await worktableClient(account)
  try {
    return await run(client)
  } finally {
    await client.close()
  }
}

/** The comments a recovered turn answers, named in its target. */
const COMMENTS_TARGET =
  /^comments:([A-Za-z0-9][A-Za-z0-9_-]*)\/(ann_[A-Za-z0-9_-]+(?:,ann_[A-Za-z0-9_-]+)*)$/

export function resolveWorktableCommentsTarget(
  target: string
): { spaceId: string; annotationIds: string[] } | null {
  const match = COMMENTS_TARGET.exec(target)
  return match
    ? { spaceId: match[1]!, annotationIds: match[2]!.split(",") }
    : null
}

function normalizeTarget(raw: string): string | undefined {
  const target = raw.trim()
  if (COMMENTS_TARGET.test(target)) return target
  if (
    /^thread:[A-Za-z0-9][A-Za-z0-9_-]*\/thr_[A-Za-z0-9_-]+(?:\/idt_[A-Za-z0-9_-]+)?$/.test(
      target
    )
  ) {
    return target
  }
  if (/^thread:thr_[A-Za-z0-9_-]+(?:\/idt_[A-Za-z0-9_-]+)?$/.test(target)) {
    return target
  }
  if (/^participant:ptc_[A-Za-z0-9_-]+$/.test(target)) {
    return target
  }
  if (/^ptc_[A-Za-z0-9_-]+$/.test(target)) return `participant:${target}`
  if (/^thr_[A-Za-z0-9_-]+$/.test(target)) return `thread:${target}`
  return undefined
}

/**
 * A thread target's Space, thread and, for an identity other than the
 * agent's default, that identity, which what is sent there goes out as.
 */
export function resolveWorktableThreadTarget(
  target: string,
  _legacyDefaultSpaceId?: string
): { spaceId?: string; threadId: string; authorIdentityId?: string } | null {
  const qualified =
    /^thread:([A-Za-z0-9][A-Za-z0-9_-]*)\/(thr_[A-Za-z0-9_-]+)(?:\/(idt_[A-Za-z0-9_-]+))?$/.exec(
      target
    )
  if (qualified) {
    return {
      spaceId: qualified[1]!,
      threadId: qualified[2]!,
      ...(qualified[3] ? { authorIdentityId: qualified[3] } : {}),
    }
  }
  const unqualified =
    /^thread:(thr_[A-Za-z0-9_-]+)(?:\/(idt_[A-Za-z0-9_-]+))?$/.exec(target)
  return unqualified
    ? {
        threadId: unqualified[1]!,
        ...(unqualified[2] ? { authorIdentityId: unqualified[2] } : {}),
      }
    : null
}

export function worktableThreadHandle(thread: WorktableThreadSummary): string {
  const spaceId =
    thread.spaceId ??
    (thread.location?.kind === "space" ? thread.location.spaceId : undefined)
  return spaceId ? `thread:${spaceId}/${thread.id}` : `thread:${thread.id}`
}

export async function listDirectoryThreads(
  client: Pick<WorktableClient, "listThreads">,
  legacyDefaultSpaceId?: string
): Promise<WorktableThreadSummary[]> {
  try {
    return await client.listThreads()
  } catch (unscopedError) {
    const invalidParams =
      typeof unscopedError === "object" &&
      unscopedError !== null &&
      "code" in unscopedError &&
      unscopedError.code === -32602
    if (!legacyDefaultSpaceId || !invalidParams) throw unscopedError
    try {
      return await client.listThreads(legacyDefaultSpaceId)
    } catch {
      throw unscopedError
    }
  }
}

/**
 * Completes a new pairing on the first successful connection only. Clearing
 * the saved code does not restart the channel, so later reconnects must not
 * repeat a completion Worktable has already accepted. A failed attempt is
 * retried on the next connection.
 */
export function pairingCompletionOnce(
  pairingCode: string | undefined,
  complete: (pairingCode: string) => Promise<void>
): () => Promise<void> {
  let pending = pairingCode
  return async () => {
    if (!pending) return
    await complete(pending)
    pending = undefined
  }
}

/** Settings a running account reads from storage, or not at all. */
const NOOP_SETTINGS = [
  "pendingPairingCode",
  "agentConfig",
  "trustOwnAgents",
  "trustAllMembers",
  "trustAllAgents",
]

const base = createChannelPluginBase<WorktableChannelAccount>({
  id: CHANNEL_ID,
  meta: {
    label: "Worktable",
    selectionLabel: "Worktable",
    docsPath: "/channels/worktable",
    blurb: "Durable Worktable threads with agent-session continuity.",
    markdownCapable: true,
    showInSetup: true,
  },
  capabilities: {
    chatTypes: ["direct", "thread"],
    reply: true,
    threads: true,
    blockStreaming: false,
  },
  config: {
    listAccountIds: (cfg) => listAccountIds(channelSection(cfg)),
    defaultAccountId: () => DEFAULT_ACCOUNT_ID,
    resolveAccount: resolveWorktableAccount,
    inspectAccount(cfg, accountId) {
      const account = resolveWorktableAccount(cfg, accountId)
      return {
        enabled: account.enabled,
        configured: accountIsConfigured(account),
        tokenStatus: accountIsConfigured(account) ? "available" : "missing",
        // OpenClaw never starts an account that is not configured. Its
        // channel status shows this as the reason.
        ...(account.needsReconnect
          ? { stateReason: reconnectMessage(account) }
          : {}),
      }
    },
    isEnabled: (account) => account.enabled,
    isConfigured: accountIsConfigured,
    // The same reason, where OpenClaw asks for it without an inspection.
    unconfiguredReason: (account) =>
      account.needsReconnect ? reconnectMessage(account) : "not configured",
  },
  setup: {
    // Another Worktable is added beside the flat section, which stays the
    // default account; hosts that know this don't move it into `accounts`.
    ...({ configPromotion: "preserve-root" } as object),
    applyAccountConfig({ cfg, accountId, input }) {
      const id = accountId || DEFAULT_ACCOUNT_ID
      const channel = channelSection(cfg)
      const section = { ...accountSection(channel, id) }
      const server = input.url ?? input.baseUrl
      // A token given by hand names no approver. The one on record stays only
      // for the same Worktable address.
      const access =
        sameAddress(section.server, server)
          ? accessSettingsToKeep(section, {
              server,
              ownerMemberId: section.ownerMemberId,
            })
          : {}
      // What an Agent Registration connection left behind goes with it.
      delete section.authMode
      delete section.agentAuth
      delete section.pendingAgentAuth
      delete section.ownerMemberId
      delete section.trustAllMembers
      delete section.trustAllAgents
      const channels = {
        ...(cfg.channels as Record<string, unknown> | undefined),
        [CHANNEL_ID]: withAccountSection(channel, id, {
          ...section,
          ...access,
          enabled: true,
          server,
          token: input.token,
        }),
      }
      return { ...cfg, channels } as OpenClawConfig
    },
    validateInput({ cfg, input }) {
      if (!input.url && !input.baseUrl) return "--url is required"
      if (!input.token) return "--token is required"
      return null
    },
  },
})

export const worktableChannel = createChatChannelPlugin({
  base: {
    ...base,
    capabilities: base.capabilities!,
    config: base.config!,
    reload: {
      configPrefixes: [`channels.${CHANNEL_ID}`],
      // The running channel clears its pairing code once Worktable confirms
      // it. Nothing reads the code after that, and replacing the plugin for
      // that write left the channel stopped until the Gateway restarted.
      // The trust settings are read from storage for every message instead.
      noopPrefixes: NOOP_SETTINGS.flatMap((key) => [
        `channels.${CHANNEL_ID}.${key}`,
        `channels.${CHANNEL_ID}.accounts.*.${key}`,
      ]),
      // A Worktable connected or changed restarts only its own account: each
      // reads its own settings and never another's. Hosts before 2026.10
      // restart the channel.
      ...({ accountScopedRestart: true } as object),
    },
    gateway: {
      async startAccount(ctx) {
        if (!accountIsConfigured(ctx.account)) {
          throw new Error(
            ctx.account.needsReconnect
              ? reconnectMessage(ctx.account)
              : "Worktable channel is not configured"
          )
        }
        const [
          { OpenClawAgentDispatcher },
          { WorktableConnector },
          { createOpenClawReplyOutbox },
          { keepToolsOnConnection },
          { startLibrary },
          { keepToolEntries, routedHandle },
        ] = await Promise.all([
          import("./openclaw-dispatcher.js"),
          import("./connector.js"),
          import("./reply-outbox.js"),
          import("./own-connection.js"),
          import("./library.js"),
          import("./tool-entry.js"),
        ])
        // The agent's Worktable tools act as this connection's member; a
        // check that fails waits for the next start. Then, with agent
        // previews on, one entry reaches every Worktable (tool-entry.ts).
        const accounts = connectedWorktableAccounts(ctx.cfg)
        const routesChecked = keepToolsOnConnection({
          cfg: ctx.cfg,
          account: ctx.account,
          connections: accounts,
          log: ctx.log,
        })
          .catch((error: unknown) => {
            ctx.log?.warn?.(
              `Worktable: couldn't check which connection the agent's tools use: ${error instanceof Error ? error.message : String(error)}`
            )
          })
          .then(async () => {
            const changed = await keepToolEntries({
              accountId: ctx.accountId,
              label: await worktableLabel(ctx.account),
              log: ctx.log,
            })
            // Pointers name the entry their skills are read through, and
            // the entries are shared: every account's are written again.
            if (changed)
              await Promise.all([...runningLibraries.values()].map((running) => running.refresh()))
          })
          .catch((error: unknown) => {
            ctx.log?.warn?.(
              `Worktable: couldn't update the agent's Worktable tools: ${error instanceof Error ? error.message : String(error)}`
            )
          })
        const completePairing = pairingCompletionOnce(
          ctx.account.pendingPairingCode,
          async (pairingCode) => {
            const { resumePendingPairingCompletion } =
              await import("./pairing.js")
            await resumePendingPairingCompletion({
              accountId: ctx.accountId,
              origin: ctx.account.server,
              pairingCode,
              token: ctx.account.token,
            })
          }
        )
        const connector = new WorktableConnector({
          client: await worktableClient(ctx.account),
          dispatcher: new OpenClawAgentDispatcher(ctx.cfg),
          access: () => savedWorktableAccess(ctx.accountId),
          isOnePersonWorktable: () =>
            isOnePersonWorktable(ctx.account.server, ctx.account.token),
          name: ctx.account.participantName,
          replyOutbox: createOpenClawReplyOutbox(undefined, ctx.accountId),
          accountId: ctx.accountId,
          worktableOrigin: ctx.account.server,
          logger: ctx.log,
          async onConnected() {
            await completePairing()
          },
          onConnectionState(state) {
            const now = Date.now()
            ctx.setStatus({
              ...ctx.getStatus(),
              configured: true,
              enabled: true,
              running: true,
              linked: state.connected,
              connected: state.connected,
              statusState: state.connected ? "connected" : "disconnected",
              lastConnectedAt: state.connected
                ? now
                : ctx.getStatus().lastConnectedAt,
              lastDisconnect: state.connected
                ? ctx.getStatus().lastDisconnect
                : { at: now, error: state.errorCode },
              lastError: state.connected ? null : state.errorCode,
            })
          },
        })
        ctx.setStatus({
          ...ctx.getStatus(),
          configured: true,
          enabled: true,
          running: true,
          linked: false,
          connected: false,
          statusState: "connecting",
        })
        // This Worktable's Library skills among OpenClaw's, while it runs.
        const skills = startLibrary(
          ctx.account,
          () => worktableClient(ctx.account),
          undefined,
          () => routedHandle(ctx.cfg, ctx.accountId),
          // Its first pointers wait for this start's route check.
          routesChecked
        )
        runningLibraries.set(ctx.accountId, skills)
        try {
          await connector.run(ctx.abortSignal)
        } finally {
          skills.stop()
          if (runningLibraries.get(ctx.accountId) === skills) runningLibraries.delete(ctx.accountId)
          ctx.setStatus({
            ...ctx.getStatus(),
            running: false,
            linked: false,
            connected: false,
            statusState: "disconnected",
          })
        }
      },
    },
    directory: {
      async listPeers({ cfg, accountId }) {
        const account = resolveWorktableAccount(cfg, accountId)
        return withClient(account, async (client) =>
          (await client.participants()).map((participant) => ({
            kind: "user" as const,
            id: `participant:${participant.id}`,
            name: participant.name,
            handle: `participant:${participant.id}`,
          }))
        )
      },
      async listGroups({ cfg, accountId }) {
        const account = resolveWorktableAccount(cfg, accountId)
        return withClient(account, async (client) =>
          (await listDirectoryThreads(client, account.defaultSpaceId)).map(
            (thread) => {
              const handle = worktableThreadHandle(thread)
              return {
                kind: "group" as const,
                id: handle,
                name: thread.title,
                handle,
              }
            }
          )
        )
      },
    },
    messaging: {
      targetPrefixes: ["participant:", "thread:", "comments:"],
      normalizeTarget,
      inferTargetChatType: ({ to }) =>
        to.startsWith("thread:") ? "group" : "direct",
      resolveSessionConversation({ rawId }) {
        const target = normalizeTarget(rawId)
        if (!target?.startsWith("thread:")) return null
        return { id: target }
      },
      resolveSessionTarget({ id }) {
        return normalizeTarget(id)
      },
    },
  },
  threading: { topLevelReplyToMode: "reply" },
  outbound: {
    attachedResults: {
      channel: CHANNEL_ID,
      async sendText(ctx) {
        const account = resolveWorktableAccount(ctx.cfg, ctx.accountId)
        const target = normalizeTarget(ctx.to)
        if (!target) throw new Error(`Invalid Worktable target: ${ctx.to}`)
        const [
          { isRestartNotice },
          { createOpenClawReplyOutbox: outboxFor, keepsRecoveredAnswer },
        ] = await Promise.all([
            import("./connector.js"),
            import("./reply-outbox.js"),
          ])
        // OpenClaw's own notices about a restart are never posted.
        if (isRestartNotice(ctx.text)) return { messageId: "", conversationId: target }
        // OpenClaw finished a turn on its own after a restart. Worktable hands
        // that turn back, and the answer is posted under its lease then: it
        // is kept for the turn, not posted here on its own.
        // Storage errors propagate, so OpenClaw sends it again rather than
        // the answer being posted on its own or lost.
        const kept = outboxFor(undefined, account.accountId)
        const running = await kept.pendingTurn(target)
        if (running && keepsRecoveredAnswer(running.eventId)) {
          const { splitTopic: topicOf } = await import("./thread-topic.js")
          const earlier = await kept.get(running.eventId)
          // OpenClaw may send an answer in parts: a later part is added to
          // what is kept, and a part sent again is kept once.
          if (earlier && earlier.body.includes(ctx.text.trim()))
            return { messageId: `kept:${running.eventId}`, conversationId: target }
          const { topic, body } =
            running.nameThread && !earlier
              ? topicOf(ctx.text)
              : { topic: undefined, body: ctx.text }
          const reply = earlier
            ? { ...earlier, body: `${earlier.body}\n\n${body}` }
            : { ...running.reply, body, ...(topic ? { title: topic } : {}) }
          if (earlier) await kept.delete(running.eventId)
          await kept.put(running.eventId, reply)
          return { messageId: `kept:${running.eventId}`, conversationId: target }
        }
        // A turn about comments, finished after a restart: its answer goes on
        // the ones still waiting, not into a thread.
        const commentsTarget = resolveWorktableCommentsTarget(target)
        if (commentsTarget) {
          const answered = await withClient(account, (client) =>
            client.answerComments({
              ...commentsTarget,
              body: ctx.text,
              ...(ctx.deliveryQueueId ? { deliveryId: ctx.deliveryQueueId } : {}),
            })
          )
          return { messageId: answered[0] ?? "", conversationId: target }
        }
        const threadTarget = target.startsWith("thread:")
          ? resolveWorktableThreadTarget(target)
          : null
        // An answer to a turn that asked for a topic, finished after a
        // restart: its first line names the thread, as the turn would have.
        const [{ createOpenClawReplyOutbox }, { splitTopic }] =
          await Promise.all([
            import("./reply-outbox.js"),
            import("./thread-topic.js"),
          ])
        const outbox = createOpenClawReplyOutbox(undefined, account.accountId)
        const asked =
          threadTarget !== null &&
          (await outbox.askedTopic(target).catch(() => false))
        const { topic, body } = asked
          ? splitTopic(ctx.text)
          : { topic: undefined, body: ctx.text }
        const result = await withClient(account, (client) =>
          client.post({
            ...(threadTarget
              ? threadTarget
              : {
                  to: target.slice("participant:".length),
                  ...(account.defaultSpaceId
                    ? { spaceId: account.defaultSpaceId }
                    : {}),
                }),
            body,
            ...(topic ? { title: topic } : {}),
            idempotencyKey:
              ctx.deliveryQueueId ?? `openclaw-out:${crypto.randomUUID()}`,
          })
        )
        // The ask stays: OpenClaw may send this again under the same key, and
        // it must read the same. The thread's next turn clears it.
        return {
          messageId: result.messageId,
          conversationId: result.threadId,
        }
      },
    },
    base: {
      deliveryMode: "direct",
      resolveTarget({ to }) {
        const target = to ? normalizeTarget(to) : undefined
        return target
          ? { ok: true, to: target }
          : { ok: false, error: new Error("A Worktable target is required") }
      },
    },
  },
})
