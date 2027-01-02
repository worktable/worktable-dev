import { useEffect, useMemo, useSyncExternalStore } from "react"
import { AppState } from "react-native"
import { Directory, File, Paths } from "expo-file-system"
import { digestStringAsync, CryptoDigestAlgorithm } from "expo-crypto"
import { useQueryClient, type QueryClient } from "@tanstack/react-query"
import type { DraftComment } from "../../../packages/types/src/thread-compose"
import { type Draft, empty } from "./message"
import { useSession } from "./session"
import { keepFile, restored, threadsFolder, useSending } from "./sending"
import { photoUri, savedOrigin } from "./device"
import type { Note } from "./model"

// The same store follows a request across navigation, including a lost acknowledgement.
const stores = new WeakMap<
  QueryClient,
  Map<string, ReturnType<typeof draftStore>>
>()
function draftStore(key: string) {
  const listeners = new Set<() => void>()
  const dir = new Directory(threadsFolder, "drafts")
  // Up to 0.6 drafts were in the cache, which Android may clear.
  const old = new Directory(Paths.cache, "composer-v2")
  let file: File | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let state = { draft: empty(), loading: true, busy: false, error: "" }
  function set(patch: Partial<typeof state>) {
    state = { ...state, ...patch }
    listeners.forEach((fn) => fn())
  }
  function persist() {
    clearTimeout(timer)
    if (!file || state.loading || !savedOrigin()) return
    const d = state.draft
    try {
      if (
        !d.text &&
        !d.files.length &&
        !d.comments.length &&
        !d.reply &&
        !d.ask
      ) {
        if (file.exists) file.delete()
        return
      }
      if (!dir.exists) dir.create({ intermediates: true, idempotent: true })
      file.writeSync(JSON.stringify(d))
    } catch {
      set({ error: "Couldn’t save this draft on your phone." })
    }
  }
  void digestStringAsync(CryptoDigestAlgorithm.SHA256, key)
    .then((hash) => {
      file = new File(dir, hash + ".json")
      const earlier = new File(old, hash + ".json")
      const saved = file.exists ? file : earlier.exists ? earlier : undefined
      // Something was put here before the saved one could be read.
      if (!state.loading) return persist()
      const typed = state.draft.text
      if (saved) {
        const d = JSON.parse(saved.textSync()) as Draft
        if (
          typeof d.text !== "string" ||
          !Array.isArray(d.files) ||
          !Array.isArray(d.docs) ||
          !Array.isArray(d.comments)
        )
          throw Error()
        // 0.6 kept queued follow-ups here. Their text comes back to the draft.
        const {
          waiting,
          submission: _,
          ...draft
        } = d as Draft & {
          waiting?: { text: string }[]
          submission?: unknown
        }
        draft.text = [
          draft.text,
          ...(waiting ?? []).map((w) => w.text),
          // Before this was read.
          typed,
        ]
          .filter(Boolean)
          .join("\n\n")
        set({ draft: restored(draft), loading: false })
        if (earlier.exists) {
          persist()
          earlier.delete()
        }
      }
      set({ loading: false })
      if (typed) persist()
    })
    .catch(() => set({ loading: false, error: "Couldn’t restore this draft." }))
  function change(patch: Partial<Draft>) {
    set({ draft: { ...state.draft, ...patch }, error: "" })
    clearTimeout(timer)
    timer = setTimeout(persist, 350)
  }
  return {
    snapshot: () => state,
    subscribe: (fn: () => void) => {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    change,
    set,
    persist,
  }
}
function storeFor(cache: QueryClient, key: string) {
  const map =
    stores.get(cache) ?? new Map<string, ReturnType<typeof draftStore>>()
  stores.set(cache, map)
  if (!map.has(key)) map.set(key, draftStore(key))
  return map.get(key)!
}
function draftKey({ origin, workspace }: ReturnType<typeof useSession>) {
  return (path: string) =>
    JSON.stringify([
      origin,
      workspace.id,
      workspace.person?.id,
      workspace.contentEpoch,
      path,
    ])
}
/** The thread someone starts next, wherever it goes and whoever it's for. */
export const nextThreadDraft = "threads/new"
/** Where someone writes in a thread that is still on its way. */
export const newThreadDraft = (root: string, job: string) =>
  root + "/new/" + job
/**
 * Once a new thread exists, carry what someone wrote under its first message
 * into it, whatever screen is open by then.
 */
export function useKeepNewThreadDrafts() {
  const cache = useQueryClient(),
    session = useSession(),
    { arrived } = useSending()
  useEffect(
    () =>
      arrived(({ job, result }) => {
        if (job.thread) return
        const key = draftKey(session)
        const old = storeFor(cache, key(newThreadDraft(job.root, job.key)))
        const next = storeFor(cache, key(job.root + "/" + result.threadId))
        if (!old.snapshot().loading) return moveDraft(old, next)
        // Written before the app last closed, and still being read.
        const stop = old.subscribe(() => {
          if (old.snapshot().loading) return
          stop()
          moveDraft(old, next)
        })
      }),
    [cache, session, arrived]
  )
}
type Store = ReturnType<typeof draftStore>
function moveDraft(old: Store, next: Store) {
  const { draft } = old.snapshot()
  // The place is new, so nothing is saved there to wait for. A field that
  // waited would lose its focus, and the keyboard with it.
  next.set({ draft, loading: false })
  if (!hasContent(draft)) return
  old.set({ draft: empty() })
  next.persist()
  old.persist()
}
export function hasContent(d: Draft) {
  return !!(d.text.trim() || d.files.length || d.comments.length)
}
/** Put a message back where it can be changed. False if something's there. */
export function useRestoreDraft() {
  const cache = useQueryClient(),
    session = useSession()
  return (path: string, draft: Draft) => {
    const store = storeFor(cache, draftKey(session)(path))
    if (store.snapshot().loading || hasContent(store.snapshot().draft))
      return false
    store.change(draft)
    store.persist()
    return true
  }
}
/** Keeps a comment for the next message, in place of what it said before. */
export function useKeepComment(path: string) {
  const cache = useQueryClient(),
    session = useSession()
  return (comment: DraftComment) => {
    const store = storeFor(cache, draftKey(session)(path))
    const { comments } = store.snapshot().draft
    store.change({
      comments: comments.some((item) => item.key === comment.key)
        ? comments.map((item) => (item.key === comment.key ? comment : item))
        : [...comments, comment],
    })
    store.persist()
  }
}
/** Up to 0.9 each Space kept its own next thread. That one comes along. */
export function useEarlierDraft(root: string) {
  const cache = useQueryClient(),
    session = useSession()
  useEffect(() => {
    const key = draftKey(session)
    const old = storeFor(cache, key(root + "/new"))
    const next = storeFor(cache, key(nextThreadDraft))
    const stops: (() => void)[] = []
    const stop = () => stops.forEach((end) => end())
    const check = () => {
      if (old.snapshot().loading || next.snapshot().loading) return
      stop()
      if (
        hasContent(old.snapshot().draft) &&
        !hasContent(next.snapshot().draft)
      )
        moveDraft(old, next)
    }
    stops.push(old.subscribe(check), next.subscribe(check))
    check()
    return stop
  }, [cache, session, root])
}
export function useDraft(path: string, seed?: Note) {
  const cache = useQueryClient()
  const session = useSession()
  const key = draftKey(session)(path)
  const store = useMemo(() => storeFor(cache, key), [cache, key])
  const state = useSyncExternalStore(store.subscribe, store.snapshot)
  useEffect(() => {
    if (!seed || state.loading) return
    const draft = store.snapshot().draft
    if (draft.seedId === seed.id) return
    store.change({
      seedId: seed.id,
      text: [draft.text, seed.body].filter(Boolean).join("\n\n"),
    })
    if (!seed.photo) return
    store.set({ busy: true })
    // A copy, so deleting the note doesn't take the photo from the message.
    keepFile({ name: "Photo.jpg", uri: photoUri(seed.id), image: true })
      .then((kept) => {
        store.change({ files: [...store.snapshot().draft.files, kept] })
        store.persist()
        store.set({ busy: false })
      })
      .catch(() =>
        store.set({ busy: false, error: "Couldn’t attach the note’s photo." })
      )
  }, [seed, state.loading, store])
  useEffect(() => {
    const l = AppState.addEventListener("change", (state) => {
      if (state !== "active") store.persist()
    })
    return () => {
      l.remove()
      store.persist()
    }
  }, [store])
  return { store, ...state }
}
