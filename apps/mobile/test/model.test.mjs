import { test } from "bun:test"
import assert from "node:assert/strict"
import {
  arranged,
  homeRuns,
  startingArrangement,
  destination,
  incomingPath,
  linkedTarget,
  preview,
  originFor,
  webMessage,
  within,
  homeSections,
  threads,
  pending,
  parseNote,
  worktableName,
} from "../src/model.ts"

test("connect only to an HTTPS origin, keeping ports and excluding credentials, paths and fragments", () => {
  assert.equal(
    originFor(" Work.Example.org:8080/ "),
    "https://work.example.org:8080"
  )
  assert.equal(
    originFor("https://host.example.org:443"),
    "https://host.example.org"
  )
  for (const bad of [
    "http://test.com",
    "file://host",
    "work.example@hidden.org",
    "https://user:secret@site",
    "host:0",
    "//other",
    "a#token",
    "test.io/?id=1",
    "host/foo",
    "https://host\\other",
    "https://host:99999",
  ])
    assert.equal(originFor(bad), undefined, bad)
  const origin = "https://work.test"
  assert.ok(within(origin, origin + "/spaces/a/documents/notes"))
  for (const url of [
    "https://work.test:8181/",
    "https://work.test.invalid",
    "https://user@work.test",
    "data:,hi",
    "file://work.test",
    "https://work.test@other.test",
  ])
    assert.equal(within(origin, url), false)
})
test("Home omits archived and missing pins, and identifies the same Doc by Space AND path", () => {
  const spaces = [
    {
      id: "a",
      name: "Music",
      icon: "audio-lines",
      settings: { color: "purple" },
    },
    { id: "b", name: "Design" },
    {
      id: "old",
      name: "Old",
      settings: { archive: { archivedAt: "2026-12-23", archivedBy: "me" } },
    },
  ]
  const docs = [{ path: "band/Set 1?#", title: "Set" }]
  const runs = ["a", "a", "b", "unknown"].map((spaceId) => ({ spaceId, docs }))
  const pins = ["missing", "active", "archived"].map((status) => ({
    ...docs[0],
    spaceId: "b",
    status,
  }))
  const [first, middle, last] = homeSections({ spaces }, { runs, pins })
  assert.equal(first.rows.length, 1)
  assert.equal(middle.rows.length, 2)
  assert.equal(middle.rows[0].symbol, "audio-lines")
  assert.equal(middle.rows[0].color, "purple")
  assert.deepEqual(
    last.rows.map((r) => r.path),
    [
      "/spaces/a/documents/band/Set%201%3F%23",
      "/spaces/b/documents/band/Set%201%3F%23",
    ]
  )
  assert.throws(() => worktableName({ name: "Invalid" }))
})
test("open the specific message or comment, preserving personal and Space locations", () => {
  const personal = {
    id: "thr_x",
    location: { kind: "worktable" },
    title: "Music",
    lastMessage: { excerpt: "Hello" },
  }
  assert.equal(
    threads({ threads: [personal] })[0].path,
    "/threads/worktable/thr_x"
  )
  const items = [
    {
      kind: "threadRequest",
      spaceId: "band",
      threadId: "thr_1",
      messageId: "msg_1",
      id: "thread:thr_1",
      guestReviews: 1,
      from: { id: "ptc_atlas", name: "Atlas" },
      excerpt: "Play **Daylight**? See [Set list](/doc)",
    },
    {
      kind: "commentRequest",
      spaceId: "band",
      docPath: "concert/schedule",
      annotationId: "abc",
      id: "comment:abc",
    },
  ]
  const requests = pending({ items })
  assert.equal(requests[0].doneId, undefined)
  assert.equal(requests[1].doneId, "comment:abc")
  assert.equal(
    pending({ items: [{ ...items[0], guestReviews: 0 }] })[0].doneId,
    "thread:thr_1"
  )
  assert.equal(requests[0].actorId, "ptc_atlas")
  assert.equal(requests[0].detail, "Atlas · Play Daylight? See Set list")
  assert.deepEqual(
    requests.map((i) => i.path),
    [
      "/spaces/band/threads/thr_1?message=msg_1",
      "/spaces/band/documents/concert/schedule#comment-abc",
    ]
  )
  assert.throws(() =>
    pending({ items: [{ ...items[1], docPath: "../other" }] })
  )
  assert.throws(() =>
    threads({ threads: [{ ...personal, location: { kind: "space" } }] })
  )
})
test("a shared photo may be untitled, an empty or mismatched record cannot replace a capture", () => {
  const id = "bc5e22cd-eef2-48c9-ab69-ba6a00bd44ce"
  const item = { id, body: "", photo: true, at: 123 }
  assert.deepEqual(parseNote(id, JSON.stringify(item)), item)
  for (const bad of [
    { ...item, photo: false },
    { ...item, id: "../test" },
    { ...item, at: null },
  ])
    assert.throws(() => parseNote(id, JSON.stringify(bad)))
})

