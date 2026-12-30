import { alertGuestReview } from "./thread-alerts.ts"
import { createHash, randomBytes } from "node:crypto"
import type {
  GuestQuestion,
  GuestSettings,
  ThreadLocation,
} from "@worktable/types"
import {
  guestDatabase,
  notifyStoreChange,
  visitorCommentStoreFile,
} from "./visitor-comment-store.ts"
import {
  visitorCommentNamespace,
  visitorNamespaceStillCurrent,
} from "./visitor-comment-access.ts"
import { withAdmittedRoom } from "./storage-limit.ts"
import { noteStorageChange } from "./storage-usage.ts"
import {
  onWorkspaceDrain,
  isWorkspaceDraining,
} from "./workspace-request-lifecycle.ts"
import { onWorkspaceChange } from "./workspace-events.ts"
import { wsManager } from "./ws.ts"

export class GuestError extends Error {
  constructor(
    message = "This invitation is unavailable. Check with the person who invited you."
  ) {
    super(message)
  }
}
export function check(ok: unknown, reason?: string): asserts ok {
  if (!ok) throw new GuestError(reason)
}
export const secret = () => randomBytes(32).toString("base64url")
export function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex")
}
export interface Invite extends GuestSettings {
  id: string
  thread: string
  location: ThreadLocation
  version: number
  createdAt: number
  owner: { id: string; name: string }
  personKey: string
  anchor: string
  title: string
  note: string
  history: Record<string, string>
  deliveries?: Record<string, string>
  passwordHash?: string
  passwordRevision: number
  /** The browser that joined with the link, by the digest of its key. */
  device?: string
  /** Others the inviter let in with the same link. */
  browsers?: string[]
  /** One waiting to be let in, and the name given there. */
  asking?: { device: string; name: string }
  name?: string
  waiting?: boolean
  paused: boolean
  closed?: boolean
  posts: GuestQuestion[]
  awaiting?: Record<string, string>
  answers: Record<
    string,
    { version: string; decision: "released" | "private"; at: number }
  >
}
export type Namespace = Awaited<ReturnType<typeof visitorCommentNamespace>>
const key = (ns: Namespace) => digest([ns.worktableId, ns.epoch])
export function invites(ns: Namespace, thread: string): Invite[] {
  return (
    guestDatabase()
      ?.query<{ payload: string }, [string, string, string]>(
        "SELECT payload FROM guest_invites WHERE namespace IN (?,?) AND thread=?"
      )
      .all(key(ns), "history:" + ns.worktableId, thread)
      .map((row) => JSON.parse(row.payload)) ?? []
  )
}
export function hasInvite(ns: Namespace, thread: string, person: string) {
  return !!guestDatabase()
    ?.query(
      "SELECT 1 FROM guest_invites WHERE namespace IN (?,?) AND thread=? AND json_extract(payload, '$.personKey')=? LIMIT 1"
    )
    .get(key(ns), "history:" + ns.worktableId, thread, person)
}
// Publishing an answer is optional. Only admission and questions require a decision.
export function reviewTargets(inv: Invite) {
  if (inv.closed || inv.paused) return []
  return [
    ...(inv.waiting || inv.asking ? [inv.id] : []),
    ...inv.posts.filter((p) => p.request && !p.decision).map((p) => p.id),
  ]
}
export function reviewRows(ns: Namespace, reviewer: string) {
  return (
    guestDatabase()
      ?.query<{ payload: string; changed: number }, [string, string]>(
        "SELECT payload,changed FROM guest_reviews r JOIN guest_invites i ON i.id=r.invite WHERE r.namespace=? AND r.reviewer=? AND r.count>0 ORDER BY r.changed DESC"
      )
      .all(key(ns), reviewer) ?? []
  )
}
export function byCapability(ns: Namespace, token: string): Invite {
  const row = guestDatabase()
    ?.query<{ payload: string }, [string, string]>(
      "SELECT payload FROM guest_invites WHERE namespace=? AND capability=?"
    )
    .get(key(ns), digest(token))
  check(row)
  return JSON.parse(row.payload)
}
/** Bytes `from` to `to` (exclusive) of a file only the private store has. */
export function guestBytes(
  invite: string,
  id: string,
  from: number,
  to: number
) {
  const row = guestDatabase()
    ?.query<{ bytes: Uint8Array | null }, [number, number, string, string]>(
      "SELECT substr(bytes,?,?) AS bytes FROM guest_files WHERE invite=? AND id=?"
    )
    .get(from + 1, to - from, invite, id)
  check(row, "This file is unavailable.")
  // SQLite answers a part of an empty file with null.
  return Buffer.from(row.bytes ?? [])
}

