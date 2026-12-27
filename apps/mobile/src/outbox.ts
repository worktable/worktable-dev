import type { ThreadPostResponse } from "../../../packages/types/src/threads"
import type { Draft } from "./message"

/** One message on its way. Its key is what makes sending it again safe. */
export type Job = {
  key: string
  at: number
  /** "threads" or "spaces/<id>/threads". */
  root: string
  /** The thread it goes to. A new thread has none until the server answers. */
  thread?: string
  title?: string
  to?: { id: string; name: string }
  responder?: string
  answering?: string
  draft: Draft
  /** Written for later, so it never counts as an answer. */
  apart?: boolean
  /** Held until this message has its answer from `responder`. */
  after?: string
  /** Held until this other job is sent and answered. */
  behind?: string
  state: "waiting" | "sending" | "failed"
  /** An earlier try may have reached the server without us hearing back. */
  tried?: boolean
  error?: string
}
export type Sent = { job: Job; result: ThreadPostResponse }

type Work = {
  send: (job: Job) => Promise<ThreadPostResponse>
  /** Asked for a held or delayed job. A string is why it can't go. */
  check: (job: Job) => Promise<"go" | "wait" | { stop: string }>
  save: (jobs: Job[]) => void
  passing: (error: unknown) => boolean
  explain: (error: unknown, job: Job) => string
  sent: (sent: Sent) => void
}

const lane = (job: Job) =>
  job.thread ? job.root + "/" + job.thread : "new/" + job.key
export const held = (job: Job) => !!(job.after || job.behind)

/**
 * Sends messages in order within a thread, whatever screen is open, and keeps
 * trying the same one until the server has answered for it.
 */
export class Outbox {
  #jobs: Job[]
  #work: Work
  #listeners = new Set<() => void>()
  #busy = new Set<string>()
  #asked = new Set<string>()
  // Sent in this session with nothing in between, so there's nothing to check.
  #fresh = new Set<string>()
  #timer?: ReturnType<typeof setTimeout>
  #tries = 0
  #closed = false

  constructor(work: Work, jobs: Job[] = []) {
    this.#work = work
    this.#jobs = jobs.map((job) =>
      job.state === "sending" ? { ...job, state: "waiting" } : job
    )
  }

  snapshot = () => this.#jobs
  subscribe = (listener: () => void) => {
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
    }
  }
  #set(jobs: Job[]) {
    this.#jobs = jobs
    this.#work.save(jobs)
    this.#listeners.forEach((listener) => listener())
  }

  add(job: Omit<Job, "state">) {
    this.#fresh.add(job.key)
    this.#set([...this.#jobs, { ...job, state: "waiting" }])
    this.#pump()
  }
  update(key: string, change: (job: Job) => Job) {
    this.#set(this.#jobs.map((job) => (job.key === key ? change(job) : job)))
  }
  retry(key: string) {
    this.update(key, (job) => ({ ...job, state: "waiting", error: undefined }))
    this.wake()
  }
  /** Send a held message without waiting any longer for the answer. */
  release(key: string) {
    this.update(key, (job) => ({
      ...job,
      after: undefined,
      behind: undefined,
      state: "waiting",
      error: undefined,
    }))
    this.wake()
  }
  /** Take a message back. One being sent right now can't be. */
  remove(key: string) {
    const job = this.#jobs.find((item) => item.key === key)
    if (!job || job.state === "sending") return
    this.#set(
      this.#jobs
        .filter((item) => item !== job)
        .map((item) =>
          item.behind === key
            ? { ...item, behind: job.behind, after: job.after }
            : item
        )
    )
    this.#pump()
    return job
  }
  /** The connection is back, or may be: stop waiting out the last failure. */
  wake() {
    clearTimeout(this.#timer)
    this.#timer = undefined
    this.#asked.clear()
    this.#pump()
  }
  /** Something happened in a thread that a held message may be waiting for. */
  changed(thread: string) {
    for (const job of this.#jobs)
      if (job.thread === thread) this.#asked.delete(job.key)
    this.#pump()
  }
  close() {
    this.#closed = true
    clearTimeout(this.#timer)
  }

  #pump() {
    if (this.#closed || this.#timer) return
    const lanes = new Map<string, Job>()
    for (const job of this.#jobs) {
      if (job.state !== "waiting" || job.behind) continue
      if (job.after && this.#asked.has(job.key)) continue
      const next = lanes.get(lane(job))
      // What someone sends now goes before what they left for later.
      if (!next || (next.after && !job.after)) lanes.set(lane(job), job)
    }
    for (const [name, job] of lanes)
      if (!this.#busy.has(name)) void this.#run(name, job.key)
  }
  async #run(name: string, key: string) {
    this.#busy.add(name)
    const current = () => this.#jobs.find((job) => job.key === key)
    try {
      let job = current()!
      if (job.after || !this.#fresh.has(key)) {
        const answer = await this.#work.check(job)
        if (this.#closed || !current()) return
        if (answer === "wait") {
          this.#asked.add(key)
          return
        }
        if (answer !== "go") {
          this.update(key, (job) => ({
            ...job,
            state: "failed",
            error: answer.stop,
          }))
          return
        }
      }
      this.update(key, (job) => ({ ...job, state: "sending", tried: true }))
      job = current()!
      const result = await this.#work.send(job)
      if (this.#closed) return
      // Sending may have added what the server calls its files.
      job = current() ?? job
      this.#tries = 0
      this.#set(
        this.#jobs
          .filter((item) => item.key !== key)
          .map((item) =>
            item.behind === key
              ? { ...item, behind: undefined, after: result.message.id }
              : item
          )
      )
      this.#work.sent({ job, result })
    } catch (error) {
      if (this.#closed || !current()) return
      this.#fresh.delete(key)
      if (this.#work.passing(error)) {
        this.update(key, (job) => ({ ...job, state: "waiting" }))
        this.#timer ??= setTimeout(
          () => this.wake(),
          Math.min(30000, 2000 * 2 ** this.#tries++)
        )
      } else
        this.update(key, (job) => ({
          ...job,
          state: "failed",
          // The server refused it, so nothing was posted.
          tried: false,
          error: this.#work.explain(error, job),
        }))
    } finally {
      this.#busy.delete(name)
      this.#pump()
    }
  }
}
