import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import { startServer } from "./index.ts"
import { recordIndex } from "./record-index.ts"
import { buildRecordFile } from "./record-store.ts"
import { setWorkspaceRootOverride } from "./workspace.ts"
import { wsManager } from "./ws.ts"
import { stringifyCanonicalYaml } from "./yaml.ts"

let workspaceDir: string
let appDir: string
let server: ReturnType<typeof startServer> | null

async function jsonRequest(
  origin: string,
  method: string,
  path: string,
  body?: unknown
) {
  const response = await fetch(`${origin}${path}`, {
    method,
    headers:
      body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const json = await response.json()
  return { response, json }
}

async function waitFor<T>(
  read: () => Promise<T>,
  accept: (value: T) => boolean,
  timeoutMs = 5_000
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let value = await read()
  while (!accept(value) && Date.now() < deadline) {
    // test-policy: external-readiness-backoff
    await Bun.sleep(25)
    value = await read()
  }
  return value
}

describe("record projection integrity", () => {
  beforeEach(() => {
    workspaceDir = mkdtempSync(join(tmpdir(), "worktable-projection-ws-"))
    appDir = mkdtempSync(join(tmpdir(), "worktable-projection-app-"))
    mkdirSync(workspaceDir, { recursive: true })
    mkdirSync(appDir, { recursive: true })
    setWorkspaceRootOverride(workspaceDir)
    setAppDirOverride(appDir)
    server = null
  })

  afterEach(async () => {
    await server?.stop(true)
    server = null
    recordIndex.stop()
    setWorkspaceRootOverride(null)
    setAppDirOverride(null)
    for (const dir of [workspaceDir, appDir]) {
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true })
    }
  })

  it("broadcasts an external record edit even when projection maintenance fails", async () => {
    server = startServer(0, "127.0.0.1")
    const origin = `http://127.0.0.1:${server.port}`
    const createdSpace = await jsonRequest(origin, "POST", "/api/spaces", {
      name: "Meta",
    })
    const spaceId = String(createdSpace.json.spaceId)
    await jsonRequest(origin, "POST", `/api/spaces/${spaceId}/records`, {
      id: "tasks",
      name: "Tasks",
    })
    await jsonRequest(origin, "POST", `/api/spaces/${spaceId}/records/tasks`, {
      id: "external",
      data: { title: "Before" },
    })
    await recordIndex.whenReady()

    const originalIngest = recordIndex.ingestFile.bind(recordIndex)
    const broadcasts: Array<{
      type: string
      recordId?: string
      data?: { data?: Record<string, unknown> }
    }> = []
    const client = {
      data: { spaceId, canReadRecords: true },
      send(message: string) {
        broadcasts.push(
          JSON.parse(message) as {
            type: string
            recordId?: string
            data?: { data?: Record<string, unknown> }
          }
        )
      },
      close() {},
    }
    wsManager.subscribe(client, spaceId)
    recordIndex.ingestFile = async () => {
      throw new Error("simulated projection failure")
    }
    try {
      const changed = buildRecordFile({
        id: "external",
        collectionId: "tasks",
        data: { title: "Changed on disk" },
        createdBy: "external",
      })
      const path = join(workspaceDir, "spaces", spaceId, "records", "tasks", "external.yaml")
      writeFileSync(path, stringifyCanonicalYaml(changed))
      const broadcast = await waitFor(
        async () =>
          broadcasts.find(
            (message) =>
              message.type === "record_update" &&
              message.recordId === "external"
          ),
        (message) => message?.data?.data?.["title"] === "Changed on disk"
      )
      expect(broadcast?.data?.data?.["title"]).toBe("Changed on disk")
      // Without the failure, an edit on disk reaches queries by itself.
      recordIndex.ingestFile = originalIngest
      writeFileSync(path, stringifyCanonicalYaml({ ...changed, data: { title: "Queryable" } }))
      const queried = await waitFor(
        () => jsonRequest(origin, "POST", `/api/spaces/${spaceId}/records/tasks/query`, { where: { title: "Queryable" } }),
        (result) => result.json.records?.length === 1
      )
      expect(queried.json.records).toHaveLength(1)
    } finally {
      recordIndex.ingestFile = originalIngest
      wsManager.unsubscribe(client)
    }
  }, 10_000)
})