import {
  empty,
  messageBody,
  answering,
  mentionAt,
  outgoingRequest,
  withReceipt,
} from "../src/message.ts"
import { directAgentIdentity } from "../../../packages/types/src/thread-compose.ts"

test("a message asks the one agent in the thread, answers what it replies to, and is the same request every time", () => {
  const members = [
    { kind: "human", id: "me" },
    { kind: "agent", id: "agent" },
  ]
  const identities = [{ id: "scout", memberId: "agent", default: true }]
  const direct = directAgentIdentity(members, identities, [members[1]], "me")
  assert.equal(direct.id, "scout")
  assert.equal(directAgentIdentity(members, identities, [], "me"), undefined)
  const job = {
    key: "one",
    responder: direct.id,
    answering: answering({
      viewerMemberId: "me",
      messages: [{ id: "msg_1", authorMemberId: "agent" }],
    }),
    draft: {
      ...empty(),
      text: "Daylight",
      reply: { id: "msg_1", responds: true },
    },
  }
  const sent = outgoingRequest(job)
  assert.deepEqual(
    [
      sent.idempotencyKey,
      sent.responseIdentityId,
      sent.inReplyTo,
      sent.responseTo,
      sent.answering,
    ],
    ["one", "scout", "msg_1", "msg_1", "msg_1"]
  )
  assert.deepEqual(outgoingRequest(JSON.parse(JSON.stringify(job))), sent)
  // Something written for later never counts as the answer.
  assert.equal(outgoingRequest({ ...job, apart: true }).responseTo, null)
})
test("typing @ finds a name, and an address isn't one", () => {
  assert.deepEqual(mentionAt("Could @Sc"), { start: 6, query: "Sc" })
  assert.deepEqual(mentionAt("@"), { start: 0, query: "" })
  assert.equal(mentionAt("Write to me@home"), undefined)
  assert.equal(mentionAt("@Scout\nThanks"), undefined)
})
test("a grouped comment and Doc reference survive together, a local photo is never sent as a path", () => {
  const d = {
    ...empty(),
    comments: [
      {
        author: "Scout",
        messageId: "msg_source",
        quote: "@Sam [this](url)",
        text: "Keep it.",
      },
    ],
    docs: [
      {
        spaceId: "music",
        path: "Sunday (final)",
        title: "Sunday",
        documentId: "doc_x",
      },
    ],
  }
  assert.equal(
    messageBody(d),
    "> [Scout](#msg_source)\n> &#64;Sam &#91;this&#93;(url)\n\nKeep it.\n\n[Sunday](/spaces/music/documents/Sunday%20%28final%29?wtRef=doc_x)"
  )
  assert.throws(() => messageBody({ ...d, files: [{ uri: "file:///secret" }] }))
  const file = { id: "att_" + "a".repeat(32), name: "photo.jpg", size: 40 }
  assert.ok(
    messageBody({ ...d, files: [{ uri: "file:///secret", file }] }).endsWith(
      "[photo.jpg](/threads/files/" + file.id + "/40/photo.jpg)"
    )
  )
})
test("web links and alerts go only to a known destination on the connected Worktable", () => {
  const origin = "https://trial.example"
  const open = (url) =>
    incomingPath(
      "dev.worktable.mobile.trial://open/" + encodeURIComponent(url),
      origin
    )
  for (const path of [
    "/threads/spaces/band/thr_abc#msg_140",
    "/spaces/band/threads/thr_abc?message=msg_140",
  ]) {
    assert.equal(open(origin + path), path)
    assert.equal(incomingPath(origin + path, origin), path)
    assert.deepEqual(destination(path), {
      kind: "thread",
      space: "band",
      id: "thr_abc",
      target: "msg_140",
    })
  }
  assert.equal(
    open(origin + "/spaces/music/documents/set%20list"),
    "/spaces/music/documents/set%20list"
  )
  for (const url of [
    "https://elsewhere.example/threads",
    "https://user@trial.example/threads",
    origin + "/api/session",
    origin + "/spaces/band/folders/%2Fother",
    origin + "/login",
    origin + "/spaces/music/documents/../../../../api/session",
  ]) {
    assert.equal(open(url), undefined)
    assert.equal(incomingPath(url, origin), undefined)
  }
  const doc = "/spaces/band/documents/Fall%20set%20%231?annotation=a#ending"
  for (const host of ["https://band.example", "https://studio.example:9120"]) {
    assert.equal(incomingPath(host + doc, host), doc)
    assert.equal(incomingPath(host + doc, origin), undefined)
  }
})
test("Cloud links preserve the device identity and the exact inner route", () => {
  const id = "f".repeat(32)
  const link = "https://app.worktable.cloud/linked/open/" + id
  const to = (path) => link + "?to=" + encodeURIComponent(path)
  for (const path of [
    "/spaces/band/documents/songs/Intro%20%2B%20outro?annotation=1#ending",
    "/spaces/band/folders/March%20tour",
    "/threads/worktable/thr_a?message=msg_b",
    "/spaces/band/records/events/spring",
  ]) {
    assert.deepEqual(linkedTarget(to(path)), { id, path })
    assert.equal(incomingPath(to(path), "https://band.example"), undefined)
  }
  for (const raw of [
    link.replace(".cloud", ".cloud.example"),
    link.replace("https:", "http:"),
    link.replace("app.", "visitor@app."),
    link + "0",
    to("/api/linked"),
    to("/auth/login"),
    to("//other.example/threads"),
    to("https://band.example/threads"),
    to("/threads") + "&to=%2Factivity",
    to("/spaces/band/documents/../../../../api"),
  ])
    assert.equal(linkedTarget(raw), undefined)
})
test("truncated thread previews describe a diagram without leaking syntax", () => {
  assert.equal(
    preview("**Lighting cues** ```mermaid flowchart LR A --> B…"),
    "Lighting cues"
  )
})

