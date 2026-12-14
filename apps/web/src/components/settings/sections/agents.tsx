import { SetupOrigin } from "@/hooks/setup-origin"
import { fetchJSON, HttpError } from "@/lib/http"
import { useEffect, useRef, useState } from "react"
import type { ReactNode } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "@worktable/ui/components/sonner"
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Loader2,
  Plus,
  SlidersHorizontal,
  Trash2,
} from "lucide-react"
import {
  DEFAULT_ACCESS_LEVEL,
  CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS,
  MCP_CLIENTS,
  type AccessLevel,
  type AgentConnection,
  type ConnectorInstallableMcpClientId,
} from "@worktable/types"
import { Button } from "@worktable/ui/components/button"
import { Badge } from "@worktable/ui/components/badge"
import { Callout } from "@worktable/ui/components/callout"
import { Card, CardContent } from "@worktable/ui/components/card"
import { SettingRow } from "@worktable/ui/components/setting-row"
import { Skeleton } from "@worktable/ui/components/skeleton"
import { Switch } from "@worktable/ui/components/switch"
import { useServerSettings } from "@/hooks/use-server-settings"
import { useDeploymentInfo } from "@/hooks/use-deployment-info"
import { useScrollFade } from "@/hooks/use-scroll-fade"
import { useSettingsPatch } from "../use-settings-patch"
import { Checkbox } from "@worktable/ui/components/checkbox"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@worktable/ui/components/collapsible"
import { ConfirmDialog } from "@worktable/ui/components/confirm-dialog"
import { Input } from "@worktable/ui/components/input"
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  useResponsiveDialog,
} from "@worktable/ui/components/responsive-dialog"
import { SecretReveal } from "@worktable/ui/components/secret-reveal"
import { Snippet } from "@worktable/ui/components/snippet"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@worktable/ui/components/select"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@worktable/ui/components/table"
import { cn } from "@worktable/ui/lib/utils"
import { getConnection, type ConnectionInfo } from "@/lib/system-api"
import {
  createPairing,
  getPairing,
  latestPairingFailure,
  shouldPollPairing,
  type PairingCreated,
  type PairingSession,
} from "@/lib/pairing-api"
import {
  listTokens,
  mintToken,
  revokeToken,
  type TokenMetadata,
} from "@/lib/tokens-api"
import {
  agentConnectionPlatform,
  disconnectAgentConnection,
  connectionsQuery,
  type ListedAgentConnection,
  type ListedAgentInventory,
} from "@/lib/agent-connections-api"
import { browserTeamMemberId } from "@/lib/team-context"
import type { PendingAgent } from "@/components/onboarding/connect-agent"
import { timeAgo } from "@/lib/time"
import { AccessMenu } from "@/components/agents/agent-access-fields"
import { accessLabel } from "@/components/agents/access-levels"
import { AddAgentPane } from "@/components/agents/add-agent-pane"
import { AgentAvatar } from "@/components/agents/agent-avatar"
import { AgentDetail, type AgentEntry } from "@/components/agents/agent-detail"
import { removable } from "@/components/agents/agent-removal"
import { AutoReplyDot } from "@/components/agents/auto-reply"
import { DesktopAgentSkillsGroup } from "./desktop-agent-skills"
import { GROK_BOT_STATUS_LABELS, grokAutoReply } from "@/lib/grok-bot-status"
import { useSettingsSectionActive } from "../settings-dialog"
import { activityQueryKeys } from "@/lib/activity"
import { onOpenSettings, settingsAgent } from "@/lib/settings-open"
import { useAppChoices } from "@/lib/app-choices"
import { useDrawerPortal } from "@/hooks/use-drawer-portal"

