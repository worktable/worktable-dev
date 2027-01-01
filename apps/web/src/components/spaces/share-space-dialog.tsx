import { lazy, Suspense, useState } from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import {
  Bot,
  ChevronRight,
  Copy,
  Eye,
  Link2,
  MoreVertical,
  QrCode,
  UserRound,
} from "lucide-react"
import type {
  SharedSpaceContents,
  SharedSpaceGuest,
  SpaceSharing,
} from "@worktable/types"
import { Button } from "@worktable/ui/components/button"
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
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogBody,
  ResponsiveDialogFooter,
} from "@worktable/ui/components/responsive-dialog"
import { ThreadParticipantAvatar } from "@/components/identity-icons"
import { InlineError } from "@/components/share-document-action"
import { useScrollFade } from "@/hooks/use-scroll-fade"
import { fetchJSON } from "@/lib/http"
import { queryKeys } from "@/lib/queries"
import { copyShareLink } from "@/lib/share-links"
import { sharingPath, useChangeSharing } from "@/lib/space-sharing"
import { formatDate } from "@/lib/time"

const ShareLinkQr = lazy(() => import("@/components/share-link-qr"))
const row =
  "flex min-h-14 items-center gap-2.5 py-2 text-sm font-medium [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground"
const note = "text-sm font-normal text-muted-foreground"

function counts(contents: SharedSpaceContents) {
  const docs = contents.items.filter((item) => item.kind === "doc").length
  const files = contents.items.length - docs
  const records = contents.collections.reduce(
    (n, collection) => n + collection.count,
    0
  )
  const count = (n: number, label: string) =>
    n ? `${n}\u00a0${label}${n === 1 ? "" : "s"}` : ""
  return (
    [
      count(docs, "Doc"),
      count(files, "file"),
      count(records, "Record"),
      count(contents.threads.length, "thread"),
      count(contents.comments, "comment"),
      contents.archived && `${contents.archived} archived`,
    ]
      .filter(Boolean)
      .join(", ") || "Empty"
  )
}

