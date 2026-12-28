import type { ThreadAnswer } from "../../../packages/types/src/thread-questions"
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
  /** The message it replies to, where the draft quotes none. */
  inReplyTo?: string
  draft: Draft
  /** The message it answers, which waits on no one while this is on its way. */
  closes?: string
  /** Chosen for each question of that message. The draft says them in words. */
  answers?: ThreadAnswer[]
  /** Can be taken back until then, so it isn't sent before. */
  until?: number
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
  /** Null when it has nothing left to do, so it leaves without a trace. */
  send: (job: Job) => Promise<ThreadPostResponse | null>
  /** Asked for a held or delayed job. A string is why it can't go. */
  check: (job: Job) => Promise<"go" | "wait" | { stop: string }>
  save: (jobs: Job[]) => void
  passing: (error: unknown) => boolean
  /** The server got the message and had trouble with it. */
  answered: (error: unknown) => boolean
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
  #due?: ReturnType<typeof setTimeout>
  #tries = 0
  // Trouble with one message is no reason to hold back the other threads.
  #later = new Map<string, ReturnType<typeof setTimeout>>()
  #troubles = new Map<string, number>()
  // Taken back, with what waited behind each, to put back where it was.
  #taken = new Map<string, { job: Job; next: string[] }>()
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
    // Something else was sent after it, so it isn't being taken back.
    this.#hurry((item) => lane(item) === lane({ ...job, state: "waiting" }))
    this.#set([...this.#jobs, { ...job, state: "waiting" }])
    this.#pump()
  }
  #hurry(which: (job: Job) => boolean) {
    const now = Date.now()
    if (this.#jobs.some((job) => which(job) && (job.until ?? 0) > now))
      this.#set(
        this.#jobs.map((job) =>
          which(job) && (job.until ?? 0) > now ? { ...job, until: now } : job
        )
      )
  }
  /** The app is being put away: nothing waits to be taken back anymore. */
  hurry() {
    this.#hurry(() => true)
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
    this.#taken.set(key, {
      job,
      next: this.#jobs
        .filter((item) => item.behind === key)
        .map((item) => item.key),
    })
    this.#leave(key, { behind: job.behind, after: job.after })
    this.#pump()
    return job
  }
  /** Put back a message that was just taken out. */
  restore(taken: Job) {
    const { job, next } = this.#taken.get(taken.key) ?? { job: taken, next: [] }
    this.#taken.delete(job.key)
    // What it waits for may have happened while it was out.
    this.#asked.delete(job.key)
    const jobs = this.#jobs.map((item) =>
      // Unless it is on its way, or was told not to wait.
      next.includes(item.key) &&
      item.state === "waiting" &&
      item.behind === job.behind &&
      item.after === job.after
        ? { ...item, behind: job.key, after: undefined }
        : item
    )
    this.#set([...jobs, job].sort((a, b) => a.at - b.at))
    this.#pump()
  }
  /** One is gone. What waited behind it, taken back or not, waits for this. */
  #leave(key: string, links: Pick<Job, "behind" | "after">) {
    const relink = (job: Job) =>
      job.behind === key ? { ...job, ...links } : job
    for (const taken of this.#taken.values()) taken.job = relink(taken.job)
    this.#set(this.#jobs.filter((job) => job.key !== key).map(relink))
  }
  /** The connection is back, or may be: stop waiting out the last failure. */
  wake() {
    clearTimeout(this.#timer)
    this.#timer = undefined
    this.#later.forEach(clearTimeout)
    this.#later.clear()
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
    clearTimeout(this.#due)
    this.#later.forEach(clearTimeout)
  }

  #pump() {
    if (this.#closed || this.#timer) return
    clearTimeout(this.#due)
    const now = Date.now()
    const lanes = new Map<string, Job>()
    let due = Infinity
    for (const job of this.#jobs) {
      if (job.state !== "waiting" || job.behind) continue
      if (job.until && job.until > now) {
        due = Math.min(due, job.until)
        continue
      }
      if (job.after && this.#asked.has(job.key)) continue
      const next = lanes.get(lane(job))
      // What someone sends now goes before what they left for later.
      if (!next || (next.after && !job.after)) lanes.set(lane(job), job)
    }
    if (due < Infinity)
      this.#due = setTimeout(() => this.#pump(), due - now + 1)
    for (const [name, job] of lanes)
      if (!this.#busy.has(name) && !this.#later.has(name))
        void this.#run(name, job.key)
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
      this.#troubles.delete(name)
      this.#leave(key, { behind: undefined, after: result?.message.id })
      if (result) this.#work.sent({ job, result })
    } catch (error) {
      if (this.#closed || !current()) return
      this.#fresh.delete(key)
      if (this.#work.passing(error)) {
        this.update(key, (job) => ({ ...job, state: "waiting" }))
        if (this.#work.answered(error)) {
          const tries = this.#troubles.get(name) ?? 0
          this.#troubles.set(name, tries + 1)
          this.#later.set(
            name,
            setTimeout(
              () => {
                this.#later.delete(name)
                this.#pump()
              },
              Math.min(30000, 2000 * 2 ** tries)
            )
          )
        } else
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
