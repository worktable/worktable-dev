import { join } from "node:path"
import { getAppDir } from "./app-storage.ts"

// What each thing in the app folder is, so a Worktable can move whole.
//
// The app folder (app-storage.ts) holds state that must not live in the
// workspace folder. Some of it belongs to the Worktable and has to travel
// with it, some can be rebuilt, some is deleted on purpose, and some belongs
// to this machine. Every name the server or the CLI puts directly under the
// app folder is listed here with one label; app-folder-stores.test.ts fails
// on a name that isn't. See docs/files.md rule 18.

export type AppFolderLabel =
  /** Belongs to the Worktable: a move or rebuild must carry it. */
  | "worktable"
  /** Derived from the Worktable: rebuilt on arrival, never carried. */
  | "rebuildable"
  /** Deleted items in their window: kept out of every copy on purpose. */
  | "deleted"
  /** Belongs to this machine or install: stays behind. */
  | "machine"

export interface AppFolderStore {
  /**
   * The name directly under the app folder; `*` stands for a variable part.
   * A sidecar named after it (`config.json.bak`, `tokens.json.tmp-…`)
   * belongs to the same store.
   */
  name: string
  label: AppFolderLabel
  /**
   * How it is filed.
   * - `worktable`: under the Worktable's cache key, one per Worktable.
   * - `rows`: one file for every Worktable on the machine, in which each row
   *   belongs to one Worktable, by its path or through the credential it
   *   describes. Carrying it means taking that Worktable's rows.
   * - `single`: one object for the whole machine. On Cloud a machine serves
   *   one Worktable, so it is that Worktable's; on a computer that serves
   *   several, they share it.
   */
  filed: "worktable" | "rows" | "single"
  /** What a Cloud backup carries of it today. */
  backedUp?: string
  why: string
}