// The nav rail / tab strip already names the section, so no repeated heading —
// group headers carry the hierarchy (mirrors SystemSection).
export function AgentsSection() {
  const sectionActive = useSettingsSectionActive()
  const { isMobile } = useResponsiveDialog()
  const queryClient = useQueryClient()
  const connectionQuery = useQuery({
    queryKey: ["system", "connection"],
    queryFn: getConnection,
    enabled: sectionActive,
    staleTime: 30_000,
  })
  // The one list this section reads. Settings already knows whether this is
  // Cloud, so the list starts beside the connection read, not after it.
  const deployment = useDeploymentInfo()
  const cloud = deployment.data?.mode === "cloud"
  // On Cloud, the account's Agents page, when Cloud offers it.
  const agentsUrl = useAppChoices(sectionActive && cloud).data?.agentsUrl
  const agents = useQuery({
    ...connectionsQuery(cloud),
    staleTime: 30_000,
    // Settings shows this section only once it has the deployment, kept
    // even when a later refresh of it fails.
    enabled: sectionActive && deployment.data !== undefined,
  })
  // An agent Add Agent made before it connected waits there, not here.
  const [pending, setPending] = useState<PendingAgent[]>([])
  // An agent's key, Add Agent or Advanced: what the pane beside the list
  // shows. Opened from a request in Home's list, that agent.
  const [selected, setSelected] = useState<string | null>(
    () => settingsAgent() ?? null
  )
  // On a phone, what's selected is a page of its own.
  const [opened, setOpened] = useState(selected !== null)
  useEffect(
    () =>
      onOpenSettings(() => {
        const agentId = settingsAgent()
        if (!agentId) return
        setSelected(agentId)
        setOpened(true)
      }),
    []
  )
  const viewer = browserTeamMemberId()

  // Pending agents exist only while Add Agent is open; leaving it clears them.
  const hidden = new Set(pending.map((item) => item.connectionId))
  const entries = agentEntries(agents.data, viewer, hidden)
  // Agents not used in 90 days, judged as of when Settings opened here.
  const [now] = useState(() => Date.now())
  const stale = new Set(
    entries.filter((entry) => isUnused(entry, now)).map((entry) => entry.key)
  )
  // The ones the viewer may remove.
  const unused = entries.filter(
    (entry) => stale.has(entry.key) && removable(entry.connection)
  )
  // A Cloud agent takes this Worktable's id when it first calls here: the
  // one open stays open, found by its Cloud page.
  const [openCloudPage, setOpenCloudPage] = useState<string | null>(null)
  const byKey = entries.find((entry) => entry.key === selected)
  const moved =
    !byKey && openCloudPage && selected?.startsWith("acn_cloud_")
      ? entries.find(
          (entry) => entry.connection?.reach?.cloudUrl === openCloudPage
        )
      : undefined
  if (moved) setSelected(moved.key)
  const page = byKey?.connection?.reach?.cloudUrl ?? null
  if (byKey && page !== openCloudPage) setOpenCloudPage(page)
  // Beside the list, the first agent stands in until one is picked, and Add
  // Agent while the list loads or when it is empty. On a phone only what
  // was opened shows.
  const chosen = byKey ?? moved ?? null
  const fallback =
    selected === ADD ||
    selected === ADVANCED ||
    (selected === UNUSED && unused.length > 0)
      ? selected
      : (chosen?.key ?? entries[0]?.key ?? (agents.isError ? null : ADD))
  const showing = isMobile ? (opened ? selected : null) : fallback
  const current =
    showing && showing !== ADD && showing !== ADVANCED && showing !== UNUSED
      ? showing === selected
        ? chosen
        : (entries.find((entry) => entry.key === showing) ?? null)
      : null
  const shown = useRef<string | null>(null)
  useEffect(() => {
    shown.current = showing
  })

  const disconnect = useMutation({
    mutationFn: async (connection: ListedAgentConnection) => {
      const cleaned = await removeAgent(connection, agents.data)
      if (!cleaned)
        toast.warning("Agent removed. Couldn’t remove its Grok routine.")
    },
    onSuccess: (_result, connection) => {
      // The next agent down takes its place, unless another is open by now.
      if (shown.current === connection.id) {
        const at = entries.findIndex((entry) => entry.key === connection.id)
        const next = entries[at + 1] ?? entries[at - 1]
        setSelected(next?.key ?? null)
        setOpened(false)
      }
      void queryClient.invalidateQueries({ queryKey: ["agent-connections"] })
      void queryClient.invalidateQueries({ queryKey: ["tokens"] })
      // A declined request leaves Home's list too.
      if (connection.joinRequestedAt)
        void queryClient.invalidateQueries({
          queryKey: activityQueryKeys.pendingIn(),
          exact: true,
        })
    },
    onError: (error) =>
      toast.error(
        error instanceof Error
          ? `Couldn’t remove the agent. ${error.message}`
          : "Couldn’t remove the agent."
      ),
  })

  const removeUnused = useMutation({
    mutationFn: async (connections: ListedAgentConnection[]) => {
      let failed = 0
      let routines = 0
      // One at a time, as removing one does: each may retire a routine.
      for (const connection of connections)
        await removeAgent(connection, agents.data).then(
          (cleaned) => {
            if (!cleaned) routines += 1
          },
          () => {
            failed += 1
          }
        )
      return { failed, routines }
    },
    onSuccess: ({ failed, routines }, connections) => {
      if (failed)
        toast.error(
          failed === connections.length
            ? "Couldn’t remove the agents."
            : `Couldn’t remove ${failed} of the agents.`
        )
      else if (routines)
        toast.warning("Agents removed. Couldn’t remove a Grok routine.")
      // Back to the list, unless another agent is open by now.
      if (shown.current === UNUSED) {
        setSelected(null)
        setOpened(false)
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["agent-connections"] })
      void queryClient.invalidateQueries({ queryKey: ["tokens"] })
    },
  })

  if (connectionQuery.isError && !connectionQuery.data) {
    return (
      <Callout variant="warning">
        <span className="flex flex-wrap items-center gap-3">
          <span>Couldn&rsquo;t read the agent connection settings.</span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void connectionQuery.refetch()}
          >
            Try again
          </Button>
        </span>
      </Callout>
    )
  }

  const select = (key: string) => {
    settingsAgent(true)
    if (key !== ADD) setPending([])
    setSelected(key)
    setOpened(true)
  }
  const back = isMobile
    ? () => {
        settingsAgent(true)
        setPending([])
        setOpened(false)
      }
    : undefined
  const unavailable = (agents.data?.unavailableAuthKinds?.length ?? 0) > 0
  const list = (
    <AgentList
      entries={entries}
      loading={agents.isPending}
      // Agents read before stay listed if a later read fails.
      failed={
        agents.isError && !agents.data
          ? agents.error instanceof HttpError && agents.error.status === 403
            ? "Owner access required."
            : "Couldn’t load the agents."
          : null
      }
      selected={isMobile ? null : showing}
      onSelect={select}
      stale={stale}
      removeAll={unused.length > 0}
      advanced={!cloud}
      agentsUrl={cloud ? agentsUrl : undefined}
      team={entries.some((entry) => entry.connection?.ownership)}
      viewer={viewer}
      phone={isMobile}
    />
  )
  const contents = !connectionQuery.data ? (
    <div className="flex flex-col gap-4">
      {back ? <BackToAgents onBack={back} /> : null}
      <PaneSkeleton />
    </div>
  ) : showing === ADD ? (
    <AddAgentPane
      onInteract={selected !== ADD ? () => select(ADD) : undefined}
      active={sectionActive}
      onBack={back}
      onPendingChange={setPending}
      onConnected={(id) => {
        setPending([])
        if (id) {
          setSelected(id)
          setOpened(true)
        } else {
          setSelected(null)
          setOpened(false)
        }
        void queryClient.invalidateQueries({
          queryKey: ["agent-connections"],
        })
      }}
      otherWays={<DesktopAgentSkillsGroup enabled={sectionActive} />}
    />
  ) : showing === UNUSED ? (
    unused.length > 0 ? (
      <UnusedAgents
        entries={unused}
        removing={removeUnused.isPending}
        onRemove={() =>
          removeUnused.mutate(
            unused.flatMap((entry) =>
              entry.connection ? [entry.connection] : []
            )
          )
        }
        onBack={back}
      />
    ) : null
  ) : showing === ADVANCED ? (
    <div className="flex flex-col gap-4">
      {back ? <BackToAgents onBack={back} /> : null}
      <AccessTokensGroup>
        <PreviewToolsRow />
      </AccessTokensGroup>
    </div>
  ) : current ? (
    <AgentDetail
      key={current.key}
      entry={current}
      info={connectionQuery.data}
      viewer={viewer}
      removing={disconnect.isPending}
      onRemove={() => {
        if (current.connection) disconnect.mutate(current.connection)
      }}
      onBack={back}
      onGrokRemoved={() => {
        setSelected(null)
        setOpened(false)
      }}
      onApproved={() => setSelected(current.key)}
    />
  ) : null

  const pane = contents && (
    <SetupOrigin value={sectionActive ? "settings" : null}>
      {contents}
    </SetupOrigin>
  )
  const warning = unavailable ? (
    <Callout variant="warning">
      Some details are unavailable. Registered agents can still be removed.
    </Callout>
  ) : null
  // A phone shows the list or one page, scrolling with Settings.
  if (isMobile)
    return (
      <section aria-label="Agents" className="flex flex-col gap-3">
        {warning}
        {pane && opened ? (
          <div ref={toTop}>{pane}</div>
        ) : (
          <div className="overflow-hidden rounded-xl card-surface">{list}</div>
        )}
      </section>
    )
  // On desktop the card fills Settings; the list and the pane scroll on
  // their own.
  return (
    <section aria-label="Agents" className="flex min-h-0 flex-1 flex-col gap-3">
      {warning}
      <div className="grid min-h-0 flex-1 grid-cols-[18rem_minmax(0,1fr)] overflow-hidden rounded-xl card-surface">
        <div className="flex min-h-0 flex-col border-r border-border/60">
          {list}
        </div>
        <DetailPane>{pane}</DetailPane>
      </div>
    </section>
  )
}

/** What the pane beside the list shows besides an agent. */
const ADD = "~add"
const ADVANCED = "~advanced"
const UNUSED = "~unused"
const UNUSED_HEADING = "Not Used in 90 Days"
const UNUSED_AFTER_MS = 90 * 24 * 60 * 60_000

/**
 * Not used in 90 days: last seen before then, or never seen and added
 * before then. A request to join is never stale; it waits for an answer.
 */
function isUnused(entry: AgentEntry, now: number): boolean {
  const connection = entry.connection
  if (!connection || connection.joinRequestedAt) return false
  const at = connection.lastSeenAt ?? connection.connectedAt
  if (!at) return false
  const time = Date.parse(at)
  return Number.isFinite(time) && now - time > UNUSED_AFTER_MS
}