test("confirmed choices appear with the reply, including when the event stream was first", () => {
  const question = {
    id: "q",
    responseRequest: { identityId: "me", status: "open" },
  }
  const received = { threadId: "thread", message: { id: "a", body: "Amber" } }
  const read = {
    messages: [question],
    viewerIdentityId: "me",
    thread: { id: "thread" },
  }
  const next = withReceipt(read, received, "q")
  assert.equal(next.messages[0].responseRequest.respondedBy, "a")
  assert.equal(next.messages[1].body, "Amber")
  assert.equal(withReceipt(next, received, "q"), next)
  assert.equal(
    withReceipt({ ...read, hasGuests: true }, received, "q").messages.length,
    1
  )
})

test("Home lists sittings, not files, and leaves out Spaces someone can't open", () => {
  const spaces = [{ id: "a", name: "Music" }]
  const doc = (path, created = false) => ({ path, title: path, created })
  const actor = { kind: "agent", id: "x", name: "Atlas" }
  const runs = [
    {
      id: "1",
      actor,
      spaceId: "a",
      docs: [doc("one", true), doc("two")],
      more: 3,
    },
    { id: "2", actor, spaceId: "gone", docs: [doc("three")], more: 0 },
  ]
  const [run, ...others] = homeRuns({ spaces }, { runs })
  assert.equal(others.length, 0)
  assert.equal(run.created, true)
  assert.equal(run.more, 3)
  assert.deepEqual(
    run.docs.map((d) => d.path),
    ["/spaces/a/documents/one", "/spaces/a/documents/two"]
  )
})
test("Spaces keep the pins and groups the web app shows", () => {
  const row = (spaceId, group) => ({ spaceId, title: spaceId, group })
  const rows = [row("a", "side-quests"), row("b"), row("c", "Side-Quests")]
  const names = (sections) =>
    sections.map((s) => [s.title, s.data.map((r) => r.spaceId).join("")])
  assert.deepEqual(names(arranged(rows)), [["", "abc"]])
  const start = startingArrangement(rows)
  assert.deepEqual(names(arranged(rows, start)), [
    ["Side Quests", "ac"],
    ["Spaces", "b"],
  ])
  // A pin to a Space that's gone, and a group that's gone, cost nothing.
  assert.deepEqual(
    names(
      arranged(rows, {
        ...start,
        pins: ["b", "gone"],
        spaceGroups: { a: "gone", c: start.groups[0].id },
      })
    ),
    [
      ["Pinned", "b"],
      ["Side Quests", "c"],
      ["Spaces", "ab"],
    ]
  )
})
test("a request from a newer server still shows, and an agent asking to join opens Settings", () => {
  const [join, unknown, lost] = pending({
    items: [
      { kind: "agentJoinRequest", agentName: "Atlas", from: { name: "Bo" } },
      { kind: "later", title: "New" },
      {
        kind: "deliveryFailed",
        threadId: "thr_1",
        agentName: "Atlas",
        unconfirmed: true,
      },
    ],
  })
  assert.equal(join.path, "/settings/agents")
  assert.equal(unknown.title, "New")
  assert.equal(lost.detail, "No reply from Atlas")
})

test("only the page itself speaks to the app", () => {
  const say = (value, nonce = "secret") =>
    webMessage(JSON.stringify({ worktable: 1, nonce, ...value }), "secret")
  const doc = { type: "navigate", path: "/spaces/team/documents/plan" }
  assert.equal(say(doc)?.path, doc.path)
  assert.equal(say(doc, "guess"), undefined)
  assert.equal(webMessage("not json", "secret"), undefined)
  for (const path of ["//evil.example", "https://evil.example", "/\\evil"])
    assert.equal(say({ type: "navigate", path }), undefined)
  assert.equal(
    say({
      type: "download",
      name: "../../a/b.png",
      mime: "image/png",
      data: "",
    })?.name,
    "_.._a_b.png"
  )
})
