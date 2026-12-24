import type { QueryClient } from "@tanstack/react-query"
import { threadQueryKeys } from "./threads-queries"

/** A Labs change can change what a thread offers without changing its content. */
export function refreshThreadCapabilities(
  queryClient: QueryClient
): Promise<void> {
  return queryClient.invalidateQueries({
    queryKey: [...threadQueryKeys.root, "detail"],
  })
}