/** "Last used Sep 14", or "Never used". */
function lastUsed(connection: AgentConnection | undefined): string {
  if (!connection?.lastSeenAt) return "Never used"
  const date = new Date(connection.lastSeenAt)
  const sameYear = date.getFullYear() === new Date().getFullYear()
  return `Last used ${date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  })}`
}

/**
 * Removes an agent here and, for a gateway sign-in, its Grok Bot routine.
 * False when the agent went but its routine couldn't be removed.
 */
async function removeAgent(
  connection: ListedAgentConnection,
  inventory: ListedAgentInventory | undefined
): Promise<boolean> {
  const others = inventory?.connections ?? []
  const grok = routineOf(
    connection,
    others,
    inventory?.grokBots ?? [],
    (bot) => bot.connectionId
  )
  const candidate = routineOf(
    connection,
    others,
    inventory?.grokBotCandidates ?? [],
    (item) => item.id
  )
  const grokId = grok?.connectionId ?? candidate?.id
  await disconnectAgentConnection(connection)
  // Workspace/Team disconnects own this cleanup. A gateway sign-in is
  // disconnected on Cloud, so its local routine must be retired here.
  return grokId &&
    connection.authKind === "oauth" &&
    connection.ownership === undefined &&
    connection.requestScope !== "workspace"
    ? fetchJSON(
        `/api/grok-bot/${encodeURIComponent(grokId)}/configuration?scope=workspace&disconnect=1`,
        { method: "DELETE" }
      ).then(
        () => true,
        () => false
      )
    : true
}

