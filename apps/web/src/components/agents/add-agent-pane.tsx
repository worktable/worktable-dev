import { useEffect, useRef, useState, type ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"
import { ArrowLeft } from "lucide-react"
import { Button, buttonVariants } from "@worktable/ui/components/button"
import { toast } from "@worktable/ui/components/sonner"
import { useCopy } from "@worktable/ui/hooks/use-copy"
import { cn } from "@worktable/ui/lib/utils"
import {
  AgentConnectOptions,
  type PendingUpdate,
} from "@/components/onboarding/connect-agent"
import {
  AGENT_APPS,
  PLUGIN_DOWNLOAD,
  PLUGIN_REPOSITORY,
  SKILLS_GUIDE,
  type AppId,
} from "@/lib/agent-app-steps"
import { desktopAgentConnectionDetails } from "@/lib/desktop-agent-connection"
import type { SetupRecord } from "@/lib/onboarding-setups"
import { getConnection, type ConnectionInfo } from "@/lib/system-api"
import { ExternalButton } from "./setup-parts"

/**
 * Add an agent, in the pane beside the list: pick its app, then follow that
 * app's steps with Back. Once the agent connects, it is handed back to be
 * selected. Grok Bot stays: its reply test follows the connection. Other
 * Ways to Connect ends the apps: any other MCP agent, setting up by hand,
 * and whatever else is passed in.
 */
export function AddAgentPane({
  onConnected,
  onPendingChange,
  onInteract,
  onBack,
  otherWays,
  active = true,
}: {
  onConnected: (connectionId: string | null) => void
  onPendingChange?: PendingUpdate
  /** Keep an in-use picker open when the first inventory arrives. */
  onInteract?: () => void
  /** On a phone, back to the list. */
  onBack?: () => void
  otherWays?: ReactNode
  /** False while Settings shows another section: its steps stop checking. */
  active?: boolean
}) {
  const [app, setApp] = useState<AppId | null>(null)
  const [setups, setSetups] = useState<SetupRecord[]>([])
  const connection = useQuery({
    queryKey: ["system", "connection"],
    queryFn: getConnection,
    staleTime: 30_000,
  })

  // An agent that connected opens in the list. A Link app this page couldn't
  // find yet opens nothing; the list shows it once it reaches this Worktable.
  const arrived = setups.find(
    (setup) => setup.verified && setup.source !== "app:grok-bot"
  )
  const arrivedSetup = arrived?.id ?? null
  const arrivedAgent = arrived?.connectionId ?? null
  const handOver = useRef(onConnected)
  useEffect(() => {
    handOver.current = onConnected
  })
  useEffect(() => {
    if (arrivedSetup) handOver.current(arrivedAgent)
  }, [arrivedSetup, arrivedAgent])

  const name = AGENT_APPS.find((item) => item.id === app)?.name
  const back = app ? () => setApp(null) : onBack
  return (
    <section
      aria-label="Add Agent"
      className="flex flex-col gap-4"
      onFocusCapture={onInteract}
      onPointerDownCapture={onInteract}
      onClickCapture={onInteract}
    >
      <header className="flex items-center gap-2">
        {back ? (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Back"
            className="-ml-2"
            onClick={back}
          >
            <ArrowLeft className="size-4" />
          </Button>
        ) : null}
        <h3 className="text-base font-medium text-foreground">
          {app && name
            ? app === "other"
              ? "Add Another Agent"
              : `Add ${name}`
            : "Add Agent"}
        </h3>
      </header>
      <AgentConnectOptions
        setups={setups}
        onSetupsChange={(update) => setSetups(update)}
        onPendingChange={onPendingChange}
        active={active}
        // Settings adds another agent: its access is chosen before the
        // command, and one connected before this opened isn't this one.
        done
        app={app}
        onAppChange={setApp}
        otherWays={
          <>
            {connection.data ? (
              <ManualSetup connection={connection.data} />
            ) : null}
            {otherWays}
          </>
        }
      />
    </section>
  )
}

function ManualRow({
  title,
  detail,
  children,
}: {
  title: string
  detail: ReactNode
  children: ReactNode
}) {
  return (
    <li className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 not-first:border-t not-first:border-border/60">
      <div className="min-w-0 flex-1 basis-40">
        <div className="text-sm font-medium text-foreground">{title}</div>
        <div className="text-xs wrap-anywhere text-muted-foreground">
          {detail}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </li>
  )
}

// Through cn, so the outline border wins over the base transparent one.
const ROW_ACTION = cn(buttonVariants({ variant: "outline", size: "sm" }))

/**
 * Everything the setups use, for doing it by hand: the plugin, the skills,
 * Claude Desktop's extension and this Worktable's address.
 */
function ManualSetup({ connection }: { connection: ConnectionInfo }) {
  const cloud = connection.mcpAuthMode === "oauth"
  const address = cloud
    ? connection.remoteMcpUrl
    : desktopAgentConnectionDetails(connection).endpoint
  const copy = useCopy(() => toast.success("Copied"))
  return (
    <section className="flex flex-col gap-3" aria-labelledby="manual-setup">
      <h5 id="manual-setup" className="text-sm text-muted-foreground">
        Manual Setup
      </h5>
      <ul className="rounded-xl card-surface">
        {/* The plugin signs in to Cloud, so off Cloud it works through Link. */}
        <ManualRow
          title="Plugin"
          detail={
            cloud
              ? "Skills and the connection"
              : "Skills and the connection, through Worktable Link"
          }
        >
          <a href={PLUGIN_DOWNLOAD} className={ROW_ACTION}>
            Download
          </a>
          <ExternalButton href={PLUGIN_REPOSITORY}>GitHub</ExternalButton>
        </ManualRow>
        <ManualRow title="Skills" detail="For agents without the plugin">
          <ExternalButton href={SKILLS_GUIDE}>Guide</ExternalButton>
        </ManualRow>
        {cloud ? null : (
          <ManualRow title="Desktop Extension" detail="Claude Desktop">
            <a
              href="/integrations/claude-desktop.mcpb"
              download="worktable-claude-desktop.mcpb"
              className={ROW_ACTION}
            >
              Download
            </a>
          </ManualRow>
        )}
        <ManualRow
          title="MCP Address"
          detail={<span className="font-mono">{address}</span>}
        >
          <Button
            variant="outline"
            size="sm"
            onClick={() => void copy.copy(address)}
          >
            {copy.copied ? "Copied" : "Copy"}
          </Button>
        </ManualRow>
      </ul>
    </section>
  )
}
