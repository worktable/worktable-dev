import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { setAppDirOverride } from "./app-storage.ts"
import { startServer } from "./index.ts"
import { listDocVersions } from "./store.ts"
import { createToken } from "./token-store.ts"
import { setWorkspaceRootOverride } from "./workspace.ts"
import { formatMcpBridgeError, McpBridgeError } from "@worktable/mcp-connect/bridge"

async function waitForProcessExit(
  pid: number,
  timeoutMs = 2_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0)
    } catch {
      return
    }
    // test-policy: external-readiness-backoff
    await Bun.sleep(20)
  }
  throw new Error(
    `MCP bridge child ${pid} was still alive after ${timeoutMs}ms`
  )
}

async function withStageTimeout<T>(
  label: string,
  promise: Promise<T>,
  timeoutMs: number
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
      timeoutMs
    )
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

function deferredSignal(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const repoRoot = resolve(import.meta.dir, "../../..")
const connectRoot = join(repoRoot, "packages", "mcp-connect")
const mcpbPath = join(connectRoot, "dist", "worktable-claude-desktop.mcpb")

let unpackedDir: string
let unpackedBridge: string
let appDir: string
let workspaceDir: string
let worktableServer: ReturnType<typeof startServer> | null = null
const savedEnv = new Map<string, string | undefined>()
const ISOLATED_ENV_KEYS = [
  "HOST",
  "WORKTABLE_MCP_TOKEN",
  "WORKTABLE_PUBLIC_URL",
  "WORKTABLE_REQUIRE_AUTH",
  "WORKTABLE_AUTH_SERVER_URL",
] as const

function inheritedEnv(
  overrides: Record<string, string> = {}
): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value
  }
  return { ...env, ...overrides }
}

function buildArtifacts(): void {
  const result = Bun.spawnSync(["bun", "run", "build:mcpb"], {
    cwd: connectRoot,
    stdout: "pipe",
    stderr: "pipe",
  })
  if (!result.success) {
    throw new Error(
      `${result.stdout.toString()}\n${result.stderr.toString()}`.trim()
    )
  }
}

beforeAll(() => {
  buildArtifacts()
  unpackedDir = mkdtempSync(join(tmpdir(), "worktable-mcpb-unpacked-"))
  const unpack = Bun.spawnSync(["unzip", "-q", mcpbPath, "-d", unpackedDir])
  if (!unpack.success) throw new Error("Could not unpack the test MCPB")
  unpackedBridge = join(unpackedDir, "server", "index.js")
})

afterAll(() => {
  if (unpackedDir && existsSync(unpackedDir)) {
    rmSync(unpackedDir, { recursive: true, force: true })
  }
})

beforeEach(() => {
  appDir = mkdtempSync(join(tmpdir(), "worktable-bridge-app-"))
  workspaceDir = mkdtempSync(join(tmpdir(), "worktable-bridge-ws-"))
  setAppDirOverride(appDir)
  setWorkspaceRootOverride(workspaceDir)
  for (const key of ISOLATED_ENV_KEYS) {
    savedEnv.set(key, process.env[key])
    delete process.env[key]
  }
})

afterEach(async () => {
  if (worktableServer) {
    await worktableServer.stop(true).catch(() => undefined)
    worktableServer = null
  }
  for (const key of ISOLATED_ENV_KEYS) {
    const value = savedEnv.get(key)
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  savedEnv.clear()
  setAppDirOverride(null)
  setWorkspaceRootOverride(null)
  for (const dir of [appDir, workspaceDir]) {
    if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true })
  }
})

interface BridgeConnection {
  client: Client
  transport: StdioClientTransport
  stderr: () => string
}

async function connectBridge(
  endpoint: string,
  options: { token?: string; entry?: string } = {}
): Promise<BridgeConnection> {
  const transport = new StdioClientTransport({
    command: "node",
    args: [options.entry ?? unpackedBridge],
    env: inheritedEnv({
      WORKTABLE_MCP_URL: endpoint,
      WORKTABLE_MCP_TOKEN: options.token ?? "",
      WORKTABLE_BRIDGE_CLIENT_NAME: "worktable-bridge-test",
      WORKTABLE_BRIDGE_CLIENT_VERSION: "0.0.1-test",
    }),
    stderr: "pipe",
  })
  let stderr = ""
  transport.stderr?.on("data", (chunk) => {
    stderr += String(chunk)
  })
  const client = new Client(
    { name: "worktable-bridge-test-client", version: "0.0.1-test" },
    { capabilities: {} }
  )
  try {
    await client.connect(transport)
  } catch (error) {
    await transport.close().catch(() => undefined)
    throw error
  }
  return { client, transport, stderr: () => stderr }
}