/** The agents not used in 90 days that can be removed, and Remove All. */
function UnusedAgents({
  entries,
  removing,
  onRemove,
  onBack,
}: {
  entries: AgentEntry[]
  removing: boolean
  onRemove: () => void
  onBack?: () => void
}) {
  const [confirming, setConfirming] = useState(false)
  const count = entries.length
  const agents = count === 1 ? "1 agent" : `${count} agents`
  return (
    <section aria-label={UNUSED_HEADING} className="flex flex-col">
      {onBack ? (
        <div className="mb-3">
          <BackToAgents onBack={onBack} />
        </div>
      ) : null}
      <header className="pb-4">
        <h3 className="text-base font-medium text-foreground">
          {UNUSED_HEADING}
        </h3>
        <p className="text-sm text-muted-foreground">{agents}</p>
      </header>
      <ul className="flex flex-col border-t border-border/60 py-2">
        {entries.map((entry) => (
          <li
            key={entry.key}
            className="flex min-h-12 items-center gap-3 py-1.5"
          >
            <AgentAvatar
              name={entry.name}
              platform={entry.platform}
              icon={entry.connection?.icon}
              className="size-8"
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-foreground">
                {entry.name}
              </span>
              <span className="block truncate text-xs text-muted-foreground">
                {[entry.connection?.machine, lastUsed(entry.connection)]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
          </li>
        ))}
      </ul>
      <section
        aria-label="Remove All"
        className="border-t border-border/60 py-3"
      >
        <SettingRow
          label="Remove All"
          description={
            confirming
              ? `Remove ${agents}? They lose access right away.`
              : "They lose access right away."
          }
        >
          {confirming ? (
            <div
              role="group"
              aria-label={`Remove ${agents}?`}
              className="flex items-center gap-2"
            >
              <Button
                variant="destructive"
                size="sm"
                disabled={removing}
                onClick={onRemove}
              >
                {removing ? "Removing…" : "Remove"}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={removing}
                onClick={() => setConfirming(false)}
              >
                Cancel
              </Button>
            </div>
          ) : (
            <Button
              variant="outline"
              size="sm"
              className="text-destructive"
              onClick={() => setConfirming(true)}
            >
              {count === 1 ? "Remove Agent" : `Remove ${count} Agents`}
            </Button>
          )}
        </SettingRow>
      </section>
    </section>
  )
}

function BackToAgents({ onBack }: { onBack: () => void }) {
  return (
    <div>
      <Button variant="ghost" size="sm" className="-ml-2" onClick={onBack}>
        <ArrowLeft className="size-4" />
        Agents
      </Button>
    </div>
  )
}

/**
 * An agent's page on a phone opens at its top. Only the Settings content
 * scrolls, so the drawer around it stays where it is.
 */
function toTop(node: HTMLDivElement | null) {
  let scroller = node?.parentElement ?? null
  while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
    scroller = scroller.parentElement
  if (!node || !scroller) return
  scroller.scrollTop +=
    node.getBoundingClientRect().top -
    scroller.getBoundingClientRect().top -
    parseFloat(getComputedStyle(scroller).paddingTop)
}

function DetailPane({ children }: { children: ReactNode }) {
  const scrollRef = useScrollFade<HTMLDivElement>()
  return (
    <div
      ref={scrollRef}
      className="scroll-fade min-h-0 min-w-0 overflow-y-auto overscroll-contain px-6 py-5"
    >
      {children}
    </div>
  )
}

/** The agent's one name; Cloud's inventory still reports it beside a platform label. */
function agentConnectionName(connection: AgentConnection): string {
  // This Worktable reports each of its agents under its canonical name.
  if (connection.authKind === "local-token") return connection.displayName
  return (
    connection.participant?.name ?? clientDisplayName(connection.displayName)
  )
}

/**
 * Most recently seen first, then most recently connected; one never seen
 * comes after every agent that was.
 */
function byLastSeen(a: AgentConnection, b: AgentConnection): number {
  const seen = (item: AgentConnection) => (item.lastSeenAt ? 0 : 1)
  return (
    seen(a) - seen(b) ||
    (b.lastSeenAt ?? "").localeCompare(a.lastSeenAt ?? "") ||
    (b.connectedAt ?? "").localeCompare(a.connectedAt ?? "")
  )
}

/**
 * The list's rows: each connection with the Grok Bot routine it runs, then
 * routines without one. On a Team, requests to join come first, then the
 * viewer's own; each part is in the order agents were last seen.
 */
function agentEntries(
  inventory: ListedAgentInventory | undefined,
  viewer: string | null,
  hidden?: Set<string>
): AgentEntry[] {
  if (!inventory) return []
  const connections = inventory.connections.filter(
    (connection) => !hidden?.has(connection.id)
  )
  const grokBots = inventory.grokBots ?? []
  const candidates = inventory.grokBotCandidates ?? []
  const botFor = (connection: AgentConnection) =>
    routineOf(connection, connections, grokBots, (bot) => bot.connectionId)
  // Requests to join first, so one opens beside the list; then the
  // viewer's own; then the rest.
  const rank = (connection: AgentConnection) =>
    connection.canApprove
      ? 0
      : viewer !== null && connection.memberId === viewer
        ? 1
        : 2
  const entries: AgentEntry[] = [...connections]
    .sort((a, b) => rank(a) - rank(b) || byLastSeen(a, b))
    .map((connection) => {
      const grok = botFor(connection)
      const candidate = candidates.find(
        (item) => item.id === grok?.connectionId
      )
      return {
        key: connection.id,
        connection,
        grok,
        name: candidate?.displayName ?? agentConnectionName(connection),
        platform: grok ? "grok-bot" : agentConnectionPlatform(connection),
      }
    })
  for (const grok of grokBots) {
    if (entries.some((entry) => entry.grok?.connectionId === grok.connectionId))
      continue
    const candidate = candidates.find((item) => item.id === grok.connectionId)
    entries.push({
      key: grok.connectionId,
      grok,
      name: candidate?.displayName ?? "Grok Bot",
      platform: "grok-bot",
    })
  }
  return entries
}

/**
 * The Grok Bot routine an agent runs: its own participant's, else the one
 * routine at its sign-in's address that no other agent claims.
 */
function routineOf<T extends { participantId: string }>(
  connection: AgentConnection,
  connections: AgentConnection[],
  routines: T[],
  idOf: (routine: T) => string
): T | undefined {
  const own = connection.participant
    ? routines.find(
        (routine) => routine.participantId === connection.participant!.id
      )
    : undefined
  if (own) return own
  const clientId =
    connection.authKind === "oauth" && connection.target.kind === "mcp-client"
      ? connection.target.clientId
      : null
  if (!clientId) return undefined
  const claimed = new Set(
    connections.flatMap((other) =>
      other !== connection && other.participant ? [other.participant.id] : []
    )
  )
  const matches = routines.filter(
    (routine) =>
      idOf(routine).startsWith(`oauth:${clientId}:`) &&
      !claimed.has(routine.participantId)
  )
  return matches.length === 1 ? matches[0] : undefined
}

/** On a Team, a member's agent asking the viewer, an owner or admin, to let it in. */
function isJoinRequest(entry: AgentEntry): boolean {
  return Boolean(entry.connection?.canApprove)
}

/**
 * Every agent here as a row that opens it beside the list; arrow keys move
 * through them. On a Team, requests to join come first, then the viewer's
 * own agents, then the team's. Add Agent and Advanced stay pinned under the
 * rows, however many there are.
 */
function AgentList({
  entries,
  loading,
  failed,
  selected,
  onSelect,
  stale,
  removeAll,
  advanced,
  agentsUrl,
  team,
  viewer,
  phone,
}: {
  entries: AgentEntry[]
  loading: boolean
  /** Why the agents couldn't be read, when none were. */
  failed: string | null
  selected: string | null
  onSelect: (key: string) => void
  /** The keys of agents not used in 90 days. */
  stale: Set<string>
  /** Some agents not used in 90 days can be removed. */
  removeAll: boolean
  /** Access tokens and preview tools, which a computer's Worktable has. */
  advanced: boolean
  /** Cloud's page for every agent across the person's Worktables. */
  agentsUrl?: string | undefined
  team: boolean
  viewer: string | null
  phone: boolean
}) {
  const scrollRef = useScrollFade<HTMLDivElement>()
  const mine = (entry: AgentEntry) =>
    viewer !== null &&
    entry.connection?.memberId === viewer &&
    !isJoinRequest(entry)
  const request = (entry: AgentEntry) => isJoinRequest(entry)
  // Agents not used in 90 days wait in their own group at the end.
  const used = entries.filter((entry) => !stale.has(entry.key))
  const groups: Array<{ heading: string | null; items: AgentEntry[] }> = [
    ...(team
      ? [
          { heading: "Requests", items: used.filter(request) },
          { heading: "Yours", items: used.filter(mine) },
          {
            heading: "Team",
            items: used.filter((entry) => !mine(entry) && !request(entry)),
          },
        ]
      : [{ heading: null, items: used }]),
    {
      heading: UNUSED_HEADING,
      items: entries.filter((entry) => stale.has(entry.key)),
    },
  ].filter((group) => group.items.length > 0)

  return (
    <div
      className={cn("flex flex-col", !phone && "min-h-0 flex-1")}
      onKeyDown={(event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
        const rows = [
          ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
            "[data-agent-row]"
          ),
        ]
        const at = rows.indexOf(event.target as HTMLButtonElement)
        if (at < 0) return
        const next = rows[at + (event.key === "ArrowDown" ? 1 : -1)]
        if (!next) return
        event.preventDefault()
        next.focus()
        if (!phone) next.click()
      }}
    >
      <div
        ref={phone ? undefined : scrollRef}
        className={cn(
          "flex flex-col gap-0.5 p-2",
          !phone && "scroll-fade min-h-0 flex-1 overflow-y-auto"
        )}
      >
        {loading ? (
          <ListSkeleton />
        ) : failed ? (
          <p className="px-2 py-1 text-sm text-muted-foreground">{failed}</p>
        ) : entries.length === 0 ? (
          <p className="px-2 py-1 text-sm text-muted-foreground">
            No agents yet.
          </p>
        ) : (
          groups.map((group) => (
            <div key={group.heading ?? "all"} className="flex flex-col gap-0.5">
              {group.heading === UNUSED_HEADING ? (
                <div
                  className={cn(
                    "flex items-center gap-2 px-2 pb-0.5",
                    groups.length > 1 && "mt-2 border-t border-border/60 pt-2.5"
                  )}
                >
                  <h4 className="flex-1 text-xs font-medium text-muted-foreground">
                    {group.heading}
                  </h4>
                  {removeAll ? (
                    <button
                      type="button"
                      aria-current={selected === UNUSED ? "true" : undefined}
                      onClick={() => onSelect(UNUSED)}
                      className="rounded-md px-1.5 py-0.5 text-xs font-medium text-muted-foreground transition-colors outline-none hover:bg-surface-hover hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 aria-[current=true]:text-primary-text"
                    >
                      Remove All
                    </button>
                  ) : null}
                </div>
              ) : group.heading ? (
                <h4 className="px-2 pt-1 pb-0.5 text-xs font-medium text-muted-foreground">
                  {group.heading}
                </h4>
              ) : null}
              {group.items.map((entry) => (
                <AgentRow
                  key={entry.key}
                  entry={entry}
                  unused={stale.has(entry.key)}
                  current={entry.key === selected}
                  viewer={viewer}
                  phone={phone}
                  onSelect={() => onSelect(entry.key)}
                />
              ))}
            </div>
          ))
        )}
      </div>
      <div className="flex shrink-0 flex-col gap-0.5 px-2 pb-2">
        <div aria-hidden className="mx-2 mb-1.5 border-t border-border/60" />
        <ListAction
          icon={<Plus className="size-4" />}
          label="Add Agent"
          current={selected === ADD}
          phone={phone}
          onSelect={() => onSelect(ADD)}
        />
        {advanced ? (
          <ListAction
            icon={<SlidersHorizontal className="size-4" />}
            label="Advanced"
            current={selected === ADVANCED}
            phone={phone}
            onSelect={() => onSelect(ADVANCED)}
          />
        ) : null}
        {agentsUrl ? (
          <a href={agentsUrl} target="_blank" rel="noopener" className={ROW}>
            <span className="flex size-9 shrink-0 items-center justify-center text-muted-foreground">
              <ArrowUpRight className="size-4" />
            </span>
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
              Your Agents
            </span>
          </a>
        ) : null}
      </div>
    </div>
  )
}

/** Agents on their way: rows in the shape and height of agent rows. */
function ListSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading agents"
      className="flex flex-col gap-0.5"
    >
      {Array.from({ length: 4 }, (_, index) => (
        <div key={index} className="flex min-h-14 items-center gap-3 px-2 py-2">
          <Skeleton className="size-9 shrink-0 rounded-full" />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <Skeleton className="h-3.5 w-28" />
            <Skeleton className="h-3 w-16" />
          </div>
        </div>
      ))}
    </div>
  )
}

