import { createContext, useContext, useMemo, useSyncExternalStore } from "react"
import { Directory, File, Paths } from "expo-file-system"
import { randomUUID } from "expo-crypto"
import type { QueryClient } from "@tanstack/react-query"
import type {
  ThreadMessage,
  ThreadPostResponse,
  ThreadReadResult,
} from "../../../packages/types/src/threads"
import { ThreadFileSchema } from "../../../packages/types/src/thread-files"
import { Outbox, held, type Job, type Sent } from "./outbox"
import {
  docsIn,
  outgoingRequest,
  withReceipt,
  withTokens,
  type Attachment,
  type Draft,
} from "./message"
import { passing, request, RequestError, upload } from "./device"
import { digest } from "./seen"
import { refresh, threadLists, type Workspace } from "./routes"

// Unsent work belongs to the person, not the cache Android may clear.
export const threadsFolder = new Directory(Paths.document, "threads-v1")
const files = new Directory(threadsFolder, "files")

/** Keep our own copy: the picker's can disappear before the message goes. */
export async function keepFile(item: Attachment): Promise<Attachment> {
  const folder = new Directory(files, Date.now() + "-" + randomUUID())
  folder.create({ intermediates: true })
  const copy = new File(
    folder,
    item.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").slice(-100) || "File"
  )
  await new File(item.uri).copy(copy)
  return { ...item, uri: copy.uri }
}
/** What was saved, as it is now. An iPhone app moves to a new folder with every update. */
export function restored(draft: Draft): Draft {
  return withTokens({
    ...draft,
    files: draft.files.map((item) => {
      const [, kept] = item.uri.split("/threads-v1/files/")
      return kept
        ? { ...item, uri: files.uri.replace(/\/?$/, "/") + kept }
        : item
    }),
  })
}
export function dropFiles(items: Attachment[]) {
  for (const item of items)
    try {
      const file = new File(item.uri)
      if (file.exists && item.uri.startsWith(files.uri))
        file.parentDirectory.delete()
    } catch {}
}

/** Remove copies no draft or unsent message uses. */
function tidyFiles() {
  try {
    if (!files.exists) return
    const drafts = new Directory(threadsFolder, "drafts")
    const used = [
      ...threadsFolder.list(),
      ...(drafts.exists ? drafts.list() : []),
    ]
      .flatMap((item) => (item instanceof File ? item.textSync() : []))
      .join()
    for (const folder of files.list())
      if (
        folder instanceof Directory &&
        // One just attached may not be in a saved draft yet.
        Date.now() - parseInt(folder.name) > 3600000 &&
        !used.includes(folder.name)
      )
        folder.delete()
  } catch {}
}

/** Answered, so it stops waiting here before the server's list says so. */
export function forgetPending(client: QueryClient, ...ids: string[]) {
  client.setQueryData<{
    items: { id?: string; messageId?: string }[]
    total: number
  }>(["pending"], (held) => {
    const items = held?.items.filter(
      (item) => !ids.includes(item.id!) && !ids.includes(item.messageId!)
    )
    if (!held || !items || items.length === held.items.length) return held
    const gone = held.items.length - items.length
    return { ...held, items, total: held.total - gone }
  })
}

/** Something in the message keeps it from going, however often it's tried. */
class Unsendable extends Error {}

function explain(error: unknown, job: Job) {
  if (error instanceof Unsendable) return error.message
  if (error instanceof RequestError) {
    if (error.status === 403) return "You can’t post in this thread anymore."
    if (error.status === 404) return "This thread is gone."
    if (error.status === 413) return error.reason || "That file is too large."
    if (error.message === "signIn") return "Sign in again to send this."
  }
  return job.draft.files.length
    ? "Couldn’t send this with its files."
    : "Couldn’t send this message."
}