function parseToolJson(result: unknown): Record<string, unknown> {
  if (!result || typeof result !== "object" || !("content" in result)) {
    throw new Error("Expected a completed tool result")
  }
  const content = (result as { content: unknown }).content
  if (!Array.isArray(content)) throw new Error("Expected tool content")
  const first = content[0]
  if (
    !first ||
    typeof first !== "object" ||
    !("type" in first) ||
    first.type !== "text" ||
    !("text" in first) ||
    typeof first.text !== "string"
  ) {
    throw new Error("Expected text result")
  }
  return JSON.parse(first.text) as Record<string, unknown>
}

function startWorktable(): string {
  worktableServer = startServer(0, "127.0.0.1")
  return `http://127.0.0.1:${worktableServer.port}/mcp`
}

describe("HTTP-to-stdio MCP bridge", () => {
  it("runs the exact unpacked child with tool parity and authenticated write attribution", async () => {
    const endpoint = startWorktable()
    const { token, metadata } = await createToken({
      scopes: [
        "docs:*",
        "widgets:*",
        "records:*",
        "annotations:*",
        "search:read",
      ],
      agent: "claude-desktop",
    })
    const download = await fetch(
      endpoint.replace("/mcp", "/integrations/claude-desktop.mcpb")
    )
    expect(download.status).toBe(200)
    expect(download.headers.get("cache-control")).toBe("no-store")
    const servedArtifactDir = mkdtempSync(
      join(tmpdir(), "worktable-served-mcpb-")
    )
    const servedArchive = join(servedArtifactDir, "download.mcpb")
    const servedUnpackedDir = join(servedArtifactDir, "unpacked")
    const servedBridge = join(servedUnpackedDir, "server", "index.js")
    const direct = new Client(
      { name: "direct-test", version: "0.0.1-test" },
      { capabilities: {} }
    )
    let bridged: Awaited<ReturnType<typeof connectBridge>> | undefined
    try {
      writeFileSync(servedArchive, Buffer.from(await download.arrayBuffer()))
      mkdirSync(servedUnpackedDir)
      const unpack = Bun.spawnSync([
        "unzip",
        "-q",
        servedArchive,
        "-d",
        servedUnpackedDir,
      ])
      if (!unpack.success) {
        throw new Error(
          `Could not unpack the served MCPB: ${unpack.stderr.toString()}`
        )
      }
      expect(
        readdirSync(servedUnpackedDir, { recursive: true }).map(String).sort()
      ).toEqual(
        readdirSync(unpackedDir, { recursive: true }).map(String).sort()
      )
      for (const path of [
        "THIRD_PARTY_NOTICES.md",
        "manifest.json",
        "icon.png",
        "server/index.js",
      ]) {
        expect(readFileSync(join(servedUnpackedDir, path))).toEqual(
          readFileSync(join(unpackedDir, path))
        )
      }
      await direct.connect(
        new StreamableHTTPClientTransport(new URL(endpoint), {
          requestInit: { headers: { Authorization: `Bearer ${token}` } },
        })
      )
      bridged = await connectBridge(endpoint, {
        entry: servedBridge,
        token,
      })
      expect(bridged.client.getInstructions()).toBe(direct.getInstructions())
      expect((await bridged.client.listTools()).tools).toEqual(
        (await direct.listTools()).tools
      )
      const state = await bridged.client.callTool({
        name: "worktable_discover",
        arguments: { request: { action: "state" } },
      })
      expect(state.isError).not.toBe(true)
      expect(parseToolJson(state)).toHaveProperty("spaces")
      const created = parseToolJson(
        await bridged.client.callTool({
          name: "worktable_spaces",
          arguments: {
            request: { action: "create", name: "Bridge Acceptance" },
          },
        })
      )
      const spaceId = String(created.spaceId)
      const write = await bridged.client.callTool({
        name: "worktable_docs_write",
        arguments: {
          request: {
            action: "write",
            lifetime: "durable",
            spaceId,
            docPath: "bridge-proof",
            content: "# Bridge proof\n\nWritten through the MCPB bridge.",
          },
        },
      })
      expect(write.isError).not.toBe(true)

      const read = parseToolJson(
        await bridged.client.callTool({
          name: "worktable_docs_read",
          arguments: {
            request: { action: "read", spaceId, docPath: "bridge-proof" },
          },
        })
      )
      expect(read.content).toContain("Written through the MCPB bridge")
      const versions = await listDocVersions(spaceId, "bridge-proof")
      expect(versions[0]?.createdBy).toBe(`local-token:${metadata.id}`)
      expect(bridged.stderr()).toBe("")
    } finally {
      await bridged?.client.close().catch(() => undefined)
      await direct.close().catch(() => undefined)
      rmSync(servedArtifactDir, { recursive: true, force: true })
    }
  }, 20_000)

  for (const phase of ["starting", "connected"] as const) {
    it(`closes the bundled child on stdin EOF while ${phase}`, async () => {
      const startupSeen = deferredSignal()
      const cancelled = deferredSignal()
      let releaseRequest: (() => void) | undefined
      const pendingServer =
        phase === "starting"
          ? Bun.serve({
              port: 0,
              hostname: "127.0.0.1",
              fetch(request) {
                request.signal.addEventListener("abort", cancelled.resolve, {
                  once: true,
                })
                startupSeen.resolve()
                return new Promise<Response>((resolve) => {
                  releaseRequest = () =>
                    resolve(new Response(null, { status: 503 }))
                })
              },
            })
          : undefined
      const endpoint = pendingServer
        ? `http://127.0.0.1:${pendingServer.port}/mcp`
        : startWorktable()
      // SDK transport.close() sends signals as a fallback. Exercise plain EOF
      // instead, including an initialization message buffered during startup.
      const child = Bun.spawn(["node", unpackedBridge], {
        env: inheritedEnv({ WORKTABLE_MCP_URL: endpoint }),
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      })
      try {
        child.stdin.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2025-03-26",
              capabilities: {},
              // Exceed both Node stream high-water marks. Backpressure must
              // not hide EOF while the upstream request is still pending.
              clientInfo: {
                name: "eof-proof-" + "x".repeat(256 * 1024),
                version: "1.0.0",
              },
            },
          }) + "\n"
        )
        if (phase === "starting") {
          await withStageTimeout(
            "upstream startup request",
            startupSeen.promise,
            2_000
          )
        } else {
          const reader = child.stdout.getReader()
          let response = ""
          try {
            while (!response.includes("\n")) {
              const chunk = await withStageTimeout(
                "bridge initialization",
                reader.read(),
                2_000
              )
              if (chunk.done)
                throw new Error("Bridge exited before initialization")
              response += new TextDecoder().decode(chunk.value)
            }
          } finally {
            reader.releaseLock()
          }
          expect(JSON.parse(response.split("\n")[0]!)).toMatchObject({
            id: 1,
            result: { serverInfo: { name: expect.any(String) } },
          })
        }
        child.stdin.end()
        expect(
          await withStageTimeout("bridge stdin EOF", child.exited, 2_000)
        ).toBe(0)
        expect(await new Response(child.stderr).text()).toBe("")
        await waitForProcessExit(child.pid)
        expect(() => process.kill(child.pid, 0)).toThrow()
        if (phase === "starting") {
          await withStageTimeout(
            "upstream startup cancellation",
            cancelled.promise,
            2_000
          )
        } else {
          const secret = "wt_secret_that_must_never_escape"
          expect(formatMcpBridgeError(new Error(secret))).not.toContain(secret)
          expect(
            formatMcpBridgeError(
              new McpBridgeError("UNAUTHORIZED", "credential rejected")
            )
          ).toBe("worktable-mcp-bridge: credential rejected")
        }
      } finally {
        if (child.exitCode === null) child.kill()
        await child.exited
        releaseRequest?.()
        await pendingServer?.stop(true)
      }
    })
  }
})
