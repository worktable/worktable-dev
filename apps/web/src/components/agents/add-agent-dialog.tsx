import { useEffect, useRef, useState, type ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"
import { ArrowLeft } from "lucide-react"
import { Button, buttonVariants } from "@worktable/ui/components/button"
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@worktable/ui/components/responsive-dialog"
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
 * Add an agent: pick its app, then follow that app's steps in the same
 * window. Once the agent connects, the window closes and hands it back.
 * Grok Bot stays: its reply test follows the connection.
 */
export function AddAgentDialog({
  open,
  onOpenChange,
  initialApp = null,
  onConnected,
  onPendingChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** An app already picked, such as from the empty list. */
  initialApp?: AppId | null
  /** The agent that connected, or null when it isn't listed here yet. */
  onConnected: (connectionId: string | null) => void
  onPendingChange?: PendingUpdate
}) {
  const [app, setApp] = useState<AppId | null>(initialApp)
  const [otherWays, setOtherWays] = useState(false)
  const [setups, setSetups] = useState<SetupRecord[]>([])
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setApp(initialApp)
      setOtherWays(false)
      setSetups([])
    }
  }
  const connection = useQuery({
    queryKey: ["system", "connection"],
    queryFn: getConnection,
    staleTime: 30_000,
    enabled: open,
  })

  // An agent that connected closes the window and opens in the list. Grok
  // Bot stays for its reply test. A Link app this page couldn't find yet
  // still closes it; the list shows it once it reaches this Worktable.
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
    if (open && arrivedSetup) handOver.current(arrivedAgent)
  }, [open, arrivedSetup, arrivedAgent])

  const name = AGENT_APPS.find((item) => item.id === app)?.name
  const title = otherWays
    ? "Other Ways to Connect"
    : app && name
      ? `Add ${name}`
      : "Add Agent"
  const back = otherWays
    ? () => {
        setOtherWays(false)
        setApp(null)
      }
    : app
      ? () => setApp(null)
      : null

  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange}>
      <ResponsiveDialogContent className="sm:max-w-2xl md:h-[min(44rem,calc(100dvh-4rem))]">
        <ResponsiveDialogHeader>
          <div className="flex items-center gap-2">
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
            <ResponsiveDialogTitle>{title}</ResponsiveDialogTitle>
          </div>
          <ResponsiveDialogDescription className="sr-only">
            {app
              ? "Follow these steps to connect it."
              : "Pick the app you use."}
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <ResponsiveDialogBody>
          <AgentConnectOptions
            setups={setups}
            onSetupsChange={(update) => setSetups(update)}
            onPendingChange={onPendingChange}
            active={open}
            // Settings adds another agent: its access is chosen before the
            // command, and one connected before this opened isn't this one.
            done
            app={otherWays ? "other" : app}
            onAppChange={setApp}
          />
          {otherWays && connection.data ? (
            <ManualSetup connection={connection.data} />
          ) : null}
        </ResponsiveDialogBody>
        {app || otherWays ? null : (
          <ResponsiveDialogFooter className="flex-row items-center justify-between">
            <span className="text-sm text-muted-foreground">
              Don’t see yours?
            </span>
            <Button variant="outline" onClick={() => setOtherWays(true)}>
              Other Ways to Connect
            </Button>
          </ResponsiveDialogFooter>
        )}
      </ResponsiveDialogContent>
    </ResponsiveDialog>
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
      <h3 id="manual-setup" className="text-sm font-medium text-foreground">
        Manual Setup
      </h3>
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
