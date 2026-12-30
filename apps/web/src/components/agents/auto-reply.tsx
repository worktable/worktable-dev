import { useSetupTracking } from "@/hooks/use-setup-tracking"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import type { AgentConnection, AutoReply } from "@worktable/types"
import { AGENT_PLATFORMS, agentConnectionPlatform } from "@worktable/types"
import { Copy } from "lucide-react"
import { Button } from "@worktable/ui/components/button"
import { toast } from "@worktable/ui/components/sonner"
import { InfoTip } from "@worktable/ui/components/info-tip"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@worktable/ui/components/tooltip"
import { useCopy } from "@worktable/ui/hooks/use-copy"
import { cn } from "@worktable/ui/lib/utils"
import { HelpIcon } from "@/components/help/help"
import { removeCloudTask } from "@/lib/agent-connections-api"
import { museAutoReplyPrompt } from "@/lib/agent-app-steps"
import { agentReplyLine } from "@/lib/help/agent-reply-line"
import { pastesPrompt } from "./auto-reply-paste"
import { ExternalButton } from "./setup-parts"

/** What a person pastes into their agent to turn auto-reply on. */
export const AUTO_REPLY_PROMPT =
  "Watch Worktable for comments and messages sent to you, and reply to each one there, following the Worktable skill."

const DOT_LABEL = {
  on: "Auto-reply on",
  attention: "Auto-reply needs attention",
} as const

/** A mark on an agent's avatar when it answers on its own, or can't. */
export function AutoReplyDot({
  autoReply,
  className,
}: {
  autoReply: AutoReply | undefined
  className?: string
}) {
  if (!autoReply || autoReply.state === "off") return null
  const label = DOT_LABEL[autoReply.state]
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            aria-label={label}
            className={cn(
              "absolute -right-0.5 -bottom-0.5 size-3 rounded-full ring-2 ring-card",
              autoReply.state === "on" ? "bronze-knob" : "bg-warning",
              className
            )}
          />
        }
      />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

function stateLine(autoReply: AutoReply): string {
  if (autoReply.state === "attention")
    return autoReply.error ?? "Needs attention"
  if (autoReply.testing) return "Testing…"
  if (autoReply.state === "off") return "Off"
  const spaces = autoReply.spaceIds?.length
  return spaces ? `On · ${spaces === 1 ? "1 Space" : `${spaces} Spaces`}` : "On"
}

function About({ connection }: { connection: AgentConnection }) {
  const name = connection.displayName
  const kind = connection.autoReply?.kind
  if (connection.autoReply?.setupUrl)
    return (
      <p>
        {name} answers comments and messages you send it, even when the chat is
        closed. To turn it off, tell {name}.
      </p>
    )
  if (kind === "chat")
    return (
      <>
        <p>
          {name} answers comments and messages you send it, even when the chat
          is closed. To pause it, open Scheduled in ChatGPT.
        </p>
        <p>
          Still Off? Check that it’s a Work chat, and that Cloud is selected in
          the desktop app.
        </p>
        <a
          className="text-primary-text hover:underline"
          href="https://help.openai.com/en/articles/20001275-chatgpt-work-and-codex"
          target="_blank"
          rel="noreferrer"
        >
          How ChatGPT tasks work ↗
        </a>
      </>
    )
  if (kind === "task")
    return (
      <>
        <p>
          Claude answers from the cloud, even when your computer is off. Each
          answer uses your Claude plan.
        </p>
        <a
          className="text-primary-text hover:underline"
          href="https://code.claude.com/docs/en/routines"
          target="_blank"
          rel="noreferrer"
        >
          About scheduled tasks ↗
        </a>
      </>
    )
  if (
    kind === "session" &&
    agentConnectionPlatform(connection) !== "claude-code"
  )
    return (
      <p>
        {name} answers what you send it while its conversation keeps running.
      </p>
    )
  if (kind === "session")
    return (
      <>
        <p>
          {name} answers what you send it while a terminal session is open. It
          isn’t available in Claude Desktop or VS Code.
        </p>
        <a
          className="text-primary-text hover:underline"
          href="https://code.claude.com/docs"
          target="_blank"
          rel="noreferrer"
        >
          Claude Code docs ↗
        </a>
      </>
    )
  return <p>{name} answers comments and messages you send it on its own.</p>
}

/** A line to paste into an agent, with its Copy button. */
export function CopyLine({
  onCopied,
  text,
  mono,
  scroll,
}: {
  text: string
  onCopied?: () => void
  mono?: boolean
  /** A long text scrolls inside the box instead of growing it. */
  scroll?: boolean
}) {
  const copy = useCopy(onCopied)
  return (
    <div className="flex items-start gap-3 rounded-xl border border-border bg-surface-inset py-2.5 pr-2 pl-3">
      <p
        className={cn(
          "min-w-0 flex-1 leading-5 wrap-anywhere",
          mono ? "font-mono text-xs" : "text-sm",
          scroll && "max-h-30 overflow-y-auto overscroll-contain"
        )}
      >
        {text}
      </p>
      <Button
        variant="outline"
        size="sm"
        className="h-7 px-2.5 text-xs"
        onClick={() => void copy.copy(text)}
      >
        {copy.copied ? "Copied" : "Copy"}
      </Button>
    </div>
  )
}

/** Where to paste the prompt; ChatGPT watches only from a Work chat. */
function pasteLine(connection: AgentConnection): string {
  const platform = agentConnectionPlatform(connection)
  if (platform === "chatgpt") return "Paste it into a Work chat"
  return `Paste it into ${AGENT_PLATFORMS[platform].name}`
}

