import type {
  ThreadHeldTurn,
  ThreadLocation,
  ThreadOpenAsk,
} from "@worktable/types"
import { configuredMcpSurface } from "./mcp/surface.ts"
import { threadEventLocation, type ChangeEvent } from "./workspace-events.ts"
import {
  readSpace,
  readDocSourceSnapshot,
  docStat,
  getDocProvenance,
} from "./store.ts"
import { docSnapshotRevision } from "./document-content-revision.ts"
import { readWidget } from "./widget-store.ts"
import { readChangedRecord } from "./workspace-record-change.ts"
import { readThread, threadForClient, threadOpenAsks } from "./thread-store.ts"
import {
  getThreadActivity,
  getThreadHeldTurns,
} from "./thread-delivery-store.ts"
import { threadPlaces } from "./thread-places.ts"
import { logError } from "./debug-log.ts"
import { participantKey } from "./participant-store.ts"
import type { TokenIdentity } from "./token-store.ts"

// ============================================================
// Types
// ============================================================

// We use a structural type matching Bun's ServerWebSocket without importing it directly
interface WsClient {
  send(message: string): void
  close(): void
  data: {
    identity?: Pick<
      TokenIdentity,
      "agent" | "principal" | "operatorVerification"
    >
    spaceId: string
    canAccess?: (spaceId?: string, edit?: boolean) => boolean
    /** Threads outside every Space; agents need an explicit grant. */
    canAccessWorktableThreads?: () => boolean
    credentialRevoked?: boolean
    canReadDocs?: boolean
    canReadWidgets?: boolean
    canReadRecords?: boolean
    canReadAnnotations?: boolean
    canReadThreads?: boolean
    threadScope?: boolean
  }
}

interface OutgoingMessage {
  type:
    | "space_update"
    | "doc_update"
    | "doc_deleted"
    | "doc_links_update"
    | "embedded_files_update"
    | "widget_update"
    | "widget_moved"
    | "widget_deleted"
    | "record_update"
    | "record_deleted"
    | "record_collection_update"
    | "annotation_update"
    | "annotation_deleted"
    | "thread_update"
    | "thread_deleted"
    | "thread_activity"
    | "thread_places"
    | "participants_update"
    | "spaces_changed"
    | "share_policy_changed"
    | "space_sharing_changed"
    | "navigation_changed"
    | "setup_changed"
    | "thread_guests_changed"
    | "visitor_comments_changed"
    | "storage_counted"
    | "pending_changed"
    | "work_changed"
    | "error"
    | "subscribed"
  revision?: number
  spaceId?: string
  location?: ThreadLocation
  docPath?: string
  widgetId?: string
  previousWidgetId?: string
  collectionId?: string
  recordId?: string
  threadId?: string
  data?: unknown
  /** On thread_activity: who holds a turn in the thread now (preview). */
  turns?: ThreadHeldTurn[]
  /** Which reading of the delivery state `turns` is from (preview). */
  turnsVersion?: number
  /** On thread_update: the asks the thread still waits on (preview). */
  openAsks?: ThreadOpenAsk[]
  error?: string
}

// ============================================================
// WsManager — tracks live subscriptions
// ============================================================

export class WsManager {
  // Map from spaceId -> set of ws clients
  private subscriptions: Map<string, Set<WsClient>> = new Map()

  subscribe(ws: WsClient, spaceId: string): void {
    if (!this.subscriptions.has(spaceId)) {
      this.subscriptions.set(spaceId, new Set())
    }
    this.subscriptions.get(spaceId)!.add(ws)
  }

  unsubscribe(ws: WsClient): void {
    for (const [spaceId, clients] of this.subscriptions) {
      clients.delete(ws)
      if (clients.size === 0) {
        this.subscriptions.delete(spaceId)
      }
    }
  }

