import { useSetupTracking } from "@/hooks/use-setup-tracking"
import { AgentInstructions } from "@/components/agent-instructions"
import {
  APP_GROUPS,
  APP_STEPS,
  CODING_PLUGIN_STEPS,
  addressStep,
  appValue,
  appsFor,
  claudeConnectorLink,
  connectCommand,
  isPluginApp,
  placeOf,
  rulesFileOf,
  sharedAddressLandsHere,
  skillsCommand,
  waysFor,
  type AgentApp,
  type AppId,
  type Place,
  type Way,
} from "@/lib/agent-app-steps"
import { useEffect, useRef, useState, type ReactNode } from "react"
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query"
import { ChevronRight, Plug } from "lucide-react"
import {
  AGENT_PLATFORMS,
  agentConnectionOnCodexHost,
  DEFAULT_ACCESS_LEVEL,
  isAccessLevel,
  IN_APP_SIGN_IN,
  platformForClient,
  signsInInApp,
  type AccessLevel,
  type AgentAccess,
  type AgentConnection,
  type DirectAgentLabel,
} from "@worktable/types"
import { Button, buttonVariants } from "@worktable/ui/components/button"
import { Checkbox } from "@worktable/ui/components/checkbox"
import { Callout } from "@worktable/ui/components/callout"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@worktable/ui/components/collapsible"
import { Input } from "@worktable/ui/components/input"
import { toast } from "@worktable/ui/components/sonner"
import { cn } from "@worktable/ui/lib/utils"

import { AccessMenu } from "@/components/agents/agent-access-fields"
import { AgentAvatar } from "@/components/agents/agent-avatar"
import { AutoReplySetting } from "@/components/agents/auto-reply"
import {
  AddOfficialApp,
  LinkedAppSteps,
  OfficialAppSteps,
  type ChatApp,
} from "@/components/agents/chat-app-ways"
import { GrokBotSetupPanel } from "@/components/agents/grok-bot-setup"
import {
  AppPickerSkeleton,
  CommandBlock,
  ConnectedMark,
  ExternalButton,
  StatusLine,
  StepSkeleton,
} from "@/components/agents/setup-parts"
import {
  agentConnectionPlatform,
  connectAgentApp,
  createInstallAddress,
  getAppAgent,
  connectionsQuery,
  saveAgentChanges,
} from "@/lib/agent-connections-api"
import { HERMES, OPENCLAW, type AlwaysOnAgent } from "@/lib/always-on-agents"
import {
  appOfFamily,
  useAppChoices,
  useConnectionApp,
  worksElsewhere,
  type AppChoice,
  type AppFamily,
} from "@/lib/app-choices"
import { desktopAgentConnectionDetails } from "@/lib/desktop-agent-connection"
import { saveHelp } from "@/lib/help/state"
import { saveSetup } from "@/lib/setup"
import type { SetupRecord } from "@/lib/onboarding-setups"
import {
  createPairing,
  getPairing,
  latestPairingFailure,
  shouldPollPairing,
  type PairingCreated,
} from "@/lib/pairing-api"
import { useWorkspace } from "@/lib/queries"
import { getConnection, type ConnectionInfo } from "@/lib/system-api"
import { threadQueryKeys } from "@/lib/threads-queries"
import { listTokens } from "@/lib/tokens-api"
import { StepHeading } from "./onboarding-shared"

const ALWAYS_ON: Record<"openclaw" | "hermes", AlwaysOnAgent> = {
  openclaw: OPENCLAW,
  hermes: HERMES,
}

/** Apps Cloud tells us the Worktable of, by family. */
const FAMILY: Partial<Record<AppId, AppFamily>> = {
  claude: "claude",
  chatgpt: "chatgpt",
  "grok-bot": "grok",
  muse: "muse",
}

/** Chat apps added in the app itself, by their way. */
const CHAT_APP = {
  "claude-plugin": "claude",
  "chatgpt-app": "chatgpt",
  muse: "muse",
} as const satisfies Partial<Record<Way["kind"], ChatApp>>

function isChatWay(
  way: Way
): way is Extract<Way, { kind: keyof typeof CHAT_APP }> {
  return way.kind in CHAT_APP
}

/** Labels an app's credential carries, so the agent shows its platform. */
const TOKEN_LABEL: Partial<Record<Way["kind"], DirectAgentLabel>> = {
  extension: "claude-desktop",
  "chatgpt-local": "chatgpt-desktop",
}

/** What another way is called under Other Ways. */
const WAY_NAME: Record<Way["kind"], string> = {
  "claude-plugin": "Plugin",
  "chatgpt-app": "ChatGPT App",
  muse: "Muse",
  "coding-plugin": "Plugin",
  "app-plugin": "Plugin",
  address: "MCP Address",
  "claude-connector": "Connector",
  "cloud-command": "Connect Command",
  pairing: "Connect Command",
  "always-on": "Plugin",
  grok: "Grok Bot",
  extension: "Desktop Extension",
  "chatgpt-local": "Local Chats",
  token: "Access Token",
}

/** The page this setup is open in, which decides "On this computer". */
function thisPage() {
  return {
    hostname: window.location.hostname,
    desktop: document.documentElement.hasAttribute("data-worktable-desktop"),
  }
}

function shellLines(lines: Array<string | null | false>): string {
  return lines.filter(Boolean).join("\n")
}

function Instruction({ children }: { children: ReactNode }) {
  return <p className="mb-2 text-sm leading-6 text-foreground/80">{children}</p>
}

/**
 * Whether the command adds Worktable's line to the agent's own rules, which
 * it reads in every session. Ticked by default; the command then adds it
 * without asking. Shown only where the agent keeps its rules in a file. It
 * goes above the instruction, which stays directly above the command.
 */
function RulesChoice({
  app,
  way,
  checked,
  onChange,
}: {
  app: AgentApp
  way: Extract<Way, { kind: "pairing" | "cloud-command" }>
  checked: boolean
  onChange: (checked: boolean) => void
}) {
  const file = rulesFileOf(way)
  if (!file) return null
  return (
    <label className="mb-3 flex items-start gap-2 text-sm">
      <Checkbox
        className="mt-0.5"
        checked={checked}
        onCheckedChange={(next) => onChange(next)}
      />
      <span className="flex min-w-0 flex-col">
        <span>
          {file === "every" || app.id === "other"
            ? "Add to Each Agent’s Rules"
            : `Add to ${app.name}’s Rules`}
        </span>
        <span className="text-xs text-muted-foreground">
          Save work here automatically and consider Library skills that match the task.
        </span>
      </span>
    </label>
  )
}

/** The agent list as it is now, for finding the agent that just connected. */
async function currentConnections(
  queryClient: QueryClient,
  cloud: boolean
): Promise<AgentConnection[]> {
  try {
    const inventory = await queryClient.fetchQuery({
      ...connectionsQuery(cloud),
      staleTime: 0,
    })
    return inventory.connections
  } catch {
    return []
  }
}

