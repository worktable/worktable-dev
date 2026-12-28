import { test } from "bun:test"
import assert from "node:assert/strict"
import { Outbox } from "../src/outbox.ts"

const settle = () => new Promise((done) => setTimeout(done, 0))
const lost = Error("connection")
const refused = Object.assign(Error("refused"), { refused: true })
function harness({ jobs, check = async () => "go", send } = {}) {
  const posted = []
  const log = { posted, saved: [], sent: [] }
  const outbox = new Outbox(
    {
      send:
        send ??
        (async (job) => {
          posted.push(job.key)
          return {
            threadId: job.thread ?? "thr_new",
            message: { id: "msg_" + job.key },
          }
        }),
      check,
      save: (jobs) => (log.saved = JSON.parse(JSON.stringify(jobs))),
      passing: (error) => !error.refused,
      answered: (error) => !!error.answered,
      explain: () => "Couldn’t send this message.",
      sent: ({ job, result }) => log.sent.push([job.key, result.threadId]),
    },
    jobs
  )
  return { outbox, log }
}
const job = (key, more) => ({
  key,
  at: 1,
  root: "threads",
  thread: "thr_a",
  draft: { text: key, files: [], docs: [], comments: [] },
  ...more,
})

test("messages leave in the order they were written, and one lost on the way is sent again under its own key", async () => {
  const attempts = []
  let online = false
  const { outbox, log } = harness({
    send: async (job) => {
      attempts.push(job.key)
      if (!online) throw lost
      return { threadId: job.thread, message: { id: "msg_" + job.key } }
    },
  })
  outbox.add(job("one"))
  outbox.add(job("two"))
  await settle()
  assert.deepEqual(attempts, ["one"])
  assert.deepEqual(
    log.saved.map((item) => [item.key, item.state, !!item.tried]),
    [
      ["one", "waiting", true],
      ["two", "waiting", false],
    ]
  )
  online = true
  outbox.wake()
  await settle()
  await settle()
  assert.deepEqual(attempts, ["one", "one", "two"])
  assert.deepEqual(outbox.snapshot(), [])
  assert.deepEqual(log.saved, [])
  outbox.close()
})

test("trouble with one thread's message doesn't hold up another thread", async () => {
  const { outbox, log } = harness({
    send: async (job) => {
      if (job.thread === "thr_a")
        throw Object.assign(Error("busy"), { answered: true })
      return { threadId: job.thread, message: { id: "msg_" + job.key } }
    },
  })
  outbox.add(job("stuck"))
  await settle()
  outbox.add(job("other", { thread: "thr_b" }))
  await settle()
  assert.deepEqual(log.sent, [["other", "thr_b"]])
  assert.deepEqual(
    log.saved.map((item) => [item.key, item.state]),
    [["stuck", "waiting"]]
  )
  outbox.close()
})

test("an answer can be taken back for a moment, and goes at once when the app is put away or something follows it", async () => {
  const { outbox, log } = harness()
  const answer = (key, more) =>
    job(key, { closes: "msg_q", until: Date.now() + 60_000, ...more })
  outbox.add(answer("undone"))
  await settle()
  assert.equal(outbox.remove("undone")?.key, "undone")
  outbox.add(answer("left"))
  await settle()
  assert.deepEqual(log.posted, [])
  // It is on the phone by now, so closing the app doesn't lose it.
  assert.deepEqual(
    log.saved.map((item) => item.key),
    ["left"]
  )
  outbox.hurry()
  await settle()
  outbox.add(answer("first"))
  outbox.add(job("second"))
  await settle()
  await settle()
  assert.deepEqual(log.posted, ["left", "first", "second"])
  outbox.add(answer("later", { until: Date.now() + 30 }))
  await settle()
  assert.equal(log.posted.length, 3)
  await new Promise((done) =>
    outbox.subscribe(() => log.posted.at(-1) === "later" && done())
  )
  outbox.close()
})

