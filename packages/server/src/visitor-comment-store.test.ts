import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test"
import {
  chmod,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
} from "node:fs/promises"
import { Database } from "bun:sqlite"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { setAppDirOverride } from "./app-storage.ts"
import { setWorkspaceRootOverride } from "./workspace.ts"
import {
  appendVisitorReply,
  closeVisitorCommentStores,
  commentPause,
  finishVisitorComment,
  visitorCommentGeneration,
  prepareVisitorCommentStore,
  readVisitorComment,
  receiveVisitorComment,
  visitorCommentRows,
  visitorReplies,
  VisitorCommentsUnavailable,
} from "./visitor-comment-store.ts"
let app: string
let root: string
beforeEach(async () => {
  app = await mkdtemp(join(tmpdir(), "visitor-private-"))
  root = await mkdtemp(join(tmpdir(), "visitor-workspace-"))
  setAppDirOverride(app)
  setWorkspaceRootOverride(root)
})
afterEach(async () => {
  closeVisitorCommentStores()
  setAppDirOverride(null)
  setWorkspaceRootOverride(null)
  await Promise.all([
    rm(app, { recursive: true, force: true }),
    rm(root, { recursive: true, force: true }),
  ])
})
function comment(
  overrides: Partial<Parameters<typeof receiveVisitorComment>[0]> = {}
) {
  return {
    worktableId: "worktableId",
    linkId: "link",
    linkLabel: "Review",
    linkCreator: "owner",
    documentId: "doc_report",
    spaceId: "space",
    kind: "html",
    visitorName: "Visitor",
    visitorKey: "a".repeat(64),
    clientKey: "c".repeat(32),
    body: "OUTSIDE_SENTINEL",
    requestId: "request01",
    ...overrides,
  }
}
describe("private visitor comments", () => {
  it("opens nothing on a read, stores outside input privately, and isolates links, visitors and workspaces", async () => {
    expect(
      visitorCommentRows({ worktableId: "worktableId", linkId: "link" })
    ).toEqual([])
    expect(commentPause("worktableId", "link")).toBeNull()
    expect(await readdir(app)).toEqual([])
    const made = receiveVisitorComment(comment())
    expect(receiveVisitorComment(comment())).toEqual(made)
    expect(
      visitorCommentRows({
        worktableId: "worktableId",
        linkId: "link",
        visitorKey: "b".repeat(64),
      })
    ).toEqual([])
    expect(
      visitorCommentRows({ worktableId: "other", linkId: "link" })
    ).toEqual([])
    expect(
      visitorCommentRows({ worktableId: "worktableId", linkId: "other" })
    ).toEqual([])
    expect(readVisitorComment("worktableId", made.id)?.body).toBe(
      "OUTSIDE_SENTINEL"
    )
    expect(await readdir(root)).toEqual([])
    const dir = join(app, "visitor-comments")
    const [workspace] = await readdir(dir)
    expect(
      (await stat(join(dir, workspace!, "comments.sqlite"))).mode & 0o777
    ).toBe(0o600)
    appendVisitorReply(
      "worktableId",
      made.id,
      { id: "person", name: "The team" },
      "Reply"
    )
    expect(visitorReplies([made.id]).map((reply) => reply.body)).toEqual([
      "Reply",
    ])
    // An answered comment waits on nobody any more.
    expect(readVisitorComment("worktableId", made.id)?.status).toBe("done")
    for (let index = 0; index < 21; index++)
      appendVisitorReply(
        "worktableId",
        made.id,
        { id: "person", name: "The team" },
        `Reply ${index}`
      )
    expect(visitorReplies([made.id])).toHaveLength(20)
    finishVisitorComment("worktableId", made.id)
    expect(readVisitorComment("worktableId", made.id)?.status).toBe("done")
    finishVisitorComment("worktableId", made.id, "person")
    expect(readVisitorComment("worktableId", made.id)?.body).toBeNull()
    const deletion = readVisitorComment("worktableId", made.id)
    const generation = visitorCommentGeneration()
    const clock = spyOn(Date, "now").mockReturnValue(Date.now() + 1000)
    try {
      finishVisitorComment("worktableId", made.id, "another-person")
      expect(readVisitorComment("worktableId", made.id)?.deleted_at).toBe(
        deletion?.deleted_at
      )
      expect(readVisitorComment("worktableId", made.id)?.deleted_by).toBe(
        "person"
      )
      expect(visitorCommentGeneration()).toBe(generation)
    } finally {
      clock.mockRestore()
    }
    expect(visitorReplies([made.id])).toEqual([])
    expect(
      visitorCommentRows({ worktableId: "worktableId", linkId: "link" })
    ).toEqual([])
    const file = join(dir, workspace!, "comments.sqlite")
    expect(
      (await readFile(file)).includes(Buffer.from("OUTSIDE_SENTINEL"))
    ).toBe(false)
    const cold = receiveVisitorComment(
      comment({ requestId: "coldread", body: "COLD_READ_CONTROL" })
    )
    closeVisitorCommentStores()
    const before = await readFile(file)
    await chmod(file, 0o400)
    await chmod(join(dir, workspace!), 0o500)
    try {
      expect(readVisitorComment("worktableId", cold.id)?.body).toBe(
        "COLD_READ_CONTROL"
      )
      expect(await readdir(join(dir, workspace!))).toEqual(["comments.sqlite"])
      expect(await readFile(file)).toEqual(before)
    } finally {
      closeVisitorCommentStores()
      await chmod(join(dir, workspace!), 0o700)
      await chmod(file, 0o600)
    }
    const legacy = new Database(file)
    try {
      legacy.exec("PRAGMA journal_mode=WAL")
      legacy
        .query("UPDATE visitor_comments SET body=? WHERE id=?")
        .run("RECOVERED_CONTROL", cold.id)
      const wal = await readFile(`${file}-wal`)
      const shm = await readFile(`${file}-shm`)
      expect(() => readVisitorComment("worktableId", cold.id)).toThrow(
        VisitorCommentsUnavailable
      )
      expect(await readFile(`${file}-wal`)).toEqual(wal)
      expect(await readFile(`${file}-shm`)).toEqual(shm)
    } finally {
      legacy.close()
    }
    prepareVisitorCommentStore()
    expect(readVisitorComment("worktableId", cold.id)?.body).toBe(
      "RECOVERED_CONTROL"
    )
    expect(await readdir(join(dir, workspace!))).toEqual(["comments.sqlite"])
  })
})