  async handleChange(event: ChangeEvent): Promise<void> {
    // Space metadata (name, icon, doc order/sort) renders in every client's
    // sidebar, but clients only subscribe to a few spaces — notify everyone
    // BEFORE the subscriber guard, or a change to an unwatched space would
    // never invalidate anyone's spaces list.
    if (event.type === "space") {
      this.broadcastAll({ type: "spaces_changed" })
    }

    if (
      event.type === "thread" ||
      event.type === "threadCollectionReconcile" ||
      event.type === "threadActivity"
    ) {
      await this.handleThreadChange(event)
      return
    }
    if (event.type === "threadPlaces") {
      const location = event.location
      const spaceId = location.kind === "space" ? location.spaceId : undefined
      const message: OutgoingMessage = {
        type: "thread_places",
        location,
        spaceId,
        threadId: event.threadId,
        data: await threadPlaces(location, event.threadId),
      }
      for (const key of [THREADS_SCOPE, ...(spaceId ? [spaceId] : [])])
        this.broadcastThread(key, message)
      return
    }
    if (event.type === "participants") {
      if (event.spaceId) {
        this.broadcast(event.spaceId, {
          type: "participants_update",
          spaceId: event.spaceId,
        })
      } else {
        this.broadcast(THREADS_SCOPE, { type: "participants_update" })
      }
      return
    }
    if (event.type === "workspaceReset") {
      this.broadcastAll({ type: "spaces_changed" })
      return
    }

    // The phone app holds one connection for the whole Worktable. It hears which
    // Space changed, and reads what it shows of it again.
    this.broadcast(THREADS_SCOPE, {
      type: "work_changed",
      spaceId: event.spaceId,
    })

    const clients = this.subscriptions.get(event.spaceId)
    if (!clients || clients.size === 0) return

    try {
      if (event.type === "space") {
        const { data, error } = await readSpace(event.spaceId)
        if (error || !data) return

        const msg: OutgoingMessage = {
          type: "space_update",
          spaceId: event.spaceId,
          data,
        }
        this.broadcast(event.spaceId, msg)
      } else if (event.type === "widget") {
        const { data, error } = await readWidget(event.spaceId, event.widgetId)
        if (error || !data) return

        const msg: OutgoingMessage = {
          type: "widget_update",
          spaceId: event.spaceId,
          widgetId: event.widgetId,
          data,
        }
        this.broadcast(event.spaceId, msg)
      } else if (event.type === "record") {
        const { data, error } = await readChangedRecord(event)
        const msg: OutgoingMessage =
          error || !data
            ? {
                type: "record_deleted",
                spaceId: event.spaceId,
                collectionId: event.collectionId,
                recordId: event.recordId,
              }
            : {
                type: "record_update",
                spaceId: event.spaceId,
                collectionId: event.collectionId,
                recordId: event.recordId,
                data,
              }
        this.broadcast(event.spaceId, msg)
      } else if (
        event.type === "recordCollection" ||
        event.type === "recordCollectionReconcile"
      ) {
        this.broadcast(event.spaceId, {
          type: "record_collection_update",
          spaceId: event.spaceId,
          collectionId: event.collectionId,
        })
      } else if (event.type === "docAliases") {
        // Alias changes affect doc enumeration, backlinks, and old-path
        // navigation without changing a document file. Reuse the list-level
        // doc invalidation signal (no docPath) so existing clients refetch.
        this.broadcast(event.spaceId, {
          type: "doc_update",
          spaceId: event.spaceId,
        })
      } else if (event.type === "documentCorpus") {
        this.broadcast(event.spaceId, {
          type: "doc_update",
          spaceId: event.spaceId,
        })
      } else if (event.type === "doc") {
        const snapshot = await readDocSourceSnapshot(
          event.spaceId,
          event.docPath
        )
        const content = snapshot.result.data
        if (!content) {
          // File was deleted
          const msg: OutgoingMessage = {
            type: "doc_deleted",
            spaceId: event.spaceId,
            docPath: event.docPath,
          }
          this.broadcast(event.spaceId, msg)
          return
        }

        const statResult = await docStat(event.spaceId, event.docPath)
        const provenance = await getDocProvenance(event.spaceId, event.docPath)
        // The revision of the content sent here, so the app can keep both.
        const revision = docSnapshotRevision(snapshot)
        const msg: OutgoingMessage = {
          type: "doc_update",
          spaceId: event.spaceId,
          docPath: event.docPath,
          data: {
            path: event.docPath,
            content,
            format: snapshot.result.format,
            updatedAt: statResult?.updatedAt ?? Date.now(),
            provenance,
            ...(revision ? { revision } : {}),
          },
        }
        this.broadcast(event.spaceId, msg)
      }
    } catch (err) {
      console.error("[WsManager] handleChange error:", logError(err))
    }
  }

