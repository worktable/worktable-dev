import { useState } from "react"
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
  return (
    <ResponsiveDialog
      open
      onOpenChange={(next) => {
        if (!next) props.close()
      }}
    >
      <ResponsiveDialogContent className="sm:max-w-lg">
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>
            {sharing
              ? "Share a message"
              : preview
                ? "View as guest"
                : link
                  ? "Invitation ready"
                  : existing
                    ? "Guest access"
                    : setup
                      ? "Share thread"
                      : "Manage access"}
          </ResponsiveDialogTitle>
        </ResponsiveDialogHeader>
        {!panel ? (
          <ResponsiveDialogBody>
            {props.failed ? "Couldn’t load sharing. Try again." : "Loading…"}
          </ResponsiveDialogBody>
        ) : link ? (
          <>
            <ResponsiveDialogBody className="space-y-3">
              <p className="text-sm">
                Send this link to one person. Once they join, only their browser
                can use it. Copy the link before closing.
              </p>
              <Input
                aria-label="Guest link"
                readOnly
                value={link}
                onFocus={(e) => e.target.select()}
              />
            </ResponsiveDialogBody>
            <ResponsiveDialogFooter>
              {typeof navigator.share === "function" && (
                <Button
                  variant="outline"
                  onClick={() =>
                    void navigator.share({ url: link }).catch(() => {})
                  }
                >
                  Share…
                </Button>
              )}
              <Button
                onClick={() =>
                  void navigator.clipboard.writeText(link).then(
                    () => toast.success("Link copied"),
                    () => toast.error("Select the link to copy it.")
                  )
                }
              >
                Copy link
              </Button>
              <Button variant="ghost" onClick={props.close}>
                Done
              </Button>
            </ResponsiveDialogFooter>
          </>
        ) : sharing ? (
          <>
            <ResponsiveDialogBody className="space-y-3 text-sm">
              {post ? (
                <>
                  <label className="grid gap-2">
                    Message for {sharing.inv.name ?? "this guest"}
                    <select
                      className="w-full min-w-0 rounded-lg border bg-background p-2"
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
                  <section className="space-y-2 rounded-xl border p-3">
                    <strong>{post.name}</strong>
                    <p className="wrap-anywhere whitespace-pre-wrap">
                      {post.body}
                    </p>
                    {post.files.map((f) => (
                      <div key={f.id}>{f.name}</div>
                    ))}
                  </section>
                  <p>The guest will see this message and its files.</p>
                </>
              ) : (
                <p>No new messages to share since this invitation started.</p>
              )}
            </ResponsiveDialogBody>
            <ResponsiveDialogFooter>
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
            </ResponsiveDialogFooter>
          </>
        ) : preview ? (
          <>
            <ResponsiveDialogBody>
              <Preview view={preview} />
            </ResponsiveDialogBody>
            <ResponsiveDialogFooter>
              <Button onClick={() => setPreview(undefined)}>Back</Button>
            </ResponsiveDialogFooter>
          </>
        ) : setup ? (
          <InviteForm
            key={edit ?? "new"}
            {...props}
            panel={panel}
            existing={existing}
            back={() => (initial && !edit ? props.close() : setEdit("list"))}
            invite={invite}
          />
        ) : (
          <>
            <ResponsiveDialogBody className="space-y-4">
              {panel.invitations.map((inv) => (
                <section key={inv.id} className="space-y-2 border-b pb-3">
                  <div className="font-medium">
                    {inv.name ?? "Invitation"} ·{" "}
                    {inv.ended
                      ? "Ended"
                      : inv.paused
                        ? "Paused"
                        : inv.waiting
                          ? "Waiting to join"
                          : inv.name
                            ? "Guest"
                            : "Not claimed"}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {access[inv.access]} · Ends{" "}
                    {new Date(inv.expiresAt).toLocaleDateString()}
                  </div>
                  {!inv.ended && (
                    <div className="flex flex-wrap gap-1">
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => setEdit(inv.id)}
                      >
                        Edit
                      </Button>
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() =>
                          void props.act(inv.paused ? "resume" : "pause", inv)
                        }
                      >
                        {inv.paused ? "Resume" : "Pause"}
                      </Button>
                      {!inv.paused && (
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() =>
                            void props
                              .act("view", inv)
                              .then((r) => setPreview(r?.preview))
                          }
                        >
                          View as guest
                        </Button>
                      )}
                      {!inv.paused && (
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() =>
                            void props.act("choices", inv).then((r) => {
                              if (r?.candidates) {
                                setChosen(0)
                                setSharing({ inv, messages: r.candidates })
                              }
                            })
                          }
                        >
                          Share a message
                        </Button>
                      )}
                      {inv.name && (
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() =>
                            void props.act("reset", inv).then((result) => {
                              if (result)
                                toast.success(
                                  "Previous browser disconnected. Approve the next join in the thread."
                                )
                            })
                          }
                        >
                          Change browser
                        </Button>
                      )}
                      <Button
                        variant="destructive"
                        size="xs"
                        onClick={() =>
                          revoke === inv.id
                            ? void props.act("revoke", inv)
                            : setRevoke(inv.id)
                        }
                      >
                        {revoke === inv.id ? "Confirm stop" : "Stop sharing"}
                      </Button>
                    </div>
                  )}
                </section>
              ))}
            </ResponsiveDialogBody>
            <ResponsiveDialogFooter>
              <Button onClick={() => setEdit("new")}>Invite a guest</Button>
            </ResponsiveDialogFooter>
          </>
        )}
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
const access = {
  view: "Can view",
  participate: "Can participate",
  ask: "Can ask agents",
}
const review = {
  both: "Questions & replies",
  questions: "Questions only",
  off: "Off",
}
const date = (time: number) =>
  new Date(time - new Date(time).getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10)
