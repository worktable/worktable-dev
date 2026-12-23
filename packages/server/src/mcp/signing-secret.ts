import { randomBytes } from "node:crypto"
import {
  chmod,
  link,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises"
import { join } from "node:path"
import { ensureAppDir } from "../app-storage.ts"

let cached: { dir: string; key: Buffer } | null = null

/**
 * App-dir HMAC key authenticating what the MCP endpoint hands a client and
 * takes back across restarts: wait task ids, so a client cannot forge or alter
 * a task's holder id, revision, or scope, and the panel's keys (panel/person.ts).
 */
export async function mcpSigningSecret(): Promise<Buffer> {
  const dir = ensureAppDir()
  if (cached?.dir === dir) return cached.key
  const file = join(dir, "mcp-task-secret")
  const loadExisting = async (): Promise<Buffer | null> => {
    try {
      const raw = (await readFile(file, "utf8")).trim()
      const key = Buffer.from(raw, "base64url")
      return key.length >= 32 ? key : null
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
      throw error
    }
  }
  const existing = await loadExisting()
  if (existing) {
    cached = { dir, key: existing }
    return existing
  }
  const key = randomBytes(32)
  const tmp = join(
    dir,
    `.mcp-task-secret.${process.pid}.${randomBytes(6).toString("hex")}`
  )
  try {
    await writeFile(tmp, `${key.toString("base64url")}\n`, {
      mode: 0o600,
      flag: "wx",
    })
    await chmod(tmp, 0o600)
    try {
      await link(tmp, file)
      cached = { dir, key }
      return key
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
      const winner = await loadExisting()
      if (winner) {
        cached = { dir, key: winner }
        return winner
      }
      // Existing file is empty or corrupt (< 32 decoded bytes); replace it atomically.
      await rename(tmp, file)
      cached = { dir, key }
      return key
    }
  } finally {
    await unlink(tmp).catch(() => {})
  }
}
