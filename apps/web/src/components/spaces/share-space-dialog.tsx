import { lazy, Suspense, useState } from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import {
  ChevronRight,
  Copy,
  Database,
  FileText,
  Link2,
  MessageCircle,
  MoreVertical,
  Paperclip,
  QrCode,
  Share2,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react"
import type {
  SharedSpaceContents,
  SharedSpaceGuest,
  SpaceSharing,
} from "@worktable/types"
import { Button } from "@worktable/ui/components/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@worktable/ui/components/collapsible"
import { Input } from "@worktable/ui/components/input"
import { Skeleton } from "@worktable/ui/components/skeleton"
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@worktable/ui/components/dropdown-menu"
import {
  Select,
  SelectTrigger,
  SelectContent,
  SelectItem,
} from "@worktable/ui/components/select"
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogBody,
  ResponsiveDialogFooter,
  useResponsiveDialog,
} from "@worktable/ui/components/responsive-dialog"
import { cn } from "@worktable/ui/lib/utils"
import { ThreadParticipantAvatar } from "@/components/identity-icons"
import { InlineError } from "@/components/share-document-action"
import { useScrollFade } from "@/hooks/use-scroll-fade"
import { fetchJSON } from "@/lib/http"
import { queryKeys } from "@/lib/queries"
import { copyShareLink } from "@/lib/share-links"
import { sharingPath, useChangeSharing } from "@/lib/space-sharing"
import { formatDate } from "@/lib/time"

const ShareLinkQr = lazy(() => import("@/components/share-link-qr"))
const note = "text-sm text-muted-foreground"

