import { useSetupTracking } from "@/hooks/use-setup-tracking"
import { HelpIcon } from "@/components/help/help"
import { lazy, Suspense, useEffect, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Button } from "@worktable/ui/components/button"
import { appOfFamily, useAppChoices, type AppChoice } from "@/lib/app-choices"
import { listAgentConnections } from "@/lib/agent-connections-api"
import { CLAUDE_MARKETPLACE, musePrompt } from "@/lib/agent-app-steps"
import { fetchJSON } from "@/lib/http"
import { getConnection } from "@/lib/system-api"
import { AUTO_REPLY_PROMPT, CopyLine } from "./auto-reply"
import { WORK_CHAT_HINT } from "./auto-reply-paste"
import { ExternalButton, StatusLine, StepSkeleton } from "./setup-parts"
import { SetupStep } from "./setup-step"

export type ChatApp = "chatgpt" | "claude" | "muse"

const ADD_APP: Record<ChatApp, string> = {
  chatgpt: "Add the Worktable app in ChatGPT",
  claude: "Add the Worktable plugin in Claude",
  muse: "Connect Worktable in Muse",
}

const APP_NAME: Record<ChatApp, string> = {
  chatgpt: "ChatGPT",
  claude: "Claude",
  muse: "Muse",
}

const OPEN_APP: Record<ChatApp, { label: string; href: string }> = {
  chatgpt: { label: "Open ChatGPT", href: "https://chatgpt.com/" },
  claude: { label: "Open Claude", href: "https://claude.ai/" },
  muse: { label: "Open Muse", href: "https://muse.ai/" },
}

/** How to add the official app, with a button that opens it. */
export function AddOfficialApp({
  app,
  cloudOrigin,
  waiting = false,
}: {
  app: ChatApp
  /** The Cloud Muse signs in to. */
  cloudOrigin: string | undefined
  /** Shows that Worktable waits for the app to sign in. */
  waiting?: boolean
}) {
  const track = useSetupTracking(undefined, app)
  return (
    <>
      {app === "claude" ? (
        <>
          <p className="text-sm text-muted-foreground">
            In Claude, go to Plugins, Add, Add marketplace, and paste this. Then
            add Worktable and sign in.
          </p>
          <CopyLine text={CLAUDE_MARKETPLACE} mono />
        </>
      ) : app === "muse" ? (
        <>
          <p className="text-sm text-muted-foreground">
            Paste this into a chat with Muse. Sign in with the link it gives
            you.
          </p>
          {cloudOrigin ? <CopyLine text={musePrompt(cloudOrigin)} /> : null}
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          In ChatGPT, find Worktable in Apps, connect it and sign in.
        </p>
      )}
      <div>
        <ExternalButton href={OPEN_APP[app].href} onClick={() => track("app_link_clicked")}>
          {OPEN_APP[app].label}
        </ExternalButton>
      </div>
      {waiting ? (
        <StatusLine waiting className="mt-0">
          Waiting for {APP_NAME[app]}
        </StatusLine>
      ) : null}
    </>
  )
}

/**
 * Adding the official app, then, for ChatGPT, the line that turns on
 * auto-reply. Where the app works is shown with the setup, not here: adding
 * it is done once Cloud knows the app, wherever it works. `first` numbers
 * the first step.
 */
export function OfficialAppSteps({
  app,
  first,
  active = true,
  ready = true,
  waiting = false,
}: {
  app: ChatApp
  first: number
  active?: boolean
  /** False while an earlier step must come first: the steps wait, muted. */
  ready?: boolean
  /** Shows that Worktable waits for the app while it isn't added. */
  waiting?: boolean
}) {
  const choices = useAppChoices(active)
  const official = appOfFamily(choices.data, app)
  const added = Boolean(official?.worktable)
  const here = official?.worktable?.here === true
  // This existing lookup lists grants and where the next request would
  // go, even before an agent has called. Ignore cached data on entry.
  function grantStep() {
    if (!active || !ready || !choices.isFetchedAfterMount) return
    if (choices.isError || !choices.data) return "grant_lookup_unavailable"
    if (!official) return "grant_not_listed"
    // A router can use multiple Worktables. Its app row alone cannot
    // tell us which one a request will reach.
    if (choices.data.agentsUrl) return "grant_multi_worktable"
    if (!official.worktable) return "grant_no_destination"
    return here ? "grant_routed_here" : "grant_routed_elsewhere"
  }
  // Settings keeps the steps mounted between visits. A new visit must
  // wait for its lookup even when the previous one has already settled.
  useSetupTracking(grantStep(), app, choices.fetchStatus !== "idle")
  // Its row here, to show auto-reply on once the chat is watching. The
  // agent list's own query, so live participant changes refresh it too.
  const system = useQuery({
    queryKey: ["system", "connection"],
    queryFn: getConnection,
    enabled: active && here && app === "chatgpt",
  })
  const cloud = system.data?.mcpAuthMode === "oauth"
  const connections = useQuery({
    queryKey: ["agent-connections", cloud],
    queryFn: () => listAgentConnections({ workspaceAgentsOnCloud: cloud }),
    enabled: active && here && app === "chatgpt" && system.isFetched,
  })
  // Only while it works here: a cached On from before a move says nothing now.
  const autoReply = !here
    ? undefined
    : connections.data?.connections.find(
        (connection) =>
          connection.target.kind === "mcp-client" &&
          connection.target.clientId === official?.clientId
      )?.autoReply
  const track = useSetupTracking(
    active && here && app === "chatgpt" && connections.isSuccess && autoReply?.state !== "on"
      ? "auto_reply_shown" : undefined,
    app
  )
  return (
    <>
      <SetupStep
        number={first}
        title={
          ready ? (
            ADD_APP[app]
          ) : (
            <span className="text-muted-foreground">{ADD_APP[app]}</span>
          )
        }
        complete={added}
      >
        {added || !ready ? null : (
          <AddOfficialApp
            app={app}
            // The Cloud that answered is the one the app signs in to.
            cloudOrigin={
              choices.data ? new URL(choices.data.appsUrl).origin : undefined
            }
            waiting={waiting}
          />
        )}
      </SetupStep>
      {app === "chatgpt" &&
        (autoReply?.state === "on" ? (
          <SetupStep number={first + 1} title="Auto-reply is on" complete />
        ) : (
          <SetupStep
            number={first + 1}
            title={
              here ? (
                "Turn on auto-reply"
              ) : (
                <span className="text-muted-foreground">
                  Turn on auto-reply
                </span>
              )
            }
          >
            {!here ? null : (
              <>
                <CopyLine text={AUTO_REPLY_PROMPT} onCopied={() => track("auto_reply_copied")} />
                <p className="text-sm text-muted-foreground">
                  {WORK_CHAT_HINT}
                </p>
              </>
            )}
          </SetupStep>
        ))}
    </>
  )
}