/** An agent's page on its way: its header, Name and Access rows. */
function PaneSkeleton() {
  return (
    <div role="status" aria-label="Loading" className="flex flex-col">
      <div className="flex flex-col gap-2 pb-4">
        <Skeleton className="h-5 w-36" />
        <Skeleton className="h-4 w-64 max-w-full" />
      </div>
      <div className="flex flex-col gap-2 border-t border-border/60 py-3">
        <Skeleton className="h-4 w-12" />
        <div className="flex max-w-xl items-center gap-3">
          <Skeleton className="size-9 shrink-0 rounded-full" />
          <Skeleton className="h-10 flex-1 rounded-lg" />
        </div>
      </div>
      <div className="flex items-center justify-between gap-4 border-t border-border/60 py-4">
        <div className="flex flex-col gap-1.5">
          <Skeleton className="h-4 w-14" />
          <Skeleton className="h-4 w-36" />
        </div>
        <Skeleton className="h-10 w-44 rounded-lg" />
      </div>
    </div>
  )
}

/** A pinned row under the agents, opening its page as an agent's row does. */
function ListAction({
  icon,
  label,
  current,
  phone,
  onSelect,
}: {
  icon: ReactNode
  label: string
  current: boolean
  phone: boolean
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      data-agent-row
      aria-current={current ? "true" : undefined}
      onClick={onSelect}
      className={ROW}
    >
      <span className="flex size-9 shrink-0 items-center justify-center text-muted-foreground group-aria-[current=true]:text-primary-text">
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground group-aria-[current=true]:text-primary-text">
        {label}
      </span>
      {phone ? (
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
      ) : null}
    </button>
  )
}

// A row of the list: Team's people rows in size and type, highlighted like
// an item of the Settings nav beside it.
const ROW =
  "group flex min-h-14 w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors duration-180 outline-none not-aria-[current=true]:hover:bg-surface-hover focus-visible:ring-3 focus-visible:ring-ring/50 aria-[current=true]:bg-sidebar-accent"

function AgentRow({
  entry,
  unused,
  current,
  viewer,
  phone,
  onSelect,
}: {
  entry: AgentEntry
  /** Not used in 90 days: the row says when it last was. */
  unused: boolean
  current: boolean
  viewer: string | null
  phone: boolean
  onSelect: () => void
}) {
  const { connection, grok } = entry
  const owner =
    connection?.ownership === "personal" && connection.memberId !== viewer
      ? connection.ownerName
      : connection?.ownership === "team"
        ? "Team agent"
        : null
  const detail = [
    connection?.machine,
    owner,
    unused
      ? lastUsed(connection)
      : connection?.reach && connection.reach.worktables.length > 1
        ? `${connection.reach.worktables.length} Worktables`
        : connection?.link
          ? "Worktable Link"
          : null,
  ]
    .filter(Boolean)
    .join(" · ")
  // Edit is the usual access, so only the others are marked. A request
  // sits under its own heading; the viewer's own agent says it waits.
  const label = connection?.joinRequestedAt
    ? connection.canApprove
      ? null
      : "Waiting"
    : connection?.access
      ? connection.access === "edit"
        ? null
        : accessLabel(connection.access)
      : grok
        ? GROK_BOT_STATUS_LABELS[grok.status]
        : null
  return (
    <button
      type="button"
      data-agent-row
      aria-current={current ? "true" : undefined}
      onClick={onSelect}
      className={ROW}
    >
      <span className="relative shrink-0">
        <AgentAvatar
          name={entry.name}
          platform={entry.platform}
          icon={connection?.icon}
          className="size-9"
        />
        <AutoReplyDot
          autoReply={grok ? grokAutoReply(grok) : connection?.autoReply}
        />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-foreground group-aria-[current=true]:text-primary-text">
          {entry.name}
        </span>
        {detail ? (
          <span className="block truncate text-xs text-muted-foreground">
            {detail}
          </span>
        ) : null}
      </span>
      {label ? (
        <span className="shrink-0 text-sm text-muted-foreground">{label}</span>
      ) : null}
      {phone ? (
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
      ) : null}
    </button>
  )
}

/** Self-hosted only: Cloud always serves the released tools. */
function PreviewToolsRow() {
  const settingsQuery = useServerSettings()
  const patch = useSettingsPatch()
  const settings = settingsQuery.data
  if (settingsQuery.isError) return null
  const override = settings?.agents.previewToolsOverride ?? null
  return (
    <SettingRow
      className="min-h-14 rounded-xl card-surface px-4 py-3"
      label="Preview agent tools"
      description={
        override === null
          ? "Agents use tool changes that aren't released yet, from the next time they connect."
          : "Set by WORKTABLE_MCP_PREVIEW on this server."
      }
    >
      <Switch
        checked={override ?? settings?.agents.previewTools ?? false}
        disabled={!settings || patch.isPending || override !== null}
        onCheckedChange={(v) => patch.mutate({ agents: { previewTools: v } })}
      />
    </SettingRow>
  )
}

// ── Quick connect (pairing — the primary path) ───────────────────────────────

const REMOTE_CLIENT_KEY = "worktable-connect-remote-client"
type RemoteClientChoice = ConnectorInstallableMcpClientId | "auto"

// Goose has no config surface the connector can write (manual install only),
// so offering it here would mint a pairing that always fails on the machine.
const REMOTE_CLIENT_OPTIONS = CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS.map(
  (id) => MCP_CLIENTS[id]
)

function readStoredRemoteClient(): RemoteClientChoice {
  try {
    const stored = localStorage.getItem(REMOTE_CLIENT_KEY)
    if (stored === "auto") return "auto"
    if (stored && REMOTE_CLIENT_OPTIONS.some((c) => c.id === stored)) {
      return stored as ConnectorInstallableMcpClientId
    }
  } catch {
    // localStorage unavailable — fall through to the default.
  }
  return "auto"
}

function RemoteAgentOriginWarning({
  connection,
}: {
  connection: ConnectionInfo
}) {
  if (connection.originConfigured) return null
  return (
    <p className="text-sm text-muted-foreground">
      Agents on another computer require a Worktable URL in Settings → General.
    </p>
  )
}