function Contents({
  contents,
  spaceId,
  close,
}: {
  contents: SharedSpaceContents
  spaceId: string
  close: () => void
}) {
  const groups = [
    {
      label: "Broken Links",
      items: contents.broken.map(({ path, title, target }) => ({
        path,
        title,
        detail: target,
      })),
      to: "/spaces/$spaceId/documents/$",
    },
    ...(["doc", "file"] as const).map((kind) => ({
      label: kind === "doc" ? "Docs" : "Files",
      items: contents.items
        .filter((item) => item.kind === kind)
        .map(({ path, title }) => ({
          path,
          title,
          detail: path.includes("/") ? path : undefined,
        })),
      to: "/spaces/$spaceId/documents/$" as const,
    })),
    {
      label: "Records",
      items: contents.collections.map(({ id, name, count }) => ({
        path: id,
        title: name,
        detail: String(count),
      })),
      to: "/spaces/$spaceId/records/$",
    },
    {
      label: "Threads",
      items: contents.threads.map(({ id, title }) => ({
        path: id,
        title,
        detail: undefined,
      })),
      to: "/spaces/$spaceId/threads/$",
    },
  ] as const
  return (
    <>
      {groups.map(
        ({ label, items, to }) =>
          items.length > 0 && (
            <section key={label}>
              <h3
                className={
                  label === "Broken Links"
                    ? "font-semibold text-warning"
                    : "font-semibold"
                }
              >
                {label}
              </h3>
              {items.map(({ path, title, detail }, index) => (
                <Link
                  key={index}
                  to={to}
                  params={{ spaceId, _splat: path }}
                  onClick={close}
                  className="-mx-1 flex min-h-10 items-center gap-3 rounded-lg press-row px-1 py-1"
                >
                  <span className="min-w-0 flex-1 wrap-anywhere">{title}</span>
                  {detail && (
                    <span className="max-w-1/2 text-right text-xs wrap-anywhere text-muted-foreground">
                      {detail}
                    </span>
                  )}
                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                </Link>
              ))}
            </section>
          )
      )}
      {contents.comments > 0 && (
        <div className="flex justify-between">
          <span>Comments</span>
          {contents.comments}
        </div>
      )}
      {contents.archived > 0 && (
        <div className="flex justify-between">
          <span>Archived</span>
          {contents.archived}
        </div>
      )}
    </>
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
  const [qr, setQr] = useState(false)
  return (
    <div className="space-y-2 py-3">
      <div className="flex items-center gap-2.5 font-medium">
        <Link2 className="size-4 text-muted-foreground" />
        Link
      </div>
      {link ? (
        <>
          <div className="flex items-center gap-2">
            <Input
              aria-label="Space link"
              readOnly
              value={link}
              onFocus={(e) => e.target.select()}
              className="min-w-0 flex-1"
            />
            <Button onClick={() => copyShareLink(link, name)}>
              <Copy />
              Copy
            </Button>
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
          <p className={note}>
            {first
              ? "The first person gets in. You approve the rest."
              : "You approve who joins."}
          </p>
          {qr && (
            <Suspense fallback={<Skeleton className="size-52" />}>
              <ShareLinkQr url={link} title={name} />
            </Suspense>
          )}
        </>
      ) : (
        <p className={note}>
          The link will appear when Worktable reconnects to Cloud.
        </p>
      )}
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
  return `${joined ? "Joined" : "Last here"} ${today ? "today" : formatDate(at)}${guest.agent ? ", with " + guest.agent : ""}`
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
  const contents = useQuery({
    queryKey: [...queryKey, "contents"],
    queryFn: () => fetchJSON<SharedSpaceContents>(path + "/contents"),
    gcTime: 0,
  })
  const [owner, setOwner] = useState("")
  const [chosen, setChosen] = useState<string>()
  const [view, setView] = useState<
    "main" | "contents" | "stop" | SharedSpaceGuest
  >("main")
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
  const data = sharing.data
  const share = data?.share
  const answer = share
    ? (share.answers ?? "")
    : (chosen ?? data?.agents.find((agent) => agent.alwaysOn)?.id ?? "")
  const see = (
    <button
      className={row + " w-full press-row text-left"}
      disabled={!contents.data}
      onClick={() => setView("contents")}
    >
      <Eye /> <span className="shrink-0">Guests See</span>
      <span className="ml-auto text-right font-normal text-balance text-muted-foreground">
        {contents.data
          ? counts(contents.data)
          : contents.isError
            ? "Unavailable"
            : "…"}
      </span>
      <ChevronRight />
    </button>
  )
  const decide = (guest: SharedSpaceGuest, status: "joined" | "removed") =>
    change.mutate({ action: "guest", guestId: guest.id, status })
  const back = () => {
    change.reset()
    setView("main")
  }
  const removing = typeof view === "object" ? view : null
  const title = removing
    ? `Remove ${removing.name}?`
    : view === "stop"
      ? `Stop sharing ${name}?`
      : view === "contents"
        ? "Guests See"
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
        <ResponsiveDialogHeader className="pb-2">
          <ResponsiveDialogTitle className="line-clamp-3 pr-7 wrap-anywhere">
            {title}
          </ResponsiveDialogTitle>
        </ResponsiveDialogHeader>
        <ResponsiveDialogBody
          key={title}
          ref={fade}
          className="scroll-fade [scrollbar-gutter:auto] py-2 text-sm"
        >
          {removing ? (
            <p>
              They’ll lose access to this Space right away and can’t rejoin with
              this link.
            </p>
          ) : view === "stop" ? (
            <p>
              Everyone loses access right away. Guests keep only what they saved
              elsewhere.
            </p>
          ) : view === "contents" && contents.data ? (
            <Contents
              contents={contents.data}
              spaceId={spaceId}
              close={close}
            />
          ) : !data ? (
            sharing.isError ? (
              <InlineError>Couldn’t load sharing. Try again.</InlineError>
            ) : (
              <Skeleton className="h-32" />
            )
          ) : (
            <div className="divide-y divide-border/60">
              {share ? (
                <>
                  {share.guests.map((guest) => (
                    <div className={row} key={guest.id}>
                      <ThreadParticipantAvatar
                        participant={{
                          kind: "human",
                          id: `guest:${guest.id}`,
                          name: guest.name,
                        }}
                      />
                      <div className="min-w-0 flex-1 wrap-anywhere">
                        {guest.name}
                        <p className={note}>
                          {guest.status === "waiting"
                            ? guest.email || "Waiting"
                            : lastVisit(guest)}
                        </p>
                      </div>
                      {guest.status === "waiting" ? (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() => decide(guest, "joined")}
                          >
                            Let In
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy}
                            onClick={() => decide(guest, "removed")}
                          >
                            Decline
                          </Button>
                        </>
                      ) : (
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            render={
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label={`Actions for ${guest.name}`}
                              />
                            }
                          >
                            <MoreVertical />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent
                            align="end"
                            container={container}
                          >
                            <DropdownMenuItem
                              variant="destructive"
                              onClick={() => setView(guest)}
                            >
                              Remove
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                    </div>
                  ))}
                  <GuestLink
                    link={share.link}
                    name={name}
                    first={share.guests.length === 0}
                  />
                </>
              ) : (
                see
              )}
              <div className={answer ? "pb-2" : undefined}>
                <div className={row}>
                  <Bot />
                  Answers Guests
                  <Select
                    value={answer || "none"}
                    disabled={busy}
                    onValueChange={(value) => {
                      const id = value === "none" ? "" : (value ?? "")
                      if (share)
                        change.mutate({ action: "update", answers: id || null })
                      else setChosen(id)
                    }}
                  >
                    <SelectTrigger
                      className="ml-auto h-10 w-auto max-w-1/2"
                      aria-label="Answers Guests"
                    >
                      <span className="truncate">
                        {answer
                          ? (data.agents.find((a) => a.id === answer)?.name ??
                            "Unavailable")
                          : "None"}
                      </span>
                    </SelectTrigger>
                    <SelectContent container={container} align="end">
                      <SelectItem value="none">None</SelectItem>
                      {data.agents.map((agent) => (
                        <SelectItem key={agent.id} value={agent.id}>
                          {agent.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {answer && (
                  <p className={note + " text-balance"}>
                    Guest messages can start this agent on your device.
                  </p>
                )}
              </div>
              {share
                ? see
                : data.ownerName === null && (
                    <label className={row}>
                      <UserRound />
                      Your Name
                      <Input
                        className="ml-auto w-1/2"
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
              Couldn’t load what guests see.{" "}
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
          {removing || view === "stop" ? (
            <>
              <Button variant="outline" disabled={busy} onClick={back}>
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
          ) : view === "contents" ? (
            <Button variant="outline" onClick={back}>
              Back
            </Button>
          ) : share ? (
            <Button
              variant="ghost"
              className="text-destructive"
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
