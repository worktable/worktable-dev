import { useEffect, useState } from "react"
import {
  nextTurnEnd,
  workingMembers,
  type ThreadHeldTurn,
} from "@worktable/types"

/** The members holding a turn now, counted again as each hold runs out. */
export function useWorkingMembers(
  turns: readonly ThreadHeldTurn[]
): ReadonlySet<string> {
  const [now, setNow] = useState(() => Date.now())
  const nextEnd = nextTurnEnd(turns, now)
  useEffect(() => {
    if (nextEnd === undefined) return
    const timer = setTimeout(
      () => setNow(Date.now()),
      nextEnd - Date.now() + 50
    )
    return () => clearTimeout(timer)
  }, [nextEnd])
  return workingMembers(turns, now)
}