const listeners = new Map<string, Set<(updated: Invite) => void>>()
export function waitForGuestChange(
  invite: Invite,
  signal: AbortSignal,
  ms: number
): Promise<void> {
  const callbacks = listeners.get(invite.thread) ?? new Set()
  check(callbacks.size < 24)
  listeners.set(invite.thread, callbacks)
  return new Promise((resolve) => {
    // While paused, activity in the thread must not wake this browser.
    const changed = (updated: Invite) => {
      if (!invite.paused || updated.id === invite.id) finish()
    }
    const stop = onWorkspaceChange((event) => {
      if (
        !invite.paused &&
        (event.type === "thread" || event.type === "threadActivity") &&
        event.threadId === invite.thread
      )
        finish()
    })
    const removeDrain = onWorkspaceDrain(finish)
    const timer = setTimeout(
      finish,
      Math.max(0, Math.min(ms, invite.expiresAt - Date.now()))
    )
    function finish() {
      clearTimeout(timer)
      removeDrain()
      stop()
      callbacks.delete(changed)
      if (!callbacks.size) listeners.delete(invite.thread)
      signal.removeEventListener("abort", finish)
      resolve()
    }
    callbacks.add(changed)
    signal.addEventListener("abort", finish, { once: true })
    if (signal.aborted || isWorkspaceDraining()) finish()
  })
}
export async function saveInvite(
  ns: Namespace,
  inv: Invite,
  {
    token,
    files = [],
    drop = [],
  }: {
    token?: string
    files?: { id: string; bytes: Buffer }[]
    /** Files the thread now keeps, by their id here. */
    drop?: string[]
  } = {}
) {
  let notify: string | undefined
  const payload = JSON.stringify({
    ...inv,
    worktableId: ns.worktableId,
    version: inv.version + 1,
  })
  const size = Buffer.byteLength(payload)
  check(
    size <= 2_000_000,
    "This conversation is full. Ask for a new invitation."
  )
  await withAdmittedRoom(async (admit) => {
    admit(size + files.reduce((sum, f) => sum + f.bytes.length, 0))
    check(await visitorNamespaceStillCurrent(ns))
    const db = guestDatabase(true)!
    db.transaction(() => {
      // The scoped backup uses this revision to fence concurrent captures.
      db.run("UPDATE visitor_meta SET revision=revision+1 WHERE id=1")
      if (files.length || token) {
        const usage = db
          .query<{ bytes: number }, []>(
            "SELECT (page_count-freelist_count)*page_size AS bytes FROM pragma_page_count,pragma_freelist_count,pragma_page_size"
          )
          .get()
        check(
          usage &&
            usage.bytes + size + files.reduce((n, f) => n + f.bytes.length, 0) <
              192 * 1024 * 1024,
          "No more room for guest files. Send text instead."
        )
      }
      if (token) {
        check(
          invites(ns, inv.thread).filter(
            (i) => !i.closed && i.expiresAt > Date.now()
          ).length < 12,
          "This thread already has 12 invitations."
        )
        db.run("INSERT INTO guest_invites VALUES(?,?,?,?,?,?)", [
          key(ns),
          inv.id,
          digest(token),
          inv.thread,
          1,
          payload,
        ])
      } else {
        const update = db
          .query(
            "UPDATE guest_invites SET version=version+1,payload=? WHERE namespace=? AND id=? AND version=?"
          )
          .run(payload, key(ns), inv.id, inv.version)
        check(
          update.changes === 1,
          "The invitation changed. Refresh and try again."
        )
      }
      const targets = reviewTargets(inv)
      if (targets.length) {
        const prior = db
          .query<{ count: number }, [string]>(
            "SELECT count FROM guest_reviews WHERE invite=?"
          )
          .get(inv.id)
        if (targets.length > (prior?.count ?? 0)) notify = targets[0]
      }
      db.run("INSERT OR REPLACE INTO guest_reviews VALUES (?,?,?,?,?,?,?)", [
        inv.id,
        key(ns),
        inv.personKey,
        inv.thread,
        targets.length,
        Date.now(),
        targets[0] ?? "",
      ])
      for (const file of files)
        db.run("INSERT INTO guest_files VALUES (?,?,?)", [
          inv.id,
          file.id,
          file.bytes,
        ])
      for (const id of drop)
        db.run("DELETE FROM guest_files WHERE invite=? AND id=?", [inv.id, id])
    }).immediate()
    noteStorageChange(visitorCommentStoreFile())
    notifyStoreChange()
  })
  inv.version++
  wsManager.sendToPerson(inv.personKey, {
    type: "thread_guests_changed",
    threadId: inv.thread,
    location: inv.location,
    data: notify ? "guest_" + notify : undefined,
  })
  if (notify) alertGuestReview(inv.personKey, inv.location, inv.thread)
  for (const changed of listeners.get(inv.thread) ?? []) changed(inv)
}

// Serialize decisions through the thread append, not just the receipt write.
// SQLite's version check also rejects a stale write after a workspace switch.
const pending = new Map<string, Promise<void>>()
export async function serialized<T>(thread: string, action: () => Promise<T>) {
  const prior = pending.get(thread)
  let done!: () => void
  const current = new Promise<void>((resolve) => {
    done = resolve
  })
  pending.set(thread, current)
  await prior
  try {
    return await action()
  } finally {
    done()
    if (pending.get(thread) === current) pending.delete(thread)
  }
}