  private async handleThreadChange(
    event: Extract<
      ChangeEvent,
      {
        type: "thread" | "threadCollectionReconcile" | "threadActivity"
      }
    >
  ): Promise<void> {
    const location = threadEventLocation(event)
    const spaceId = location.kind === "space" ? location.spaceId : undefined
    const keys = [THREADS_SCOPE, ...(spaceId ? [spaceId] : [])]
    if (event.type === "threadCollectionReconcile") {
      for (const key of keys) {
        this.broadcast(key, {
          type: "thread_update",
        })
      }
      return
    }

    let thread: Awaited<ReturnType<typeof readThread>> | undefined
    try {
      thread = await readThread(location, event.threadId)
    } catch {
      // A missing file is represented as a deletion for every workspace
      // client with thread read access.
    }
    const message: OutgoingMessage =
      event.type === "threadActivity"
        ? {
            type: "thread_activity",
            location,
            spaceId,
            threadId: event.threadId,
            data: await getThreadActivity(
              location,
              event.threadId,
              event.messageId,
              event.identityId
            ),
            // Who holds a turn there now, for the typing row (preview).
            ...(configuredMcpSurface() === "preview"
              ? await heldTurnsMessage(location, event.threadId)
              : {}),
          }
        : thread
          ? {
              type: "thread_update",
              location,
              spaceId,
              threadId: event.threadId,
              data: threadForClient(thread),
              ...(configuredMcpSurface() === "preview"
                ? { openAsks: threadOpenAsks(thread) }
                : {}),
            }
          : {
              type: "thread_deleted",
              location,
              spaceId,
              threadId: event.threadId,
            }
    for (const key of keys) {
      this.broadcastThread(key, message, thread)
      if (event.type === "thread") {
        // Detail subscribers receive the payload above. The payload-free event
        // names the thread so clients refresh only the lists whose ordering or
        // excerpt may change; one without a thread asks for a full reconcile.
        this.broadcast(key, {
          type: "thread_update",
          location,
          spaceId,
          threadId: event.threadId,
        })
      }
    }
  }

  broadcast(spaceId: string, msg: OutgoingMessage): void {
    const clients = this.subscriptions.get(spaceId)
    if (!clients) return

    const json = JSON.stringify(msg)
    const dead: WsClient[] = []

    for (const ws of clients) {
      if (!canReceive(ws, msg)) continue
      try {
        ws.send(json)
      } catch {
        dead.push(ws)
      }
    }

    for (const ws of dead) {
      this.unsubscribe(ws)
    }
  }

  private broadcastThread(
    spaceId: string,
    msg: OutgoingMessage,
    _thread?: Awaited<ReturnType<typeof readThread>>
  ): void {
    const clients = this.subscriptions.get(spaceId)
    if (!clients) return

    const json = JSON.stringify(msg)
    const dead: WsClient[] = []
    for (const ws of clients) {
      const authorized = canReceive(ws, msg) && ws.data.canReadThreads === true
      if (!authorized) continue
      try {
        ws.send(json)
      } catch {
        dead.push(ws)
      }
    }

    for (const ws of dead) {
      this.unsubscribe(ws)
    }
  }

  broadcastAll(msg: OutgoingMessage): void {
    const json = JSON.stringify(msg)
    const dead: WsClient[] = []

    for (const clients of this.subscriptions.values()) {
      for (const ws of clients) {
        if (!canReceive(ws, msg)) continue
        try {
          ws.send(json)
        } catch {
          dead.push(ws)
        }
      }
    }

    for (const ws of dead) {
      this.unsubscribe(ws)
    }
  }

  /** One person's own sockets, wherever they are subscribed. */
  sendToPerson(personKey: string, msg: OutgoingMessage): void {
    this.sendToPeople((identity) => participantKey(identity) === personKey, msg)
  }

  /** Whether this person has Worktable open somewhere. */
  hasPerson(personKey: string): boolean {
    for (const clients of this.subscriptions.values())
      for (const { data } of clients)
        if (
          !data.credentialRevoked &&
          data.identity?.principal.type === "human" &&
          !data.identity.agent &&
          participantKey(data.identity) === personKey
        )
          return true
    return false
  }

