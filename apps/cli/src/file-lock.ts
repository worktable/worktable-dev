import { mkdirSync, rmSync, statSync } from "node:fs"
import { dirname } from "node:path"

/**
 * Hold `<path>.lock` while one process reads and rewrites a small file.
 * Locks are held for milliseconds, so one older than ten seconds was left by
 * a process that stopped and is taken over.
 */
export function withFileLock<T>(path: string, run: () => T): T {
  const lock = `${path}.lock`
  mkdirSync(dirname(lock), { recursive: true, mode: 0o700 })
  const deadline = Date.now() + 5_000
  for (;;) {
    try {
      mkdirSync(lock, { mode: 0o700 })
      break
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err
      try {
        if (Date.now() - statSync(lock).mtimeMs > 10_000) rmSync(lock, { recursive: true, force: true })
      } catch {
        // Released meanwhile.
      }
      if (Date.now() > deadline) throw new Error(`Another Worktable is updating ${path}.`)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
    }
  }
  try {
    return run()
  } finally {
    rmSync(lock, { recursive: true, force: true })
  }
}
