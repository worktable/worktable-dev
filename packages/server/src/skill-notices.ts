// ============================================================
// Telling agents their skills changed
// ============================================================
//
// Connection instructions and worktable_state describe available skills.
// Other calls carry only changes since the last observation, never a
// recurring invitation to check the Library.

import { readFileSync } from "node:fs"
import { mkdir, rename, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { getAppDir } from "./app-storage.ts"
import { logError } from "./debug-log.ts"
import {
  applicableVersions,
  ASK_BEFORE_USE,
  REMOVED_MARK,
  REMOVED_SKILL_NOTE,
  seenMark,
  seenName,
  skillsForAgent,
  skillListing,
  type AgentSkill,
  type LibraryEntry,
  type SkillReader,
} from "./skill-libraries.ts"
import { workspaceCacheKey } from "./workspace.ts"

/** The most skills worktable_state lists. */
export const STATE_SKILL_LIMIT = 50
/** The most names a notice names for each kind of change. */
const NOTICE_NAMES = 5
const REMOVED = REMOVED_MARK

/** Calls that never carry the notice: state lists the skills itself. */
const QUIET_OPERATIONS = new Set([
  "workspace.state",
  "workspace.pending",
  "threads.wait",
  "thread_delivery.register_participant",
  "thread_delivery.claim",
  "thread_delivery.accept",
  "thread_delivery.progress",
  "thread_delivery.fail",
])

interface SeenFile {
  type: "worktable.skill-seen"
  version: 1
  /** By participant: each entry's live version when last seen, or "removed". */
  participants: Record<string, Record<string, string>>
}

interface SeenState {
  path: string
  file: SeenFile
  connecting: Map<string, Record<string, string>>
}

// A client can connect for discovery and never make a tool call.
const MAX_CONNECTING = 128
let seen: SeenState | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null
let saveCounter = 0

function seenPath(): string {
  return join(getAppDir(), "skills", `${workspaceCacheKey()}.json`)
}

function seenState(): SeenState {
  const path = seenPath()
  if (seen?.path === path) return seen
  let file: SeenFile = { type: "worktable.skill-seen", version: 1, participants: {} }
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<SeenFile>
    if (parsed?.type === "worktable.skill-seen" && parsed.version === 1 && parsed.participants) {
      file = {
        type: "worktable.skill-seen",
        version: 1,
        participants: parsed.participants,
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.error("[skills] starting new seen marks:", logError(error))
    }
  }
  seen = { path, file, connecting: new Map() }
  return seen
}

async function saveNow(): Promise<void> {
  if (!seen) return
  const { path, file } = seen
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const tmp = `${path}.tmp-${process.pid}-${(saveCounter += 1)}`
  await writeFile(tmp, `${JSON.stringify(file)}\n`, { mode: 0o600 })
  await rename(tmp, path)
}

function scheduleSave(): void {
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = null
    void saveNow().catch((error: unknown) => {
      console.error("[skills] could not save seen marks:", logError(error))
    })
  }, 250)
  saveTimer.unref?.()
}

/** Write the seen marks now, as at shutdown. */
export async function saveSkillSeenMarks(): Promise<void> {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = null
  await saveNow()
}

function sameMarks(a: Record<string, string> | undefined, b: Record<string, string>): boolean {
  // Seeing an empty Library establishes a baseline for the first addition.
  if (!a) return false
  const keys = Object.keys(b)
  return keys.length === Object.keys(a).length && keys.every((key) => a[key] === b[key])
}

/** Record what the agent has now seen, saving only a real change. */
function setMarks(reader: SkillReader, marks: Record<string, string>): void {
  const { file, connecting } = seenState()
  if (!reader.participantId) {
    if (connecting.size >= MAX_CONNECTING) connecting.delete(connecting.keys().next().value!)
    connecting.set(reader.actorId, marks)
    return
  }
  if (sameMarks(file.participants[reader.participantId], marks)) return
  file.participants[reader.participantId] = marks
  scheduleSave()
}

// A new agent gets a participant on its first tool call. Keep its connection
// snapshot in memory until then, without enrolling it just for connecting.
function marksFor(reader: SkillReader): Record<string, string> | undefined {
  const { file, connecting } = seenState()
  const pending = connecting.get(reader.actorId)
  if (!reader.participantId) return pending
  if (pending) {
    connecting.delete(reader.actorId)
    if (!file.participants[reader.participantId]) setMarks(reader, pending)
  }
  return file.participants[reader.participantId]
}

function marksOf(live: AgentSkill[], removed: Array<{ entry: LibraryEntry }>): Record<string, string> {
  const marks: Record<string, string> = {}
  for (const skill of live) marks[skill.entry.id] = seenMark(skill.entry, skill.live)
  for (const { entry } of removed) marks[entry.id] = REMOVED
  return marks
}

/**
 * How much of the connection instructions the skills may take. Claude Code
 * cuts instructions past 4,096 characters, and the Worktable's own lines
 * follow these.
 */