interface PanelProps {
  app: AgentApp
  way: Way
  place: Place
  connection: ConnectionInfo
  /** The agent this app already connected, if it did. */
  connected: SetupRecord | undefined
  onConnected: (setup: SetupRecord) => void
  /** An agent this card made that isn't set up yet, kept out of the list. */
  onPending: (connectionId: string) => void
  /** Pairings made here, kept per way so switching back reuses one. */
  pairings: Record<string, PairingCreated>
  onPairing: (key: string, pairing: PairingCreated | null) => void
  /** Tokens made here, kept like pairings: each is shown only once. */
  tokens: Record<string, MadeToken>
  onToken: (key: string, token: MadeToken) => void
  /** Agents already signed in to Cloud when this step opened. */
  baseline: Set<string>
  cloudConnections: AgentConnection[] | undefined
  /** Whether the surface is showing. */
  active: boolean
  /** The best way waits for the agent; the others only show how. */
  primary: boolean
  /** The card adds another agent: one connected before it opened isn't this one. */
  another: boolean
  /** Counts each pick of an app, so a panel that keeps its own setup starts over. */
  pick: number
  /** Whether a Cloud command on show adds Worktable to the app's rules. */
  onRulesChoice: (ticked: boolean) => void
}

function sourceOf(app: AgentApp): string {
  return `app:${app.id}`
}

function setupFor(
  app: AgentApp,
  id: string,
  name: string,
  connectionId?: string
): SetupRecord {
  return {
    id,
    name,
    harness: app.id === "other" ? "MCP agent" : app.name,
    mode: app.alwaysOn ? "always-on" : "on-demand",
    verified: true,
    platform: app.platform,
    source: sourceOf(app),
    ...(connectionId ? { connectionId } : {}),
  }
}

/** What an always-on agent is called until its owner renames it. */
function agentName(app: AgentApp): string {
  if (app.id === "other") return "My agent"
  if (app.id === "codex") return AGENT_PLATFORMS.codex.name
  return app.name
}

function waitingFor(app: AgentApp): string {
  return app.id === "other" ? "your agent" : app.name
}

/** Stands in for a pairing code until it arrives; codes look like ABCDE-FGHIJ. */
const CODE_PLACEHOLDER = "·····-·····"

/**
 * Agents on this computer or a server connect directly with a one-use code.
 * Coding agents get Worktable's skills from the same command.
 */
