import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { prepareDesktopUpdaterRelease } from "./prepare-updater-release"

const roots: string[] = []

/** A minisign document shaped like Tauri's, recording `version` if given. */
function updaterSignature(version?: string): string {
  const fields = ["timestamp:1791580176", "file:Worktable.app.tar.gz"]
  if (version) fields.push(`version:${version}`)
  return Buffer.from(
    [
      "untrusted comment: signature from tauri secret key",
      "RUSignatureRecord",
      `trusted comment: ${fields.join("\t")}`,
      "GlobalSignature",
      "",
    ].join("\n")
  ).toString("base64")
}

function temporaryDirectory(): string {
  const root = mkdtempSync(join(tmpdir(), "worktable-updater-release-"))
  roots.push(root)
  return root
}

afterEach(() => {
  while (roots.length > 0) {
    rmSync(roots.pop()!, { recursive: true, force: true })
  }
})

describe("Desktop updater release feed", () => {
  test("fails closed on version, publication date, notes, and signature", () => {
    const root = temporaryDirectory()
    const sourceBundle = join(root, "Worktable.app.tar.gz")
    const sourceSignature = `${sourceBundle}.sig`
    writeFileSync(sourceBundle, "archive")
    writeFileSync(sourceSignature, updaterSignature("0.0.45"))
    const base = {
      appVersion: "0.0.45",
      tag: "v0.0.45",
      pubDate: "2026-07-29T12:34:56Z",
      releaseNotes: "Signed updates.",
      releaseDirectory: join(root, "release"),
      updaterBundlePath: sourceBundle,
      updaterSignaturePath: sourceSignature,
    }

    expect(() =>
      prepareDesktopUpdaterRelease({ ...base, appVersion: "0.0.45-beta.1" })
    ).toThrow("must be a release or beta build")
    expect(() =>
      prepareDesktopUpdaterRelease({ ...base, tag: "v0.0.46" })
    ).toThrow("does not match application version")
    expect(() =>
      prepareDesktopUpdaterRelease({ ...base, pubDate: "next Tuesday" })
    ).toThrow("is not RFC3339")
    expect(() =>
      prepareDesktopUpdaterRelease({ ...base, releaseNotes: " " })
    ).toThrow("release notes are empty")

    writeFileSync(sourceSignature, updaterSignature())
    expect(() => prepareDesktopUpdaterRelease(base)).toThrow(
      "does not record its version"
    )
    writeFileSync(sourceSignature, updaterSignature("0.0.44"))
    expect(() => prepareDesktopUpdaterRelease(base)).toThrow(
      "signature is for 0.0.44, not 0.0.45"
    )
    writeFileSync(sourceSignature, "\n")
    expect(() => prepareDesktopUpdaterRelease(base)).toThrow(
      "detached signature is empty"
    )
  })
})