/** What this agent's person pastes: some agents follow a setup page of their own. */
function promptFor(connection: AgentConnection): string {
  const page = connection.autoReply?.setupUrl
  return page ? museAutoReplyPrompt(page) : AUTO_REPLY_PROMPT
}

function CopyPrompt({
  prompt,
  onCopied,
}: {
  prompt: string
  onCopied: () => void
}) {
  const copy = useCopy(() => {
    onCopied()
    toast.success("Copied")
  })
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() => void copy.copy(prompt)}
    >
      <Copy aria-hidden className="size-4" />
      Copy Prompt
    </Button>
  )
}


/** A cloud task's actions: set it up or fix it, and remove it. */
function TaskActions({
  connection,
  onSetUp,
}: {
  connection: AgentConnection
  onSetUp?: () => void
}) {
  // Kept on Cloud for all its Worktables: set up, tested and removed there.
  const cloud = connection.autoReply?.cloud
  if (cloud)
    return connection.canManage === false ? null : (
      <>
        {/* A task set up here before still answers until removed. */}
        {cloud.local && <RemoveLocalTask connection={connection} />}
        <ExternalButton href={cloud.url}>Set Up</ExternalButton>
      </>
    )
  return <LocalTaskActions connection={connection} onSetUp={onSetUp} />
}

/** Remove this Worktable's own task. */
function RemoveLocalTask({ connection }: { connection: AgentConnection }) {
  const queryClient = useQueryClient()
  const remove = useMutation({
    mutationFn: () => removeCloudTask(connection),
    onSuccess: () =>
      void queryClient.invalidateQueries({ queryKey: ["agent-connections"] }),
    onError: (error) =>
      toast.error(
        error instanceof Error ? error.message : "Couldn’t remove the task."
      ),
  })
  return (
    <Button
      variant="ghost"
      size="sm"
      disabled={remove.isPending}
      onClick={() => remove.mutate()}
    >
      Remove
    </Button>
  )
}

function LocalTaskActions({
  connection,
  onSetUp,
}: {
  connection: AgentConnection
  onSetUp?: () => void
}) {
  const queryClient = useQueryClient()
  const remove = useMutation({
    mutationFn: () => removeCloudTask(connection),
    onSuccess: () =>
      void queryClient.invalidateQueries({ queryKey: ["agent-connections"] }),
    onError: (error) =>
      toast.error(
        error instanceof Error ? error.message : "Couldn’t remove the task."
      ),
  })
  const autoReply = connection.autoReply
  if (!autoReply || connection.canManage === false) return null
  const saved = autoReply.state !== "off" || autoReply.testing
  return (
    <>
      {saved && (
        <Button
          variant="ghost"
          size="sm"
          disabled={remove.isPending}
          onClick={() => remove.mutate()}
        >
          Remove
        </Button>
      )}
      {(!saved || autoReply.state === "attention") && onSetUp && (
        <Button variant="outline" size="sm" onClick={onSetUp}>
          {saved ? "Fix" : "Set up"}
        </Button>
      )}
    </>
  )
}

/** What auto-reply means for this agent. */
export function AutoReplyHelp({ connection }: { connection: AgentConnection }) {
  const kind = connection.autoReply?.kind
  if (!kind) return null
  return (
    <HelpIcon
      entry="agentReplies"
      label="About Agent Replies"
      line={agentReplyLine(connection.displayName, kind)}
      fallback={
        <InfoTip label="About auto-reply">
          <About connection={connection} />
        </InfoTip>
      }
    />
  )
}

/** The agent's auto-reply setting: its state, and how to turn it on. */
export function AutoReplySetting({
  connection,
  onSetUp,
  elsewhere = false,
  plain = false,
  active = true,
}: {
  connection: AgentConnection
  /** Opens a cloud task's setup steps. */
  onSetUp?: () => void
  /** The app works in another Worktable, so turning it on here can't work. */
  elsewhere?: boolean
  /**
   * Under a heading that names it, carries its help and says where to paste:
   * the prompt in full, or its state.
   */
  plain?: boolean
  active?: boolean
}) {
  const autoReply = connection.autoReply
  const canTurnOn = pastesPrompt(connection, elsewhere)
  const track = useSetupTracking(active && canTurnOn ? "auto_reply_shown" : undefined)
  const onCopied = () => track("auto_reply_copied")
  if (!autoReply) return null
  const actions =
    autoReply.kind === "task" ? (
      <TaskActions connection={connection} onSetUp={onSetUp} />
    ) : null
  if (plain)
    return canTurnOn ? (
      <CopyLine text={promptFor(connection)} scroll onCopied={onCopied} />
    ) : (
      <div className="flex items-center gap-3">
        <p
          className={cn(
            "min-w-0 flex-1 text-sm",
            autoReply.state === "attention"
              ? "text-warning"
              : "text-muted-foreground"
          )}
        >
          {stateLine(autoReply)}
        </p>
        {actions}
      </div>
    )
  return (
    <div className="flex items-center gap-3 rounded-xl border border-border px-3.5 py-3">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-sm font-medium">
          <span>Auto-reply</span>
          <AutoReplyHelp connection={connection} />
        </div>
        <p
          className={cn(
            "text-xs",
            autoReply.state === "attention"
              ? "text-warning"
              : "text-muted-foreground"
          )}
        >
          {canTurnOn ? pasteLine(connection) : stateLine(autoReply)}
        </p>
      </div>
      {canTurnOn && (
        <CopyPrompt prompt={promptFor(connection)} onCopied={onCopied} />
      )}
      {actions}
    </div>
  )
}