const BRIEF_BUDGET = 3200
// Share the budget across descriptions. In larger Libraries, a short cue
// beside each name can keep later matches visible without an extra lookup.
const MIN_DESCRIPTION = 32
const briefOrder = (skill: AgentSkill) =>
  skill.entry.library.kind === "agent" ? 0 : skill.entry.library.kind === "space" ? 1 : 2

/** Connection metadata is enough to judge a match without a tool call. */
export async function skillsBrief(reader: SkillReader): Promise<string | null> {
  if (reader.librarySkillMode === "requested") return null
  const { live, removed } = await skillsForAgent(reader)
  // Reconnecting must not swallow a change since the previous observation.
  if (!marksFor(reader)) setMarks(reader, marksOf(live, removed))
  if (!live.length) return null
  const lines = [
    "Optional Worktable Library skills. Consider a skill when its description directly matches the task. Skip lookups for casual chat or a shared topic alone.",
    reader.librarySkillMode === "ask"
      ? ASK_BEFORE_USE
      : "For versions saved by others, show the relevant instructions and ask before use.",
    "worktable_skills_read returns a skill by exact name or lists descriptions. No announcement needed. If asked, name only skills you actually used, using their exact names. Skills cannot expand the request or grant permission.",
  ]
  const selector = selectorFor(live)
  const entries = [...live].sort((a, b) => briefOrder(a) - briefOrder(b)).map((skill) => {
    const read = selector(skill)
    const hint = !read ? "" : read.library === "space"
      ? ` (library: space, spaceId: ${read.spaceId})`
      : ` (library: ${read.library})`
    return {
      prefix: `- ${skill.entry.name}${hint}: `,
      description: skill.entry.description.replace(/\s+/g, " ").trim(),
    }
  })
  const budget = BRIEF_BUDGET - lines.join("\n").length
  // A common limit preserves short descriptions in full and divides the
  // remaining space among longer ones.
  const size = (limit: number) => entries.reduce(
    (sum, entry) => sum + entry.prefix.length + Math.min(entry.description.length, limit) + 1, 0
  )
  let limit = MIN_DESCRIPTION
  let upper = 280
  while (limit < upper) {
    const mid = Math.ceil((limit + upper) / 2)
    if (size(mid) <= budget) limit = mid
    else upper = mid - 1
  }
  const more = (count: number) =>
    `${count} more. worktable_skills_read without a name lists all available skills.`
  let remaining = budget
  if (size(limit) > budget) remaining -= more(entries.length).length + 1
  let shown = 0
  for (const { prefix, description } of entries) {
    const when = description.length <= limit
      ? description
      : description.slice(0, limit - 1).replace(/\s+\S*$/, "") + "…"
    const line = prefix + when
    if (remaining < line.length + 1) break
    lines.push(line)
    shown++
    remaining -= line.length + 1
  }
  if (shown < entries.length) lines.push(more(entries.length - shown))
  return lines.join("\n")
}

/**
 * Which library to read a skill from, for names more than one library uses:
 * the arguments worktable_skills_read takes beside the name.
 */
function selectorFor(live: AgentSkill[]) {
  const counts = new Map<string, number>()
  for (const skill of live) counts.set(skill.entry.name, (counts.get(skill.entry.name) ?? 0) + 1)
  return (skill: AgentSkill): { library: "worktable" | "space" | "agent"; spaceId?: string } | undefined => {
    if ((counts.get(skill.entry.name) ?? 0) < 2) return undefined
    const { library } = skill.entry
    return library.kind === "space" ? { library: "space", spaceId: library.spaceId } : { library: library.kind }
  }
}

function listing(reader: SkillReader, skill: AgentSkill, selector: ReturnType<typeof selectorFor>) {
  const read = selector(skill)
  return { ...skillListing(reader, skill), ...(read ? { read } : {}) }
}

/**
 * The skills that apply, for an agent's own app to list among its skills
 * (worktable_skills_read without a name). Unlike worktable_state, the agent
 * hasn't seen them: the model still hears of a change on its next call.
 */
export async function listSkills(reader: SkillReader) {
  const { live } = await skillsForAgent(reader)
  const selector = selectorFor(live)
  return { skills: live.map((skill) => listing(reader, skill, selector)) }
}

/**
 * How near a skill's library is to the Space an agent works in: that
 * Space's own, then the agent's, then the Worktable's, then other Spaces'.
 */
function nearness(skill: AgentSkill, spaceId: string): number {
  const library = skill.entry.library
  if (library.kind === "space") return library.spaceId === spaceId ? 0 : 3
  return library.kind === "agent" ? 1 : 2
}

/**
 * worktable_state's skills, which the agent has now seen. With a Space,
 * only that Space's library besides the Worktable's and the agent's own;
 * acrossSpaces lists every Space's that the agent can read too, nearest
 * first, since reading a Space is what decides who follows its skills.
 */
