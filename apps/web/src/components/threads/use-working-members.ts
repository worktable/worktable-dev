import { useEffect, useState } from "react"
import type { ThreadHeldTurn } from "@worktable/types"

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