const day = 86400000
function InviteForm({
  existing,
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
  const [start, setStart] = useState(selection ? "selection" : "here")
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
            approveJoin,
          },
          note,
          history: start === "history",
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
      <ResponsiveDialogBody>
        Sharing is unavailable. Check your sharing settings or connect Worktable
        Link.
      </ResponsiveDialogBody>
    )
  const invalid =
    (options.access === "ask" && !options.agents.length) ||
    (locked && (!existing?.password || !!password) && password.length < 8) ||
    !Number.isFinite(options.expiresAt)
  return (
    <>
      <ResponsiveDialogBody className="space-y-4 text-sm">
        {preview?.preview ? (
          <Preview view={preview.preview} />
        ) : (
          <>
            {!existing && (
              <>
                <Choice
                  label="Start with"
                  value={start}
                  options={{
                    here: "From here",
                    ...(selection ? { selection: "Selection" } : {}),
                    history: "Entire conversation",
                  }}
                  change={(v) => {
                    setStart(v)
                    setNote(v === "selection" ? (selection ?? "") : "")
                  }}
                />
                {start === "history" && (
                  <p>
                    Review the full history and files before inviting someone.
                    Earlier guest exchanges stay private.
                  </p>
                )}
                <label className="grid gap-2">
                  Opening note
                  <Textarea
                    placeholder="Introduce the conversation (optional)"
                    maxLength={12000}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                  />
                </label>
              </>
            )}
            <Choice
              label="Guest access"
              options={access}
              value={options.access}
              change={(value) => update({ access: value })}
              disabled={(value) =>
                (!panel.participation && value !== "view") ||
                (value === "ask" && !panel.agents.length)
              }
            />
            {!panel.participation ? (
              <p>
                Participation requires comments.{" "}
                <Button
                  variant="link"
                  size="xs"
                  onClick={() => openSettings("sharing")}
                >
                  Sharing settings
                </Button>
              </p>
            ) : options.access === "participate" ? (
              <p>Messages and attachments stay between you and this guest.</p>
            ) : null}
            {options.access === "ask" && (
              <>
                <div className="space-y-2">
                  {panel.agents.map((agent) => (
                    <label className="flex items-center gap-2" key={agent.id}>
                      <Checkbox
                        checked={options.agents.includes(agent.id)}
                        onCheckedChange={(yes) =>
                          update({
                            agents: yes
                              ? [...options.agents, agent.id]
                              : options.agents.filter((id) => id !== agent.id),
                          })
                        }
                      />
                      {agent.name}
                    </label>
                  ))}
                </div>
                <Choice
                  label="Review"
                  value={options.review}
                  options={review}
                  change={(v) => update({ review: v })}
                />
                <div className="space-y-2 rounded-xl bg-muted p-3 text-sm">
                  <p>
                    {options.review === "both"
                      ? "You decide which questions reach agents and which replies reach the guest."
                      : options.review === "questions"
                        ? "You approve questions. Replies and their files go straight to the guest."
                        : "Guests can direct these agents without your approval. Replies and files appear automatically."}
                  </p>
                  <p>
                    Agents can use their existing tools and accounts. Reviewing
                    a reply can’t undo an action. Sent questions enter ordinary
                    thread history.
                  </p>
                </div>
              </>
            )}
            <label className="flex items-center gap-2">
              <Checkbox
                checked={options.approveJoin}
                onCheckedChange={(v) => update({ approveJoin: v })}
              />
              Approve the first join
            </label>
            <label className="flex items-center justify-between gap-2">
              Access ends
              <Input
                className="w-auto"
                type="date"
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
            </label>
            <PasswordFields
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
            <p className="text-xs text-muted-foreground">
              Each guest chooses a name. Worktable doesn’t verify their
              identity.
            </p>
          </>
        )}
      </ResponsiveDialogBody>
      <ResponsiveDialogFooter>
        <Button
          variant="ghost"
          onClick={() => (preview ? setPreview(undefined) : back())}
        >
          {preview ? "Back" : "Cancel"}
        </Button>
        <Button disabled={busy || invalid} onClick={() => void submit()}>
          {existing ? "Save" : preview ? "Create invitation" : "View as guest"}
        </Button>
      </ResponsiveDialogFooter>
    </>
  )
}
function Choice<T extends string>({
  label,
  options,
  value,
  change,
  disabled,
}: {
  label: string
  options: Partial<Record<T, string>>
  value: T
  change: (value: T) => void
  disabled?: (v: T) => boolean
}) {
  return (
    <fieldset className="space-y-2">
      <legend className="font-medium">{label}</legend>
      <div className="flex flex-wrap gap-1">
        {(Object.keys(options) as T[]).map((key) => (
          <Button
            key={key}
            size="sm"
            disabled={disabled?.(key)}
            variant={key === value ? "default" : "outline"}
            aria-pressed={key === value}
            onClick={() => change(key)}
          >
            {options[key]}
          </Button>
        ))}
      </div>
    </fieldset>
  )
}
function Preview({ view }: { view: GuestView }) {
  return (
    <div className="space-y-3 text-sm">
      <p className="text-muted-foreground">
        Your regular thread stays private. Guests see only this history,
        messages you send to them and agent replies you allow.
      </p>
      <div className="space-y-3 rounded-xl border p-4">
        <h3 className="font-semibold">{view.title}</h3>
        <p>
          With {view.reviewer} · {access[view.access]} · Until{" "}
          {new Date(view.expiresAt).toLocaleDateString()}
        </p>
        {view.access === "ask" && (
          <p>
            {view.agents.map((a) => a.name).join(", ")} · Review{" "}
            {review[view.review].toLowerCase()}
          </p>
        )}
        {!view.posts.length && <p>No earlier messages.</p>}
        {view.posts.map((post) => (
          <section key={post.id}>
            <strong>{post.name}</strong>
            <p className="wrap-anywhere whitespace-pre-wrap">{post.body}</p>
            {post.files.map((f) => (
              <div key={f.id}>{f.name}</div>
            ))}
          </section>
        ))}
      </div>
    </div>
  )
}
