import { useEffect, useState } from "react"
import type {
  ThreadActivity,
  ThreadHeldTurn,
  ThreadOpenAsk,
} from "@worktable/types"

// What the timeline and Thread Info both show of a thread's chat state, from
// one module so both read it the same way.

/**
 * The members holding a turn now. A hold with an end runs out then, even if
 * no update arrives; one without an end lasts until the server removes it.
 */
export function useWorkingMembers(
  turns: readonly ThreadHeldTurn[]
): ReadonlySet<string> {
  const [now, setNow] = useState(() => Date.now())
  const nextEnd = turns.reduce<number | undefined>((soonest, turn) => {
    const end = turn.until ? Date.parse(turn.until) : undefined
    return end !== undefined &&
      end > now &&
      (soonest === undefined || end < soonest)
      ? end
      : soonest
  }, undefined)
  useEffect(() => {
    if (nextEnd === undefined) return
    const timer = setTimeout(
      () => setNow(Date.now()),
      nextEnd - Date.now() + 50
    )
    return () => clearTimeout(timer)
  }, [nextEnd])
  return new Set(
    turns
      .filter((turn) => !turn.until || Date.parse(turn.until) > now)
      .map((turn) => turn.memberId)
  )
}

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
