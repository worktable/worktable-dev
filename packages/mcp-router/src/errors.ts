import type { Directory, WorktableEntry } from "./directory.ts"

export type RouterErrorCode =
  | "wrong_worktable"
  | "ambiguous_worktable"
  | "unknown_worktable"
  | "default_unreachable"
  | "worktable_unreachable"

export interface RouterError {
  code: RouterErrorCode
  message: string
  /** The Worktables the agent can choose from, when choosing fixes it. */
  worktables?: Array<{ handle: string; name: string; isDefault: boolean }>
}

type Named = Pick<WorktableEntry, "handle" | "name" | "isDefault">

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

/** D4: a create that names no Worktable while the Default is down. */
export function defaultUnreachable(name: string, others: Named[] = []): RouterError {
  return {
    code: "default_unreachable",
    message: `${name}, your Default Worktable, can't be reached right now. Name another Worktable to create this there, or try again later.`,
    ...(others.length ? { worktables: listed(others) } : {}),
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

/** Two arguments name different Worktables. */
export function conflictingWorktables(first: string, second: string): RouterError {
  return {
    code: "wrong_worktable",
    message: `${first} and ${second} are in different Worktables. One call works in one Worktable.`,
  }
}