function PairingPanel({
  app,
  way,
  place,
  connection,
  connected,
  onConnected,
  onPending,
  pairings,
  onPairing,
  active,
  another,
}: PanelProps) {
  const queryClient = useQueryClient()
  const cloud = connection.mcpAuthMode === "oauth"
  const key = `${app.id}:${way.kind}`
  const pairing = pairings[key]
  // Where another agent is added, its access is chosen before the command is
  // made; a new choice makes a new command.
  const [access, setAccess] = useState<AccessLevel>(DEFAULT_ACCESS_LEVEL)
  const [rules, setRules] = useState(true)
  const agent = way.kind === "always-on" ? ALWAYS_ON[way.adapter] : null
  const client = way.kind === "pairing" ? way.client : null
  const create = useMutation({
    mutationFn: () =>
      agent
        ? createPairing({
            target: {
              kind: "agent-adapter",
              adapter: agent.adapter,
              participantName: agentName(app),
            },
            access,
          })
        : // Worktable names the agent, and tells two on one Worktable apart.
          createPairing({ client, access }),
    onSuccess: (created) => onPairing(key, created),
  })
  // The command is ready when the app is chosen. One request per command: a
  // render before the mutation reports pending must not make another.
  const requested = useRef(false)
  useEffect(() => {
    if (pairing || connected || requested.current) return
    requested.current = true
    create.mutate()
  }, [pairing, connected, create])
  const status = useQuery({
    queryKey: ["pairing", pairing?.id],
    queryFn: () => getPairing(pairing!.id),
    enabled: active && Boolean(pairing) && !connected,
    refetchInterval: (query) =>
      shouldPollPairing(query.state.data) ? 2_000 : false,
  })
  const session = status.data
  useEffect(() => {
    if (session?.status !== "verified" || !pairing || connected) return
    if (session.connectionId) onPending(session.connectionId)
    // A card that finished another way, or closed, takes nothing from this.
    let current = true
    void currentConnections(queryClient, cloud).then((connections) => {
      if (!current) return
      // The pairing names the agent it made or reconnected.
      const made = connections.find((item) => item.id === session.connectionId)
      onConnected(
        setupFor(
          app,
          `pairing:${pairing.id}`,
          made?.displayName ?? agentName(app),
          // The pairing names its agent even when the list can't be read.
          session.connectionId ?? made?.id
        )
      )
    })
    return () => {
      current = false
    }
    // Only the verified transition adds the agent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.status, pairing?.id])

  // The command keeps its shape while its code is made, so nothing jumps.
  const origin =
    pairing?.serverOrigin ??
    new URL(desktopAgentConnectionDetails(connection).endpoint).origin
  const code = pairing?.code ?? CODE_PLACEHOLDER
  const command = agent
    ? shellLines([
        agent.installCommand,
        agent.restartBeforeConnect && agent.restartCommand,
        agent.localConnectCommand(origin, code),
        !agent.restartBeforeConnect && agent.restartCommand,
      ])
    : way.kind === "pairing"
      ? connectCommand(way, {
          connectScript: pairing
            ? new URL("/connect.sh", pairing.mcpUrl).href
            : `${origin}/connect.sh`,
          code,
          rules,
        })
      : ""
  const ended = session?.status === "expired" || session?.status === "failed"
  const failure = session ? latestPairingFailure(session) : null
  const newCommand = () => {
    requested.current = false
    onPairing(key, null)
    create.reset()
  }

  return (
    <>
      {another ? (
        <div className="mb-3">
          <AccessMenu
            value={access}
            alwaysOn={Boolean(agent)}
            // Once its code is used, the command's access is settled.
            disabled={!pairing || session?.status === "redeemed"}
            onChange={(next) => {
              setAccess(next)
              newCommand()
            }}
          />
        </div>
      ) : null}
      {way.kind === "pairing" ? (
        <RulesChoice app={app} way={way} checked={rules} onChange={setRules} />
      ) : null}
      <Instruction>
        {agent
          ? place === "computer"
            ? "Run this in your terminal."
            : `Run this where ${agent.name} runs.`
          : client
            ? "Run this in your terminal."
            : "Run this in your terminal. It adds Worktable to the agents it finds, such as OpenCode and VS Code."}
      </Instruction>
      <CommandBlock value={command} pending={!pairing} />
      {create.isError ? (
        <Callout variant="danger" className="mt-3">
          Couldn’t make the command.{" "}
          <button
            type="button"
            className="font-medium underline underline-offset-2"
            onClick={() => create.mutate()}
          >
            Try again
          </button>
        </Callout>
      ) : ended ? (
        <Callout variant="warning" className="mt-3">
          {session?.status === "expired"
            ? "This command expired."
            : `It didn’t connect${failure?.detail ? `: ${failure.detail}` : "."}`}{" "}
          <button
            type="button"
            className="font-medium underline underline-offset-2"
            onClick={newCommand}
          >
            Make a new command
          </button>
        </Callout>
      ) : (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <StatusLine waiting className="mt-0">
            Waiting for {waitingFor(app)}
          </StatusLine>
          {/* A command that used its code and then stopped can't run again. */}
          {session?.status === "redeemed" ? (
            <Button variant="ghost" size="sm" onClick={newCommand}>
              New Command
            </Button>
          ) : null}
        </div>
      )}
    </>
  )
}

/** A token made for an app, and the agent it belongs to. */
interface MadeToken {
  value: string
  id: string
  agent: AgentConnection
}

/** The token's id, from its `wt_<id>_<secret>` form. */
function tokenId(token: string): string | null {
  return /^wt_([0-9a-f]{12})_/.exec(token)?.[1] ?? null
}

function tokenSteps(kind: Way["kind"]): string[] | null {
  if (kind === "extension")
    return [
      "Download the extension and open it in Claude Desktop.",
      "Approve it, paste this address and an access token, then restart Claude.",
    ]
  if (kind === "chatgpt-local")
    return [
      "In ChatGPT, open Settings, then MCP servers.",
      "Add Worktable with Streamable HTTP and paste this address and an access token.",
    ]
  return null
}

/**
 * Apps and other MCP agents on a computer or server connect with this
 * Worktable's address and an access token made here. The token is offered
 * even where a bare local call works: it gives the agent its own name and
 * access, and its first use is how this setup sees the agent arrive.
 */
function TokenPanel({
  app,
  way,
  connection,
  connected,
  onConnected,
  onPending,
  tokens: made,
  onToken,
  active,
  another,
}: PanelProps) {
  const queryClient = useQueryClient()
  const key = `${app.id}:${way.kind}`
  const token = made[key] ?? null
  const label = TOKEN_LABEL[way.kind] ?? null
  const { endpoint } = desktopAgentConnectionDetails(connection)
  // An app connected before is the same agent: keep its name and access.
  const existing = useQuery({
    queryKey: ["agent-connections", "app", label],
    queryFn: () => getAppAgent(label!),
    enabled: active && Boolean(label),
  })
  const name =
    existing.data?.connection?.displayName ??
    (label ? AGENT_PLATFORMS[platformForClient(label)].name : agentName(app))
  const [chosenAccess, setAccess] = useState<AccessLevel | null>(null)
  // An app connected before starts from its access; Custom stays unless a
  // level is picked.
  const access: AgentAccess =
    chosenAccess ?? existing.data?.connection?.access ?? DEFAULT_ACCESS_LEVEL
  const mint = useMutation({
    mutationFn: () =>
      connectAgentApp({
        client: label,
        displayName: name,
        ...(isAccessLevel(access) ? { access } : {}),
      }),
    onSuccess: ({ token: value, connection: agent }) => {
      const id = tokenId(value)
      if (id) onToken(key, { value, id, agent })
      // The agent is listed once it connects and the card is done.
      onPending(agent.id)
      void queryClient.invalidateQueries({ queryKey: ["agent-connections"] })
    },
  })
  const tokens = useQuery({
    queryKey: ["tokens"],
    queryFn: listTokens,
    enabled: active && Boolean(token) && !connected,
    refetchInterval: 3_000,
  })
  const used = Boolean(
    token && tokens.data?.find((item) => item.id === token.id)?.lastUsedAt
  )
  useEffect(() => {
    if (!used || !token || connected) return
    onConnected(
      setupFor(
        app,
        `token:${token.id}`,
        token.agent.displayName,
        token.agent.id
      )
    )
    // Only the first use adds the agent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [used, token?.id])

  const steps = tokenSteps(way.kind)
  return (
    <>
      {another && !token ? (
        <div className="mb-3">
          <AccessMenu
            value={access}
            disabled={mint.isPending}
            onChange={setAccess}
          />
        </div>
      ) : null}
      {steps ? (
        <ol className="mb-3 list-decimal space-y-1 pl-5 text-sm leading-6 text-foreground/80 marker:text-muted-foreground">
          {steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      ) : (
        <Instruction>
          Add Worktable to your agent as an MCP server with this address and an
          access token.
        </Instruction>
      )}
      <div className="space-y-2">
        <CommandBlock value={endpoint} />
        {token && !connected ? (
          <>
            <CommandBlock value={token.value} />
            <p className="text-xs text-muted-foreground">
              Copy the token now. It isn’t shown again.
            </p>
          </>
        ) : null}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {way.kind === "extension" ? (
          <a
            href="/integrations/claude-desktop.mcpb"
            download="worktable-claude-desktop.mcpb"
            className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
          >
            Download
          </a>
        ) : null}
        {token || connected ? null : (
          <Button
            variant="outline"
            size="sm"
            disabled={mint.isPending || (Boolean(label) && !existing.isSuccess)}
            onClick={() => mint.mutate()}
          >
            {mint.isPending ? "Creating…" : "Create Token"}
          </Button>
        )}
      </div>
      {mint.isError || existing.isError ? (
        <Callout variant="danger" className="mt-3">
          Couldn’t create the token. Try again.
        </Callout>
      ) : token ? (
        <StatusLine waiting>Waiting for {waitingFor(app)}</StatusLine>
      ) : null}
    </>
  )
}

/** Whether a Cloud connection is the one this app is waiting for. */
function signedInHere(
  app: AgentApp,
  way: Way,
  connection: AgentConnection
): boolean {
  if (
    way.kind === "always-on" &&
    ALWAYS_ON[way.adapter].cloudAuth === "approval"
  ) {
    return (
      connection.target.kind === "agent-adapter" &&
      connection.target.adapter === way.adapter
    )
  }
  if (connection.authKind !== "oauth") return false
  // A named app waits for itself; Other takes any that signs in.
  const platform = agentConnectionPlatform(connection)
  return (
    app.id === "other" ||
    platform === app.platform ||
    // These apps sign in under names we may not know yet, by plugin or address.
    ((isPluginApp(app.id) || SIGN_IN_BY_ADDRESS.includes(app.id)) &&
      platform === "other") ||
    // Codex CLI signs in as the Codex client, which ChatGPT Desktop shares.
    (app.id === "codex" && agentConnectionOnCodexHost(connection))
  )
}

/** Apps that add Cloud's address themselves and sign in under their own name. */
const SIGN_IN_BY_ADDRESS: readonly AppId[] = [
  "devin",
  "junie",
  "pi",
  "droid",
  "cline",
  "amp",
  "zed",
  "warp",
  "muse",
  "muse-code",
]

/** Copilot CLI's full Worktable plugin brings a server that wins over the one the command adds. */
const COPILOT_FULL_PLUGIN =
  "If Copilot has the Worktable plugin, remove it first with copilot plugin uninstall worktable."

/** What a Cloud way has you do, and the value to copy. */
function cloudStep(
  app: AgentApp,
  way: Way,
  connection: ConnectionInfo,
  rules: boolean
): { step: string; value: string; open?: { label: string; href: string } } {
  const url = connection.remoteMcpUrl
  switch (way.kind) {
    case "coding-plugin":
      return {
        step: CODING_PLUGIN_STEPS[way.client].step,
        value: CODING_PLUGIN_STEPS[way.client].command,
      }
    case "app-plugin":
      return { step: APP_STEPS[way.app], value: appValue(way.app) }
    case "claude-connector":
      return {
        step: "Works on every Claude plan, Free included.",
        value: url,
        open: { label: "Add Connector", href: claudeConnectorLink(url) },
      }
    case "address":
      return addressStep(app.id, url)
    case "cloud-command":
      return {
        step: !way.client
          ? "Run this in your terminal and sign in when asked. It adds Worktable to the agents it finds, such as OpenCode and VS Code."
          : signsInInApp(way.client)
            ? `${way.client === "copilot" ? `${COPILOT_FULL_PLUGIN} ` : ""}Run this in your terminal. ${IN_APP_SIGN_IN[way.client]}`
            : "Run this in your terminal, then choose Allow access when your browser opens.",
        value: connectCommand(way, {
          mcpUrl: url,
          release: connection.connectorRelease,
          rules,
        }),
      }
    case "always-on": {
      const agent = ALWAYS_ON[way.adapter]
      return {
        step: `Run this where ${agent.name} runs, then ${agent.cloudAuth === "oauth" ? "sign in" : "open the link it prints to approve it"}.`,
        value: shellLines([
          agent.installCommand,
          agent.restartBeforeConnect && agent.restartCommand,
          agent.cloudConnectCommand(url, agentName(app)),
          !agent.restartBeforeConnect && agent.restartCommand,
        ]),
      }
    }
    default:
      return { step: "", value: url }
  }
}

/** Waits for the app to sign in to Cloud, then adds it once. */
function useCloudArrival({
  app,
  way,
  connected,
  onConnected,
  onPending,
  baseline,
  cloudConnections,
}: PanelProps) {
  const track = useSetupTracking(undefined, app.id)
  const arrived = cloudConnections?.find(
    (item) => !baseline.has(item.id) && signedInHere(app, way, item)
  )
  const accept = useMutation({
    mutationFn: async (selected: AgentConnection) => {
      // Saving shows a sign-in agent in this Worktable's Threads.
      if (selected.authKind === "oauth")
        await saveAgentChanges(selected, {
          name: selected.displayName,
          icon: selected.icon ?? null,
          access: selected.access,
        })
      return selected
    },
    onError: () => track("connection_failed"),
    onSuccess: (selected) =>
      onConnected(
        setupFor(app, selected.id, selected.displayName, selected.id)
      ),
  })
  const accepted = useRef<string | null>(null)
  useEffect(() => {
    if (!arrived || connected || accepted.current === arrived.id) return
    accepted.current = arrived.id
    onPending(arrived.id)
    accept.mutate(arrived)
  }, [arrived, connected, accept, onPending])
  return { arrived, accept }
}

function CloudStatus(props: PanelProps) {
  const { app } = props
  const { arrived, accept } = useCloudArrival(props)
  if (accept.isError)
    return (
      <Callout variant="danger" className="mt-3">
        {arrived?.displayName ?? "Your agent"} signed in, but couldn’t be added.{" "}
        <button
          type="button"
          className="font-medium underline underline-offset-2"
          onClick={() => arrived && accept.mutate(arrived)}
        >
          Try again
        </button>
      </Callout>
    )
  return <StatusLine waiting>Waiting for {waitingFor(app)}</StatusLine>
}

/**
 * A coding agent's own address on Cloud, made once when its command is shown,
 * so each install signs in as its own agent. Null where Cloud has none.
 */
function useInstallAddress(app: AgentApp, way: Way, connection: ConnectionInfo) {
  const platform =
    connection.installAddresses &&
    way.kind === "cloud-command" &&
    (way.client === "codex" || way.client === "claude-code")
      ? way.client
      : null
  const create = useMutation({
    mutationFn: () => createInstallAddress({ platform: platform!, name: app.name }),
  })
  // One address per command: a render before the mutation reports pending
  // must not make another.
  const requested = useRef(false)
  useEffect(() => {
    if (!platform || requested.current) return
    requested.current = true
    create.mutate()
  }, [platform, create])
  if (!platform) return null
  return {
    mcpUrl: create.data?.mcpUrl ?? null,
    failed: create.isError,
    retry: () => create.mutate(),
  }
}

/** On Cloud, agents sign in with the Worktable's address or the plugin. */
function SignInPanel(props: PanelProps) {
  const { app, way, connection } = props
  const install = useInstallAddress(app, way, connection)
  const [rules, setRules] = useState(true)
  const { step, value, open } = cloudStep(
    app,
    way,
    install?.mcpUrl ? { ...connection, remoteMcpUrl: install.mcpUrl } : connection,
    rules
  )
  // A signed-in agent holds no key the command could tell Worktable with, so
  // the card finishes Getting Started's rules step when the app arrives,
  // whichever of its ways sees it.
  const addsRules =
    way.kind === "cloud-command" && rules && rulesFileOf(way) !== null
  const { onRulesChoice } = props
  useEffect(() => {
    if (way.kind === "cloud-command" && rulesFileOf(way) !== null)
      onRulesChoice(addsRules)
  }, [way, addsRules, onRulesChoice])
  const { skills } = way
  // An address brings no skills, so they are a step of their own. The
  // installer's comes first: this card settles once the agent signs in.
  const back = props.primary ? " Then return to Worktable." : null
  return (
    <>
      {skills.via === "url" ? (
        <div className="mb-3">
          <Instruction>First run this for Worktable’s skills.</Instruction>
          <CommandBlock value={skillsCommand(skills.target)} />
        </div>
      ) : null}
      {way.kind === "cloud-command" ? (
        <RulesChoice app={app} way={way} checked={rules} onChange={setRules} />
      ) : null}
      <Instruction>
        {step}
        {skills.via === "files" ? null : back}
      </Instruction>
      <CommandBlock value={value} pending={Boolean(install && !install.mcpUrl)} />
      {install?.failed ? (
        <Callout variant="danger" className="mt-3">
          Couldn’t make the command.{" "}
          <button
            type="button"
            className="font-medium underline underline-offset-2"
            onClick={install.retry}
          >
            Try again
          </button>
        </Callout>
      ) : null}
      {open ? (
        <div className="mt-3">
          <ExternalButton href={open.href}>{open.label}</ExternalButton>
        </div>
      ) : null}
      {skills.via === "files" ? (
        <div className="mt-3">
          <Instruction>
            Then download the{" "}
            <a
              href={skills.href}
              className="font-medium text-primary-text hover:underline"
            >
              Worktable skill
            </a>
            , unpack it, and upload its worktable folder in Customize, then
            Skills.{back}
          </Instruction>
        </div>
      ) : null}
      {props.primary ? <CloudStatus {...props} /> : null}
    </>
  )
}

/** Claude and ChatGPT add their official Worktable plugin or app, and Muse a line in its chat. */
function OfficialAppPanel(props: PanelProps) {
  const { app, way, active, connection, onConnected } = props
  const queryClient = useQueryClient()
  if (!isChatWay(way)) return null
  const chat = CHAT_APP[way.kind]
  if (way.link)
    return (
      <LinkedAppSteps
        app={chat}
        active={active}
        onConnected={(official: AppChoice) => {
          // Cloud signs the app in; it is listed here once it reaches this
          // Worktable through Link.
          void currentConnections(
            queryClient,
            connection.mcpAuthMode === "oauth"
          ).then((connections) => {
            const agent = connections.find(
              (item) =>
                item.target.kind === "mcp-client" &&
                item.target.clientId === official.clientId
            )
            onConnected(
              setupFor(
                app,
                agent?.id ?? `link:${official.clientId}`,
                agent?.displayName ?? official.name,
                agent?.id
              )
            )
          })
        }}
      />
    )
  return (
    <>
      {chat !== "chatgpt" ? (
        // One step reads as a sentence, not a list.
        <div className="flex flex-col gap-3">
          <AddOfficialApp
            app={chat}
            cloudOrigin={new URL(connection.remoteMcpUrl).origin}
          />
        </div>
      ) : (
        <ol className="space-y-1">
          <OfficialAppSteps app={chat} first={1} active={active} />
        </ol>
      )}
      <CloudStatus {...props} />
    </>
  )
}

function WayPanel(props: PanelProps) {
  const { way, connection } = props
  const cloud = connection.mcpAuthMode === "oauth"
  switch (way.kind) {
    case "grok":
      return (
        <GrokBotSetupPanel
          key={props.pick}
          connection={connection}
          open={props.active}
          newAccountOnly={props.another}
          onConnected={(candidate, saved) => {
            if (!props.connected)
              props.onConnected(
                setupFor(props.app, saved.connectionId, candidate.displayName)
              )
          }}
        />
      )
    case "claude-plugin":
    case "chatgpt-app":
    case "muse":
      return <OfficialAppPanel {...props} />
    case "pairing":
      return <PairingPanel {...props} />
    case "always-on":
      // Cloud pairs always-on agents once its gateway can route them.
      return !cloud || connection.agentPairing ? (
        <PairingPanel {...props} />
      ) : (
        <SignInPanel {...props} />
      )
    case "extension":
    case "chatgpt-local":
    case "token":
      return <TokenPanel {...props} />
    default:
      return <SignInPanel {...props} />
  }
}

/** Ways that sign in at Cloud's shared address rather than this Worktable's own. */
function usesSharedAddress(way: Way): boolean {
  return (
    isChatWay(way) ||
    way.kind === "coding-plugin" ||
    way.kind === "app-plugin"
  )
}

/** Where the app will work, and how it gets there. */
function Destination({
  way,
  place,
  sharedHere,
}: {
  way: Way
  place: Place
  sharedHere: boolean
}) {
  const workspace = useWorkspace()
  const name = workspace.data?.name
  const link = isChatWay(way) && way.link
  const how =
    place === "cloud"
      ? "Through Worktable Cloud"
      : link
        ? "Through Worktable Link"
        : place === "computer"
          ? "On this computer"
          : "Connects directly"
  // Off Cloud, Link sends the app here. On Cloud, a way with this
  // Worktable's own address works here, and a plugin wherever Cloud sends it.
  const worksHere = place !== "cloud" || !usesSharedAddress(way) || sharedHere
  return (
    <p className="text-xs leading-5 text-muted-foreground">
      {worksHere && name ? (
        <>
          Works in <span className="text-foreground">{name}</span>
          {/* On a phone the route takes its own line, with no dot to strand. */}
          <span className="hidden sm:inline"> · </span>
          <span className="block whitespace-nowrap sm:inline">{how}</span>
        </>
      ) : (
        how
      )}
    </p>
  )
}

function OtherWays({
  ways,
  render,
}: {
  ways: Way[]
  render: (way: Way) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  if (!ways.length) return null
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="mt-4 border-t border-border pt-3"
    >
      <CollapsibleTrigger className="flex items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground">
        Other Ways
        <ChevronRight
          aria-hidden
          className={cn(
            "size-3.5 transition-transform motion-reduce:transition-none",
            open && "rotate-90"
          )}
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="flex flex-col gap-5 pt-3">
          {ways.map((way) => (
            <section key={way.kind} aria-label={WAY_NAME[way.kind]}>
              <h4 className="mb-2 text-sm font-medium text-foreground">
                {WAY_NAME[way.kind]}
              </h4>
              {render(way)}
            </section>
          ))}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

/** An app's mark; Other is any MCP agent, so it gets a plug. */
function AppMark({ app, className }: { app: AgentApp; className: string }) {
  if (app.id === "other")
    return (
      <span
        aria-hidden
        className={cn(
          "grid place-items-center rounded-lg bg-surface-tint text-muted-foreground",
          className
        )}
      >
        <Plug className="size-1/2" />
      </span>
    )
  return (
    <AgentAvatar
      name={app.name}
      platform={app.platform}
      className={cn("rounded-lg", className)}
    />
  )
}

function AppTile({
  app,
  connected,
  compact,
  onSelect,
}: {
  app: AgentApp
  connected: boolean
  compact: boolean
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        "flex rounded-xl card-surface-interactive card-surface text-foreground transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none",
        compact
          ? "min-h-11 items-center gap-2.5 px-3 py-2 text-left text-sm"
          : "min-h-20 flex-col items-center justify-center gap-2 px-1 py-3 text-center text-xs leading-tight"
      )}
    >
      <span aria-hidden className="relative">
        <AppMark app={app} className={compact ? "size-6" : "size-7"} />
        {connected ? (
          <ConnectedMark className="absolute -right-1 -bottom-1 size-3.5 ring-2 ring-card" />
        ) : null}
      </span>
      <span className={compact ? "min-w-0 truncate" : undefined}>
        {app.name}
      </span>
    </button>
  )
}

/**
 * The agent that just connected, set up where it connected: its name, what
 * it may do, and auto-reply where the app has it. The same changes as Edit
 * in Settings, saved as they are made.
 */
function ConnectedPanel({
  setup,
  cloud,
  active,
  onRenamed,
}: {
  setup: SetupRecord
  cloud: boolean
  active: boolean
  onRenamed: (name: string) => void
}) {
  const queryClient = useQueryClient()
  const list = useQuery({ ...connectionsQuery(cloud), enabled: active })
  const connection = list.data?.connections.find(
    (item) => item.id === setup.connectionId
  )
  const app = useConnectionApp(connection, active)
  const [name, setName] = useState(setup.name)
  const [access, setAccess] = useState<AgentAccess | null>(null)
  const shownAccess = access ?? connection?.access ?? null
  const save = useMutation({
    mutationFn: (changes: { name: string; access: AgentAccess | null }) =>
      saveAgentChanges(connection!, {
        name: changes.name,
        icon: connection!.icon ?? null,
        access: changes.access,
      }),
    onSuccess: (_result, changes) => {
      if (changes.name !== setup.name) onRenamed(changes.name)
      void queryClient.invalidateQueries({ queryKey: ["agent-connections"] })
      void queryClient.invalidateQueries({ queryKey: ["tokens"] })
      void queryClient.invalidateQueries({ queryKey: threadQueryKeys.root })
    },
    onError: (error) => {
      setAccess(null)
      toast.error(
        error instanceof Error ? error.message : "Couldn’t save the agent."
      )
    },
  })
  // Only a token made here or a sign-in with access is changed here; Cloud
  // holds a Link sign-in.
  const editable =
    connection !== undefined &&
    (connection.authKind === "local-token" ||
      (connection.authKind === "oauth" && connection.access != null))
  const saveName = () => {
    const trimmed = name.trim()
    if (!connection || !trimmed || trimmed.length > 100)
      return setName(setup.name)
    if (trimmed !== connection.displayName)
      save.mutate({ name: trimmed, access: shownAccess })
  }

  return (
    <div className="flex flex-col gap-5">
      {editable ? (
        <div className="flex flex-col gap-1.5">
          <label
            htmlFor={`agent-name-${setup.id}`}
            className="text-sm font-medium text-foreground"
          >
            Name
          </label>
          <Input
            id={`agent-name-${setup.id}`}
            value={name}
            maxLength={100}
            onChange={(event) => setName(event.target.value)}
            onBlur={saveName}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur()
            }}
          />
        </div>
      ) : (
        <div className="flex flex-col gap-1">
          <span className="text-sm font-medium text-foreground">Name</span>
          <span className="text-sm text-foreground/80">
            {connection?.displayName ?? setup.name}
          </span>
        </div>
      )}
      {editable && shownAccess ? (
        <AccessMenu
          value={shownAccess}
          alwaysOn={connection.mode === "always-on"}
          disabled={save.isPending}
          onChange={(next) => {
            setAccess(next)
            save.mutate({
              name: name.trim() || connection.displayName,
              access: next,
            })
          }}
        />
      ) : null}
      {connection?.autoReply ? (
        <AutoReplySetting
          connection={connection}
          active={active}
          elsewhere={worksElsewhere(app)}
        />
      ) : null}
      {connection?.link ? (
        <div>
          <ExternalButton href={connection.link.manageUrl}>
            Manage in Cloud
          </ExternalButton>
        </div>
      ) : null}
    </div>
  )
}

/**
 * The chosen app's setup: where it works, its one best way and the others,
 * then, once it connects, the agent itself.
 */
function SetupCard({
  app,
  info,
  place,
  connected,
  active,
  onChange,
  onDone,
  panelFor,
  onRenamed,
  bare = false,
}: {
  app: AgentApp
  info: ConnectionInfo
  place: Place
  connected: SetupRecord | undefined
  active: boolean
  /** Changes the app; absent where the surface around it goes back. */
  onChange?: () => void
  onDone?: () => void
  panelFor: (way: Way, place: Place, primary?: boolean) => PanelProps
  onRenamed: (setup: SetupRecord, name: string) => void
  /** Without its own card, inside a window that is one already. */
  bare?: boolean
}) {
  const cloud = info.mcpAuthMode === "oauth"
  const family = FAMILY[app.id]
  // Cloud says where its apps work; off Cloud it does only through Link.
  const asked =
    cloud ||
    ((app.id === "claude" || app.id === "chatgpt" || app.id === "muse") &&
      place !== "cloud")
  const choices = useAppChoices(active && asked && family !== undefined)
  const known = family ? appOfFamily(choices.data, family) : undefined
  const sharedHere = known?.worktable
    ? known.worktable.here
    : sharedAddressLandsHere(info.remoteMcpUrl)
  const ways = waysFor(app.id, { place, sharedHere })
  if (!ways) return null
  // Grok Bot keeps its own steps after it connects: the reply test follows.
  const settled = connected && ways.best.kind !== "grok"
  return (
    <section
      aria-label={`Connect ${app.name}`}
      className={bare ? undefined : "rounded-xl card-surface p-4 sm:p-5"}
    >
      <header className="mb-4 flex items-center gap-3">
        <AppMark app={app} className="size-8" />
        <div className="min-w-0 flex-1">
          <h3 className="flex items-center gap-1.5 text-sm font-medium text-foreground">
            {app.id === "other" ? "Other agents" : app.name}
            {settled ? (
              <span role="img" aria-label="Connected">
                <ConnectedMark />
              </span>
            ) : null}
          </h3>
          <Destination
            way={ways.best}
            place={place}
            sharedHere={sharedHere}
          />
        </div>
        {/* Once connected, Done brings the apps back where there is one. */}
        {(settled && onDone) || !onChange ? null : (
          <Button variant="ghost" size="sm" onClick={onChange}>
            Change
          </Button>
        )}
      </header>
      {settled ? (
        <>
          <ConnectedPanel
            key={connected.id}
            setup={connected}
            cloud={cloud}
            active={active}
            onRenamed={(name) => onRenamed(connected, name)}
          />
          {onDone ? (
            <div className="mt-5 flex justify-end">
              <Button onClick={onDone}>Done</Button>
            </div>
          ) : null}
        </>
      ) : (
        <div key={app.id}>
          <WayPanel {...panelFor(ways.best, place)} />
          <OtherWays
            ways={ways.others}
            render={(way) => <WayPanel {...panelFor(way, place, false)} />}
          />
        </div>
      )}
    </section>
  )
}

/**
 * Changes the agents set up here from the list as it is when the change
 * lands, so a late answer, like a rename saved after Done, never brings back
 * a setup that was cleared since.
 */
export type SetupsUpdate = (
  update: (current: SetupRecord[]) => SetupRecord[]
) => void

/**
 * An agent a card made before it connected, such as one whose token isn't
 * used yet. Like a setup, it joins the agent list when its card is done.
 */
export interface PendingAgent {
  source: string
  connectionId: string
}

export type PendingUpdate = (
  update: (current: PendingAgent[]) => PendingAgent[]
) => void

/**
 * Every app that connects here, by kind, with a search box. Other Ways to
 * Connect ends it: any other MCP agent, then what's passed in, such as
 * setting up by hand.
 */
export function AppPicker({
  onPick,
  connected,
  otherWays,
}: {
  onPick: (app: AppId) => void
  /** Apps that connected here, marked. */
  connected?: (app: AgentApp) => boolean
  otherWays?: ReactNode
}) {
  const [query, setQuery] = useState("")
  const connection = useQuery({
    queryKey: ["system", "connection"],
    queryFn: getConnection,
    staleTime: 30_000,
  })
  if (!connection.data) return <AppPickerSkeleton />
  const every = appsFor(placeOf(connection.data, thisPage()))
  const apps = every.filter((app) => app.group !== "other")
  const other = every.find((app) => app.group === "other")
  const term = query.trim().toLocaleLowerCase()
  const shown = term
    ? apps.filter((app) => app.name.toLocaleLowerCase().includes(term))
    : apps
  return (
    <div className="flex flex-col gap-4">
      <Input
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Search apps"
        aria-label="Search apps"
        autoComplete="off"
      />
      <div role="group" aria-label="Apps" className="flex flex-col gap-4">
        {APP_GROUPS.map((group) => {
          const items = shown.filter((app) => app.group === group.id)
          if (!items.length) return null
          return (
            <section
              key={group.id}
              aria-label={group.label}
              className="flex flex-col gap-2"
            >
              <h4 className="text-sm font-medium text-foreground">
                {group.label}
              </h4>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {items.map((item) => (
                  <AppTile
                    key={item.id}
                    app={item}
                    connected={connected?.(item) ?? false}
                    compact
                    onSelect={() => onPick(item.id)}
                  />
                ))}
              </div>
            </section>
          )
        })}
        {shown.length === 0 ? (
          <p className="py-4 text-center text-sm text-muted-foreground">
            No apps match.
          </p>
        ) : null}
      </div>
      {other || otherWays ? (
        <section
          aria-label="Other Ways to Connect"
          className="flex flex-col gap-2"
        >
          <h4 className="text-sm font-medium text-foreground">
            Other Ways to Connect
          </h4>
          {other ? (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <AppTile
                app={other}
                connected={connected?.(other) ?? false}
                compact
                onSelect={() => onPick(other.id)}
              />
            </div>
          ) : null}
          {otherWays}
        </section>
      ) : null}
    </div>
  )
}

/**
 * Pick the app, then its one best setup for this Worktable. The apps fold
 * away into the setup's header, which changes the app. Each setup shows the
 * real command or address and waits for the agent; the other ways stay under
 * Other Ways. Once the agent connects, the same card names it and sets what
 * it may do.
 */
export function AgentConnectOptions({
  setups,
  onSetupsChange,
  onPendingChange,
  active = true,
  compact = false,
  done = false,
  app: chosenApp,
  onAppChange,
  otherWays,
}: {
  setups: SetupRecord[]
  onSetupsChange: SetupsUpdate
  /** For a page that lists agents, which leaves these out until Done. */
  onPendingChange?: PendingUpdate
  /** Whether the surface is showing. */
  active?: boolean
  /** Row-sized app choices, for a page with other settings around them. */
  compact?: boolean
  /** A connected app's card ends with Done, which brings the apps back for another. */
  done?: boolean
  /**
   * The app, chosen by the window around it, which goes back to the grouped
   * apps itself. Without it, the apps fold into the card's header.
   */
  app?: AppId | null
  onAppChange?: (app: AppId | null) => void
  /** With a chosen app: more ways to connect, at the end of the apps. */
  otherWays?: ReactNode
}) {
  const controlled = onAppChange !== undefined
  const [ownSelected, setOwnSelected] = useState<AppId | null>(null)
  const selected = controlled ? (chosenApp ?? null) : ownSelected
  const setSelected = (next: AppId | null) =>
    controlled ? onAppChange(next) : setOwnSelected(next)
  const [pick, setPick] = useState(0)
  // The card keeps its app while it folds away.
  const [shown, setShown] = useState<AppId | null>(null)
  if (selected && selected !== shown) setShown(selected)
  // Cloud agents already signed in when this step loaded aren't new. Each
  // app matches its own platform, so one that connects while another app is
  // on show still counts when it's chosen.
  const [baseline, setBaseline] = useState<Set<string> | null>(null)
  const [pairings, setPairings] = useState<Record<string, PairingCreated>>({})
  const [tokens, setTokens] = useState<Record<string, MadeToken>>({})
  // Apps whose Cloud command on show adds Worktable to their rules.
  const rulesTicked = useRef(new Set<AppId>())
  const queryClient = useQueryClient()
  const connection = useQuery({
    queryKey: ["system", "connection"],
    queryFn: getConnection,
    staleTime: 30_000,
    enabled: active,
  })
  const cloud = connection.data?.mcpAuthMode === "oauth"
  const source = selected ? `app:${selected}` : null
  // On Cloud, agents sign in on their own; nothing tells this page, so it
  // looks while the chosen app hasn't connected yet.
  const waiting =
    source !== null &&
    selected !== "grok-bot" &&
    !setups.some((setup) => setup.source === source)
  const connections = useQuery({
    ...connectionsQuery(Boolean(cloud)),
    enabled: active && cloud,
    refetchInterval: active && cloud && waiting ? 3_000 : false,
  })

  const loaded = connections.data?.connections
  // A list cached from an earlier visit may predate agents signed in since.
  if (loaded && connections.isFetchedAfterMount && !baseline)
    setBaseline(new Set(loaded.map((item) => item.id)))

  // Choosing an app needs only the connection settings. Its sign-in steps
  // still wait for the inventory so an existing agent is never counted as new.
  const needsInventory = cloud && (!controlled || selected !== null)
  const loading = connection.isPending || (needsInventory && !baseline && !connections.isError)
  const failed = connection.isError || (needsInventory && connections.isError)
  const track = useSetupTracking(
    !active || loading ? undefined : failed ? "picker_failed" : !selected ? "picker_shown" : undefined
  )
  function pickApp(id: AppId) {
    track("app_selected", id)
    setSelected(id)
    setPick((count) => count + 1)
  }
  if (loading) {
    return <StepSkeleton label="Loading" />
  }
  if (failed) {
    return (
      <Callout variant="danger">
        Couldn’t read the connection details.{" "}
        <button
          type="button"
          className="font-medium underline underline-offset-2"
          onClick={() => {
            void connection.refetch()
            void connections.refetch()
          }}
        >
          Try again
        </button>
      </Callout>
    )
  }

  const info = connection.data!
  const place = placeOf(info, thisPage())
  const apps = appsFor(place)
  const app = apps.find((item) => item.id === selected) ?? null
  const card = apps.find((item) => item.id === shown) ?? null
  const setupOf = (item: AgentApp) =>
    setups.find((setup) => setup.source === sourceOf(item))
  const cardActive = active && app !== null

  const rulesChoiceFor = (id: AppId) => (ticked: boolean) => {
    if (ticked) rulesTicked.current.add(id)
    else rulesTicked.current.delete(id)
  }

  const panelFor = (way: Way, where: Place, primary = true): PanelProps => ({
    app: card!,
    way,
    place: where,
    connection: info,
    connected: setupOf(card!),
    onConnected: (setup) => {
      track("connection_seen", card!.id)
      // Each saves on its own, so one failing doesn't stop the other. If
      // both fail, I Added It after connecting still finishes the step.
      if (cloud && rulesTicked.current.has(card!.id)) {
        void saveHelp(queryClient, { evidence: "rules-added" }).catch(
          () => undefined
        )
        void saveSetup(queryClient, { done: "agent-instructions" }).catch(
          () => undefined
        )
      }
      onSetupsChange((current) => [
        ...current.filter((item) => item.id !== setup.id),
        setup,
      ])
    },
    onPending: (connectionId) =>
      onPendingChange?.((current) =>
        current.some((item) => item.connectionId === connectionId)
          ? current
          : [...current, { source: sourceOf(card!), connectionId }]
      ),
    pairings,
    onPairing: (key, pairing) =>
      setPairings((current) => {
        const next = { ...current }
        if (pairing) next[key] = pairing
        else delete next[key]
        return next
      }),
    tokens,
    onToken: (key, token) =>
      setTokens((current) => ({ ...current, [key]: token })),
    // An agent one app accepted isn't another app's arrival.
    cloudConnections: baseline
      ? loaded?.filter((item) => !setups.some((setup) => setup.id === item.id))
      : undefined,
    baseline: baseline ?? new Set<string>(),
    another: done,
    pick,
    active: cardActive,
    primary,
    onRulesChoice: rulesChoiceFor(card!.id),
  })

  if (controlled)
    return app ? (
      <SetupCard
        key={app.id}
        app={app}
        info={info}
        place={place}
        connected={setupOf(app)}
        active={cardActive}
        panelFor={panelFor}
        onRenamed={(setup, name) =>
          onSetupsChange((current) =>
            current.map((item) =>
              item.id === setup.id ? { ...item, name } : item
            )
          )
        }
        bare
      />
    ) : (
      <AppPicker
        onPick={pickApp}
        connected={(item) => setupOf(item) !== undefined}
        otherWays={otherWays}
      />
    )

  return (
    <div className="flex flex-col">
      <Collapsible open={app === null}>
        <CollapsibleContent>
          <div
            role="group"
            aria-label="Apps"
            className={cn(
              "grid gap-2",
              compact ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-4"
            )}
          >
            {apps.map((item) => (
              <AppTile
                key={item.id}
                app={item}
                connected={setupOf(item) !== undefined}
                compact={compact}
                onSelect={() => pickApp(item.id)}
              />
            ))}
          </div>
        </CollapsibleContent>
      </Collapsible>
      <Collapsible open={app !== null}>
        <CollapsibleContent>
          {card ? (
            <SetupCard
              key={card.id}
              app={card}
              info={info}
              place={place}
              connected={setupOf(card)}
              active={cardActive}
              onChange={() => setSelected(null)}
              onDone={
                done
                  ? () => {
                      // Picking the app again connects another one.
                      const prefix = `${card.id}:`
                      const unused = <T,>(current: Record<string, T>) =>
                        Object.fromEntries(
                          Object.entries(current).filter(
                            ([key]) => !key.startsWith(prefix)
                          )
                        )
                      setPairings(unused)
                      setTokens(unused)
                      // The agent that just connected is no longer new: the
                      // next pick waits for another one.
                      const finished = setups.flatMap((setup) =>
                        setup.source === sourceOf(card) && setup.connectionId
                          ? [setup.connectionId]
                          : []
                      )
                      if (finished.length)
                        setBaseline(
                          (current) =>
                            new Set([...(current ?? []), ...finished])
                        )
                      onSetupsChange((current) =>
                        current.filter(
                          (setup) => setup.source !== sourceOf(card)
                        )
                      )
                      // An agent another card found first is finished here too.
                      onPendingChange?.((current) =>
                        current.filter(
                          (item) =>
                            item.source !== sourceOf(card) &&
                            !finished.includes(item.connectionId)
                        )
                      )
                      setSelected(null)
                      // Gone at once: folding it would set the app up again.
                      setShown(null)
                    }
                  : undefined
              }
              panelFor={panelFor}
              onRenamed={(setup, name) =>
                onSetupsChange((current) =>
                  current.map((item) =>
                    item.id === setup.id ? { ...item, name } : item
                  )
                )
              }
            />
          ) : null}
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}

export function ConnectAgentStep({
  setups,
  onSetupsChange,
  onContinue,
  onBack,
}: {
  setups: SetupRecord[]
  onSetupsChange: SetupsUpdate
  onContinue: () => void
  onBack?: () => void
}) {
  const track = useSetupTracking()
  return (
    <>
      <StepHeading
        title="Connect your agent"
        description="Pick the app you use most. You can add more later."
      />
      <div className="mt-7">
        <AgentConnectOptions setups={setups} onSetupsChange={onSetupsChange} />
      </div>
      {setups.some((entry) => entry.verified) ? (
        <section
          aria-label="Agent rules"
          className="mt-6 space-y-3 border-t border-border pt-5"
        >
          <div>
            <h2 className="text-sm font-medium">
              Add Worktable to your agent’s rules
            </h2>
            <p className="text-xs text-muted-foreground">
              Edit this rule to choose what your agent saves here and when it looks for skills.
            </p>
          </div>
          <AgentInstructions
            actionVariant="outline"
            platforms={setups
              .filter((entry) => entry.verified)
              .map((entry) => entry.platform ?? "other")}
          />
        </section>
      ) : null}
      <div className="mt-8 flex flex-wrap items-center justify-between gap-3">
        {onBack ? (
          <Button variant="ghost" onClick={onBack}>
            Back
          </Button>
        ) : (
          <span />
        )}
        <div className="flex items-center gap-2">
          {setups.length ? null : (
            <Button
              variant="ghost"
              onClick={() => {
                track("connection_skipped")
                onContinue()
              }}
            >
              Skip for now
            </Button>
          )}
          <Button disabled={!setups.length} onClick={onContinue}>
            Continue
          </Button>
        </div>
      </div>
    </>
  )
}