export const APP_FOLDER_STORES: readonly AppFolderStore[] = [
  // Belongs to the Worktable.
  { name: "tokens.json", label: "worktable", filed: "rows", backedUp: "this Worktable's rows, back on a rebuild under its path there", why: "agent and owner credentials, as hashes" },
  { name: "token-usage.json", label: "worktable", filed: "rows", backedUp: "this Worktable's rows, back on a rebuild", why: "when each credential was last used" },
  { name: "session.json", label: "worktable", filed: "single", backedUp: "all of it, back on a rebuild", why: "the owner password and the browser sign-in secret" },
  { name: "settings.json", label: "worktable", filed: "single", backedUp: "spelling and history, back on a rebuild", why: "history retention, spelling and preview settings; its update and public address settings belong to the machine and stay" },
  { name: "agent-connections.json", label: "worktable", filed: "rows", backedUp: "this Worktable's rows and sign-in agents, back on a rebuild", why: "agent connections, their Space limits and Link apps" },
  { name: "mcp-clients.json", label: "worktable", filed: "rows", backedUp: "all of it, back on a rebuild", why: "which app each credential belongs to" },
  { name: "teams", label: "worktable", filed: "worktable", backedUp: "the team database, with sign-ins, sessions and pairings cleared", why: "Team members, roles and agent credentials" },
  { name: "participants", label: "worktable", filed: "worktable", backedUp: "the participant list with Team state; photos and Home on a rebuild", why: "who is who, their photos and their Home and navigation" },
  { name: "sharing", label: "worktable", filed: "worktable", backedUp: "all of it, as one copy; back on a rebuild onto a machine without links", why: "share links and the sharing policy" },
  { name: "document-shares", label: "worktable", filed: "worktable", backedUp: "all of it, back on a rebuild", why: "share links from before the sharing store, moved into it at start" },
  { name: "document-shares.json", label: "worktable", filed: "rows", why: "the oldest share links, moved into the sharing store at start" },
  { name: "space-shares", label: "worktable", filed: "worktable", why: "Spaces shared by link and who joined them; only a Worktable on someone's own machine shares them, which Cloud doesn't back up" },
  { name: "visitor-comments", label: "worktable", filed: "worktable", backedUp: "all of it", why: "comments from visitors on shared pages" },
  { name: "activity", label: "worktable", filed: "worktable", backedUp: "all of it, back on a rebuild", why: "the Activity history, which nothing can rebuild" },
  { name: "cloud-tasks", label: "worktable", filed: "worktable", backedUp: "all of it, back on a rebuild", why: "how to wake the cloud agents connected to it" },
  { name: "cloud-routed-agents", label: "worktable", filed: "worktable", backedUp: "all of it, back on a rebuild", why: "which agents reach it through Cloud, so Settings points them there" },
  { name: "grok-bots", label: "worktable", filed: "worktable", backedUp: "all of it, back on a rebuild", why: "Grok connections" },
  { name: "mcp-events", label: "worktable", filed: "worktable", backedUp: "all of it, back on a rebuild", why: "what agents asked to be told about" },
  { name: "thread-deliveries", label: "worktable", filed: "worktable", backedUp: "all of it, back on a rebuild", why: "which agents take comments and threads, and what they claimed" },
  { name: "pending", label: "worktable", filed: "worktable", backedUp: "all of it, back on a rebuild", why: "what each person has read and been handed" },
  { name: "thread-places", label: "worktable", filed: "worktable", backedUp: "all of it, back on a rebuild", why: "how far each member has read in each thread" },
  { name: "skills", label: "worktable", filed: "worktable", backedUp: "all of it, back on a rebuild", why: "which skill versions each participant has seen" },
  { name: "storage-pruned", label: "worktable", filed: "worktable", backedUp: "all of it, back on a rebuild", why: "what was pruned to stay within the limit, and the limit in force" },

  // Rebuilt on arrival.
  { name: "yjs", label: "rebuildable", filed: "worktable", why: "live editing state, rebuilt from the files" },
  { name: "records-index", label: "rebuildable", filed: "worktable", why: "the Records index" },
  { name: "derived", label: "rebuildable", filed: "worktable", why: "file contents, pictures and the search index" },

  // Deleted on purpose.
  { name: "trash", label: "deleted", filed: "worktable", why: "deleted items waiting out the history window, and erasures still owed" },

  // Belongs to this machine.
  { name: "pairing.json", label: "machine", filed: "single", why: "pairing codes that expire in minutes" },
  { name: "connection-requests.json", label: "machine", filed: "single", why: "agent requests to connect, which expire" },
  { name: "mcp-task-secret", label: "machine", filed: "single", why: "the key for this server's agent wait tasks" },
  { name: ".mcp-task-secret.*.*", label: "machine", filed: "single", why: "that key while it is being written" },
  { name: "install.json", label: "machine", filed: "single", why: "this install's id" },
  { name: "settings.fail-closed", label: "machine", filed: "single", why: "a marker that settings failed to load here" },
  { name: "release-channel.json", label: "machine", filed: "single", why: "the release channel this install follows" },
  { name: "update-check.json", label: "machine", filed: "single", why: "the last update check" },
  { name: "update-status.json", label: "machine", filed: "single", why: "the update in progress" },
  { name: "update.lock", label: "machine", filed: "single", why: "a lock" },
  { name: "logs", label: "machine", filed: "single", why: "update and desktop logs" },
  { name: "local-workspaces.json", label: "machine", filed: "single", why: "the Worktables this computer runs" },
  { name: "local-runtime", label: "machine", filed: "single", why: "running servers on this computer" },
  { name: "local-runtime.json", label: "machine", filed: "single", why: "the running server, as older releases recorded it" },
  { name: "local-runtime.lock", label: "machine", filed: "single", why: "a lock" },
  { name: "connectors", label: "machine", filed: "single", why: "the downloaded Link connector" },
  { name: "linked", label: "machine", filed: "worktable", why: "this computer's Link to Cloud and its Cloud sign-in; a moved copy links again" },
  { name: "cloud-agent-list", label: "machine", filed: "worktable", why: "Cloud's agent list, as its Link last sent it; a moved copy links again and gets it anew" },
  { name: "phones", label: "machine", filed: "worktable", why: "phones that get notifications, and the key they trust this server by; a moved copy makes its own key and phones register again" },
  { name: "document-lifecycle", label: "machine", filed: "worktable", why: "crash recovery for moves and deletes under way here" },
  { name: "document-create-recovery-v2", label: "machine", filed: "worktable", why: "crash recovery for creates under way here" },
  { name: "document-data-lifecycle-v2", label: "machine", filed: "worktable", why: "crash recovery for data changes under way here" },
  { name: "workspace-transfers", label: "machine", filed: "single", why: "export, import, restore and upgrade jobs" },
  { name: "operator-runtime", label: "machine", filed: "single", why: "the local operator token and self-test scratch" },
  { name: "operator-exports", label: "machine", filed: "single", why: "operator exports, kept a day" },
  { name: "operator-snapshots", label: "machine", filed: "single", why: "backup staging and progress" },
  { name: "backup-cache", label: "machine", filed: "single", why: "the backup tool's cache" },
  { name: "backup-notifications.json", label: "machine", filed: "single", why: "backup reports waiting to reach Cloud" },
  { name: "staged-files", label: "machine", filed: "single", why: "uploads in progress" },
  { name: "space-locks", label: "machine", filed: "worktable", why: "locks" },
  { name: "thread-locks", label: "machine", filed: "worktable", why: "locks" },
  { name: "library", label: "machine", filed: "worktable", why: "a lock" },
  { name: "storage-upgrade-*.lock", label: "machine", filed: "worktable", why: "a lock" },
  { name: "snapshot-recovery.lock", label: "machine", filed: "single", why: "a lock" },
  // Written by the CLI on a person's computer.
  { name: "config.json", label: "machine", filed: "single", why: "the CLI's settings on this computer" },
  { name: "agent-keys.json", label: "machine", filed: "single", why: "this computer's copy of the agent keys its Worktables issued" },
  { name: "agents-migrated", label: "machine", filed: "single", why: "a marker that agent setup was migrated here" },
  { name: "router.json", label: "machine", filed: "single", why: "which Worktable each local agent reaches" },
  { name: "router-tools.json", label: "machine", filed: "single", why: "the tools the local router last saw" },
  { name: "router-spaces.json", label: "machine", filed: "single", why: "the Spaces the local router last saw in each Worktable" },
  { name: "router-cloud.json", label: "machine", filed: "single", why: "the Worktables Worktable Cloud last listed for each signed-in program" },
  { name: "managed-service.json", label: "machine", filed: "single", why: "the background service this computer runs" },
  { name: "service-state.json", label: "machine", filed: "single", why: "that service's state" },
  { name: "service.pid", label: "machine", filed: "single", why: "that service's process" },
  { name: "local-activation.json", label: "machine", filed: "single", why: "crash recovery for switching the Worktable this computer serves" },
  { name: "local-authority.lock", label: "machine", filed: "single", why: "a lock" },
  { name: "local-authority.recovery", label: "machine", filed: "single", why: "recovery for that lock" },
]

export function appFolderStoreFor(name: string): AppFolderStore | undefined {
  return (
    APP_FOLDER_STORES.find((store) => store.name === name) ??
    APP_FOLDER_STORES.find(
      (store) => !store.name.includes("*") && name.startsWith(`${store.name}.`)
    )
  )
}

/** A path inside a listed store, for code that walks stores by their label. */
export function appFolderStorePath(
  store: AppFolderStore,
  ...parts: string[]
): string {
  return join(getAppDir(), store.name, ...parts)
}