function QuickConnectPanel({
  connection,
  agentId,
}: {
  connection: ConnectionInfo
  agentId?: string
}) {
  const queryClient = useQueryClient()
  const sectionActive = useSettingsSectionActive()
  const [selectRef, selectContainer] = useDrawerPortal<HTMLButtonElement>()

  const [clientChoice, setClientChoice] = useState<RemoteClientChoice>(
    readStoredRemoteClient
  )
  useEffect(() => {
    try {
      localStorage.setItem(REMOTE_CLIENT_KEY, clientChoice)
    } catch {
      // Best-effort persistence.
    }
  }, [clientChoice])

  // The pairing code lives only in component state, like the manual flow's
  // one-time token: the dialog shell unmounts sections on close, so a code
  // can't outlive the dialog. Codes are single-use and expire server-side
  // anyway (15 minutes).
  const [pairing, setPairing] = useState<PairingCreated | null>(null)
  const [access, setAccess] = useState<AccessLevel>(DEFAULT_ACCESS_LEVEL)

  const create = useMutation({
    mutationFn: () =>
      createPairing({
        client: clientChoice === "auto" ? null : clientChoice,
        access,
        ...(agentId ? { agentId } : {}),
      }),
    onSuccess: (res) => setPairing(res),
    onError: (err) =>
      toast.error(
        err instanceof Error ? err.message : "Couldn't create a pairing code."
      ),
  })

  const statusQuery = useQuery({
    queryKey: ["pairing", pairing?.id],
    queryFn: () => getPairing(pairing!.id),
    enabled: sectionActive && pairing !== null,
    refetchInterval: (query) =>
      shouldPollPairing(query.state.data) ? 2_000 : false,
  })
  const session = statusQuery.data

  // A redeemed pairing minted a token — surface it in Access tokens right
  // away, then refresh Connected agents again when durable completion lands.
  const tokenId = session?.tokenId ?? null
  const pairingStatus = session?.status
  useEffect(() => {
    if (!tokenId) return
    void queryClient.invalidateQueries({ queryKey: ["tokens"] })
    void queryClient.invalidateQueries({ queryKey: ["agent-connections"] })
    void queryClient.invalidateQueries({ queryKey: ["system", "connection"] })
  }, [tokenId, pairingStatus, queryClient])

  // The command's origin comes from the pairing itself: the server resolved
  // it when the pairing was created, so it cannot go stale against a cached
  // connection query (e.g. right after the Worktable URL changed).
  const command = pairing
    ? `curl -fsSL ${new URL("/connect.sh", pairing.mcpUrl).href} | sh -s -- ${pairing.code}${pairing.client ? ` --client ${pairing.client}` : ""}`
    : null

  const copied = () => toast.success("Copied")

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium text-foreground">Agent</span>
        <Select
          value={clientChoice}
          onValueChange={(value) => {
            setClientChoice(value as RemoteClientChoice)
            setPairing(null)
            create.reset()
          }}
          disabled={create.isPending}
        >
          <SelectTrigger
            ref={selectRef}
            aria-label="Coding agent"
            className="w-full sm:w-64"
          >
            <SelectValue>
              {clientChoice === "auto"
                ? "Detect automatically"
                : MCP_CLIENTS[clientChoice].label}
            </SelectValue>
          </SelectTrigger>
          <SelectContent container={selectContainer}>
            <SelectItem value="auto">Detect automatically</SelectItem>
            {REMOTE_CLIENT_OPTIONS.map((client) => (
              <SelectItem key={client.id} value={client.id}>
                {client.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <AccessMenu
        value={access}
        onChange={(next) => {
          setAccess(next)
          setPairing(null)
          create.reset()
        }}
        // A pairing being created carries this choice; it stays until done.
        disabled={create.isPending}
      />

      <RemoteAgentOriginWarning connection={connection} />

      {!pairing ? (
        <div>
          <Button onClick={() => create.mutate()} disabled={create.isPending}>
            {create.isPending ? "Connecting…" : "Connect"}
          </Button>
        </div>
      ) : (
        <>
          {command ? <Snippet code={command} onCopied={copied} /> : null}
          <p className="text-sm text-muted-foreground">
            One use · 15 minutes · Node 18+ or Bun
          </p>

          <PairingStatus session={session} />

          {/* Always offered: a connector that crashed after redeeming
                would otherwise strand the flow on a spinner forever. */}
          <div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => create.mutate()}
              disabled={create.isPending}
            >
              {create.isPending ? "Generating…" : "New command"}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}

// The live install trail the connector reports back through the pairing
// session. Order matters: each step lights up as its event arrives.
const PAIRING_STEPS = [
  { event: "redeemed", label: "Command accepted" },
  { event: "config_written", label: "Worktable added" },
  { event: "verified", label: "Connection verified" },
] as const

function PairingStatus({ session }: { session: PairingSession | undefined }) {
  if (!session || session.status === "pending") {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        Waiting for the command to run…
      </div>
    )
  }

  if (session.status === "expired") {
    return (
      <Callout variant="warning">
        This code expired before it was used. Generate a new one.
      </Callout>
    )
  }

  const failure = latestPairingFailure(session)
  const done = new Set(session.events.map((e) => e.event))
  const redeemedOn = session.redeemedBy?.hostname

  return (
    <div className="flex flex-col gap-2" role="status">
      <ul className="flex flex-col gap-1.5">
        {PAIRING_STEPS.map((step, index) => {
          const isDone = done.has(step.event)
          const prevDone =
            index === 0 || done.has(PAIRING_STEPS[index - 1]!.event)
          const isCurrent = !isDone && prevDone && !failure
          return (
            <li
              key={step.event}
              className={cn(
                "flex items-center gap-2 text-sm",
                isDone ? "text-foreground" : "text-muted-foreground"
              )}
            >
              {isDone ? (
                <Check className="size-4 text-success" aria-hidden />
              ) : isCurrent ? (
                <Loader2 className="size-4 animate-spin" aria-hidden />
              ) : (
                <span
                  className="mx-1 size-2 rounded-full bg-border"
                  aria-hidden
                />
              )}
              {step.event === "redeemed" && redeemedOn
                ? `Command ran on ${redeemedOn}`
                : step.label}
            </li>
          )
        })}
      </ul>

      {session.status === "verified" ? (
        <Callout variant="success">Connected.</Callout>
      ) : null}

      {failure ? (
        <Callout variant="danger">
          <span className="flex items-start gap-1.5">
            <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>
              Connect failed
              {failure.detail ? `: ${failure.detail}` : "."} Generate a new
              command to retry.
            </span>
          </span>
        </Callout>
      ) : null}
    </div>
  )
}

// ── Advanced access tokens ---------------------------------------------------
//
// Local/self-hosted connection management. Today every row is a local bearer
// token (paired, managed, or hand-minted). Cloud renders its OAuth guide above;
// future Cloud inventory belongs to the stable agent-identity roadmap rather
// than exposing raw authorization grants through this local-token surface.

export function AccessTokensGroup({ children }: { children?: ReactNode } = {}) {
  const queryClient = useQueryClient()
  const sectionActive = useSettingsSectionActive()
  const tokensQuery = useQuery({
    queryKey: ["tokens"],
    queryFn: listTokens,
    enabled: sectionActive,
  })
  const [newOpen, setNewOpen] = useState(false)
  const [open, setOpen] = useState(false)

  const active = (tokensQuery.data ?? []).filter((t) => t.revokedAt == null)

  const revoke = useMutation({
    mutationFn: (id: string) => revokeToken(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["tokens"] })
      void queryClient.invalidateQueries({ queryKey: ["agent-connections"] })
    },
    onError: (err) =>
      toast.error(
        err instanceof Error ? err.message : "Couldn't revoke the token."
      ),
  })

  const summary = tokensQuery.isLoading ? (
    <Skeleton className="my-[3px] h-3.5 w-28" />
  ) : tokensQuery.isError ? (
    "Owner access required"
  ) : active.length === 0 ? (
    "No active tokens"
  ) : (
    `${active.length} active ${active.length === 1 ? "token" : "tokens"}`
  )

  return (
    <section className="flex flex-col gap-3" aria-labelledby="advanced-title">
      <h3 id="advanced-title" className="text-sm font-medium text-foreground">
        Advanced
      </h3>
      <Collapsible open={open} onOpenChange={setOpen}>
        <Card className="gap-0 py-0">
          <div className="flex min-h-14 items-center gap-2 pr-4">
            <CollapsibleTrigger className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-4 py-3 text-left transition-colors outline-none hover:bg-surface-hover focus-visible:ring-3 focus-visible:ring-ring/50">
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-foreground">
                  Access tokens
                </span>
                <span className="block text-sm text-muted-foreground">
                  {summary}
                </span>
              </span>
              <ChevronDown
                className={cn(
                  "size-4 shrink-0 text-muted-foreground transition-transform",
                  open && "rotate-180"
                )}
                aria-hidden
              />
            </CollapsibleTrigger>
            <Button
              variant="outline"
              size="sm"
              className="shrink-0"
              onClick={() => setNewOpen(true)}
            >
              <Plus className="size-4" />
              New token
            </Button>
          </div>

          <CollapsibleContent keepMounted>
            <CardContent className="border-t border-border/60 py-4">
              {tokensQuery.isLoading ? (
                <div
                  role="status"
                  aria-label="Loading access tokens"
                  className="flex flex-col gap-4"
                >
                  {Array.from({ length: 2 }, (_, index) => (
                    <div key={index} className="flex items-center gap-3">
                      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                        <Skeleton className="h-4 w-40" />
                        <Skeleton className="h-3 w-56 max-w-full" />
                      </div>
                      <Skeleton className="h-8 w-20" />
                    </div>
                  ))}
                </div>
              ) : tokensQuery.isError ? (
                <p className="text-sm text-muted-foreground">
                  Connection management requires owner access.
                </p>
              ) : active.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  No active access tokens. Local agents on this machine may
                  connect without one.
                </p>
              ) : (
                <TokenList
                  tokens={active}
                  onRevoke={(id) => revoke.mutate(id)}
                  revoking={revoke.isPending}
                />
              )}
            </CardContent>
          </CollapsibleContent>
        </Card>
      </Collapsible>
      {children}

      <NewTokenDialog
        open={newOpen}
        onOpenChange={setNewOpen}
        onMinted={() => {
          void queryClient.invalidateQueries({ queryKey: ["tokens"] })
          void queryClient.invalidateQueries({
            queryKey: ["agent-connections"],
          })
          void queryClient.invalidateQueries({
            queryKey: ["system", "connection"],
          })
        }}
      />
    </section>
  )
}

// Paired tokens carry a `client@hostname` label; the CLI's same-machine token
// is labeled "managed"; hand-minted ones are free text. Split into a display
// identity: what connects, and from where.
function connectionIdentity(token: TokenMetadata): {
  name: string
  machine: string | null
} {
  const label = token.agent
  if (!label) return { name: "Unnamed token", machine: null }
  if (label.startsWith("manual@")) return { name: "MCP agent", machine: null }
  if (label === MANAGED_LABEL) {
    return { name: "Local agents", machine: "this machine" }
  }
  const at = label.indexOf("@")
  if (at <= 0) return { name: clientDisplayName(label), machine: null }
  return {
    name: clientDisplayName(label.slice(0, at)),
    machine: label.slice(at + 1),
  }
}

const MANAGED_LABEL = "managed"

function clientDisplayName(id: string): string {
  return id in MCP_CLIENTS
    ? MCP_CLIENTS[id as keyof typeof MCP_CLIENTS].label
    : id
}

// "Connected right now" is not a thing MCP has (stateless, on-demand), so
// status is derived from the last successful verify: seen recently = active,
// silent for a week = stale, never seen = configured but unproven.
const STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000

function lastSeenInfo(token: TokenMetadata): {
  label: string
  tone: "active" | "stale" | "never"
} {
  if (!token.lastUsedAt) return { label: "Never used", tone: "never" }
  const age = Date.now() - new Date(token.lastUsedAt).getTime()
  return {
    label: timeAgo(token.lastUsedAt),
    tone: age >= STALE_AFTER_MS ? "stale" : "active",
  }
}

function LastSeen({ token }: { token: TokenMetadata }) {
  const info = lastSeenInfo(token)
  return (
    <span className="flex items-center gap-1.5 text-sm">
      <span
        className={cn(
          "size-2 shrink-0 rounded-full",
          info.tone === "active" && "bg-success",
          info.tone === "stale" && "bg-warning",
          info.tone === "never" && "bg-border"
        )}
        aria-hidden
      />
      <span
        className={
          info.tone === "never" ? "text-muted-foreground" : "text-foreground"
        }
      >
        {info.label}
      </span>
    </span>
  )
}

// wt_ prefix is only on the full token string; metadata carries the bare id.
// Show a recognizable, prefixed, truncated handle.
function tokenHandle(token: TokenMetadata): string {
  return `wt_${token.id.slice(0, 4)}…`
}

function ScopeBadges({ scopes }: { scopes: string[] }) {
  if (scopes.includes("*")) {
    return (
      <Badge
        variant="secondary"
        className="border border-accent-bronze/25 bg-surface-tint text-accent-bronze-ink"
      >
        Full access
      </Badge>
    )
  }
  return (
    <div className="flex flex-wrap gap-1">
      {scopes.map((scope) => (
        <Badge key={scope} variant="secondary" className="font-mono">
          {scope}
        </Badge>
      ))}
    </div>
  )
}

function RevokeButton({
  token,
  onRevoke,
  revoking,
}: {
  token: TokenMetadata
  onRevoke: (id: string) => void
  revoking: boolean
}) {
  const [open, setOpen] = useState(false)
  const identity = connectionIdentity(token)
  const who = identity.machine
    ? `${identity.name} on ${identity.machine}`
    : identity.name
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Revoke access token"
        onClick={() => setOpen(true)}
      >
        <Trash2 className="size-4" />
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        variant="destructive"
        title="Revoke access token?"
        description={`${who} loses access immediately. This can’t be undone.`}
        confirmLabel="Revoke"
        loading={revoking}
        onConfirm={() => {
          onRevoke(token.id)
          setOpen(false)
        }}
      />
    </>
  )
}

