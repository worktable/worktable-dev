import { cn } from "@worktable/ui/lib/utils"
import { GuestMarkdown } from "./guest-markdown"
import { ConversationMessage } from "@worktable/ui/components/conversation"
import {
  Bot,
  CalendarDays,
  Clock3,
  Copy,
  Eye,
  FileText,
  TriangleAlert,
  Link2,
  LockKeyhole,
  MessageCircle,
  MonitorSmartphone,
  MoreVertical,
  Pause,
  Pencil,
  Plus,
  Play,
  Send,
  Share2,
  Unlink,
  UserRound,
  UserRoundPlus,
  Users,
  type LucideIcon,
} from "lucide-react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@worktable/ui/components/dropdown-menu"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@worktable/ui/components/select"
import { Disclosure } from "@worktable/ui/components/disclosure"
import { SettingRow } from "@worktable/ui/components/setting-row"
import { useScrollFade } from "@/hooks/use-scroll-fade"
import { createContext, useContext, useState, type ReactNode } from "react"
import { Button } from "@worktable/ui/components/button"
import { Input } from "@worktable/ui/components/input"
import { Checkbox } from "@worktable/ui/components/checkbox"
import { Textarea } from "@worktable/ui/components/textarea"
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogFooter,
} from "@worktable/ui/components/responsive-dialog"
import { toast } from "@worktable/ui/components/sonner"
import type {
  GuestInvitation,
  GuestPanel,
  GuestSettings,
  GuestView,
} from "@worktable/types"
import { PasswordFields } from "../share-password"
import { openSettings } from "@/lib/settings-open"
import type { GuestAction } from "./use-thread-guests"

interface Props {
  panel?: GuestPanel
  failed: boolean
  act: GuestAction
  selection?: string
  close: () => void
}
const Portal = createContext<HTMLElement | null>(null)

