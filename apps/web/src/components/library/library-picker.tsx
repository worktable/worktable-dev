import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@worktable/ui/components/select"
import { listAgentConnections } from "@/lib/agent-connections-api"
import { outsideAgentsLine, type LibraryRef } from "@/lib/library"
import { fetchJSON } from "@/lib/http"
import { type AddToLibraryInput } from "@/lib/library-actions"
import { useSpaces, useWorkspace } from "@/lib/queries"
import { getConnection } from "@/lib/system-api"

/**
 * The agents a person can give a library to, by participant, from the same
 * queries Settings → Agents reads.
 */
function useLibraryAgents(): Array<{ participantId: string; name: string }> {
  const connection = useQuery({
    queryKey: ["system", "connection"],
    queryFn: getConnection,
  })
  const workspaceAgentsOnCloud = connection.data?.mcpAuthMode === "oauth"
  const connections = useQuery({
    queryKey: ["agent-connections", workspaceAgentsOnCloud],
    queryFn: () => listAgentConnections({ workspaceAgentsOnCloud }),
    enabled: connection.isFetched,
  })
  const agents = new Map<string, string>()
  for (const agent of connections.data?.connections ?? []) {
    if (agent.participant && agent.canManage !== false) {
      agents.set(agent.participant.id, agent.displayName)
    }
  }
  return [...agents].map(([participantId, name]) => ({ participantId, name }))
}

const WORKTABLE = "worktable"
const SPACE = "space:"
const AGENT = "agent:"

const valueOf = (library: LibraryRef): string =>
  library.kind === "worktable"
    ? WORKTABLE
    : library.kind === "space"
      ? SPACE + library.spaceId
      : AGENT + library.participantId

const refOf = (value: string): AddToLibraryInput["library"] =>
  value === WORKTABLE
    ? { kind: "worktable" }
    : value.startsWith(SPACE)
      ? { kind: "space", spaceId: value.slice(SPACE.length) }
      : { kind: "agent", participantId: value.slice(AGENT.length) }

/**
 * Which library a Doc's skill goes in: the Worktable's, a Space's or an
 * agent's. The Doc's own Space is offered, and the Space it is in now when
 * that is another. Choosing a wider library says which agents it would reach
 * that can't open the Doc's Space.
 */
export function useLibraryChoice({
  spaceId,
  initial,
}: {
  /** The Space the skill's Doc is in. */
  spaceId: string
  initial: LibraryRef
}) {
  const { data: spaces } = useSpaces()
  const { data: workspace } = useWorkspace()
  const agents = useLibraryAgents()
  const [value, setValue] = useState(() => valueOf(initial))
  const spaceName = (id: string) =>
    spaces?.find((space) => space.id === id)?.name
  const docSpace = SPACE + spaceId
  const spaceValues = [
    docSpace,
    ...(initial.kind === "space" && initial.spaceId !== spaceId
      ? [SPACE + initial.spaceId]
      : []),
  ]
  const ref = refOf(value)
  const outside = useQuery({
    queryKey: ["library", "outside", spaceId, value],
    queryFn: () =>
      fetchJSON<{ agents: string[] }>(
        `/api/library/outside?${new URLSearchParams({
          spaceId,
          kind: ref.kind,
          ...(ref.kind === "space" ? { librarySpaceId: ref.spaceId } : {}),
          ...(ref.kind === "agent" ? { participantId: ref.participantId } : {}),
        })}`
      ),
    enabled: value !== docSpace,
    staleTime: 60_000,
  })
  const labelOf = (option: string) =>
    option === WORKTABLE
      ? (workspace?.name ?? "This Worktable")
      : option.startsWith(SPACE)
        ? (spaceName(option.slice(SPACE.length)) ?? "This Space")
        : (agents.find((agent) => AGENT + agent.participantId === option)
            ?.name ?? "Agent")
  return {
    value,
    setValue,
    /** The library chosen, as the server takes it. */
    library: ref,
    /** Whether the choice is the library it started from. */
    unchanged: value === valueOf(initial),
    /** Who it reaches outside the Doc's Space is still being asked. */
    checking: value !== docSpace && outside.isPending,
    outsideLine:
      value === docSpace
        ? null
        : outsideAgentsLine(
            outside.data?.agents ?? [],
            spaceName(spaceId) ?? "this Space",
            { adding: true }
          ),
    options: [
      WORKTABLE,
      ...spaceValues,
      ...agents.map((agent) => AGENT + agent.participantId),
    ],
    labelOf,
  }
}

export type LibraryChoice = ReturnType<typeof useLibraryChoice>

/** The Library field both dialogs share. */
export function LibrarySelect({
  id,
  choice,
  onChange,
}: {
  id: string
  choice: LibraryChoice
  onChange?: () => void
}) {
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="block text-sm font-medium">
        Library
      </label>
      <Select
        value={choice.value}
        onValueChange={(value) => {
          choice.setValue(String(value ?? WORKTABLE))
          onChange?.()
        }}
      >
        <SelectTrigger id={id} className="w-full">
          <SelectValue>{(value: string) => choice.labelOf(value)}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {choice.options.map((option) => (
            <SelectItem key={option} value={option}>
              {choice.labelOf(option)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {choice.outsideLine && (
        <p className="text-xs text-muted-foreground">{choice.outsideLine}</p>
      )}
    </div>
  )
}