// Desktop table + a stacked-card list on mobile so the layout never overflows a
// 390px viewport (the table's own columns can't collapse below that).
function TokenList({
  tokens,
  onRevoke,
  revoking,
}: {
  tokens: TokenMetadata[]
  onRevoke: (id: string) => void
  revoking: boolean
}) {
  return (
    <>
      <Table className="hidden md:table">
        <TableHeader>
          <TableRow>
            <TableHead>Agent</TableHead>
            <TableHead>Scopes</TableHead>
            <TableHead>Last seen</TableHead>
            <TableHead className="w-10" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {tokens.map((token) => {
            const identity = connectionIdentity(token)
            return (
              <TableRow key={token.id}>
                <TableCell>
                  <div className="flex flex-col gap-0.5">
                    <span className="text-sm text-foreground">
                      {identity.name}
                    </span>
                    <span className="truncate font-mono text-xs text-muted-foreground">
                      {identity.machine ? `${identity.machine} · ` : ""}
                      {tokenHandle(token)}
                    </span>
                  </div>
                </TableCell>
                <TableCell>
                  <ScopeBadges scopes={token.scopes} />
                </TableCell>
                <TableCell
                  title={`Created ${new Date(token.createdAt).toLocaleDateString()}`}
                >
                  <LastSeen token={token} />
                </TableCell>
                <TableCell className="text-right">
                  <RevokeButton
                    token={token}
                    onRevoke={onRevoke}
                    revoking={revoking}
                  />
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>

      <ul className="flex flex-col gap-3 md:hidden">
        {tokens.map((token) => {
          const identity = connectionIdentity(token)
          return (
            <li
              key={token.id}
              className="flex flex-col gap-2 rounded-lg border border-border/60 p-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="truncate text-sm text-foreground">
                    {identity.name}
                  </span>
                  <span className="truncate font-mono text-xs text-muted-foreground">
                    {identity.machine ? `${identity.machine} · ` : ""}
                    {tokenHandle(token)}
                  </span>
                </div>
                <RevokeButton
                  token={token}
                  onRevoke={onRevoke}
                  revoking={revoking}
                />
              </div>
              <ScopeBadges scopes={token.scopes} />
              <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <LastSeen token={token} />
                <span>
                  Created {new Date(token.createdAt).toLocaleDateString()}
                </span>
              </div>
            </li>
          )
        })}
      </ul>
    </>
  )
}

// ── New token dialog ─────────────────────────────────────────────────────────

// Per-resource read/write scope pairs, plus a search-read scope and a single
// full-access checkbox. The full-access checkbox disables the rest.
const SCOPE_RESOURCES = [
  { key: "docs", label: "Documents" },
  { key: "widgets", label: "Widgets" },
  { key: "records", label: "Records" },
  { key: "annotations", label: "Comments" },
  { key: "threads", label: "Threads" },
] as const

function NewTokenDialog({
  open,
  onOpenChange,
  onMinted,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onMinted: () => void
}) {
  const { isMobile } = useResponsiveDialog()
  const [agent, setAgent] = useState("")
  const [full, setFull] = useState(false)
  const [scopes, setScopes] = useState<Set<string>>(new Set())
  const [minted, setMinted] = useState<string | null>(null)

  const mint = useMutation({
    mutationFn: (selected: string[]) =>
      mintToken({ scopes: selected, agent: agent.trim() || null }),
    onSuccess: (res) => {
      setMinted(res.token)
      onMinted()
    },
    onError: (err) =>
      toast.error(
        err instanceof Error ? err.message : "Couldn't create the token."
      ),
  })

  function reset() {
    setAgent("")
    setFull(false)
    setScopes(new Set())
    setMinted(null)
    mint.reset()
  }

  function handleOpenChange(next: boolean) {
    if (!next) reset()
    onOpenChange(next)
  }

  function toggleScope(scope: string, checked: boolean) {
    setScopes((prev) => {
      const next = new Set(prev)
      if (checked) next.add(scope)
      else next.delete(scope)
      return next
    })
  }

  const selected = full ? ["*"] : [...scopes]
  const canMint = selected.length > 0 && !mint.isPending

  return (
    <ResponsiveDialog open={open} onOpenChange={handleOpenChange}>
      <ResponsiveDialogContent>
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>
            {minted ? "Token created" : "New access token"}
          </ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            {minted
              ? "Copy this token now. It won’t be shown again."
              : "Create a scoped token for a manually configured client."}
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>

        {minted ? (
          <>
            <ResponsiveDialogBody>
              <div className="flex flex-col gap-3">
                <SecretReveal
                  secret={minted}
                  onCopied={() => toast.success("Copied")}
                />
                <Callout variant="info">
                  You won’t be able to see this token again.
                </Callout>
              </div>
            </ResponsiveDialogBody>
            <ResponsiveDialogFooter>
              <Button onClick={() => handleOpenChange(false)}>Done</Button>
            </ResponsiveDialogFooter>
          </>
        ) : (
          <>
            <ResponsiveDialogBody>
              <div className="flex flex-col gap-4">
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="token-agent"
                    className="text-sm font-medium text-foreground"
                  >
                    Agent label (optional)
                  </label>
                  <Input
                    id="token-agent"
                    value={agent}
                    onChange={(e) => setAgent(e.target.value)}
                    placeholder="e.g. claude-code"
                    autoFocus={!isMobile}
                  />
                </div>

                <div className="flex flex-col gap-2">
                  <span className="text-sm font-medium text-foreground">
                    Scopes
                  </span>
                  <ScopeCheckbox
                    label="Full access (*)"
                    checked={full}
                    onCheckedChange={(v) => setFull(v)}
                  />
                  <div
                    className={cn(
                      "flex flex-col gap-2",
                      full && "pointer-events-none opacity-50"
                    )}
                  >
                    {SCOPE_RESOURCES.map((resource) => (
                      <div
                        key={resource.key}
                        className="flex items-center justify-between gap-4"
                      >
                        <span className="text-sm text-foreground">
                          {resource.label}
                        </span>
                        <div className="flex shrink-0 gap-4">
                          <ScopeCheckbox
                            label="Read"
                            checked={scopes.has(`${resource.key}:read`)}
                            disabled={full}
                            onCheckedChange={(v) =>
                              toggleScope(`${resource.key}:read`, v)
                            }
                          />
                          <ScopeCheckbox
                            label="Write"
                            checked={scopes.has(`${resource.key}:write`)}
                            disabled={full}
                            onCheckedChange={(v) =>
                              toggleScope(`${resource.key}:write`, v)
                            }
                          />
                        </div>
                      </div>
                    ))}
                    <div className="flex items-center justify-between gap-4">
                      <span className="text-sm text-foreground">Search</span>
                      <ScopeCheckbox
                        label="Read"
                        checked={scopes.has("search:read")}
                        disabled={full}
                        onCheckedChange={(v) => toggleScope("search:read", v)}
                      />
                    </div>
                  </div>
                </div>
              </div>
            </ResponsiveDialogBody>
            <ResponsiveDialogFooter>
              <Button variant="outline" onClick={() => handleOpenChange(false)}>
                Cancel
              </Button>
              <Button disabled={!canMint} onClick={() => mint.mutate(selected)}>
                {mint.isPending ? "Creating…" : "Create token"}
              </Button>
            </ResponsiveDialogFooter>
          </>
        )}
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}

function ScopeCheckbox({
  label,
  checked,
  disabled,
  onCheckedChange,
}: {
  label: string
  checked: boolean
  disabled?: boolean
  onCheckedChange: (checked: boolean) => void
}) {
  return (
    <label
      className={cn(
        "flex items-center gap-2 text-sm text-foreground",
        disabled ? "cursor-not-allowed" : "cursor-pointer"
      )}
    >
      <Checkbox
        checked={checked}
        disabled={disabled}
        onCheckedChange={(value) => onCheckedChange(value === true)}
      />
      {label}
    </label>
  )
}

/** Use the ordinary connection flow for an explicitly registered team agent. */
export function TeamAgentConnectPanel({ agentId }: { agentId: string }) {
  const connection = useQuery({
    queryKey: ["system", "connection"],
    queryFn: getConnection,
  })
  if (connection.isPending)
    return (
      <div
        role="status"
        aria-label="Loading connection"
        className="flex flex-col gap-2"
      >
        <Skeleton className="h-4 w-48" />
        <Skeleton className="h-10 w-full rounded-xl" />
      </div>
    )
  if (connection.isError)
    return (
      <p role="alert" className="text-sm text-destructive">
        Could not load connection settings.
      </p>
    )
  return (
    <QuickConnectPanel
      key={agentId}
      connection={connection.data}
      agentId={agentId}
    />
  )
}
