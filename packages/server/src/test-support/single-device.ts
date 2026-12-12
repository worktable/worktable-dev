import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// Some Linux CI overlays assign different devices to a new file and its
// directory. Use tmpfs only for fixtures that require same-device moves.
// Other tests must still be able to run executables from the normal temp dir.
export function singleDeviceTempDir(): string {
  const base = tmpdir()
  if (process.platform !== "linux") return base
  const root = mkdtempSync(join(base, "worktable-device-"))
  try {
    const file = join(root, "probe")
    writeFileSync(file, "")
    return statSync(file).dev === statSync(root).dev ? base : "/dev/shm"
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
