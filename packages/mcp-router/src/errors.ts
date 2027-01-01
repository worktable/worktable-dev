import type { Directory, WorktableEntry } from "./directory.ts"

export type RouterErrorCode =
  | "wrong_worktable"
  | "ambiguous_worktable"
  | "unknown_worktable"
  | "default_unreachable"
  | "worktable_unreachable"
  | "worktable_refused"
  | "space_elsewhere"
  | "outcome_unknown"

export interface RouterError {
  code: RouterErrorCode
  message: string
  /** The Worktables the agent can choose from, when choosing fixes it. */
  worktables?: Array<{ handle: string; name: string; isDefault: boolean }>
}

type Named = Pick<WorktableEntry, "handle" | "name" | "isDefault">
type Kinded = Named & Pick<WorktableEntry, "kind" | "shared">

function listed(worktables: Named[]): RouterError["worktables"] {
  return worktables.map(({ handle, name, isDefault }) => ({ handle, name, isDefault }))
}

/** `Acme (@p3x8w2ra)`, and `Acme (@p3x8w2ra, your Default)` for the Default. */
export function describeWorktable(worktable: Named): string {
  return `${worktable.name} (@${worktable.handle}${worktable.isDefault ? ", your Default" : ""})`
}

function joined(worktables: Named[]): string {
  return worktables.map(describeWorktable).join(", ")
}

/**
 * D4: a write that names no Worktable while the Default is down. `others`
 * are the Worktables it could go to if the agent names one.
 */
export function defaultUnreachable(name: string, others: Named[] = []): RouterError {
  return {
    code: "default_unreachable",
    message: `${name}, your Default Worktable, can't be reached right now. ${
      others.length ? "Name another Worktable to create this there, or try again later." : "Try again later."
    }`,
    ...(others.length ? { worktables: listed(others) } : {}),
  }
}

/**
 * A change was sent and no answer came in time: it may have been made. The
 * agent checks before trying again, so it doesn't make it twice.
 */
export function outcomeUnknown(worktable: Named): RouterError {
  const who = worktable.isDefault ? `${worktable.name}, your Default Worktable,` : `${worktable.name} (@${worktable.handle})`
  return {
    code: "outcome_unknown",
    message: `${who} didn't answer in time, so this may have been done. Check whether it was before you try again.`,
  }
}

export function worktableUnreachable(worktable: Named): RouterError {
  return {
    code: "worktable_unreachable",
    message: worktable.isDefault
      ? `${worktable.name}, your Default Worktable, can't be reached right now. Try again later.`
      : `${worktable.name} (@${worktable.handle}) can't be reached right now. Try again later.`,
  }
}

/** The Worktable answered and turned the agent away: trying again won't help. */
export function worktableRefused(worktable: Named): RouterError {
  const who = worktable.isDefault ? `${worktable.name}, your Default Worktable,` : `${worktable.name} (@${worktable.handle})`
  return {
    code: "worktable_refused",
    message: `${who} didn't accept this agent's sign-in, so trying again won't help.`,
  }
}

export function unknownWorktable(given: string, directory: Directory): RouterError {
  const all = directory.worktables
  return {
    code: "unknown_worktable",
    message: all.length
      ? `${given} isn't one of your Worktables. You can use ${joined(all)}.`
      : `${given} isn't one of your Worktables, and you aren't connected to any.`,
    ...(all.length ? { worktables: listed(all) } : {}),
  }
}

export function noWorktables(): RouterError {
  return { code: "unknown_worktable", message: "You aren't connected to any Worktable." }
}

/** Several Worktables could be meant. The agent's cue to ask the person. */
export function ambiguousWorktable(reason: string, candidates: Named[]): RouterError {
  return {
    code: "ambiguous_worktable",
    message: `${reason}: ${joined(candidates)}. Ask the person which one, then name it with the worktable argument.`,
    worktables: listed(candidates),
  }
}

/**
 * A write names no Worktable and there's no Default to put it in. The agent
 * asks which one, and can tell the person where to choose a Default.
 */
export function noDefault(candidates: Named[], chooseAt?: string): RouterError {
  return {
    code: "ambiguous_worktable",
    message: `You don't have a Default Worktable, so this could go in any of yours: ${joined(candidates)}. Ask the person which one, then name it with the worktable argument.${
      chooseAt ? ` They can choose a Default at ${chooseAt} so new things go there.` : ""
    }`,
    worktables: listed(candidates),
  }
}

/** Two arguments name different Worktables. */
export function conflictingWorktables(first: string, second: string): RouterError {
  return {
    code: "wrong_worktable",
    message: `${first} and ${second} are in different Worktables. One call works in one Worktable.`,
  }
}

/** `a`, `a and b`, `a, b and c`. */
function and(items: string[]): string {
  return items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : (items[0] ?? "")
}

function kindOf(worktable: Kinded): string {
  if (worktable.shared) return "a Space shared with the person"
  return worktable.kind === "team" ? "a Team Worktable" : "a personal Worktable"
}

/**
 * A write names a Space by its plain id, and the Default doesn't have it,
 * or there is no Default. It goes nowhere: the agent is told where the Space
 * is, so it names that Worktable on purpose.
 */
export function spaceElsewhere(spaceIds: string[], home: Named | undefined, holders: Kinded[]): RouterError {
  const several = spaceIds.length > 1
  const spaces = `The Space${several ? "s" : ""} ${and(spaceIds.map((id) => JSON.stringify(id)))}`
  const first = home
    ? `${spaces} ${several ? "aren't" : "isn't"} in ${home.name}, your Default Worktable. ${several ? "They're" : "It's"}`
    : `You have no Default Worktable. ${spaces} ${several ? "are" : "is"}`
  // Every agent can name a Space as `space@handle`; not every one has a
  // worktable argument.
  const ids = (worktable: Named) => and(spaceIds.map((id) => JSON.stringify(`${id}@${worktable.handle}`)))
  const as = several ? "the Space ids" : "the Space id"
  const [only] = holders
  const message =
    holders.length === 1
      ? `${first} in ${only!.name}, ${kindOf(only!)}. To write there, give ${as} as ${ids(only!)}.`
      : `${first} in ${and(holders.map((worktable) => `${worktable.name} (${kindOf(worktable)}, ${ids(worktable)})`))}. Ask the person which one, then give ${as} that way.`
  return { code: "space_elsewhere", message, worktables: listed(holders) }
}

/** The code of a router's error answer, such as one another router sent back; null for anything else. */
export function routerErrorCode(result: { isError?: boolean; content: Array<{ type: string; text?: string }> }): RouterErrorCode | null {
  if (!result.isError) return null
  const text = result.content[0]?.type === "text" ? result.content[0].text : undefined
  try {
    const code = (JSON.parse(text ?? "") as { code?: unknown }).code
    return typeof code === "string" ? (code as RouterErrorCode) : null
  } catch {
    return null
  }
}