  /** The sockets of every person `matches`, never an agent's. */
  sendToPeople(
    matches: (identity: Pick<TokenIdentity, "agent" | "principal">) => boolean,
    msg: OutgoingMessage,
    editSpace?: string
  ): void {
    const json = JSON.stringify(msg)
    const sent = new Set<WsClient>()
    const dead: WsClient[] = []
    for (const clients of this.subscriptions.values()) {
      for (const ws of clients) {
        const identity = ws.data.identity
        if (sent.has(ws) || ws.data.credentialRevoked || !identity) continue
        if (identity.agent || identity.principal.type !== "human") continue
        if (
          editSpace &&
          (identity.agent !== null ||
            identity.operatorVerification ||
            !ws.data.canAccess?.(editSpace, true))
        )
          continue
        if (!matches(identity)) continue
        sent.add(ws)
        try {
          ws.send(json)
        } catch {
          dead.push(ws)
        }
      }
    }
    for (const ws of dead) {
      this.unsubscribe(ws)
    }
  }

  /** Private visitor notices require a person with current Edit access. */
  sendToPeopleWithAccess(spaceId: string, msg: OutgoingMessage): void {
    this.sendToPeople(() => true, msg, spaceId)
  }

  closeAll(): void {
    for (const clients of this.subscriptions.values()) {
      for (const ws of clients) {
        try {
          ws.close()
        } catch {
          // The transport may already have completed its close handshake.
        }
      }
    }
    this.subscriptions.clear()
  }

  subscriberCount(spaceId?: string): number {
    if (spaceId) {
      return this.subscriptions.get(spaceId)?.size ?? 0
    }
    let total = 0
    for (const clients of this.subscriptions.values()) {
      total += clients.size
    }
    return total
  }
}

function canReceive(ws: WsClient, msg: OutgoingMessage): boolean {
  if (ws.data.credentialRevoked) return false
  const spaceId =
    msg.spaceId ??
    (msg.location?.kind === "space" ? msg.location.spaceId : undefined)
  if (ws.data.canAccess && !ws.data.canAccess(spaceId)) return false
  if (
    msg.location?.kind === "worktable" &&
    ws.data.canAccessWorktableThreads &&
    !ws.data.canAccessWorktableThreads()
  )
    return false
  switch (msg.type) {
    case "thread_guests_changed":
    case "visitor_comments_changed":
    case "pending_changed":
    case "space_sharing_changed":
      // These private events are sent to people by name, never broadcast.
      return false
    // People's own settings and sharing; agents have no use for either.
    case "share_policy_changed":
    case "storage_counted":
      return (
        ws.data.identity?.principal.type === "human" &&
        ws.data.identity.agent === null
      )
    case "doc_update":
    case "doc_deleted":
    case "doc_links_update":
    case "embedded_files_update":
      return ws.data.canReadDocs === true
    case "widget_update":
    case "widget_moved":
    case "widget_deleted":
      return ws.data.canReadWidgets === true
    case "record_update":
    case "record_deleted":
    case "record_collection_update":
      return ws.data.canReadRecords === true
    case "annotation_update":
    case "annotation_deleted":
      return ws.data.canReadAnnotations === true
    case "thread_update":
    case "thread_deleted":
    case "thread_activity":
    case "thread_places":
    case "participants_update":
      return ws.data.canReadThreads === true
    case "space_update":
    case "spaces_changed":
    case "work_changed":
      return (
        ws.data.canReadDocs === true ||
        ws.data.canReadWidgets === true ||
        ws.data.canReadRecords === true ||
        ws.data.canReadAnnotations === true
      )
    case "navigation_changed":
    case "setup_changed":
    case "error":
    case "subscribed":
      return true
  }
}

export const wsManager = new WsManager()
export const THREADS_SCOPE = "__worktable_threads__"

/** Who holds a turn in a thread, and which reading of the state says so. */
async function heldTurnsMessage(location: ThreadLocation, threadId: string) {
  const { turns, version } = await getThreadHeldTurns(location, threadId)
  return { turns, turnsVersion: version }
}