/** What one press of Create Link shares, by kind. Each opens in place. */
function Contents({ contents }: { contents: SharedSpaceContents }) {
  const titles = (kind: "doc" | "file") =>
    contents.items
      .filter((item) => item.kind === kind)
      .map(({ title }) => title)
  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`
  const docs = titles("doc")
  const files = titles("file")
  const records = contents.collections.reduce((n, { count }) => n + count, 0)
  const kinds = [
    { icon: FileText, label: count(docs.length, "Doc"), names: docs },
    { icon: Paperclip, label: count(files.length, "File"), names: files },
    {
      icon: Database,
      label: count(records, "Record"),
      names: contents.collections.map(({ name }) => name),
    },
    {
      icon: MessageCircle,
      label: count(contents.threads.length, "Thread"),
      names: contents.threads.map(({ title }) => title),
    },
    {
      icon: TriangleAlert,
      label: count(contents.broken.length, "Broken Link"),
      names: contents.broken.map(({ title, target }) => `${title}: ${target}`),
      warns: true,
    },
  ].filter(({ names }) => names.length)
  const also = [
    contents.comments && count(contents.comments, "comment"),
    contents.archived && count(contents.archived, "archived item"),
  ].filter(Boolean)
  if (!kinds.length && !also.length) return null
  return (
    <div>
      {kinds.length > 0 && (
        <ul className="divide-y divide-border/60 rounded-xl card-surface">
          {kinds.map((kind) => (
            <Kind key={kind.label} {...kind} />
          ))}
        </ul>
      )}
      {also.length > 0 && (
        <p className={cn(note, kinds.length > 0 && "mt-2")}>
          {kinds.length > 0 && "Also "}
          {also.join(" and ")}.
        </p>
      )}
    </div>
  )
}

interface KindProps {
  icon: LucideIcon
  label: string
  names: string[]
  warns?: boolean
}

/** One kind of thing in the Space: how many, and which when opened. */
function Kind({ icon: Icon, label, names, warns }: KindProps) {
  const [open, setOpen] = useState(false)
  return (
    <li>
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger className="flex min-h-11 w-full items-center gap-2 rounded-xl press-row px-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset [&[data-panel-open]>svg:last-child]:rotate-90">
          <Icon
            className={cn(
              "size-4 shrink-0",
              warns ? "text-warning" : "text-muted-foreground"
            )}
          />
          <span className="shrink-0 font-medium">{label}</span>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            {!open && names.join(", ")}
          </span>
          <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform" />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <ul className="space-y-1.5 pr-3 pb-3 pl-9 text-muted-foreground">
            {names.map((name, index) => (
              <li key={index} className="wrap-anywhere">
                {name}
              </li>
            ))}
          </ul>
        </CollapsibleContent>
      </Collapsible>
    </li>
  )
}

function GuestLink({
  link,
  name,
  first,
}: {
  link: string | null
  name: string
  /** Nobody has used the link yet. */
  first: boolean
}) {
  const { isMobile } = useResponsiveDialog()
  const [qr, setQr] = useState(false)
  if (!link)
    return (
      <p className={note}>
        The link will appear when Worktable reconnects to Cloud.
      </p>
    )
  // A phone hands the link straight to the app it will be sent in.
  const sends = isMobile && typeof navigator.share === "function"
  const copy = () => copyShareLink(link, name)
  return (
    <div className="space-y-2.5">
      <div className="flex items-center gap-2">
        <Input
          aria-label="Space link"
          readOnly
          value={link}
          onFocus={(e) => e.target.select()}
          className="min-w-0 flex-1"
        />
        {sends ? (
          <Button size="icon" variant="ghost" aria-label="Copy" onClick={copy}>
            <Copy />
          </Button>
        ) : (
          <Button onClick={copy}>
            <Copy />
            Copy
          </Button>
        )}
        <Button
          size="icon"
          variant="ghost"
          aria-label="QR Code"
          title="QR Code"
          aria-expanded={qr}
          onClick={() => setQr(!qr)}
        >
          <QrCode />
        </Button>
      </div>
      {qr && (
        <Suspense fallback={<Skeleton className="size-52" />}>
          <ShareLinkQr url={link} title={name} />
        </Suspense>
      )}
      {sends && (
        <Button
          size="lg"
          className="w-full"
          onClick={() => void navigator.share({ url: link }).catch(() => {})}
        >
          <Share2 />
          Send Link
        </Button>
      )}
      <p className={note}>
        {first
          ? "The first person to join gets in right away. You approve anyone after that."
          : "You approve each person who asks to join."}
      </p>
    </div>
  )
}

function lastVisit(guest: SharedSpaceGuest) {
  const at =
    guest.lastSeenAt && guest.lastSeenAt > guest.since
      ? guest.lastSeenAt
      : guest.since
  const today = new Date(at).toDateString() === new Date().toDateString()
  const joined =
    at === guest.since ||
    new Date(at).toDateString() === new Date(guest.since).toDateString()
  return `${joined ? "Joined" : "Last here"} ${today ? "today" : formatDate(at)}${guest.agent ? ` · ${guest.agent}` : ""}`
}

function Guest({
  guest,
  busy,
  container,
  decide,
  onRemove,
}: {
  guest: SharedSpaceGuest
  busy: boolean
  container: HTMLElement | null
  decide: (status: "joined" | "removed") => void
  onRemove: () => void
}) {
  const waiting = guest.status === "waiting"
  return (
    <li className="flex min-h-12 flex-wrap items-center gap-2.5 py-1.5">
      <ThreadParticipantAvatar
        participant={{
          kind: "human",
          id: `guest:${guest.id}`,
          name: guest.name,
        }}
      />
      <div className="min-w-40 flex-1 wrap-anywhere">
        <p className="font-medium">{guest.name}</p>
        <p className={note}>
          {waiting ? guest.email || "Wants to join" : lastVisit(guest)}
        </p>
      </div>
      {waiting ? (
        <div className="ml-auto flex shrink-0 gap-1">
          <Button size="sm" disabled={busy} onClick={() => decide("joined")}>
            Approve
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => decide("removed")}
          >
            Decline
          </Button>
        </div>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon"
                className="-mr-2 text-muted-foreground"
                aria-label={`Actions for ${guest.name}`}
              />
            }
          >
            <MoreVertical />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" container={container}>
            <DropdownMenuItem variant="destructive" onClick={onRemove}>
              Remove
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </li>
  )
}

/** Which of the owner's agents guests can write to. */
function AnsweringAgent({
  agents,
  answer,
  busy,
  container,
  onChange,
}: {
  agents: SpaceSharing["agents"]
  answer: string
  busy: boolean
  container: HTMLElement | null
  onChange: (id: string) => void
}) {
  if (!agents.length && !answer) return null
  return (
    <div>
      <div className="flex items-center justify-between gap-4">
        <span className="shrink-0 font-medium">Your Agent</span>
        <Select
          value={answer || "none"}
          disabled={busy}
          onValueChange={(value) =>
            onChange(value === "none" ? "" : (value ?? ""))
          }
        >
          <SelectTrigger
            className="h-10 w-auto min-w-0"
            aria-label="Your Agent"
          >
            <span className="truncate">
              {answer
                ? (agents.find((agent) => agent.id === answer)?.name ??
                  "Unavailable")
                : "None"}
            </span>
          </SelectTrigger>
          <SelectContent container={container} align="end">
            <SelectItem value="none">None</SelectItem>
            {agents.map((agent) => (
              <SelectItem key={agent.id} value={agent.id}>
                {agent.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <p className={cn(note, "mt-1")}>
        {answer
          ? "Answers guests. Their messages can start it on your device."
          : "Guests can’t message any of your agents."}
      </p>
    </div>
  )
}

export default function ShareSpaceDialog({
  spaceId,
  name,
  close,
}: {
  spaceId: string
  name: string
  close: () => void
}) {
  const changeSharing = useChangeSharing(spaceId)
  const queryKey = queryKeys.spaceSharing(spaceId)
  const path = sharingPath(spaceId)
  const sharing = useQuery({
    queryKey,
    queryFn: () => fetchJSON<SpaceSharing>(path),
    gcTime: 0,
  })
  const data = sharing.data
  const share = data?.share
  const contents = useQuery({
    queryKey: [...queryKey, "contents"],
    queryFn: () => fetchJSON<SharedSpaceContents>(path + "/contents"),
    gcTime: 0,
    // Read before sharing; once shared, the Space itself shows it.
    enabled: !share,
  })
  const [owner, setOwner] = useState("")
  const [chosen, setChosen] = useState<string>()
  const [view, setView] = useState<"main" | "stop" | SharedSpaceGuest>("main")
  const [container, setContainer] = useState<HTMLElement | null>(null)
  const fade = useScrollFade<HTMLDivElement>()
  const change = useMutation({
    mutationFn: changeSharing,
    onSuccess: (_, input) => {
      if (input.action === "stop") close()
      else setView("main")
    },
  })
  const busy = change.isPending
  const answer = share
    ? (share.answers ?? "")
    : (chosen ?? data?.agents.find((agent) => agent.alwaysOn)?.id ?? "")
  const decide = (guest: SharedSpaceGuest, status: "joined" | "removed") =>
    change.mutate({ action: "guest", guestId: guest.id, status })
  const removing = typeof view === "object" ? view : null
  const title = removing
    ? `Remove ${removing.name}?`
    : view === "stop"
      ? `Stop sharing ${name}?`
      : `Share ${name}`
  return (
    <ResponsiveDialog
      open
      keyboardFriendly
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <ResponsiveDialogContent
        ref={setContainer}
        className="overflow-clip sm:max-w-md"
        onEscapeKeyDown={(e) => {
          if (container?.querySelector('[data-slot$="-content"][data-open]'))
            e.preventDefault()
        }}
      >
        <ResponsiveDialogHeader className="pb-3">
          <ResponsiveDialogTitle className="line-clamp-3 pr-7 wrap-anywhere">
            {title}
          </ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            {removing
              ? "They lose access right away and can’t rejoin with this link."
              : view === "stop"
                ? "Everyone loses access right away. Guests keep only what they saved elsewhere."
                : "Guests and their agents can see and change everything in this Space."}
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <ResponsiveDialogBody
          key={title}
          ref={fade}
          className="scroll-fade [scrollbar-gutter:auto] py-1 text-sm"
        >
          {view !== "main" ? null : !data || (!share && contents.isPending) ? (
            sharing.isError ? (
              <InlineError>Couldn’t load sharing. Try again.</InlineError>
            ) : (
              <Skeleton className="h-40 rounded-xl" />
            )
          ) : (
            <div className="space-y-5">
              {share ? (
                <>
                  <GuestLink
                    link={share.link}
                    name={name}
                    first={share.guests.length === 0}
                  />
                  {share.guests.length > 0 && (
                    <section>
                      <h3 className="mb-1 font-medium">Guests</h3>
                      <ul className="divide-y divide-border/60">
                        {share.guests.map((guest) => (
                          <Guest
                            key={guest.id}
                            guest={guest}
                            busy={busy}
                            container={container}
                            decide={(status) => decide(guest, status)}
                            onRemove={() => setView(guest)}
                          />
                        ))}
                      </ul>
                    </section>
                  )}
                </>
              ) : (
                contents.data && <Contents contents={contents.data} />
              )}
              <AnsweringAgent
                agents={data.agents}
                answer={answer}
                busy={busy}
                container={container}
                onChange={(id) => {
                  if (share)
                    change.mutate({ action: "update", answers: id || null })
                  else setChosen(id)
                }}
              />
              {!share && data.ownerName === null && (
                <label className="flex items-center justify-between gap-4">
                  <span className="shrink-0 font-medium">Your Name</span>
                  <Input
                    className="w-1/2"
                    autoComplete="name"
                    maxLength={100}
                    value={owner}
                    onChange={(e) => setOwner(e.target.value)}
                  />
                </label>
              )}
            </div>
          )}
          {contents.isError && (
            <InlineError>
              Couldn’t load what’s in this Space.{" "}
              <button
                className="underline"
                onClick={() => void contents.refetch()}
              >
                Try Again
              </button>
            </InlineError>
          )}
          {change.error && <InlineError>{change.error.message}</InlineError>}
        </ResponsiveDialogBody>
        <ResponsiveDialogFooter className="flex-row justify-end pt-3">
          {view !== "main" ? (
            <>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => {
                  change.reset()
                  setView("main")
                }}
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                disabled={busy}
                onClick={() =>
                  removing
                    ? decide(removing, "removed")
                    : change.mutate({ action: "stop" })
                }
              >
                {removing ? "Remove" : "Stop Sharing"}
              </Button>
            </>
          ) : share ? (
            <Button
              variant="ghost"
              className="-mr-3 px-3 text-destructive"
              disabled={busy}
              onClick={() => setView("stop")}
            >
              Stop Sharing
            </Button>
          ) : (
            data && (
              <Button
                disabled={
                  busy ||
                  !contents.data ||
                  (data.ownerName === null && !owner.trim())
                }
                onClick={() =>
                  change.mutate({
                    action: "create",
                    answers: answer || null,
                    ...(data.ownerName === null ? { name: owner.trim() } : {}),
                  })
                }
              >
                <Link2 />
                Create Link
              </Button>
            )
          )}
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