// Loaded when asked for, as Grok Bot's setup does.
const WorktableLinkSetup = lazy(() =>
  import("@/components/settings/sections/cloud").then((module) => ({
    default: module.CloudSection,
  }))
)

/** Worktable Link's status, shared with the Link settings, whose polling keeps it current. */
function useLinkOn(active: boolean) {
  const link = useQuery({
    queryKey: ["linked"],
    queryFn: () =>
      fetchJSON<{ enabled: boolean | null; state: string }>("/api/linked"),
    enabled: active,
  })
  // On but locked or failing doesn't let an app in, so the step isn't done.
  const on =
    link.data?.enabled === true &&
    !["locked", "error"].includes(link.data.state)
  return { on, known: link.isSuccess, data: link.data }
}

/**
 * A chat app on a Worktable outside Cloud: Worktable Link lets Cloud reach
 * it, then the app's official plugin works as it does on Cloud. Turning Link
 * on from here tells Cloud the app works in this Worktable. Once Cloud says
 * it does, the app is connected here.
 */
export function LinkedAppSteps({
  app,
  active = true,
  onConnected,
}: {
  app: ChatApp
  /** Whether the surface is showing, so Worktable Link checks its status. */
  active?: boolean
  /** Called once, when Cloud says the app works in this Worktable. */
  onConnected?: (official: AppChoice) => void
}) {
  const [linkSetup, setLinkSetup] = useState(false)
  const [linkStepOpen, setLinkStepOpen] = useState(false)
  const link = useLinkOn(active)
  // Cloud's answer, which the app's own steps read too. It reads again when
  // the person comes back from the app.
  const choices = useAppChoices(active && link.on)
  const official = appOfFamily(choices.data, app)
  const here = link.on && official?.worktable?.here === true
  const reported = useRef(false)
  useEffect(() => {
    if (!here || !official || reported.current) return
    reported.current = true
    onConnected?.(official)
  }, [here, official, onConnected])
  // Turning Link on through Set Up here sends this app here on Cloud: the
  // one already connected and the next one added. Only a Set Up started
  // while Link was known to be off counts; viewing the steps, or opening
  // Set Up with Link already on, never does. Cloud's Apps page moves an
  // app otherwise.
  const setUpFor = useRef<ChatApp | null>(null)
  useEffect(() => {
    const setUp = setUpFor.current
    if (!setUp || !link.on) return
    setUpFor.current = null
    void fetchJSON("/api/linked/app-intent", {
      method: "POST",
      body: JSON.stringify({ app: setUp }),
    }).catch(() => undefined)
  }, [linkSetup, link.on])
  return (
    <ol className="space-y-1">
      <SetupStep
        number={1}
        title={
          <span className="flex items-center gap-1.5">
            {link.on ? "Worktable Link is on" : "Turn on Worktable Link"}
            <HelpIcon entry="worktableLink" label="About Worktable Link" />
          </span>
        }
        complete={link.on}
        // Until Link is on, the step shows how to turn it on.
        {...(link.on
          ? {
              open: linkStepOpen,
              onOpenChange: () => setLinkStepOpen(!linkStepOpen),
            }
          : {})}
      >
        {linkSetup ? (
          <Suspense fallback={<StepSkeleton label="Loading Worktable Link" />}>
            <WorktableLinkSetup active={active} />
          </Suspense>
        ) : (
          <div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                if (link.data && !link.on) setUpFor.current = app
                setLinkSetup(true)
              }}
            >
              Set Up
            </Button>
          </div>
        )}
      </SetupStep>
      <OfficialAppSteps
        app={app}
        first={2}
        active={active && link.on}
        ready={link.on}
        waiting={link.on}
      />
    </ol>
  )
}