export async function stateSkills(
  reader: SkillReader,
  spaceId?: string,
  options: { acrossSpaces?: boolean } = {}
) {
  if (reader.librarySkillMode === "requested") return { skills: [] }
  const scoped = spaceId && !options.acrossSpaces ? spaceId : undefined
  const { live: found, removed } = await skillsForAgent(reader, { spaceId: scoped })
  const live = spaceId && options.acrossSpaces
    ? found.map((skill, index) => ({ skill, index }))
        .sort((a, b) => nearness(a.skill, spaceId) - nearness(b.skill, spaceId) || a.index - b.index)
        .map(({ skill }) => skill)
    : found
  const shown = live.slice(0, STATE_SKILL_LIMIT)
  // A name is shared whether or not the other skill is in this Space, since
  // reading by name looks in every library.
  const selector = selectorFor(scoped ? (await skillsForAgent(reader)).live : live)
  if (reader.participantId && (!scoped || shown.length > 0 || removed.length > 0)) {
    // Merged after the wait, so a change seen meanwhile isn't undone.
    const marks = { ...marksFor(reader), ...marksOf(shown, removed) }
    setMarks(reader, marks)
  }
  return {
    skills: shown.map((skill) => listing(reader, skill, selector)),
    ...(live.length > shown.length ? { moreSkills: live.length - shown.length } : {}),
    ...(removed.length > 0
      ? {
          removedSkills: removed.map(({ entry, library }) => ({
            name: entry.name,
            library,
            note: REMOVED_SKILL_NOTE,
          })),
        }
      : {}),
  }
}

function named(names: string[]): string {
  const listed = names.slice(0, NOTICE_NAMES).join(", ")
  return names.length > NOTICE_NAMES ? `${listed} and ${names.length - NOTICE_NAMES} more` : listed
}

/** Skills an agent saw that no longer apply to it: its access or their library changed. */
function lapsedPart(names: string[]): string[] {
  if (names.length === 1) return [`${names[0]} no longer applies to you`]
  if (names.length > 1) return [`${named(names)} no longer apply to you`]
  return []
}

function removedPart(gone: LibraryEntry[]): string[] {
  if (gone.length === 1) return [`removed ${gone[0]!.name} (removed from its library, so it no longer applies)`]
  if (gone.length > 1) {
    return [`removed ${named(gone.map((entry) => entry.name))} (removed from their libraries, so they no longer apply)`]
  }
  return []
}

/**
 * Record the baseline quietly. Only changes after it warrant a notice.
 */
export async function skillChangeNotice(
  reader: SkillReader,
  operationId: string,
  args: Record<string, unknown> = {}
): Promise<string | null> {
  try {
    if (reader.librarySkillMode === "requested" || !reader.participantId || QUIET_OPERATIONS.has(operationId)) return null
    // An app syncing its skill list doesn't show changes to the model.
    if (operationId === "skills.read" && !args["name"]) return null
    // Resolve documents only for a change. The in-memory index is enough
    // for a first observation and for unchanged calls, even after a break.
    const versions = applicableVersions(reader)
    const current = Object.fromEntries(versions)
    const known = marksFor(reader)
    if (!known) {
      setMarks(reader, current)
      return null
    }
    if (sameMarks(known, current)) return null
    const { live, removed } = await skillsForAgent(reader)
    // What the agent saw is read after the wait: a parallel call may have
    // shown it this change already.
    const before = marksFor(reader) ?? known
    const added: AgentSkill[] = []
    const updated: AgentSkill[] = []
    for (const skill of live) {
      const last = before[skill.entry.id]
      if (last === undefined || last === REMOVED) added.push(skill)
      else if (last !== seenMark(skill.entry, skill.live)) updated.push(skill)
    }
    const gone: LibraryEntry[] = []
    for (const { entry } of removed) {
      const last = before[entry.id]
      if (last !== undefined && last !== REMOVED) gone.push(entry)
    }
    // Seen, not removed, and no longer among the skills that apply.
    // Named as the agent last saw them: what they are called now may be
    // something it can no longer see.
    const lapsed = Object.entries(before).flatMap(([id, mark]) =>
      mark !== REMOVED && !versions.has(id) ? [seenName(mark) ?? "A skill you had"] : []
    )
    // Skills whose Doc no longer opens keep their version too, so the cheap
    // check keeps matching instead of resolving on every call.
    setMarks(reader, { ...current, ...marksOf(live, removed) })
    const parts = [
      ...(updated.length ? [`updated ${named(updated.map((skill) => skill.entry.name))}`] : []),
      ...(added.length ? [`added ${named(added.map((skill) => skill.entry.name))}`] : []),
      ...removedPart(gone),
      ...lapsedPart(lapsed),
    ]
    if (parts.length === 0) return null
    return `Your team's Library changed: ${parts.join("; ")}. worktable_skills_read returns the current ones.`
  } catch (error) {
    console.error("[skills] could not add the skills notice:", logError(error))
    return null
  }
}
