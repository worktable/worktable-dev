import type { ThreadActivity, ThreadOpenAsk } from "@worktable/types"

/** The asks a thread still waits on, as `messageId:identityId` (preview). */
export function waitingAsks(
  openAsks: readonly ThreadOpenAsk[] | undefined
): ReadonlySet<string> | undefined {
  return (
    openAsks &&
    new Set(openAsks.map((ask) => `${ask.messageId}:${ask.identityId}`))
  )
}

/**
 * A failure still counts while its ask waits: one reassigned, answered or
 * withdrawn since is over. Without word on open asks, every failure counts.
 */
export function failureCounts(
  activity: ThreadActivity,
  waiting: ReadonlySet<string> | undefined
): boolean {
  return (
    activity.state === "failed" &&
    activity.error?.code !== "DELIVERY_RETIRED" &&
    (!waiting || waiting.has(`${activity.messageId}:${activity.identityId}`))
  )
}