test("a sent message is reported with the files its upload gave it", async () => {
  const sent = []
  const outbox = new Outbox({
    send: async ({ key }) => {
      outbox.update(key, (job) => ({
        ...job,
        draft: { ...job.draft, files: [{ file: { id: "file_a" } }] },
      }))
      return { threadId: "thr_a", message: { id: "msg_a" } }
    },
    save() {},
    sent: ({ job }) => sent.push(job.draft.files),
  })
  outbox.add(job("one"))
  await settle()
  assert.deepEqual(sent, [[{ file: { id: "file_a" } }]])
  outbox.close()
})

test("what was unsent when the app closed is sent when it opens, once the thread is still the same", async () => {
  const left = [{ ...job("one"), state: "sending", tried: true }]
  const again = harness({ jobs: left })
  again.outbox.wake()
  await settle()
  assert.deepEqual(again.log.posted, ["one"])

  const guests = harness({
    jobs: left,
    check: async () => ({ stop: "Guests can now see this thread." }),
  })
  guests.outbox.wake()
  await settle()
  assert.deepEqual(guests.log.posted, [])
  assert.equal(guests.outbox.snapshot()[0].state, "failed")
})

test("a queued message waits for its reply while others go ahead, and the next one waits for its own", async () => {
  let answered = false
  const asked = []
  const { outbox, log } = harness({
    check: async (job) => {
      asked.push(job.after)
      return answered ? "go" : "wait"
    },
  })
  outbox.add(job("later", { after: "msg_question" }))
  outbox.add(job("last", { behind: "later" }))
  await settle()
  outbox.add(job("now"))
  await settle()
  assert.deepEqual(log.posted, ["now"])
  answered = true
  outbox.changed("thr_other")
  await settle()
  assert.deepEqual(log.posted, ["now"])
  outbox.changed("thr_a")
  await settle()
  await settle()
  assert.deepEqual(log.posted, ["now", "later", "last"])
  assert.deepEqual(asked, ["msg_question", "msg_question", "msg_later"])
})

test("a queued message taken back and put back still goes if its reply came meanwhile", async () => {
  let answered = false
  const { outbox, log } = harness({
    check: async () => (answered ? "go" : "wait"),
  })
  outbox.add(job("later", { after: "msg_question" }))
  await settle()
  const taken = outbox.remove("later")
  answered = true
  outbox.changed("thr_a")
  outbox.restore(taken)
  await settle()
  await settle()
  assert.deepEqual(log.posted, ["later"])
})

test("a queued message put back has its place in the queue again", async () => {
  const answered = new Set()
  const { outbox, log } = harness({
    check: async (job) => (answered.has(job.after) ? "go" : "wait"),
  })
  outbox.add(job("first", { after: "msg_question" }))
  outbox.add(job("second", { behind: "first" }))
  outbox.add(job("third", { behind: "second" }))
  await settle()
  // What it waited behind goes while it is out.
  const taken = outbox.remove("second")
  answered.add("msg_question")
  outbox.changed("thr_a")
  await settle()
  await settle()
  outbox.restore(taken)
  await settle()
  assert.deepEqual(log.posted, ["first"])
  answered.add("msg_first")
  outbox.changed("thr_a")
  await settle()
  await settle()
  assert.deepEqual(log.posted, ["first", "second"])
  answered.add("msg_second")
  outbox.changed("thr_a")
  await settle()
  await settle()
  assert.deepEqual(log.posted, ["first", "second", "third"])
})

test("a refused message stays to be changed or tried again and holds nothing else up", async () => {
  let refuse = true
  const posted = []
  const { outbox, log } = harness({
    send: async (job) => {
      if (job.key === "bad" && refuse) throw refused
      posted.push(job.key)
      return { threadId: "thr_new", message: { id: "msg_" + job.key } }
    },
  })
  outbox.add(job("bad", { thread: undefined }))
  outbox.add(job("good"))
  await settle()
  await settle()
  assert.deepEqual(posted, ["good"])
  const [failed] = outbox.snapshot()
  assert.deepEqual([failed.state, failed.tried], ["failed", false])
  refuse = false
  outbox.retry("bad")
  await settle()
  assert.deepEqual(log.sent, [
    ["good", "thr_new"],
    ["bad", "thr_new"],
  ])
})
