import { useCallback } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Alert } from "./alert"
import { request, why } from "./device"
import { refresh } from "./routes"
import { useSession } from "./session"

/** Shows a change in what this phone has read, before the server answers. */
export type Patch = <T>(key: string, change: (value: T) => T) => void

type Write = {
  method?: "POST" | "PUT" | "PATCH" | "DELETE"
  route: string
  body?: unknown
  show?: (patch: Patch) => void
  /** What to read again, whether it worked or not. */
  refreshes?: string[]
  /** The stream brings the outcome, so nothing is read again when it works. */
  streamed?: boolean
  /** Said when it fails. Without one the failure is the caller's to show. */
  problem?: string
}

/**
 * The one way a screen changes something on the server. A message goes through
 * the outbox instead, and an answer that can be taken back through `holdSend`.
 */
export function useWrite() {
  const cache = useQueryClient()
  const { origin, workspace } = useSession()
  const epoch = workspace.contentEpoch
  return useCallback(
    async <T>({
      method = "POST",
      route,
      body = {},
      show,
      refreshes = [],
      streamed = false,
      problem,
    }: Write): Promise<{ value: T } | undefined> => {
      const touched = new Map<string, { before: unknown; after: unknown }>()
      show?.((key, change) => {
        const before = cache.getQueryData([key])
        if (before === undefined) return
        // A read already on its way would bring the old answer back.
        void cache.cancelQueries({ queryKey: [key], exact: true })
        const after = change(before as never)
        cache.setQueryData([key], after)
        touched.set(key, {
          before: touched.has(key) ? touched.get(key)!.before : before,
          after,
        })
      })
      let worked = false
      try {
        const value = await request<T>(origin, route, method, body, epoch)
        worked = true
        return { value }
      } catch (error) {
        for (const [key, { before, after }] of touched)
          // Something newer arrived meanwhile, so what was there is no answer.
          if (cache.getQueryData([key]) === after)
            cache.setQueryData([key], before)
          else refresh(cache, key)
        if (problem === undefined) throw error
        Alert.alert(problem, why(error, "") || undefined)
      } finally {
        if (!worked || !streamed)
          refresh(cache, ...touched.keys(), ...refreshes)
      }
    },
    [cache, origin, epoch]
  )
}