export function sendingFor(
  origin: string,
  workspace: Workspace,
  scope: string,
  client: QueryClient
) {
  const file = new File(threadsFolder, "outbox-" + digest(scope) + ".json")
  // The row a message was shown in while it was being sent.
  const shown = new Map<string, string>()
  const arrivals = new Set<(sent: Sent) => void>()
  let jobs: Job[] = []
  try {
    if (file.exists)
      jobs = (JSON.parse(file.textSync()) as Job[]).map((job) => ({
        ...job,
        draft: restored(job.draft),
      }))
  } catch {}

  async function answer(job: Job) {
    const path = job.root + "/" + job.thread
    try {
      return await request<ThreadPostResponse>(
        origin,
        path + "/messages/" + job.closes + "/answer",
        "POST",
        { answers: job.answers, idempotencyKey: job.key },
        workspace.contentEpoch
      )
    } catch (error) {
      // Answered or let go somewhere else, so it's closed here too.
      if (!(error instanceof RequestError) || error.code !== "ALREADY_ANSWERED")
        throw error
      forgetPending(client, job.closes!)
      refresh(client, path, "pending", ...threadLists)
      return null
    }
  }
  async function send(job: Job): Promise<ThreadPostResponse | null> {
    if (job.answers) return answer(job)
    async function transfer(again: boolean) {
      for (const [index, item] of job.draft.files.entries()) {
        if (item.file && !again) continue
        const sent = ThreadFileSchema.parse(
          await upload(
            origin,
            job.root + "/uploads?name=" + encodeURIComponent(item.name),
            item.uri,
            workspace.contentEpoch
          )
        )
        const list = job.draft.files.with(index, { ...item, file: sent })
        job = { ...job, draft: { ...job.draft, files: list } }
        outbox.update(job.key, (held) => ({ ...held, draft: job.draft }))
      }
    }
    async function link() {
      for (const doc of docsIn(job.draft)) {
        if (doc.documentId) continue
        try {
          const { documentId } = await request<{ documentId: string }>(
            origin,
            "spaces/" +
              encodeURIComponent(doc.spaceId) +
              "/documents/reference?path=" +
              encodeURIComponent(doc.path),
            "POST",
            {},
            workspace.contentEpoch
          )
          const docs = job.draft.docs.map((item) =>
            item.token === doc.token ? { ...item, documentId } : item
          )
          job = { ...job, draft: { ...job.draft, docs } }
          outbox.update(job.key, (held) => ({ ...held, draft: job.draft }))
        } catch (error) {
          if (
            error instanceof RequestError &&
            [403, 404].includes(error.status ?? 0)
          )
            throw new Unsendable(`“${doc.title}” isn’t there anymore.`)
          throw error
        }
      }
    }
    const post = () =>
      request<ThreadPostResponse>(
        origin,
        job.thread ? job.root + "/" + job.thread + "/messages" : job.root,
        "POST",
        outgoingRequest(job),
        workspace.contentEpoch
      )
    await link()
    await transfer(false)
    let result
    try {
      result = await post()
    } catch (error) {
      // The server keeps an upload for a while, not for good.
      if (
        !(error instanceof RequestError) ||
        error.status !== 400 ||
        !job.draft.files.length
      )
        throw error
      await transfer(true)
      result = await post()
    }
    if (!result?.message?.id) throw Error("No receipt")
    return result
  }

  async function check(job: Job) {
    if (!job.thread) return "go" as const
    const path = job.root + "/" + job.thread
    // Asks who is in the thread without reading, and so marking as seen, any
    // message in it.
    const read = await request<ThreadReadResult>(origin, path + "?before=1")
    if (read.hasGuests || Object.keys(read.thread.guestAudience ?? {}).length)
      return { stop: "Guests can now see this thread. Send this from there." }
    if (!job.after) return "go" as const
    if (
      read.thread.members.length !== 2 ||
      !read.thread.identities.some(
        (item) => item.id === job.responder && item.status === "active"
      )
    )
      return { stop: "The people in this thread changed." }
    const { message } = await request<{ message: ThreadMessage }>(
      origin,
      path + "/messages/" + job.after
    )
    const status = message.responseRequest?.status
    return status === "open"
      ? ("wait" as const)
      : status === "responded"
        ? ("go" as const)
        : { stop: "No reply came to the message before this one." }
  }

  const outbox = new Outbox(
    {
      send,
      check,
      passing: (error) => !(error instanceof Unsendable) && passing(error),
      answered: (error) => error instanceof RequestError,
      explain,
      save(jobs) {
        try {
          if (!threadsFolder.exists)
            threadsFolder.create({ intermediates: true, idempotent: true })
          if (jobs.length) file.writeSync(JSON.stringify(jobs))
          else if (file.exists) file.delete()
        } catch {}
      },
      sent(done) {
        const { job, result } = done
        shown.set(result.message.id, job.key)
        if (job.thread)
          client.setQueryData<ThreadReadResult>(
            [job.root + "/" + job.thread],
            (read) =>
              withReceipt(
                read,
                result,
                job.closes ?? outgoingRequest(job).responseTo
              )
          )
        // The pictures just shown are the ones that were sent.
        for (const { file, uri } of job.draft.files)
          if (file)
            client.setQueryData(
              [job.root + "/" + result.threadId + "/files/" + file.id, "file"],
              uri
            )
        if (job.closes) forgetPending(client, job.closes)
        refresh(client, "pending", ...threadLists)
        arrivals.forEach((listener) => listener(done))
      },
    },
    jobs
  )
  return {
    outbox,
    tidy: tidyFiles,
    /** Keeps a message in its row when the server's copy replaces ours. */
    rowKey: (message: string) => shown.get(message) ?? message,
    arrived(listener: (sent: Sent) => void) {
      arrivals.add(listener)
      return () => {
        arrivals.delete(listener)
      }
    },
  }
}
export type Sending = ReturnType<typeof sendingFor>
export const SendingContext = createContext<Sending | null>(null)
export function useSending() {
  const sending = useContext(SendingContext)
  if (!sending) throw Error("No Worktable is open")
  return sending
}
/** Messages on their way to a thread, oldest first. */
export function useOutgoing(thread: string | undefined) {
  const { outbox } = useSending()
  const jobs = useSyncExternalStore(outbox.subscribe, outbox.snapshot)
  return useMemo(
    () => jobs.filter((job) => (thread ? job.thread === thread : !job.thread)),
    [jobs, thread]
  )
}
export { held, type Job }
