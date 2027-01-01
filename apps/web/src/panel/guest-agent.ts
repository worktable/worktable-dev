import { queryOptions } from "@tanstack/react-query"
import { guestSpace } from "@/lib/guest-space"
import { loader } from "./host"

/** The guest's own agents, and the one people here write to. Only Cloud knows them. */
export interface GuestAgents {
  agents: { key: string; name: string }[]
  answers: string | null
  /** Where the guest connects one. */
  connect: string
}

export const knowsGuestAgents = () =>
  loader.host()?.hostCapabilities?.worktable?.space === true

export const guestAgentsQuery = queryOptions({
  queryKey: ["guest-agent", guestSpace?.space.id],
  queryFn: () => loader.request<GuestAgents>("worktable/space", {}),
  staleTime: 5 * 60_000,
  retry: false,
  // Back from connecting one.
  refetchOnWindowFocus: ({ state }) =>
    state.data?.agents.length === 0 ? "always" : false,
})