function Sheet({
  title,
  close,
  children,
}: {
  title: string
  close: () => void
  children: ReactNode
}) {
  const [container, setContainer] = useState<HTMLElement | null>(null)
  return (
    <ResponsiveDialog
      open
      keyboardFriendly
      onOpenChange={(next) => {
        if (!next) close()
      }}
    >
      <ResponsiveDialogContent
        ref={setContainer}
        className="overflow-clip sm:max-w-md"
        onEscapeKeyDown={(event) => {
          if (container?.querySelector('[data-slot$="-content"][data-open]'))
            event.preventDefault()
        }}
      >
        <ResponsiveDialogHeader className="pb-2">
          <ResponsiveDialogTitle className="truncate pr-7">
            {title}
          </ResponsiveDialogTitle>
        </ResponsiveDialogHeader>
        <Portal.Provider value={container}>{children}</Portal.Provider>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
function Body({ children }: { children: ReactNode }) {
  const ref = useScrollFade()
  return (
    <ResponsiveDialogBody
      ref={ref}
      className="scroll-fade [scrollbar-gutter:auto] space-y-3 py-2 text-sm"
    >
      {children}
    </ResponsiveDialogBody>
  )
}
function Footer({ children }: { children: ReactNode }) {
  return (
    <ResponsiveDialogFooter className="flex-row justify-end pt-3">
      {children}
    </ResponsiveDialogFooter>
  )
}
export default function ShareDialog(props: Props) {
  const [edit, setEdit] = useState<string>()
  const [link, setLink] = useState("")
  const panel = props.panel
  const [preview, setPreview] = useState<GuestView>()
  const [sharing, setSharing] = useState<{
    inv: GuestInvitation
    messages: NonNullable<GuestPanel["candidates"]>
  }>()
  const [chosen, setChosen] = useState(0)
  const post = sharing?.messages[chosen]
  const [revoke, setRevoke] = useState<string>()
  const existing = panel?.invitations.find((i) => i.id === edit)
  const initial = !!props.selection || !panel?.invitations.some((i) => !i.ended)
  const setup = edit !== undefined ? edit !== "list" : initial
  const invite = (url: string) => {
    setLink(new URL(url, window.location.origin).href)
    setEdit("list")
  }
  // Keep draft and preview state above the drawer/dialog breakpoint.
  if (panel && setup && !link && !sharing && !preview)
    return (
      <InviteForm
        key={edit ?? "new"}
        {...props}
        panel={panel}
        existing={existing}
        back={() => (initial && !edit ? props.close() : setEdit("list"))}
        invite={invite}
      />
    )
  return (
    <Sheet
      close={props.close}
      title={
        sharing
          ? "Share a message"
          : preview
            ? "View as guest"
            : link
              ? "Invitation ready"
              : !panel
                ? "Share thread"
                : "Manage access"
      }
    >
      {!panel ? (
        <Body>
          {props.failed ? "Couldn’t load sharing. Try again." : "Loading…"}
        </Body>
      ) : link ? (
        <>
          <Body>
            <p className="text-sm">
              Copy this link before closing. Only the first browser to join can
              use it.
            </p>
            <div className="relative">
              <Input
                className="pr-12"
                aria-label="Guest link"
                readOnly
                value={link}
                onFocus={(e) => e.target.select()}
              />
              <Button
                variant="ghost"
                size="icon"
                aria-label="Copy link"
                title="Copy link"
                className="absolute top-0 right-0"
                onClick={() =>
                  void navigator.clipboard.writeText(link).then(
                    () => toast.success("Link copied"),
                    () => toast.error("Select the link to copy it.")
                  )
                }
              >
                <Copy />
              </Button>
            </div>
          </Body>
          <Footer>
            {typeof navigator.share === "function" && (
              <Button
                variant="outline"
                onClick={() =>
                  void navigator.share({ url: link }).catch(() => {})
                }
              >
                <Share2 />
                Share…
              </Button>
            )}
            <Button onClick={props.close}>Done</Button>
          </Footer>
        </>
      ) : sharing ? (
        <>
          <Body>
            {post ? (
              <>
                <label className="grid gap-2">
                  Message for {sharing.inv.name ?? "this guest"}
                  <select
                    className="well w-full min-w-0 rounded-lg border p-2"
                    value={chosen}
                    onChange={(e) => setChosen(Number(e.target.value))}
                  >
                    {sharing.messages.map((m, i) => (
                      <option key={m.id} value={i}>
                        {m.name} · {m.body.slice(0, 50)}
                      </option>
                    ))}
                  </select>
                </label>
                <section className="space-y-2 rounded-xl card-surface p-3">
                  <strong>{post.name}</strong>
                  <GuestMarkdown body={post.body} />
                  {post.files.map((f) => (
                    <div key={f.id}>{f.name}</div>
                  ))}
                </section>
                <p>The guest will see this message and its files.</p>
              </>
            ) : (
              <p>
                Nothing left to share with {sharing.inv.name ?? "this guest"}.
              </p>
            )}
          </Body>
          <Footer>
            <Button variant="ghost" onClick={() => setSharing(undefined)}>
              Back
            </Button>
            {post && (
              <Button
                onClick={() =>
                  void props
                    .act("publish", sharing.inv, {
                      ids: [post.id],
                      fingerprint: post.version,
                    })
                    .then((r) => {
                      if (r) {
                        setSharing(undefined)
                        toast.success("Message shared")
                      }
                    })
                }
              >
                Share message
              </Button>
            )}
          </Footer>
        </>
      ) : preview ? (
        <>
          <Body>
            <Preview view={preview} />
          </Body>
          <Footer>
            <Button onClick={() => setPreview(undefined)}>Back</Button>
          </Footer>
        </>
      ) : (
        <>
          <Body>
            <div className="divide-y">
              {panel.invitations.map((inv) => (
                <section
                  key={inv.id}
                  className="thread-invitation py-2"
                >
                  <div className="flex items-center gap-3">
                    <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-surface-tint text-muted-foreground">
                      {inv.paused ? (
                        <Pause className="size-4" />
                      ) : inv.name ? (
                        <UserRound className="size-4" />
                      ) : (
                        <Link2 className="size-4" />
                      )}
                    </div>
                    <button
                      disabled={inv.ended}
                      onClick={() => setEdit(inv.id)}
                      aria-label={"Edit " + (inv.name ?? "invitation")}
                      className={cn(
                        "min-w-0 flex-1 rounded-lg py-1 text-left",
                        !inv.ended && "cursor-pointer hover:bg-surface-hover"
                      )}
                    >
                      <span className="flex items-center gap-1.5 font-medium">
                        <span className="truncate">
                          {inv.name ?? "Invitation"}
                        </span>
                        {inv.password && (
                          <LockKeyhole
                            aria-label="Password protected"
                            className="size-3 text-muted-foreground"
                          />
                        )}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {inv.access === "ask"
                          ? "Agents · " + review[inv.review]
                          : access[inv.access]}{" "}
                        ·{" "}
                        {inv.ended
                          ? "Ended"
                          : inv.paused
                            ? "Paused"
                            : inv.waiting
                              ? "Waiting to join"
                              : !inv.name
                                ? "Not claimed"
                                : "Ends " + shortDate(inv.expiresAt)}
                      </span>
                    </button>
                    {!inv.ended && (
                      <GuestMenu
                        inv={inv}
                        act={props.act}
                        edit={() => setEdit(inv.id)}
                        view={setPreview}
                        stop={() => setRevoke(inv.id)}
                        share={(messages) => {
                          setChosen(0)
                          setSharing({ inv, messages })
                        }}
                      />
                    )}
                  </div>
                  {!inv.ended && revoke === inv.id && (
                    <div className="mt-3 flex flex-wrap items-center justify-end gap-2 rounded-xl bg-surface-inset p-3">
                      <p className="w-full wrap-anywhere">
                        {inv.name
                          ? "Stop sharing with " + inv.name + "?"
                          : "Cancel this invitation?"}
                      </p>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => setRevoke(undefined)}
                      >
                        Cancel
                      </Button>
                      <Button
                        size="xs"
                        variant="destructive"
                        onClick={() =>
                          void props.act("revoke", inv).then((r) => {
                            if (r) setRevoke(undefined)
                          })
                        }
                      >
                        Confirm stop
                      </Button>
                    </div>
                  )}
                </section>
              ))}
            </div>
          </Body>
          <Footer>
            <Button onClick={() => setEdit("new")}>
              <UserRoundPlus />
              Invite a guest
            </Button>
          </Footer>
        </>
      )}
    </Sheet>
  )
}
function GuestMenu({
  inv,
  act,
  view,
  edit,
  stop,
  share,
}: {
  inv: GuestInvitation
  act: GuestAction
  view: (preview: GuestView) => void
  edit: () => void
  stop: () => void
  share: (messages: NonNullable<GuestPanel["candidates"]>) => void
}) {
  const container = useContext(Portal)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            aria-label={"More actions for " + (inv.name ?? "invitation")}
          />
        }
      >
        <MoreVertical />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="left"
        align="center"
        className="min-w-56"
        container={container}
      >
        <DropdownMenuItem onClick={edit}>
          <Pencil />
          Edit access
        </DropdownMenuItem>
        {!inv.paused && (
          <>
            <DropdownMenuItem
              onClick={() =>
                void act("view", inv).then((r) => {
                  if (r?.preview) view(r.preview)
                })
              }
            >
              <Eye />
              View as guest
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() =>
                void act("choices", inv).then((r) => {
                  if (r?.candidates) share(r.candidates)
                })
              }
            >
              <Send />
              Share a message
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem
          onClick={() => void act(inv.paused ? "resume" : "pause", inv)}
        >
          {inv.paused ? (
            <>
              <Play />
              Resume
            </>
          ) : (
            <>
              <Pause />
              Pause
            </>
          )}
        </DropdownMenuItem>
        {inv.name && (
          <DropdownMenuItem
            onClick={() =>
              void act("reset", inv).then((r) => {
                if (r)
                  toast.success(
                    "Browser disconnected. Approve the next visit in the thread."
                  )
              })
            }
          >
            <MonitorSmartphone />
            Change browser
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onClick={stop}>
          <Unlink />
          Stop sharing
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
const shortDate = (time: number) =>
  new Date(time).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  })
const access = {
  view: "Can view",
  participate: "Can participate",
}
const review = {
  both: "With review",
  questions: "Questions only",
  off: "Direct",
}
const date = (time: number) =>
  new Date(time - new Date(time).getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10)
const day = 86400000
function InviteForm({
  existing,
  close,
  act,
  panel,
  selection,
  back,
  invite,
}: Props & {
  existing?: GuestInvitation
  panel: GuestPanel
  back: () => void
  invite: (link: string) => void
}) {
  const [history, setHistory] = useState(false)
  const [showNote, setShowNote] = useState(!!selection)
  const [note, setNote] = useState(selection ?? "")
  const [openedAt] = useState(() => Date.now())
  const [options, setOptions] = useState<GuestSettings>(
    existing ?? {
      access: "view",
      review: "both",
      agents: panel.agents.length === 1 ? [panel.agents[0]!.id] : [],
      approveJoin: false,
      expiresAt: openedAt + Math.min(14, panel.maxDays) * day,
    }
  )
  const [password, setPassword] = useState("")
  const [locked, setLocked] = useState(
    panel.requiresPassword || !!existing?.password
  )
  const [preview, setPreview] = useState<GuestPanel>()
  const [busy, setBusy] = useState(false)
  const update = (change: Partial<GuestSettings>) =>
    setOptions({ ...options, ...change })
  const submit = async () => {
    setBusy(true)
    try {
      const { access, review, agents, expiresAt, approveJoin } = options
      const result = await act(
        existing ? "update" : preview ? "create" : "preview",
        existing,
        {
          settings: {
            access,
            review,
            agents: access === "ask" ? agents : [],
            expiresAt,
            approveJoin: approveJoin || access !== "view",
          },
          note,
          history,
          password:
            !existing && !preview
              ? undefined
              : locked
                ? password || undefined
                : null,
          fingerprint: preview?.fingerprint,
        }
      )
      if (existing && result) back()
      else if (result?.link) invite(result.link)
      else setPreview(result)
    } finally {
      setBusy(false)
    }
  }
  if (!panel.available)
    return (
      <Sheet title="Share thread" close={close}>
        <Body>
          Sharing is unavailable. Check your sharing settings or connect
          Worktable Link.
        </Body>
      </Sheet>
    )
  const agentName =
    panel.agents.length === 1 ? panel.agents[0]!.name : "Selected agents"
  const outdated = panel.agents.flatMap((agent) =>
    agent.outdated && options.agents.includes(agent.id) ? agent.name : []
  )
  const invalid =
    (options.access === "ask" && !options.agents.length) ||
    (locked && (!existing?.password || !!password) && password.length < 8) ||
    !Number.isFinite(options.expiresAt)
  return (
    <Sheet
      close={close}
      title={
        preview?.preview
          ? "View as guest"
          : existing
            ? "Guest access"
            : "Share thread"
      }
    >
      <Body key={preview?.preview ? "preview" : "form"}>
        {preview?.preview ? (
          <Preview view={preview.preview} />
        ) : (
          <>
            {existing?.name && (
              <div className="flex items-center gap-2 font-medium wrap-anywhere">
                <UserRound className="size-4 shrink-0" />
                {existing.name}
              </div>
            )}
            <div className="grid gap-2">
              <Choice<"view" | "participate">
                label="Guest access"
                icon={Users}
                options={access}
                value={
                  options.access === "ask" ? "participate" : options.access
                }
                change={(access) => update({ access, review: "both" })}
                disabled={(v) => !panel.participation && v !== "view"}
              />
              {options.access !== "view" &&
                (panel.agents.length > 0 || options.access === "ask") && (
                  <Choice<"none" | GuestSettings["review"]>
                    label="Agent access"
                    icon={Bot}
                    options={{
                      none: "Off",
                      both: review.both,
                      off: review.off,
                      ...(existing?.review === "questions"
                        ? { questions: review.questions }
                        : {}),
                    }}
                    value={options.access === "ask" ? options.review : "none"}
                    change={(mode) =>
                      update(
                        mode === "none"
                          ? { access: "participate", review: "both" }
                          : {
                              access: "ask",
                              review: mode,
                              agents:
                                panel.agents.length === 1
                                  ? [panel.agents[0]!.id]
                                  : options.agents,
                            }
                      )
                    }
                  />
                )}
              {!panel.participation ? (
                <p className="text-xs text-muted-foreground">
                  Enable comments to allow replies.{" "}
                  <Button
                    variant="link"
                    size="xs"
                    onClick={() => openSettings("sharing")}
                  >
                    Sharing settings
                  </Button>
                </p>
              ) : null}
              {options.access === "ask" && (
                <>
                  {panel.agents.length > 1 && (
                    <div className="flex items-start justify-between gap-3 py-1">
                      <RowLabel icon={Bot}>Agents</RowLabel>
                      <div className="grid min-w-0 gap-2">
                        {panel.agents.map((agent) => (
                          <label
                            key={agent.id}
                            className="flex items-center gap-2 wrap-anywhere"
                          >
                            <Checkbox
                              checked={options.agents.includes(agent.id)}
                              onCheckedChange={(yes) =>
                                update({
                                  agents: yes
                                    ? [...options.agents, agent.id]
                                    : options.agents.filter(
                                        (id) => id !== agent.id
                                      ),
                                })
                              }
                            />
                            {agent.name}
                          </label>
                        ))}
                      </div>
                    </div>
                  )}
                  {outdated.length > 0 && (
                    <div className="flex gap-2 rounded-xl bg-surface-inset p-3 text-xs leading-relaxed">
                      <TriangleAlert className="mt-0.5 size-4 shrink-0" />
                      <p>
                        Update the Worktable plugin on {outdated.join(" and ")}.
                        Messages from guests wait until then.
                      </p>
                    </div>
                  )}
                  {options.review === "off" ? (
                    <div className="flex gap-2 rounded-xl bg-surface-inset p-3 text-xs leading-relaxed">
                      <TriangleAlert className="mt-0.5 size-4 shrink-0" />
                      <p>
                        {agentName} can use connected tools and share replies
                        without your approval. Choose Direct only for trusted
                        guests.
                      </p>
                    </div>
                  ) : (
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      {options.review === "both" ? (
                        <>
                          You approve questions for{" "}
                          {panel.agents.length === 1
                            ? agentName
                            : "the selected agents"}{" "}
                          and choose which replies to share.
                        </>
                      ) : (
                        "You approve questions. Replies go straight to the guest."
                      )}
                    </p>
                  )}
                </>
              )}
            </div>
            {!existing && (
              <div className="grid gap-2">
                {showNote ? (
                  <Textarea
                    className="min-h-16 resize-none"
                    aria-label="Opening note"
                    placeholder="Write a note…"
                    autoFocus={!selection}
                    maxLength={12000}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                  />
                ) : (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="-ml-2 w-fit text-muted-foreground"
                    onClick={() => setShowNote(true)}
                  >
                    <Plus />
                    Add a note
                  </Button>
                )}
                {!selection && (
                  <label className="flex items-center gap-2 py-1">
                    <Checkbox checked={history} onCheckedChange={setHistory} />
                    Include earlier messages and files
                  </label>
                )}
                <p className="text-xs text-muted-foreground">
                  The guest sees new messages, except the ones you mark private.
                </p>
              </div>
            )}
            <Disclosure
              variant="row"
              title="Link settings"
              status={
                <span className="flex items-center gap-1.5">
                  {locked && (
                    <LockKeyhole
                      aria-label="Password protected"
                      className="size-3.5"
                    />
                  )}
                  Until {shortDate(options.expiresAt)}
                </span>
              }
              defaultOpen={panel.requiresPassword && !existing?.password}
            >
              <div className="grid gap-3">
                <SettingRow
                  label={<RowLabel icon={CalendarDays}>Access ends</RowLabel>}
                >
                  <Input
                    type="date"
                    className="thread-share-date h-9 w-auto text-sm"
                    value={date(options.expiresAt)}
                    min={date(openedAt)}
                    max={date(
                      (existing?.createdAt ?? openedAt) + panel.maxDays * day
                    )}
                    onChange={(e) => {
                      if (e.target.value)
                        update({
                          expiresAt: Math.min(
                            new Date(e.target.value + "T23:59:59").getTime(),
                            (existing?.createdAt ?? openedAt) +
                              panel.maxDays * day
                          ),
                        })
                    }}
                  />
                </SettingRow>
                <PasswordFields
                  icon={
                    <LockKeyhole className="size-4 text-muted-foreground" />
                  }
                  required={panel.requiresPassword}
                  enabled={locked}
                  hasPassword={!!existing?.password}
                  value={password}
                  disabled={busy}
                  onEnabledChange={(v) => {
                    setLocked(v)
                    setPassword("")
                  }}
                  onValueChange={setPassword}
                />
              </div>
            </Disclosure>
          </>
        )}
      </Body>
      <Footer>
        <Button
          variant="ghost"
          onClick={() => (preview ? setPreview(undefined) : back())}
        >
          {preview ? "Back" : "Cancel"}
        </Button>
        <Button disabled={busy || invalid} onClick={() => void submit()}>
          {existing ? "Save" : preview ? "Create invitation" : "View as guest"}
        </Button>
      </Footer>
    </Sheet>
  )
}
function RowLabel({
  icon: Icon,
  children,
}: {
  icon: LucideIcon
  children: ReactNode
}) {
  return (
    <span className="flex items-center gap-2 font-medium">
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      {children}
    </span>
  )
}
function Choice<T extends string>({
  label,
  icon,
  options,
  value,
  change,
  disabled,
}: {
  label: string
  icon: LucideIcon
  options: Partial<Record<T, string>>
  value: T
  change: (value: T) => void
  disabled?: (value: T) => boolean
}) {
  const container = useContext(Portal)
  return (
    <div className="flex items-center justify-between gap-2">
      <RowLabel icon={icon}>{label}</RowLabel>
      <Select
        value={value}
        onValueChange={(v) => {
          if (v) change(v)
        }}
      >
        <SelectTrigger aria-label={label} className="thread-share-select h-9 w-auto">
          <span className="truncate">{options[value]}</span>
        </SelectTrigger>
        <SelectContent container={container} align="end">
          {(Object.keys(options) as T[]).map((key) => (
            <SelectItem key={key} value={key} disabled={disabled?.(key)}>
              {options[key]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
function Preview({ view }: { view: GuestView }) {
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <h3 className="font-semibold wrap-anywhere">{view.title}</h3>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <RowLabel icon={Users}>
            {view.access === "ask" ? access.participate : access[view.access]}
          </RowLabel>
          <RowLabel icon={Clock3}>Until {shortDate(view.expiresAt)}</RowLabel>
          {view.access === "ask" && (
            <RowLabel icon={Bot}>
              <span className="wrap-anywhere">
                {view.agents.map((a) => a.name).join(", ")} ·{" "}
                {review[view.review]}
              </span>
            </RowLabel>
          )}
        </div>
      </div>
      <div className="space-y-4 rounded-xl card-surface p-4">
        {!view.posts.length && (
          <div className="flex items-center gap-2 text-muted-foreground">
            <MessageCircle className="size-4" />
            No messages shared yet
          </div>
        )}
        {view.posts.map((post) => (
          <ConversationMessage
            key={post.id}
            own={post.kind === "guest"}
            author={post.name}
            avatar={
              post.kind === "agent" ? (
                <Bot className="size-4" />
              ) : (
                <UserRound className="size-4" />
              )
            }
            time={
              <time>
                {new Date(post.at).toLocaleTimeString([], {
                  hour: "numeric",
                  minute: "2-digit",
                })}
              </time>
            }
          >
            <GuestMarkdown body={post.body} />
            {post.files.map((f) => (
              <div
                className="flex items-center gap-2 text-muted-foreground"
                key={f.id}
              >
                <FileText className="size-4 shrink-0" />
                {f.name}
              </div>
            ))}
          </ConversationMessage>
        ))}
      </div>
    </div>
  )
}
